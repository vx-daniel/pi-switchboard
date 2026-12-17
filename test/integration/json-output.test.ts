/**
 * A JSON `response_format` on Anthropic models (#519), end to end: the proxy asks Anthropic for the
 * JSON as one forced tool call, and answers the client with that call's input as bare JSON, with
 * `stop`, for both the non-streamed and the streamed chat. A request that cannot be honoured is
 * refused with a named 422 before any upstream call.
 */

import { clearAllCooldowns } from '@proxy/pi/cooldowns'
import { isRecord } from '@proxy/utils/guards'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vite-plus/test'

import { type FixtureAgentDir, loadFixtureAgentDir } from '../fixtures/agent-dir'
import {
  httpError,
  type MockProvider,
  type MockReply,
  startMockProvider
} from '../fixtures/mock-provider'
import { testApp, testConfig } from '../helpers'

/** The schema a judge asks for: its bounds are keywords Anthropic's strict tool use refuses. */
const SCORE_SCHEMA = {
  type: 'object',
  properties: { score: { type: 'number', minimum: 0, maximum: 1 }, reasoning: { type: 'string' } },
  required: ['score', 'reasoning'],
  additionalProperties: false
}

/** The `response_format` a judge sends. */
const JSON_SCHEMA_FORMAT = {
  type: 'json_schema',
  json_schema: { name: 'judgement', strict: true, schema: SCORE_SCHEMA }
}

/** The JSON the model gives as the forced call's input. */
const ANSWER = { score: 0.75, reasoning: 'Clear and accurate.' }

/**
 * Public model IDs: Anthropic without thinking, Anthropic that reasons, Google, and Google's
 * Interactions API, which has no way to be asked for JSON.
 */
const PLAIN = 'anthropic/claude-json'
const REASONING = 'anthropic/claude-reasoning'
const GOOGLE = 'google/gemini-json'
const INTERACTIONS = 'google-interactions/gemini-interactions'

let mock: MockProvider
let agentDir: FixtureAgentDir

/**
 * The name of the tool a request forces: its one tool's name.
 *
 * @param body - the upstream request body
 * @returns the tool's name, or `''` when the request has no tool
 */
function forcedToolName(body: unknown): string {
  const tools = isRecord(body) && Array.isArray(body['tools']) ? body['tools'] : []
  const tool = tools[0]
  return isRecord(tool) && typeof tool['name'] === 'string' ? tool['name'] : ''
}

/**
 * Answers as Anthropic does when a forced tool call is its answer: a `tool_use` block for the tool
 * the request forces, its input given in `partials` (the JSON split into parts, as Anthropic
 * streams it).
 *
 * @param partials - the input JSON, in the parts Anthropic streams it
 * @returns the reply
 */
function toolUseReply(partials: readonly string[]): MockReply {
  return (response, request) => {
    const name = forcedToolName(request.body)
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const events: [string, unknown][] = [
      [
        'message_start',
        {
          type: 'message_start',
          message: {
            id: 'msg_json',
            type: 'message',
            role: 'assistant',
            model: 'claude-json',
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 4, output_tokens: 1 }
          }
        }
      ],
      [
        'content_block_start',
        {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'toolu_json', name, input: {} }
        }
      ],
      ...partials.map((partial): [string, unknown] => [
        'content_block_delta',
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: partial }
        }
      ]),
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      [
        'message_delta',
        {
          type: 'message_delta',
          delta: { stop_reason: 'tool_use', stop_sequence: null },
          usage: { input_tokens: 4, output_tokens: 12 }
        }
      ],
      ['message_stop', { type: 'message_stop' }]
    ]
    for (const [eventName, eventData] of events) {
      response.write(`event: ${eventName}\ndata: ${JSON.stringify(eventData)}\n\n`)
    }
    response.end()
  }
}

/** The answer the model gives, split into the parts Anthropic streams. */
const ANSWER_PARTS = ['{"score": 0.75, ', '"reasoning": "Clear and accurate."}']

beforeAll(async () => {
  mock = await startMockProvider({
    'claude-json': toolUseReply(ANSWER_PARTS),
    'claude-reasoning': toolUseReply(ANSWER_PARTS),
    'claude-always-thinks': toolUseReply(ANSWER_PARTS),
    'claude-limited': httpError(429, {
      type: 'error',
      error: { type: 'rate_limit_error', message: 'Rate limit reached' }
    }),
    'gemini-json': toolUseReply(ANSWER_PARTS)
  })
  agentDir = await loadFixtureAgentDir({
    modelsJson: {
      providers: {
        'anthropic': {
          ...mock.provider('anthropic-messages'),
          models: [
            { id: 'claude-json' },
            { id: 'claude-reasoning', reasoning: true },
            // Thinking it cannot turn off, as pi's `claude-sonnet-5-5`.
            { id: 'claude-always-thinks', reasoning: true, thinkingLevelMap: { off: null } },
            { id: 'claude-limited' }
          ]
        },
        'google': { ...mock.provider('google-generative-ai'), models: [{ id: 'gemini-json' }] },
        'google-interactions': {
          ...mock.provider('google-interactions'),
          models: [{ id: 'gemini-interactions' }]
        }
      }
    }
  })
})

afterAll(async () => {
  vi.unstubAllEnvs()
  await mock.close()
  agentDir.remove()
})

/**
 * Sends a chat request and returns the answer.
 *
 * @param body - the request's fields beside `messages`
 * @returns the response
 */
async function chat(body: Record<string, unknown>): Promise<Response> {
  return testApp({
    ...testConfig(),
    aliases: {
      // A fallback chain whose second model can't be asked for JSON.
      'limited-then-interactions': {
        targets: ['anthropic/claude-limited', INTERACTIONS],
        fallbackOn: ['rate_limit']
      },
      // One whose first model can't.
      'interactions-then-plain': { targets: [INTERACTIONS, PLAIN], fallbackOn: ['rate_limit'] },
      // One whose first model can, once the request turns thinking off.
      'reasoning-then-plain': { targets: [REASONING, PLAIN], fallbackOn: ['rate_limit'] }
    }
  }).request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'Judge it' }], ...body })
  })
}

/**
 * The body the mock provider last received.
 *
 * @returns the upstream request body
 * @throws Error when there was no JSON body
 */
function lastUpstreamBody(): Record<string, unknown> {
  const body = mock.requests.at(-1)?.body
  if (!isRecord(body)) throw new Error('no upstream request body')
  return body
}

/**
 * The text of a non-streamed chat answer: its first choice's message content.
 *
 * @param body - the parsed answer body
 * @returns the content, or `undefined` when the answer has none
 */
function answerText(body: unknown): unknown {
  const choice = isRecord(body) && Array.isArray(body['choices']) ? body['choices'][0] : undefined
  const message = isRecord(choice) && isRecord(choice['message']) ? choice['message'] : undefined
  return message?.['content']
}

/**
 * Reads the content of a streamed answer: its text deltas, its finish reason, and whether any
 * chunk carried a tool call.
 *
 * @param text - the SSE body
 * @returns the joined content, the finish reasons and whether a tool call was streamed
 */
function readStream(text: string): { content: string; finish: unknown[]; toolCalls: boolean } {
  let content = ''
  const finish: unknown[] = []
  let toolCalls = false
  for (const line of text.split('\n')) {
    if (!line.startsWith('data: {')) continue
    const chunk: unknown = JSON.parse(line.slice('data: '.length))
    const choice = isRecord(chunk) && Array.isArray(chunk['choices']) ? chunk['choices'][0] : {}
    if (!isRecord(choice)) continue
    const delta = isRecord(choice['delta']) ? choice['delta'] : {}
    if (typeof delta['content'] === 'string') content += delta['content']
    if ('tool_calls' in delta) toolCalls = true
    finish.push(choice['finish_reason'])
  }
  return { content, finish, toolCalls }
}

describe('a JSON response_format on an Anthropic model', () => {
  // Catches the schema not reaching Anthropic: the forced tool must carry it as its input schema,
  // and the call must be forced to that tool, or the model may answer in text.
  test('the upstream request forces one tool with the schema', async () => {
    await chat({ model: PLAIN, response_format: JSON_SCHEMA_FORMAT })

    const body = lastUpstreamBody()
    expect(body['tools']).toEqual([
      { name: 'judgement', description: expect.any(String), input_schema: SCORE_SCHEMA }
    ])
    expect(body['tool_choice']).toEqual({
      type: 'tool',
      name: 'judgement',
      disable_parallel_tool_use: true
    })
    expect(body['response_format']).toBeUndefined()
  })

  // Catches the forced call answered as a tool call, or the JSON fenced in text: the content is the
  // bare JSON and the reason is stop.
  test('non-streamed: the content is the bare JSON, finished with stop', async () => {
    const response = await chat({ model: PLAIN, response_format: JSON_SCHEMA_FORMAT })
    const body: unknown = await response.json()

    expect(response.status).toBe(200)
    const choice = isRecord(body) && Array.isArray(body['choices']) ? body['choices'][0] : {}
    const message = isRecord(choice) && isRecord(choice['message']) ? choice['message'] : {}
    expect(message['content']).toBe(JSON.stringify(ANSWER))
    expect(message['tool_calls']).toBeUndefined()
    expect(choice).toMatchObject({ finish_reason: 'stop' })
  })

  // Catches the streamed answer sent as tool-call deltas, or a preamble before the JSON.
  test('streamed: the content deltas are the bare JSON, finished with stop', async () => {
    const response = await chat({
      model: PLAIN,
      stream: true,
      response_format: JSON_SCHEMA_FORMAT
    })
    const streamed = readStream(await response.text())

    expect(response.status).toBe(200)
    expect(JSON.parse(streamed.content)).toEqual(ANSWER)
    expect(streamed.toolCalls).toBe(false)
    expect(streamed.finish).toContain('stop')
  })

  // Catches json_object handled as a schema-less tool with another name, or a free-text answer.
  test('json_object: an open object, answered as bare JSON', async () => {
    const response = await chat({ model: PLAIN, response_format: { type: 'json_object' } })
    const body: unknown = await response.json()

    expect(lastUpstreamBody()['tools']).toEqual([
      { name: 'json_object', description: expect.any(String), input_schema: { type: 'object' } }
    ])
    expect(answerText(body)).toBe(JSON.stringify(ANSWER))
  })

  // Catches the text format forced into a tool: a text format is the model's own answer.
  test('text: sent as an ordinary request, with no forced tool', async () => {
    await chat({ model: PLAIN, response_format: { type: 'text' } })

    expect(lastUpstreamBody()['tool_choice']).toBeUndefined()
    expect(lastUpstreamBody()['tools']).toBeUndefined()
  })
})

describe('a JSON response_format the proxy refuses (named 422, no upstream call)', () => {
  /**
   * Asks a request that must be refused and returns its error body and the upstream calls made.
   *
   * @param body - the request's fields beside `messages`
   * @returns the status, the error and how many upstream calls the request made
   */
  async function refused(
    body: Record<string, unknown>
  ): Promise<{ status: number; error: unknown; calls: number }> {
    const before = mock.requests.length
    const response = await chat(body)
    const answer: unknown = await response.json()
    const error = isRecord(answer) ? answer['error'] : undefined
    return { status: response.status, error, calls: mock.requests.length - before }
  }

  // Catches a model whose API can't be asked for JSON answering it as free text (#520).
  test('a JSON format on the Interactions API is refused under response_format', async () => {
    const answer = await refused({ model: INTERACTIONS, response_format: JSON_SCHEMA_FORMAT })

    expect(answer).toMatchObject({
      status: 422,
      error: { param: 'response_format', code: 'unsupported_parameter' },
      calls: 0
    })
  })

  // Catches Google answering JSON as free text: the format must reach it in its own fields (#520).
  test('a JSON format on Google goes as responseMimeType and responseJsonSchema', async () => {
    await chat({ model: GOOGLE, response_format: JSON_SCHEMA_FORMAT })

    expect(lastUpstreamBody()['generationConfig']).toMatchObject({
      responseMimeType: 'application/json',
      responseJsonSchema: SCORE_SCHEMA
    })
  })

  // Catches client tools combined with the forced call, which Anthropic would answer with the tool.
  test('client tools with a JSON format on Anthropic are refused under tools', async () => {
    const answer = await refused({
      model: PLAIN,
      response_format: JSON_SCHEMA_FORMAT,
      tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }]
    })

    expect(answer).toMatchObject({ status: 422, error: { param: 'tools' }, calls: 0 })
  })

  // Catches thinking left on for a forced call, which Anthropic refuses: the 422 names the effort,
  // and the default counts, so a request that sends no effort is refused too.
  test('thinking on with a JSON format is refused under reasoning_effort', async () => {
    const explicit = await refused({
      model: REASONING,
      reasoning_effort: 'medium',
      response_format: JSON_SCHEMA_FORMAT
    })
    const byDefault = await refused({ model: REASONING, response_format: JSON_SCHEMA_FORMAT })

    expect(explicit).toMatchObject({ status: 422, error: { param: 'reasoning_effort' }, calls: 0 })
    expect(byDefault).toMatchObject({
      status: 422,
      error: { param: 'reasoning_effort' },
      calls: 0
    })
  })

  // Catches reasoning turned off being refused too: `none` is the way a judge runs this request.
  test('with reasoning_effort none the request goes through', async () => {
    const response = await chat({
      model: REASONING,
      reasoning_effort: 'none',
      response_format: JSON_SCHEMA_FORMAT
    })

    expect(response.status).toBe(200)
    expect(lastUpstreamBody()['thinking']).toEqual({ type: 'disabled' })
  })

  // Catches a model that thinks whatever the effort being told to send reasoning_effort none,
  // which pi can't honour on it: the 422 names response_format, and none doesn't let it through.
  test('a model that cannot turn thinking off is refused under response_format', async () => {
    const answer = await refused({
      model: 'anthropic/claude-always-thinks',
      reasoning_effort: 'none',
      response_format: JSON_SCHEMA_FORMAT
    })

    expect(answer).toMatchObject({ status: 422, error: { param: 'response_format' }, calls: 0 })
  })

  // Catches a chain refused for a first model that can never answer JSON when a later one can: it
  // is passed over, as a text-only model is for an image (#520).
  test("a chain passes over a first model whose API can't be asked for JSON", async () => {
    const response = await chat({
      model: 'interactions-then-plain',
      response_format: JSON_SCHEMA_FORMAT
    })
    const body: unknown = await response.json()

    expect(response.status).toBe(200)
    expect(isRecord(body) ? body['model'] : undefined).toBe(PLAIN)
  })

  // Catches thinking left on being routed around to a model the request didn't name first: the
  // client gets the 422 that says to send reasoning_effort none.
  test('a chain whose first model needs thinking off is refused under reasoning_effort', async () => {
    const answer = await refused({
      model: 'reasoning-then-plain',
      reasoning_effort: 'medium',
      response_format: JSON_SCHEMA_FORMAT
    })

    expect(answer).toMatchObject({ status: 422, error: { param: 'reasoning_effort' }, calls: 0 })
  })

  // Catches a fallback ending in a 422 for a later model that can't answer JSON: the client would
  // read a request to fix where the model it asked for was rate limited.
  test("a fallback keeps its failure when the next model can't answer JSON", async () => {
    try {
      const answer = await refused({
        model: 'limited-then-interactions',
        response_format: JSON_SCHEMA_FORMAT
      })

      expect(answer).toMatchObject({ status: 429, calls: 1 })
    } finally {
      // The 429 cooled the anthropic login every other case calls.
      clearAllCooldowns()
    }
  })
})
