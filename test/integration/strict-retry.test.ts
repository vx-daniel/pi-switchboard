/**
 * A reply that fails a strict tool schema (Claude 5.6's `schema_enforcement_failed`) is sent once
 * more with its tools non-strict, streamed or not, while the client has seen none of it.
 */

import { isRecord } from '@proxy/utils/guards'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vite-plus/test'

import { type FixtureAgentDir, loadFixtureAgentDir } from '../fixtures/agent-dir'
import { type MockProvider, type MockReply, startMockProvider } from '../fixtures/mock-provider'
import { testApp } from '../helpers'

const MOCK_KEY = 'notarealsecret-mock-provider-key'

/** HTTP 200, for a streamed answer. */
const HTTP_OK = 200

/**
 * Writes an Anthropic Messages stream: named SSE events, as Anthropic's SDK reads them.
 *
 * @param events - each event's body; its `type` is the event's name
 * @returns the reply
 */
function anthropicStream(events: readonly Record<string, unknown>[]): MockReply {
  return (response) => {
    response.writeHead(HTTP_OK, { 'content-type': 'text/event-stream' })
    for (const event of events) {
      response.write(`event: ${String(event['type'])}\ndata: ${JSON.stringify(event)}\n\n`)
    }
    response.end()
  }
}

/** The opening event of a reply. */
const MESSAGE_START = {
  type: 'message_start',
  message: {
    id: 'msg_mock',
    type: 'message',
    role: 'assistant',
    model: 'claude-strict',
    content: [],
    stop_reason: null,
    usage: { input_tokens: 5, output_tokens: 0 }
  }
}

/**
 * Builds a content block's events.
 *
 * @param index - the block's index
 * @param opening - the block as `content_block_start` opens it
 * @param delta - its one delta
 * @returns the start, delta and stop events
 */
function contentBlock(
  index: number,
  opening: Record<string, unknown>,
  delta: Record<string, unknown>
): Record<string, unknown>[] {
  return [
    { type: 'content_block_start', index, content_block: opening },
    { type: 'content_block_delta', index, delta },
    { type: 'content_block_stop', index }
  ]
}

/**
 * Builds a reply's closing events.
 *
 * @param stopReason - the reply's stop reason
 * @returns the message delta and the stop
 */
function end(stopReason: string): Record<string, unknown>[] {
  return [
    { type: 'message_delta', delta: { stop_reason: stopReason }, usage: { output_tokens: 3 } },
    { type: 'message_stop' }
  ]
}

/** Thinking, then the reply fails its strict schema. */
const THOUGHT_THEN_FAILED = anthropicStream([
  MESSAGE_START,
  ...contentBlock(
    0,
    { type: 'thinking', thinking: '' },
    { type: 'thinking_delta', thinking: 'planning the call' }
  ),
  ...end('schema_enforcement_failed')
])

/** Text, then the reply fails its strict schema. */
const TEXT_THEN_FAILED = anthropicStream([
  MESSAGE_START,
  ...contentBlock(0, { type: 'text', text: '' }, { type: 'text_delta', text: 'Let me check' }),
  ...end('schema_enforcement_failed')
])

/** A plain answer. */
const ANSWERED = anthropicStream([
  MESSAGE_START,
  ...contentBlock(0, { type: 'text', text: '' }, { type: 'text_delta', text: 'ok' }),
  ...end('end_turn')
])

/**
 * Answers a model's requests in turn, the last reply for every request after.
 *
 * @param replies - the replies, in order
 * @returns the reply
 */
function inTurn(...replies: MockReply[]): MockReply {
  let count = 0
  return (response, request) => {
    const reply = replies[Math.min(count, replies.length - 1)]
    count += 1
    return reply?.(response, request)
  }
}

let mock: MockProvider
let agentDir: FixtureAgentDir

beforeAll(async () => {
  mock = await startMockProvider({
    'claude-retried': inTurn(THOUGHT_THEN_FAILED, ANSWERED),
    'claude-retried-stream': inTurn(THOUGHT_THEN_FAILED, ANSWERED),
    'claude-shown': inTurn(TEXT_THEN_FAILED, ANSWERED),
    'claude-plain': inTurn(THOUGHT_THEN_FAILED, ANSWERED),
    'claude-twice': THOUGHT_THEN_FAILED
  })
  const strict = { compat: { supportsStrictTools: true } }
  agentDir = await loadFixtureAgentDir({
    modelsJson: {
      providers: {
        anthropic: {
          baseUrl: mock.origin,
          api: 'anthropic-messages',
          apiKey: MOCK_KEY,
          models: [
            { id: 'claude-retried', ...strict },
            { id: 'claude-retried-stream', ...strict },
            { id: 'claude-shown', ...strict },
            { id: 'claude-plain', ...strict },
            { id: 'claude-twice', ...strict }
          ]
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
 * Asks a model with one tool, strict or not.
 *
 * @param model - the model's ID under `anthropic/`
 * @param options - whether to stream, and the tool's `strict`
 * @returns the status, the body text, and the `strict` of each upstream request's tool
 */
async function ask(
  model: string,
  options: { readonly stream: boolean; readonly strict: boolean }
): Promise<{ status: number; text: string; upstreamStrict: unknown[] }> {
  const before = mock.requests.length
  const response = await testApp().request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: `anthropic/${model}`,
      stream: options.stream,
      reasoning_effort: 'low',
      messages: [{ role: 'user', content: 'Weather in Oslo?' }],
      tools: [
        {
          type: 'function',
          function: {
            name: 'get_weather',
            description: 'Weather',
            parameters: {
              type: 'object',
              properties: { city: { type: 'string' } },
              required: ['city']
            },
            strict: options.strict
          }
        }
      ]
    })
  })
  // A stream's retry is sent while the body is read, so the requests are counted after it.
  const text = await response.text()
  const upstreamStrict = mock.requests.slice(before).map((request) => {
    const tools = isRecord(request.body) ? request.body['tools'] : undefined
    const [tool] = Array.isArray(tools) ? tools : []
    return isRecord(tool) ? tool['strict'] : 'no tool'
  })
  return { status: response.status, text, upstreamStrict }
}

describe('a reply that fails a strict tool schema', () => {
  // Catches the failure answered as a 502 when the request could simply be sent again, or the
  // retry sent strict again, which can fail the same way.
  test('is sent once more non-strict, and the client gets the answer', async () => {
    const answer = await ask('claude-retried', { stream: false, strict: true })

    expect(answer.status).toBe(200)
    expect(JSON.parse(answer.text)).toMatchObject({
      choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }]
    })
    expect(answer.upstreamStrict).toEqual([true, undefined])
  })

  // Catches thinking counted as text the client has seen (Claude 5.6 always thinks first, so the
  // stream would never be retried), or a second role chunk from the retry's start.
  test('streamed, is sent once more when only thinking came before it', async () => {
    const answer = await ask('claude-retried-stream', { stream: true, strict: true })

    expect(answer.status).toBe(200)
    expect(answer.text).toContain('"content":"ok"')
    expect(answer.text).not.toContain('upstream_error')
    expect(answer.text.match(/"role":"assistant"/gu)).toHaveLength(1)
    expect(answer.upstreamStrict).toEqual([true, undefined])
  })

  // Catches a retry after the client has seen text of the failed reply: two replies would run
  // together in one answer.
  test('streamed, is not retried once its text has gone out', async () => {
    const answer = await ask('claude-shown', { stream: true, strict: true })

    expect(answer.text).toContain('Let me check')
    expect(answer.text).toContain('upstream_error')
    expect(answer.upstreamStrict).toEqual([true])
  })

  // Catches a retry for a request that sent no strict tool: non-strict is what it already was.
  test('is not retried without a strict tool', async () => {
    const answer = await ask('claude-plain', { stream: false, strict: false })

    expect(answer.status).toBe(502)
    expect(answer.upstreamStrict).toEqual([undefined])
  })

  // Catches a retry loop: the request is sent once more, never twice.
  test('is retried only once', async () => {
    const answer = await ask('claude-twice', { stream: false, strict: true })

    expect(answer.status).toBe(502)
    expect(answer.upstreamStrict).toEqual([true, undefined])
  })
})
