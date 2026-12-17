/**
 * The answer read back from Anthropic's forced JSON tool call (`src/pi/structured-output.ts`): the
 * call's input becomes the answer's text, and a reply without the call is an error, never text.
 */

import type {
  AssistantMessage,
  AssistantMessageEvent,
  JsonObject,
  ToolCall
} from '@earendil-works/pi-ai'
import { structuredEvents, structuredMessage } from '@proxy/pi/structured-output'
import { describe, expect, test } from 'vite-plus/test'

/** The forced tool's name in these tests. */
const TOOL = 'judgement'

/**
 * Builds an Anthropic-style assistant message with the given content and stop reason.
 *
 * @param content - the message's content blocks
 * @param stopReason - pi's stop reason
 * @returns the message
 */
function message(
  content: AssistantMessage['content'],
  stopReason: AssistantMessage['stopReason'] = 'toolUse'
): AssistantMessage {
  return {
    role: 'assistant',
    content,
    api: 'anthropic-messages',
    provider: 'anthropic',
    model: 'claude-haiku-4-5',
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
    },
    stopReason,
    timestamp: 0
  }
}

/**
 * The forced tool call, with the given input.
 *
 * @param input - the call's arguments
 * @returns the tool call block
 */
function call(input: JsonObject): ToolCall {
  return { type: 'toolCall', id: 'toolu_1', name: TOOL, arguments: input }
}

describe('structuredMessage', () => {
  // Catches the answer left as the tool call: the client would get a tool_calls answer, not JSON.
  test('the forced call becomes the text answer, as its JSON, with stop', () => {
    const shaped = structuredMessage(message([call({ score: 0.75, reasoning: 'ok' })]), TOOL)

    expect(shaped.content).toEqual([{ type: 'text', text: '{"score":0.75,"reasoning":"ok"}' }])
    expect(shaped.stopReason).toBe('stop')
  })

  // Catches a preamble kept beside the answer, which would reach the client ahead of the JSON.
  test('text before the call is dropped', () => {
    const shaped = structuredMessage(
      message([{ type: 'text', text: 'Sure:' }, call({ ok: true })]),
      TOOL
    )

    expect(shaped.content).toEqual([{ type: 'text', text: '{"ok":true}' }])
  })

  // Catches a reply that answered in text, which would reach the client as a 200 with free text
  // (the bug #519 reports): it is an error instead.
  test('a reply without the forced call is an error, never free text', () => {
    const shaped = structuredMessage(
      message([{ type: 'text', text: '```json\n{}\n```' }], 'stop'),
      TOOL
    )

    expect(shaped.stopReason).toBe('error')
    expect(shaped.errorMessage).toMatch(/forced JSON tool call/u)
  })

  // Catches a call whose arguments were not valid JSON being answered as `{}`.
  test('a call whose arguments did not parse is an error', () => {
    const broken: ToolCall = { ...call({}), argumentsError: 'unterminated string' }
    expect(structuredMessage(message([broken]), TOOL).stopReason).toBe('error')
  })

  // Catches an error or an abort replaced by a fake answer.
  test.each(['error', 'aborted'] as const)('a %s message passes through unchanged', (stop) => {
    const failed = message([], stop)
    expect(structuredMessage(failed, TOOL)).toBe(failed)
  })
})

/**
 * Collects what the stream of events turns into.
 *
 * @param events - pi's events, as the stream gives them
 * @returns the events the JSON answer's stream yields, in order
 */
async function collect(events: AssistantMessageEvent[]): Promise<AssistantMessageEvent[]> {
  const received: AssistantMessageEvent[] = []
  /**
   * Yields the given events, as pi's stream does.
   *
   * @returns the events, in order
   */
  async function* source(): AsyncGenerator<AssistantMessageEvent> {
    for (const event of events) yield event
  }
  for await (const event of structuredEvents(source(), TOOL)) received.push(event)
  return received
}

describe('structuredEvents', () => {
  // Catches the forced call's argument deltas left as tool deltas, which the chat stream would send
  // as tool_calls: they become text deltas, and the end carries the whole JSON.
  test('the forced call streams as text deltas, ending in a stop', async () => {
    const final = message([call({ city: 'Oslo' })])
    const received = await collect([
      { type: 'start', partial: message([]) },
      { type: 'toolcall_start', contentIndex: 0, partial: message([]) },
      { type: 'toolcall_delta', contentIndex: 0, delta: '{"city"', partial: message([]) },
      { type: 'toolcall_delta', contentIndex: 0, delta: ':"Oslo"}', partial: message([]) },
      { type: 'toolcall_end', contentIndex: 0, toolCall: call({ city: 'Oslo' }), partial: final },
      { type: 'done', reason: 'toolUse', message: final }
    ])

    expect(received.map((event) => event.type)).toEqual([
      'start',
      'text_start',
      'text_delta',
      'text_delta',
      'text_end',
      'done'
    ])
    expect(received[2]).toMatchObject({ type: 'text_delta', delta: '{"city"' })
    expect(received[4]).toMatchObject({ type: 'text_end', content: '{"city":"Oslo"}' })
    expect(received[5]).toMatchObject({ type: 'done', reason: 'stop' })
  })

  // Catches a text block of the model's (a preamble) streamed to the client beside the answer.
  test('events of other blocks are dropped', async () => {
    const received = await collect([
      { type: 'start', partial: message([]) },
      { type: 'text_start', contentIndex: 0, partial: message([]) },
      { type: 'text_delta', contentIndex: 0, delta: 'Sure', partial: message([]) },
      { type: 'text_end', contentIndex: 0, content: 'Sure', partial: message([]) },
      { type: 'done', reason: 'stop', message: message([{ type: 'text', text: 'Sure' }], 'stop') }
    ])

    expect(received.map((event) => event.type)).toEqual(['start', 'error'])
  })

  // Catches a stream that ends without the forced call ending as a 200 `stop`.
  test('a stream that ends without the call ends as an error event', async () => {
    const received = await collect([
      { type: 'start', partial: message([]) },
      { type: 'done', reason: 'stop', message: message([], 'stop') }
    ])

    expect(received.at(-1)).toMatchObject({ type: 'error', reason: 'error' })
  })
})
