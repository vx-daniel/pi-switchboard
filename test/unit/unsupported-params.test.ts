/**
 * Dropping unsupported request fields (#507, `src/openai/unsupported-params.ts`): which fields a
 * dropping proxy removes, which it leaves for the route to refuse, and how it names them.
 */

import { CHAT_DROPS, dropUnsupported, RESPONSES_DROPS } from '@proxy/openai/unsupported-params'
import { describe, expect, test } from 'vite-plus/test'

/** The messages of a chat request that is valid as it stands. */
const MESSAGES = [{ role: 'user', content: 'hi' }]

describe('dropUnsupported on a chat request', () => {
  // Catches a dropped field left in the body (the validator would refuse it anyway), a field
  // named once per message instead of once, or a name that leaks an index the client can't use.
  test('removes unknown and named-refused fields everywhere, and names each once', () => {
    const body = {
      model: 'm',
      messages: [
        { role: 'system', content: 'be brief', cache_control: { type: 'ephemeral' } },
        { role: 'user', content: 'hi', cache_control: { type: 'ephemeral' } }
      ],
      logit_bias: { '50256': -100 },
      top_k: 40
    }

    const { dropped } = dropUnsupported(body, CHAT_DROPS)

    expect(dropped).toEqual(['logit_bias', 'messages[].cache_control', 'top_k'])
    expect(body).toEqual({
      model: 'm',
      messages: [
        { role: 'system', content: 'be brief' },
        { role: 'user', content: 'hi' }
      ]
    })
  })

  // Catches a dropping proxy that silently changes the answer: fields whose loss the client
  // would not see stay in the body, so the route still refuses them by name.
  test.each([
    ['n other than 1', { n: 2 }],
    ['logprobs', { logprobs: true }],
    ['top_logprobs', { top_logprobs: 3 }],
    ['deprecated functions', { functions: [{ name: 'f' }] }],
    ['store: true', { store: true }],
    ['web search, an output option the schema does not model', { web_search_options: {} }],
    ['an audio answer', { modalities: ['text', 'audio'], audio: { voice: 'alloy' } }]
  ])('keeps %s', (_case, fields) => {
    const body = { model: 'm', messages: MESSAGES, ...fields }

    const { dropped } = dropUnsupported(body, CHAT_DROPS)

    expect(dropped).toEqual([])
    expect(body).toEqual({ model: 'm', messages: MESSAGES, ...fields })
  })

  // Catches a malformed value dropped (no drop answers it: it stays a 400), or the droppable
  // field beside it left in, so the client would be told about a field loose mode drops.
  test('leaves a malformed value, and still removes the droppable field beside it', () => {
    const body = { model: 'm', messages: MESSAGES, temperature: 'hot', top_k: 40 }

    const { dropped } = dropUnsupported(body, CHAT_DROPS)

    expect(dropped).toEqual(['top_k'])
    expect(body).toEqual({ model: 'm', messages: MESSAGES, temperature: 'hot' })
  })

  // Catches a past assistant message's echoed refusal refused although pi has nowhere to put
  // it, or its deprecated `function_call` dropped, which would cut the call its result answers.
  test("drops an assistant message's refusal, and keeps its deprecated function_call", () => {
    const refusal = {
      model: 'm',
      messages: [...MESSAGES, { role: 'assistant', content: 'no', refusal: 'I cannot' }]
    }
    const call = {
      model: 'm',
      messages: [
        ...MESSAGES,
        { role: 'assistant', content: null, function_call: { name: 'f', arguments: '{}' } }
      ]
    }

    expect(dropUnsupported(refusal, CHAT_DROPS).dropped).toEqual(['messages[].refusal'])
    expect(refusal.messages[1]).toEqual({ role: 'assistant', content: 'no' })
    expect(dropUnsupported(call, CHAT_DROPS).dropped).toEqual([])
  })

  // Catches drop mode refusing a stream option it can drop, removing all of `stream_options` for
  // one key, or changing a tool, which it never does: the validator refuses the tool's extra key.
  test('drops an unknown stream option and refused padding, and keeps a tool as sent', () => {
    const tools = [{ type: 'function', function: { name: 'f' }, cache_control: {} }]
    const body = {
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      stream_options: { include_usage: true, include_obfuscation: true, extra: 1 },
      tools
    }

    const { dropped } = dropUnsupported(body, CHAT_DROPS)

    expect(dropped).toEqual(['stream_options.extra', 'stream_options.include_obfuscation'])
    expect(body).toMatchObject({ stream_options: { include_usage: true }, tools })
  })

  // Catches a body that is valid as it stands being changed.
  test('changes nothing in a valid body', () => {
    const body = { model: 'm', messages: MESSAGES, temperature: 0.2 }

    expect(dropUnsupported(body, CHAT_DROPS).dropped).toEqual([])
    expect(body).toEqual({ model: 'm', messages: MESSAGES, temperature: 0.2 })
  })
})

describe('dropUnsupported on a Responses request', () => {
  // Catches a field refused by name left in (the request would fail), or the supported
  // `include` removed with it.
  test('removes fields refused by name and keeps a supported include', () => {
    const body = {
      model: 'm',
      input: 'hi',
      include: ['reasoning.encrypted_content'],
      service_tier: 'auto',
      truncation: 'auto'
    }

    const { dropped } = dropUnsupported(body, RESPONSES_DROPS)

    expect(dropped).toEqual(['service_tier', 'truncation'])
    expect(body).toEqual({ model: 'm', input: 'hi', include: ['reasoning.encrypted_content'] })
  })

  // Catches stored state or a non-function tool dropped: the proxy keeps no responses, and a
  // missing tool changes what the model can do without the client knowing.
  test.each([
    ['previous_response_id', { previous_response_id: 'resp_1' }],
    ['a non-function tool', { tools: [{ type: 'web_search' }] }],
    ['store: true', { store: true }],
    ['an include asking for logprobs', { include: ['message.output_text.logprobs'] }]
  ])('keeps %s', (_case, fields) => {
    const body = { model: 'm', input: 'hi', ...fields }

    expect(dropUnsupported(body, RESPONSES_DROPS).dropped).toEqual([])
    expect(body).toEqual({ model: 'm', input: 'hi', ...fields })
  })
})
