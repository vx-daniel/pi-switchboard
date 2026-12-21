/**
 * One retry without strict tools when Claude's output fails a strict schema.
 *
 * @remarks
 * Claude 5.6 and later end a reply whose output cannot match a strict tool schema with the stop
 * reason `schema_enforcement_failed`. pi (1.11.0) reports it as a failed call ("Claude's output
 * did not match a strict schema (schema_enforcement_failed); the request can be sent again") and
 * sends the session's strict tools non-strict from then on, but only for a request with a
 * session (its `prompt_cache_key`). The reply holds at most thinking and text before the failure,
 * and Anthropic advises discarding it and sending the request again. The proxy sends it once
 * more, with every tool non-strict, so the client gets an answer instead of a 502.
 *
 * A stream is retried only while the client has seen nothing of the failed reply but its start:
 * thinking events are held back until the reply's first other event, and dropped with the reply
 * if it fails this way. Once text or a tool call has gone out, the failure goes out as it is.
 *
 * @packageDocumentation
 */

import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Context,
  Model,
  Tool
} from '@earendil-works/pi-ai'
import { firstTimeInfoLog, proxyLogger } from '@proxy/logging'

/** Logs each retry: at info the first time per model, then at debug. */
const logRetry = firstTimeInfoLog(proxyLogger('pi', 'complete'))

/** The stop reason Claude ends a reply with when its output cannot match a strict schema. */
const SCHEMA_ENFORCEMENT_FAILED = 'schema_enforcement_failed'

/** A streaming call with its first event read, as `piStream` returns it. */
export interface StrictRetryStream {
  /** The call's first event, or the end of a stream that had none. */
  readonly first: IteratorResult<AssistantMessageEvent>
  /** The rest of the call's events. */
  readonly events: AsyncIterator<AssistantMessageEvent>
}

/**
 * Says whether a context sends any tool strict.
 *
 * @param context - pi's context
 * @returns whether a tool has constrained sampling
 */
export function hasStrictTools(context: Context): boolean {
  return (
    context.tools?.some(
      (tool) => tool.constrainedSampling !== undefined && tool.constrainedSampling !== false
    ) === true
  )
}

/**
 * Turns constrained sampling off for a tool.
 *
 * @param tool - the tool
 * @returns the tool with `constrainedSampling: false`
 */
function nonStrict(tool: Tool): Tool {
  return { ...tool, constrainedSampling: false }
}

/**
 * Copies a context with every tool non-strict.
 *
 * @param context - pi's context
 * @returns the context, its tools without constrained sampling
 */
export function withoutStrictTools(context: Context): Context {
  return context.tools === undefined ? context : { ...context, tools: context.tools.map(nonStrict) }
}

/**
 * Decides whether a failed call is Claude's output failing a strict schema, for a request that
 * sent a strict tool, and if so logs the retry.
 *
 * @param model - the pi model
 * @param context - the context the call was sent with
 * @param failed - the call's final message
 * @returns whether to send the request once more without strict tools
 */
export function retriesNonStrict(
  model: Model<Api>,
  context: Context,
  failed: AssistantMessage
): boolean {
  if (failed.stopReason !== 'error') return false
  if (failed.errorMessage?.includes(SCHEMA_ENFORCEMENT_FAILED) !== true) return false
  if (!hasStrictTools(context)) return false
  logRetry(
    `${model.provider}/${model.id}`,
    "{modelId}'s output did not match a strict tool schema: sending the request once more with its tools non-strict",
    { provider: model.provider, modelId: model.id, api: model.api }
  )
  return true
}

/**
 * Says whether an event is part of the reply's thinking.
 *
 * @param event - the pi event
 * @returns whether it is a thinking event
 */
function isThinking(event: AssistantMessageEvent): boolean {
  return (
    event.type === 'thinking_start' ||
    event.type === 'thinking_delta' ||
    event.type === 'thinking_end'
  )
}

/**
 * Yields a retried stream's events after its `start`, which the client has already had from the
 * failed call.
 *
 * @param retry - the retried call, its first event read
 * @returns a generator of its events, `start` left out
 */
async function* afterStart(retry: StrictRetryStream): AsyncGenerator<AssistantMessageEvent> {
  try {
    if (retry.first.done === true) return
    if (retry.first.value.type !== 'start') yield retry.first.value
    for (
      let next = await retry.events.next();
      next.done !== true;
      next = await retry.events.next()
    ) {
      yield next.value
    }
  } finally {
    await retry.events.return?.()
  }
}

/** What {@link retryingNonStrict} needs besides the events. */
export interface StrictRetryInput {
  /** The pi model. */
  readonly model: Model<Api>
  /** The context the call was sent with. */
  readonly context: Context
  /** Opens the call again with every tool non-strict. */
  readonly reopen: () => Promise<StrictRetryStream>
  /** The client's disconnect: a client that left gets no retry. */
  readonly signal?: AbortSignal | undefined
}

/**
 * Relays a stream's events after its first, retrying it once without strict tools when it fails
 * a strict schema before the client has seen any of its text or tool calls.
 *
 * @param events - the events after the stream's first
 * @param input - the model, context, reopening and the client's signal
 * @returns a generator of the events the client gets
 */
export async function* retryingNonStrict(
  events: AsyncIterator<AssistantMessageEvent>,
  input: StrictRetryInput
): AsyncGenerator<AssistantMessageEvent> {
  const held: AssistantMessageEvent[] = []
  let shown = false
  try {
    for (let next = await events.next(); next.done !== true; next = await events.next()) {
      const event = next.value
      if (!shown && isThinking(event)) {
        held.push(event)
        continue
      }
      if (
        !shown &&
        event.type === 'error' &&
        input.signal?.aborted !== true &&
        retriesNonStrict(input.model, input.context, event.error)
      ) {
        // The failed reply is finished: pi ends it with this event, so nothing is left to drain.
        yield* afterStart(await input.reopen())
        return
      }
      shown = true
      yield* held.splice(0)
      yield event
    }
    yield* held
  } finally {
    await events.return?.()
  }
}
