/**
 * Provider-specific payload passthrough translation in `src/pi/complete.ts`:
 *
 * - Anthropic: translated field names and formats (`collectAnthropicPayloadFields`)
 * - Google: fields patched flat onto `config` and into `config.toolConfig`
 *   (`patchGooglePayload`)
 * - Google Interactions (AI Ultra): fields patched into `generation_config`
 *   (`patchGoogleInteractionsPayload`)
 */

import {
  collectAnthropicPayloadFields,
  patchGoogleInteractionsPayload,
  patchCodexPayload,
  patchGooglePayload,
  responseFormatSupport,
  translateToolChoiceForAnthropic
} from '@proxy/pi/payload-fields'
import { describe, expect, test } from 'vite-plus/test'

import { minimalRequest } from './payload-passthrough-helpers'

// --- Anthropic translation ---

describe('collectAnthropicPayloadFields', () => {
  test('translates top_p (same name, natively supported)', () => {
    const fields = collectAnthropicPayloadFields(minimalRequest({ top_p: 0.9 }))
    expect(fields).toBeDefined()
    expect(fields?.['top_p']).toBe(0.9)
  })

  test('translates stop string to stop_sequences array', () => {
    const fields = collectAnthropicPayloadFields(minimalRequest({ stop: 'END' }))
    expect(fields).toBeDefined()
    expect(fields?.['stop_sequences']).toEqual(['END'])
  })

  test('translates stop array to stop_sequences', () => {
    const fields = collectAnthropicPayloadFields(minimalRequest({ stop: ['END', 'STOP'] }))
    expect(fields).toBeDefined()
    expect(fields?.['stop_sequences']).toEqual(['END', 'STOP'])
  })

  // Catches an Anthropic translation that leaks an unsupported field (seed, penalties, prediction,
  // arbitrary metadata) into the request, which Anthropic rejects: with every passthrough field
  // set, only the translated fields may come out.
  test('sends only translated fields when every passthrough field is set', () => {
    const fields = collectAnthropicPayloadFields(
      minimalRequest({
        tool_choice: 'required',
        parallel_tool_calls: false,
        top_p: 0.9,
        seed: 42,
        stop: 'END',
        user: 'user-123',
        frequency_penalty: 0.5,
        presence_penalty: 0.5,
        metadata: { task: 'test', chat_id: 'abc' },
        prediction: { type: 'content', content: 'test' }
      })
    )
    expect(fields).toEqual({
      top_p: 0.9,
      stop_sequences: ['END'],
      tool_choice: { type: 'any', disable_parallel_tool_use: true }
    })
  })

  // Catches unsupported fields alone producing a non-empty patch.
  test('returns undefined when only unsupported fields are set', () => {
    const fields = collectAnthropicPayloadFields(
      minimalRequest({
        seed: 42,
        frequency_penalty: 0.5,
        presence_penalty: 0.5,
        metadata: { task: 'test', chat_id: 'abc' },
        prediction: { type: 'content', content: 'test' }
      })
    )
    expect(fields).toBeUndefined()
  })

  // Catches a json_schema response_format left out of Anthropic's payload: Anthropic has no field
  // for it, so the schema goes as the input schema of one tool the call is forced onto (#519).
  test('json_schema: the schema is the forced tool, and its call is forced', () => {
    const schema = { type: 'object', properties: { score: { type: 'number', minimum: 0 } } }
    const fields = collectAnthropicPayloadFields(
      minimalRequest({
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'judgement', description: 'A score', schema, strict: true }
        }
      })
    )
    expect(fields).toEqual({
      tools: [{ name: 'judgement', description: 'A score', input_schema: schema }],
      tool_choice: { type: 'tool', name: 'judgement', disable_parallel_tool_use: true }
    })
  })

  // Catches a json_object format given a schema or a name it does not have: the tool is open.
  test('json_object: an open object tool, forced', () => {
    const fields = collectAnthropicPayloadFields(
      minimalRequest({ response_format: { type: 'json_object' } })
    )
    expect(fields).toEqual({
      tools: [
        {
          name: 'json_object',
          description: expect.any(String),
          input_schema: { type: 'object' }
        }
      ],
      tool_choice: { type: 'tool', name: 'json_object', disable_parallel_tool_use: true }
    })
  })

  // Catches a `text` format being forced into a tool: text is Anthropic's own answer.
  test('text: nothing is sent for the format', () => {
    expect(
      collectAnthropicPayloadFields(minimalRequest({ response_format: { type: 'text' } }))
    ).toBeUndefined()
  })
})

describe('translateToolChoiceForAnthropic', () => {
  test('auto -> { type: auto }', () => {
    expect(translateToolChoiceForAnthropic('auto')).toEqual({ type: 'auto' })
  })

  test('none -> { type: none }', () => {
    expect(translateToolChoiceForAnthropic('none')).toEqual({ type: 'none' })
  })

  test('required -> { type: any }', () => {
    expect(translateToolChoiceForAnthropic('required')).toEqual({ type: 'any' })
  })

  test('named function -> { type: tool, name }', () => {
    const choice = { type: 'function' as const, function: { name: 'get_weather' } }
    expect(translateToolChoiceForAnthropic(choice)).toEqual({
      type: 'tool',
      name: 'get_weather'
    })
  })

  test('undefined -> undefined', () => {
    expect(translateToolChoiceForAnthropic(undefined)).toBeUndefined()
  })
})

describe('collectAnthropicPayloadFields: tool_choice + parallel', () => {
  test('tool_choice auto with parallel disabled', () => {
    const fields = collectAnthropicPayloadFields(
      minimalRequest({ tool_choice: 'auto', parallel_tool_calls: false })
    )
    expect(fields?.['tool_choice']).toEqual({ type: 'auto', disable_parallel_tool_use: true })
  })

  test('tool_choice required with parallel disabled', () => {
    const fields = collectAnthropicPayloadFields(
      minimalRequest({ tool_choice: 'required', parallel_tool_calls: false })
    )
    expect(fields?.['tool_choice']).toEqual({ type: 'any', disable_parallel_tool_use: true })
  })

  test('parallel disabled without explicit tool_choice defaults to auto', () => {
    const fields = collectAnthropicPayloadFields(minimalRequest({ parallel_tool_calls: false }))
    expect(fields?.['tool_choice']).toEqual({ type: 'auto', disable_parallel_tool_use: true })
  })

  test('parallel true does not add disable flag', () => {
    const fields = collectAnthropicPayloadFields(
      minimalRequest({ tool_choice: 'auto', parallel_tool_calls: true })
    )
    expect(fields?.['tool_choice']).toEqual({ type: 'auto' })
  })

  test('named function with parallel disabled', () => {
    const fields = collectAnthropicPayloadFields(
      minimalRequest({
        tool_choice: { type: 'function', function: { name: 'calc' } },
        parallel_tool_calls: false
      })
    )
    expect(fields?.['tool_choice']).toEqual({
      type: 'tool',
      name: 'calc',
      disable_parallel_tool_use: true
    })
  })
})

// --- Google patching ---

describe('patchGooglePayload', () => {
  /**
   * Builds a minimal payload shaped as pi 1.3.0 builds it for Google: generation fields flat on
   * `config`.
   *
   * @param config - the initial `config`; empty by default
   * @returns a fresh payload with `model`, empty `contents`, and `config`
   */
  function googlePayload(config: Record<string, unknown> = {}): Record<string, unknown> {
    return { model: 'gemini-2.5-flash', contents: [], config }
  }

  // Catches a field translated to the wrong name or format, or written anywhere but flat on
  // `config`, where @google/genai reads it (#110): a nested `config.generationConfig` is dropped.
  test.each([
    { field: 'top_p', request: { top_p: 0.9 }, config: { topP: 0.9 } },
    { field: 'stop (string)', request: { stop: 'END' }, config: { stopSequences: ['END'] } },
    {
      field: 'stop (array)',
      request: { stop: ['END', 'STOP'] },
      config: { stopSequences: ['END', 'STOP'] }
    },
    { field: 'seed', request: { seed: 42 }, config: { seed: 42 } },
    {
      field: 'frequency_penalty',
      request: { frequency_penalty: 0.5 },
      config: { frequencyPenalty: 0.5 }
    },
    {
      field: 'presence_penalty',
      request: { presence_penalty: -0.5 },
      config: { presencePenalty: -0.5 }
    },
    {
      field: 'tool_choice auto',
      request: { tool_choice: 'auto' as const },
      config: { toolConfig: { functionCallingConfig: { mode: 'AUTO' } } }
    },
    {
      field: 'tool_choice none',
      request: { tool_choice: 'none' as const },
      config: { toolConfig: { functionCallingConfig: { mode: 'NONE' } } }
    },
    {
      field: 'tool_choice required',
      request: { tool_choice: 'required' as const },
      config: { toolConfig: { functionCallingConfig: { mode: 'ANY' } } }
    }
  ])('$field', ({ request, config }) => {
    const payload = googlePayload()

    const patched = patchGooglePayload(payload, minimalRequest(request))

    expect({ patched, config: payload['config'] }).toEqual({ patched: true, config })
  })

  // Catches the patch replacing pi's own generation fields instead of adding beside them.
  test("keeps pi's own config fields", () => {
    const payload = googlePayload({ temperature: 0.7, maxOutputTokens: 1024 })

    patchGooglePayload(payload, minimalRequest({ top_p: 0.9 }))

    expect(payload['config']).toEqual({ temperature: 0.7, maxOutputTokens: 1024, topP: 0.9 })
  })

  // Catches pi's value winning over the client's for the same key: the client asked for that
  // value, so the request field overrides one pi set (none does in pi 1.3.0).
  test('a request field overrides the same key set by pi', () => {
    const payload = googlePayload({ topP: 0.1, seed: 1 })

    patchGooglePayload(payload, minimalRequest({ top_p: 0.9, seed: 42 }))

    expect(payload['config']).toEqual({ topP: 0.9, seed: 42 })
  })

  // Catches a request without Google fields reported as patched, or the payload changed.
  test('returns false and changes nothing when no field is set', () => {
    const payload = googlePayload({ temperature: 0.7 })

    const patched = patchGooglePayload(payload, minimalRequest())

    expect({ patched, payload }).toEqual({
      patched: false,
      payload: googlePayload({ temperature: 0.7 })
    })
  })

  // Catches a payload without `config` gaining one, or the call throwing.
  test('returns false when payload has no config', () => {
    const payload: Record<string, unknown> = { model: 'test' }

    const patched = patchGooglePayload(payload, minimalRequest({ top_p: 0.9 }))

    expect({ patched, payload }).toEqual({ patched: false, payload: { model: 'test' } })
  })

  // Catches a named tool_choice mapped to AUTO (the model could then skip the tool) or dropped:
  // Google cannot force one function, so the closest is ANY.
  test('maps a named tool_choice to mode ANY', () => {
    const payload = googlePayload()
    const patched = patchGooglePayload(
      payload,
      minimalRequest({ tool_choice: { type: 'function', function: { name: 'get_weather' } } })
    )
    expect(patched).toBe(true)
    expect(payload).toEqual({
      model: 'gemini-2.5-flash',
      contents: [],
      config: { toolConfig: { functionCallingConfig: { mode: 'ANY' } } }
    })
  })

  // Catches an unsupported field (user, metadata, prediction, parallel_tool_calls) leaking into
  // Google's payload, or a supported one landing in the wrong place: with every passthrough field
  // set, the whole payload is pinned.
  test('patches only supported fields when every passthrough field is set', () => {
    const payload = googlePayload()
    patchGooglePayload(
      payload,
      minimalRequest({
        tool_choice: 'required',
        parallel_tool_calls: false,
        top_p: 0.9,
        seed: 42,
        stop: 'END',
        user: 'user-123',
        frequency_penalty: 0.5,
        presence_penalty: -0.5,
        metadata: { task: 'test' },
        response_format: { type: 'json_object' },
        prediction: { type: 'content', content: 'test' }
      })
    )
    expect(payload).toEqual({
      model: 'gemini-2.5-flash',
      contents: [],
      config: {
        topP: 0.9,
        stopSequences: ['END'],
        seed: 42,
        frequencyPenalty: 0.5,
        presencePenalty: -0.5,
        responseMimeType: 'application/json',
        toolConfig: { functionCallingConfig: { mode: 'ANY' } }
      }
    })
  })

  // Catches a json_schema sent as Google's OpenAPI-subset `responseSchema`, which refuses
  // keywords a judge's schema uses, or left out so Gemini answers free text (#520).
  test('sends a json_schema as JSON with its schema as responseJsonSchema', () => {
    const schema = { type: 'object', properties: { score: { type: 'number', minimum: 0 } } }
    const payload = googlePayload()
    patchGooglePayload(
      payload,
      minimalRequest({
        response_format: { type: 'json_schema', json_schema: { name: 'judgement', schema } }
      })
    )

    expect(payload['config']).toMatchObject({
      responseMimeType: 'application/json',
      responseJsonSchema: schema
    })
  })
})

describe('responseFormatSupport', () => {
  // Catches an API that takes a JSON format being refused or passed over (Codex, Google; #520),
  // or one that can't being sent it, which answers free text.
  test.each([
    ['openai-completions', 'native'],
    ['openai-responses', 'native'],
    ['openai-codex-responses', 'native'],
    ['google-generative-ai', 'native'],
    ['google-vertex', 'native'],
    ['anthropic-messages', 'forced-tool'],
    ['google-interactions', undefined],
    ['bedrock-converse-stream', undefined]
  ] as const)('%s → %s', (api, support) => {
    expect(responseFormatSupport(api)).toBe(support)
  })
})

describe('patchCodexPayload', () => {
  // Catches the format replacing pi's `text` (and its verbosity) instead of joining it, or a
  // json_schema sent in chat's shape, which the Codex backend doesn't read (#520).
  test("merges a json_schema into pi's text as text.format", () => {
    const schema = { type: 'object', properties: { score: { type: 'number' } } }
    const payload: Record<string, unknown> = { model: 'gpt-6-luna', text: { verbosity: 'low' } }

    const patched = patchCodexPayload(
      payload,
      minimalRequest({
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'judgement', strict: true, schema }
        }
      })
    )

    expect(patched).toBe(true)
    expect(payload['text']).toEqual({
      verbosity: 'low',
      format: { type: 'json_schema', name: 'judgement', strict: true, schema }
    })
  })

  // Catches a text format sent where the backend's default already answers in text.
  test('leaves the payload alone for a text format', () => {
    const payload: Record<string, unknown> = { text: { verbosity: 'low' } }

    expect(patchCodexPayload(payload, minimalRequest({ response_format: { type: 'text' } }))).toBe(
      false
    )
    expect(payload).toEqual({ text: { verbosity: 'low' } })
  })
})

describe('patchGoogleInteractionsPayload', () => {
  /**
   * Builds a payload shaped as pi 1.10.0 builds it for the Interactions API: one tool, and
   * `generation_config` holding pi's own fields.
   *
   * @param generationConfig - pi's `generation_config`; omitted when `undefined`
   * @returns a fresh payload
   */
  function interactionsPayload(
    generationConfig?: Record<string, unknown>
  ): Record<string, unknown> {
    return {
      model: 'gemini-ultra',
      store: false,
      stream: true,
      tools: [{ type: 'function', name: 'get_weather', parameters: {} }],
      ...(generationConfig === undefined ? {} : { generation_config: generationConfig })
    }
  }

  // Catches a choice mapped to the wrong Interactions value: `required` must be `any` (the API
  // has no `required`), and a named function must allow that one tool only.
  test.each([
    { choice: 'auto' as const, sent: 'auto' },
    { choice: 'none' as const, sent: 'none' },
    { choice: 'required' as const, sent: 'any' },
    {
      choice: { type: 'function' as const, function: { name: 'get_weather' } },
      sent: { allowed_tools: { mode: 'any', tools: ['get_weather'] } }
    }
  ])('tool_choice $choice', ({ choice, sent }) => {
    const payload = interactionsPayload()

    const patched = patchGoogleInteractionsPayload(payload, minimalRequest({ tool_choice: choice }))

    expect({ patched, config: payload['generation_config'] }).toEqual({
      patched: true,
      config: { tool_choice: sent }
    })
  })

  // Catches the patch replacing pi's generation_config (its thinking level and token cap) instead
  // of adding beside it, or a field without an Interactions equivalent leaking in.
  test("adds beside pi's fields and sends only stop, seed and tool_choice", () => {
    const payload = interactionsPayload({ thinking_level: 'high', max_output_tokens: 1024 })

    patchGoogleInteractionsPayload(
      payload,
      minimalRequest({
        tool_choice: 'none',
        parallel_tool_calls: false,
        top_p: 0.9,
        seed: 42,
        stop: 'END',
        user: 'user-123',
        frequency_penalty: 0.5,
        presence_penalty: -0.5,
        metadata: { task: 'test' },
        response_format: { type: 'json_object' },
        prediction: { type: 'content', content: 'test' }
      })
    )

    expect(payload).toEqual({
      ...interactionsPayload(),
      generation_config: {
        thinking_level: 'high',
        max_output_tokens: 1024,
        tool_choice: 'none',
        stop_sequences: ['END'],
        seed: 42
      }
    })
  })

  // Catches a tool_choice sent with no tools, which pi itself never does.
  test('sends no tool_choice when the payload has no tools', () => {
    const payload: Record<string, unknown> = { model: 'gemini-ultra' }

    const patched = patchGoogleInteractionsPayload(payload, minimalRequest({ tool_choice: 'none' }))

    expect({ patched, payload }).toEqual({ patched: false, payload: { model: 'gemini-ultra' } })
  })
})
