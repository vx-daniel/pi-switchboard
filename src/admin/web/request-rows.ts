/**
 * The Requests page's rows (#367): the HTTP requests, each with the chat behind it, for the
 * requests panel, and the proxy's lifecycle events for the proxy log panel; each list newest first.
 *
 * @remarks
 * A chat is matched to its HTTP request by request ID: the one in flight when there is one,
 * otherwise the newest that finished.
 *
 * @packageDocumentation
 */

import type { Chat, HttpRequest, ProxyEvent, Requests } from '@proxy/admin/web/api'

/** One HTTP request's row. */
export interface RequestRow {
  readonly kind: 'request'
  readonly key: string
  readonly at: number
  readonly request: HttpRequest
  /** The chat behind it; `undefined` for a request that was not a chat. */
  readonly chat: Chat | undefined
  /** How long it took, or has taken so far. */
  readonly elapsedMs: number
}

/** One lifecycle event's row. */
export interface EventRow {
  readonly kind: 'event'
  readonly key: string
  readonly at: number
  readonly event: ProxyEvent
}

/** One row of the Requests page: a request, or a line of the proxy log. */
export type Row = RequestRow | EventRow

/**
 * Indexes the chats by request ID: the ones in flight first, then the newest that finished.
 *
 * @param requests - the snapshot
 * @returns request ID -> its chat
 */
function chatsById(requests: Requests): ReadonlyMap<string, Chat> {
  const byId = new Map<string, Chat>()
  for (const chat of [...requests.active, ...requests.finished]) {
    if (!byId.has(chat.requestId)) byId.set(chat.requestId, chat)
  }
  return byId
}

/**
 * Builds the requests panel's rows from a snapshot.
 *
 * @param requests - the snapshot
 * @param now - the time now, for requests still in flight
 * @returns the HTTP requests, newest first
 */
export function requestRows(requests: Requests, now: number): RequestRow[] {
  const chats = chatsById(requests)
  return requests.requests
    .toSorted((left, right) => right.sequence - left.sequence)
    .map((request) => ({
      kind: 'request',
      key: `request-${String(request.sequence)}`,
      at: request.startedAt,
      request,
      chat: chats.get(request.requestId),
      elapsedMs: (request.endedAt ?? now) - request.startedAt
    }))
}

/**
 * Builds the proxy log panel's rows from a snapshot.
 *
 * @param requests - the snapshot
 * @returns the lifecycle events, newest first
 */
export function logRows(requests: Requests): EventRow[] {
  return requests.events
    .toSorted((left, right) => right.sequence - left.sequence)
    .map((event) => ({
      kind: 'event',
      key: `event-${String(event.sequence)}`,
      at: event.at,
      event
    }))
}
