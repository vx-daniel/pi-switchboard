/**
 * The answer to a JSON `response_format` on Anthropic (#519): the forced tool call's input, read
 * back as the answer's text, so the client gets bare JSON rather than a tool call.
 *
 * @remarks
 * `src/pi/payload-fields.ts` asks Anthropic for the JSON as one forced tool call. Here that call
 * becomes the answer: its input, serialised, as the message's only text, with `stop` as the stop
 * reason. A reply that did not call the tool is an error, never free text, so it cannot reach the
 * client as a 200 (constitution principle I). Errors and aborts pass through unchanged.
 *
 * @packageDocumentation
 */

import type { AssistantMessage, AssistantMessageEvent, ToolCall } from '@earendil-works/pi-ai'

/** The error an answer gets when the model did not answer through the forced tool. */
const NO_TOOL_ANSWER = 'the model did not answer through the forced JSON tool call'

/**
 * Turns a complete message that called the forced tool into the JSON answer.
 *
 * @remarks
 * The text before the call, if any, is dropped: the answer is the call's input alone. A call whose
 * arguments were not a JSON object (`argumentsError`) is an error, as is a message with no such
 * call. A `toolUse` stop reason becomes `stop`; `length` and the rest stay.
 *
 * @param message - pi's final message for the call
 * @param toolName - the forced tool's name
 * @returns the message with the JSON as its text; an error message when there is no answer
 */
export function structuredMessage(message: AssistantMessage, toolName: string): AssistantMessage {
  if (message.stopReason === 'error' || message.stopReason === 'aborted') return message
  const call = message.content.find(
    (part): part is ToolCall => part.type === 'toolCall' && part.name === toolName
  )
  if (call === undefined || call.argumentsError !== undefined) {
    return { ...message, content: [], stopReason: 'error', errorMessage: NO_TOOL_ANSWER }
  }
  return {
    ...message,
    content: [{ type: 'text', text: JSON.stringify(call.arguments) }],
    stopReason: message.stopReason === 'toolUse' ? 'stop' : message.stopReason
  }
}

/**
 * The partial message an answer's text event carries: one text block, as the answer has.
 *
 * @param partial - pi's message so far
 * @returns the message with a single text block
 */
function textPartial(partial: AssistantMessage): AssistantMessage {
  return { ...partial, content: [{ type: 'text', text: '' }] }
}

/**
 * The event that ends a JSON answer's stream: `done` with the answer, or an `error` when the reply
 * did not call the forced tool.
 *
 * @param event - pi's `done` event
 * @param toolName - the forced tool's name
 * @returns the event the client's stream gets
 */
function doneEvent(
  event: Extract<AssistantMessageEvent, { type: 'done' }>,
  toolName: string
): AssistantMessageEvent {
  const message = structuredMessage(event.message, toolName)
  if (message.stopReason === 'error') return { type: 'error', reason: 'error', error: message }
  return { type: 'done', reason: event.reason === 'toolUse' ? 'stop' : event.reason, message }
}

/**
 * Turns one of a stream's events into the event of a text answer, or nothing for an event of
 * another block.
 *
 * @param event - pi's event
 * @param toolName - the forced tool's name
 * @returns the event to yield, or `undefined` to drop it
 */
function answerEvent(
  event: AssistantMessageEvent,
  toolName: string
): AssistantMessageEvent | undefined {
  switch (event.type) {
    case 'start':
    case 'error':
      return event
    case 'toolcall_start':
      return { type: 'text_start', contentIndex: 0, partial: textPartial(event.partial) }
    case 'toolcall_delta':
      return {
        type: 'text_delta',
        contentIndex: 0,
        delta: event.delta,
        partial: textPartial(event.partial)
      }
    case 'toolcall_end':
      return {
        type: 'text_end',
        contentIndex: 0,
        content: JSON.stringify(event.toolCall.arguments),
        partial: textPartial(event.partial)
      }
    case 'done':
      return doneEvent(event, toolName)
    // Text and thinking blocks: none is the forced call's, so none reaches the client.
    case 'text_start':
    case 'text_delta':
    case 'text_end':
    case 'thinking_start':
    case 'thinking_delta':
    case 'thinking_end':
    default:
      return undefined
  }
}

/**
 * Turns a stream's events for the forced tool into the events of a text answer.
 *
 * @remarks
 * The forced call's start, argument deltas and end become a text block's (its partial JSON is the
 * answer's text, as the model wrote it). Events for any other block are dropped, so a preamble
 * before the call never reaches the client. The `done` event carries {@link structuredMessage}'s
 * message; one with no answer ends as an `error` event. Errors and the start pass through.
 *
 * @param events - pi's events, from the first
 * @param toolName - the forced tool's name
 * @returns the events of the JSON answer, in order
 */
export async function* structuredEvents(
  events: AsyncIterable<AssistantMessageEvent>,
  toolName: string
): AsyncGenerator<AssistantMessageEvent> {
  for await (const event of events) {
    const answer = answerEvent(event, toolName)
    if (answer !== undefined) yield answer
  }
}
