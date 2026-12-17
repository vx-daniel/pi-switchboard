/**
 * `collectPayloadFields` (`src/pi/complete.ts`): which OpenAI request fields go into the upstream
 * payload as flat fields, per API family.
 *
 * Anthropic and Google translation is in `payload-passthrough-providers.test.ts`; tool `strict`
 * flags are in `test/integration/tool-strict.test.ts`.
 */

import { collectPayloadFields } from '@proxy/pi/payload-fields'
import { describe, expect, test } from 'vite-plus/test'

import { minimalRequest } from './payload-passthrough-helpers'

// --- collectPayloadFields: tool_choice ---

describe('collectPayloadFields: tool_choice', () => {
  test('includes tool_choice string value in payload fields', () => {
    const fields = collectPayloadFields(
      minimalRequest({ tool_choice: 'required' }),
      'openai-completions'
    )
    expect(fields).toBeDefined()
    expect(fields?.['tool_choice']).toBe('required')
  })

  test("includes tool_choice 'auto' in payload fields", () => {
    const fields = collectPayloadFields(
      minimalRequest({ tool_choice: 'auto' }),
      'openai-completions'
    )
    expect(fields).toBeDefined()
    expect(fields?.['tool_choice']).toBe('auto')
  })

  test("includes tool_choice 'none' in payload fields", () => {
    const fields = collectPayloadFields(
      minimalRequest({ tool_choice: 'none' }),
      'openai-completions'
    )
    expect(fields).toBeDefined()
    expect(fields?.['tool_choice']).toBe('none')
  })

  test('includes named tool_choice in payload fields', () => {
    const namedChoice = {
      type: 'function' as const,
      function: { name: 'get_weather' }
    }
    const fields = collectPayloadFields(
      minimalRequest({ tool_choice: namedChoice }),
      'openai-completions'
    )
    expect(fields).toBeDefined()
    expect(fields?.['tool_choice']).toEqual(namedChoice)
  })

  test('omits tool_choice when not provided', () => {
    const fields = collectPayloadFields(minimalRequest(), 'openai-completions')
    expect(fields).toBeUndefined()
  })

  test('skips passthrough for unsupported APIs', () => {
    const unsupportedApis = ['bedrock-converse-stream', 'some-unknown-api']
    for (const api of unsupportedApis) {
      const fields = collectPayloadFields(
        minimalRequest({ tool_choice: 'required', top_p: 0.9, seed: 42 }),
        api
      )
      expect(fields).toBeUndefined()
    }
  })

  test('dispatches to Anthropic translator for anthropic-messages', () => {
    const fields = collectPayloadFields(
      minimalRequest({ tool_choice: 'required' }),
      'anthropic-messages'
    )
    expect(fields).toBeDefined()
    // Anthropic format: "required" -> { type: "any" }
    expect(fields?.['tool_choice']).toEqual({ type: 'any' })
  })

  test('returns undefined for Google APIs (patched on config instead)', () => {
    const googleApis = ['google-generative-ai', 'google-vertex']
    for (const api of googleApis) {
      const fields = collectPayloadFields(minimalRequest({ tool_choice: 'auto', top_p: 0.9 }), api)
      expect(fields).toBeUndefined()
    }
  })

  test('allows full passthrough for OpenAI-compatible chat APIs', () => {
    const compatibleApis = ['openai-completions', 'mistral-conversations']
    for (const api of compatibleApis) {
      const fields = collectPayloadFields(
        minimalRequest({ tool_choice: 'auto', top_p: 0.9, seed: 42 }),
        api
      )
      expect(fields).toBeDefined()
      expect(fields?.['tool_choice']).toBe('auto')
      expect(fields?.['top_p']).toBe(0.9)
      expect(fields?.['seed']).toBe(42)
    }
  })

  // Catches a forced tool sent to a Responses API in chat completions' shape: Codex refuses it
  // ("Missing required parameter: 'tool_choice.name'") and the client gets a 502 (#365).
  test.each(['openai-responses', 'azure-openai-responses', 'openai-codex-responses'])(
    '%s gets a named tool_choice in the Responses shape',
    (api) => {
      const fields = collectPayloadFields(
        minimalRequest({ tool_choice: { type: 'function', function: { name: 'set_thermostat' } } }),
        api
      )
      expect(fields).toEqual({ tool_choice: { type: 'function', name: 'set_thermostat' } })
    }
  )

  // Catches a json_schema format sent as chat's top-level `response_format`, a field the
  // Responses API does not define, or its schema left nested under `json_schema` (#365).
  test.each(['openai-responses', 'azure-openai-responses'])(
    '%s gets a json_schema response_format as text.format',
    (api) => {
      const schema = { type: 'object', properties: { city: { type: 'string' } } }
      const fields = collectPayloadFields(
        minimalRequest({
          response_format: {
            type: 'json_schema',
            json_schema: { name: 'place', description: 'A city', schema, strict: true }
          }
        }),
        api
      )
      expect(fields).toEqual({
        text: {
          format: {
            type: 'json_schema',
            name: 'place',
            description: 'A city',
            schema,
            strict: true
          }
        }
      })
    }
  )

  test('codex-responses only passes tool_choice and parallel_tool_calls', () => {
    const fields = collectPayloadFields(
      minimalRequest({
        tool_choice: 'required',
        parallel_tool_calls: false,
        top_p: 0.9,
        seed: 42,
        stop: 'END',
        user: 'test'
      }),
      'openai-codex-responses'
    )
    expect(fields).toBeDefined()
    expect(fields?.['tool_choice']).toBe('required')
    expect(fields?.['parallel_tool_calls']).toBe(false)
    // Codex takes only tool_choice and parallel_tool_calls from the passthrough set.
    expect(fields?.['top_p']).toBeUndefined()
    expect(fields?.['seed']).toBeUndefined()
    expect(fields?.['stop']).toBeUndefined()
    expect(fields?.['user']).toBeUndefined()
  })

  test('tool_choice coexists with other passthrough fields', () => {
    const fields = collectPayloadFields(
      minimalRequest({
        tool_choice: 'auto',
        top_p: 0.9,
        seed: 42
      }),
      'openai-completions'
    )
    expect(fields).toBeDefined()
    expect(fields?.['tool_choice']).toBe('auto')
    expect(fields?.['top_p']).toBe(0.9)
    expect(fields?.['seed']).toBe(42)
  })
})

// --- parallel_tool_calls ---

describe('collectPayloadFields: parallel_tool_calls', () => {
  test('includes parallel_tool_calls: false in payload fields', () => {
    const fields = collectPayloadFields(
      minimalRequest({ parallel_tool_calls: false }),
      'openai-completions'
    )
    expect(fields).toBeDefined()
    expect(fields?.['parallel_tool_calls']).toBe(false)
  })

  test('includes parallel_tool_calls: true in payload fields', () => {
    const fields = collectPayloadFields(
      minimalRequest({ parallel_tool_calls: true }),
      'openai-completions'
    )
    expect(fields).toBeDefined()
    expect(fields?.['parallel_tool_calls']).toBe(true)
  })

  test('omits parallel_tool_calls when not provided', () => {
    const fields = collectPayloadFields(minimalRequest(), 'openai-completions')
    expect(fields).toBeUndefined()
  })

  test('translates parallel_tool_calls for Anthropic', () => {
    const fields = collectPayloadFields(
      minimalRequest({ parallel_tool_calls: false }),
      'anthropic-messages'
    )
    expect(fields).toBeDefined()
    // Anthropic: parallel_tool_calls: false -> tool_choice.disable_parallel_tool_use: true
    expect(fields?.['tool_choice']).toEqual({ type: 'auto', disable_parallel_tool_use: true })
  })
})

// --- metadata ---

describe('collectPayloadFields: metadata', () => {
  test('includes metadata in payload fields', () => {
    const metadata = { task: 'autocomplete', chat_id: 'abc-123' }
    const fields = collectPayloadFields(minimalRequest({ metadata }), 'openai-completions')
    expect(fields).toBeDefined()
    expect(fields?.['metadata']).toEqual(metadata)
  })

  test('omits metadata when not provided', () => {
    const fields = collectPayloadFields(minimalRequest(), 'openai-completions')
    expect(fields).toBeUndefined()
  })

  test('skips arbitrary metadata for Anthropic (only user_id supported)', () => {
    // Anthropic only accepts metadata.user_id, not arbitrary keys
    const fields = collectPayloadFields(
      minimalRequest({ metadata: { task: 'test' } }),
      'anthropic-messages'
    )
    // The translator forwards no metadata; `user` reaches Anthropic as metadata.user_id through
    // pi's stream options (buildStreamOptions), not through collectPayloadFields.
    expect(fields).toBeUndefined()
  })
})

// --- prediction ---

describe('collectPayloadFields: prediction', () => {
  test('includes prediction with string content in payload fields', () => {
    const prediction = { type: 'content' as const, content: 'predicted output' }
    const fields = collectPayloadFields(minimalRequest({ prediction }), 'openai-completions')
    expect(fields).toBeDefined()
    expect(fields?.['prediction']).toEqual(prediction)
  })

  test('includes prediction with array content in payload fields', () => {
    const prediction = {
      type: 'content' as const,
      content: [{ type: 'text' as const, text: 'predicted' }]
    }
    const fields = collectPayloadFields(minimalRequest({ prediction }), 'openai-completions')
    expect(fields).toBeDefined()
    expect(fields?.['prediction']).toEqual(prediction)
  })

  test('omits prediction when not provided', () => {
    const fields = collectPayloadFields(minimalRequest(), 'openai-completions')
    expect(fields).toBeUndefined()
  })

  test('skips prediction for non-OpenAI APIs', () => {
    for (const api of ['bedrock-converse-stream', 'anthropic-messages']) {
      const fields = collectPayloadFields(
        minimalRequest({ prediction: { type: 'content', content: 'test' } }),
        api
      )
      // Anthropic returns undefined because prediction isn't a translated field
      // Bedrock returns undefined because it's unsupported
      expect(fields).toBeUndefined()
    }
  })
})

// --- collectPayloadFields: the whole payload, per API family ---

describe('collectPayloadFields: whole payload per API family', () => {
  /**
   * Every field the proxy accepts and may pass through, set at once. `store` is accepted but
   * never passed (#197): pi sets it itself where the API takes it, and a server that doesn't know
   * it may refuse it.
   */
  const everyField = minimalRequest({
    tool_choice: 'required',
    parallel_tool_calls: false,
    top_p: 0.9,
    seed: 42,
    stop: ['END'],
    user: 'user-1',
    frequency_penalty: 0.5,
    presence_penalty: 0.2,
    metadata: { team: 'j5' },
    response_format: { type: 'json_object' },
    store: false
  })

  const OPENAI_PAYLOAD = {
    stop: ['END'],
    user: 'user-1',
    top_p: 0.9,
    frequency_penalty: 0.5,
    presence_penalty: 0.2,
    seed: 42,
    response_format: { type: 'json_object' },
    tool_choice: 'required',
    parallel_tool_calls: false,
    metadata: { team: 'j5' }
  }

  /** What the Responses APIs take: their own fields, with tool_choice and the format reshaped. */
  const RESPONSES_PAYLOAD = {
    top_p: 0.9,
    user: 'user-1',
    parallel_tool_calls: false,
    metadata: { team: 'j5' },
    tool_choice: 'required',
    text: { format: { type: 'json_object' } }
  }

  // Catches an extra field forwarded to a provider that rejects unknown fields (Anthropic, Codex,
  // the Responses API), a field lost or renamed in translation, or Google and Bedrock getting flat
  // fields at all.
  test.each([
    ['openai-completions', OPENAI_PAYLOAD],
    ['openai-responses', RESPONSES_PAYLOAD],
    ['azure-openai-responses', RESPONSES_PAYLOAD],
    ['mistral-conversations', OPENAI_PAYLOAD],
    // A JSON response_format is the forced tool (#519), which replaces the request's tool_choice.
    [
      'anthropic-messages',
      {
        top_p: 0.9,
        stop_sequences: ['END'],
        tools: [
          {
            name: 'json_object',
            description: expect.any(String),
            input_schema: { type: 'object' }
          }
        ],
        tool_choice: { type: 'tool', name: 'json_object', disable_parallel_tool_use: true }
      }
    ],
    ['openai-codex-responses', { tool_choice: 'required', parallel_tool_calls: false }],
    ['google-generative-ai', undefined],
    ['bedrock-converse-stream', undefined]
  ])('%s gets exactly its payload', (api, expected) => {
    expect(collectPayloadFields(everyField, api)).toEqual(expected)
  })
})
