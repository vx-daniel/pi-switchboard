/**
 * When a rate-limited or overloaded provider says it will take requests again (#68), read from the
 * failed response itself.
 *
 * @remarks
 * pi calls its `onResponse` hook only for a successful response on most APIs, so the proxy passes
 * pi a `fetch` ({@link capturingFetch}) that keeps a copy of every 429, 503 and 529: status, headers
 * and body. pi's Bedrock adapter takes no `fetch` but calls the hook for failures too, so there the
 * hook keeps the copy ({@link capturingResponseHook}), without the body. {@link resetAfterMs} reads
 * a wait from it, first source found:
 * 1. `retry-after-ms`, then `retry-after` (seconds or an HTTP date);
 * 2. the body's `resets_in_seconds`, `retry_after` or `resets_at` (Codex's usage limit sends these),
 *    then Google's `google.rpc.RetryInfo` `retryDelay` among `error.details` (`"30s"`);
 * 3. the providers' reset headers, the latest of them: OpenAI's `x-ratelimit-reset-*` (durations
 *    such as `6m0s`) and Anthropic's `anthropic-ratelimit-*-reset` (timestamps);
 * 4. the message's own words: "try again in 1h2m", "retry after 30 seconds", "resets in 3 days",
 *    "reset after 49m30s".
 *
 * None found is `undefined`: the cooldown then uses its growing default (`src/pi/cooldowns.ts`).
 *
 * @packageDocumentation
 */

import type { ProviderResponse } from '@earendil-works/pi-ai'
import {
  HTTP_OVERLOADED,
  HTTP_SERVICE_UNAVAILABLE,
  HTTP_TOO_MANY_REQUESTS
} from '@proxy/server/http-status'
import { parseJsonOrUndefined } from '@proxy/utils/guards'
import { parsePlainNumber } from '@proxy/utils/numbers'
import { MS_PER_DAY, MS_PER_HOUR, MS_PER_MINUTE, MS_PER_SECOND } from '@proxy/utils/time'
import * as z from 'zod'

/** A failed upstream response, as {@link capturingFetch} or {@link capturingResponseHook} kept it. */
export interface FailedResponse {
  readonly status: number
  readonly headers: Headers
  /** The body's first {@link BODY_LIMIT} characters. */
  readonly body: string
}

/** The statuses whose response is kept: those that start a cooldown. */
const CAPTURED_STATUSES: ReadonlySet<number> = new Set([
  HTTP_TOO_MANY_REQUESTS,
  HTTP_SERVICE_UNAVAILABLE,
  HTTP_OVERLOADED
])

/** How much of an error body is kept: enough for any provider's error JSON. */
const BODY_LIMIT = 16_384

/** How long the clone's body may take to arrive before the proxy stops reading it. */
const BODY_READ_MS = 2000

/**
 * The latest time a `Date` can hold (ECMAScript's limit, the year 275760). A cooldown ending later
 * could not be shown: `toISOString()` throws on it.
 */
export const LATEST_DATE_MS = 8_640_000_000_000_000

/** Milliseconds in each unit a duration can be written in, by the unit's lower-case name. */
const UNIT_MS: ReadonlyMap<string, number> = new Map([
  ...['ms', 'millisecond', 'milliseconds'].map((unit) => [unit, 1] as const),
  ...['s', 'sec', 'secs', 'second', 'seconds'].map((unit) => [unit, MS_PER_SECOND] as const),
  ...['m', 'min', 'mins', 'minute', 'minutes'].map((unit) => [unit, MS_PER_MINUTE] as const),
  ...['h', 'hr', 'hrs', 'hour', 'hours'].map((unit) => [unit, MS_PER_HOUR] as const),
  ...['d', 'day', 'days'].map((unit) => [unit, MS_PER_DAY] as const)
])

/**
 * One `<number><unit>` part of a duration, such as `6m`, `0.5s` or `3 days`. A unit ends at the
 * next non-letter, so `6m0s` reads as 6 minutes and 0 seconds.
 */
const DURATION_PART =
  /(\d+(?:\.\d+)?)\s*(milliseconds?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|hr|h|days?|d)(?![a-z])/gi

/** A run of duration parts, such as `1h2m3.5s` or `3 days 4 hours`. */
const DURATION_RUN = new RegExp(`^\\s*(?:${DURATION_PART.source}[\\s,]*(?:and\\s+)?)+$`, 'i')

/** The phrases a message puts before the wait. */
const WAIT_PHRASE =
  /(?:try again in|retry after|retry in|resets? in|resets? after|available again in|wait)\s+((?:\d+(?:\.\d+)?\s*[a-z]+[\s,]*(?:and\s+)?)+)/i

/** A Unix time in seconds is past this; anything smaller is a number of seconds to wait. */
const EPOCH_SECONDS_FLOOR = 1_000_000_000
/**
 * A Unix time in milliseconds is past this: 1973 in milliseconds, the year 5138 in seconds, so no
 * real time in seconds reaches it.
 */
const EPOCH_MS_FLOOR = 100_000_000_000

/** The date formats a reset time is written in: ISO 8601, and HTTP's IMF-fixdate (RFC 9110). */
const DATE_FORMATS: readonly RegExp[] = [
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/,
  /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/
]

/**
 * Reads a date written as ISO 8601 or an HTTP date. Other text is refused, as `Date.parse` reads
 * odd strings (`"1"` is 2001) as dates.
 *
 * @param text - the date as written
 * @param now - the current time, in milliseconds since the epoch
 * @returns the wait in milliseconds from `now`, or `undefined` when `text` is not such a date
 */
function parseDate(text: string, now: number): number | undefined {
  const trimmed = text.trim()
  if (!DATE_FORMATS.some((format) => format.test(trimmed))) return undefined
  const date = Date.parse(trimmed)
  return Number.isNaN(date) ? undefined : date - now
}

/**
 * Reads a number as a reset value: a Unix time in milliseconds or seconds, or else seconds to wait.
 *
 * @param value - the number
 * @param now - the current time, in milliseconds since the epoch
 * @returns the wait in milliseconds from `now`
 */
function parseResetNumber(value: number, now: number): number {
  if (value > EPOCH_MS_FLOOR) return value - now
  return value > EPOCH_SECONDS_FLOOR ? value * MS_PER_SECOND - now : value * MS_PER_SECOND
}

/**
 * Reads a duration such as `6m0s`, `500ms` or `3 days 4 hours`.
 *
 * @param text - the duration as written
 * @returns the duration in milliseconds, or `undefined` when `text` is not one
 */
function parseDuration(text: string): number | undefined {
  if (!DURATION_RUN.test(text)) return undefined
  let total = 0
  for (const [, amount, unit] of text.matchAll(DURATION_PART)) {
    const factor = unit === undefined ? undefined : UNIT_MS.get(unit.toLowerCase())
    if (amount === undefined || factor === undefined) return undefined
    total += Number.parseFloat(amount) * factor
  }
  return total
}

/**
 * Reads a point in time or a wait, as reset headers and bodies write them: a number of seconds, a
 * Unix time in seconds or milliseconds, a duration, or a date.
 *
 * @param value - the value as written
 * @param now - the current time, in milliseconds since the epoch
 * @returns the wait in milliseconds from `now`, or `undefined` when unreadable
 */
function parseResetValue(value: unknown, now: number): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return parseResetNumber(value, now)
  if (typeof value !== 'string' || value.trim() === '') return undefined
  const trimmed = value.trim()
  const plain = parsePlainNumber(trimmed)
  if (plain !== undefined) return parseResetNumber(plain, now)
  return parseDuration(trimmed) ?? parseDate(trimmed, now)
}

/**
 * Reads the wait from the `retry-after-ms` header (OpenAI's SDKs send and read it).
 *
 * @param headers - the response headers
 * @returns the wait in milliseconds, or `undefined` when the header is absent or not a number
 */
function fromRetryAfterMs(headers: Headers): number | undefined {
  const retryAfterMs = headers.get('retry-after-ms')
  return retryAfterMs === null ? undefined : parsePlainNumber(retryAfterMs)
}

/**
 * Reads the wait from the standard `retry-after` header: seconds, or an HTTP date.
 *
 * @param headers - the response headers
 * @param now - the current time
 * @returns the wait in milliseconds, or `undefined`
 */
function fromRetryAfter(headers: Headers, now: number): number | undefined {
  const retryAfter = headers.get('retry-after')
  if (retryAfter === null) return undefined
  const seconds = parsePlainNumber(retryAfter)
  return seconds === undefined ? parseDate(retryAfter, now) : seconds * MS_PER_SECOND
}

/**
 * The reset fields a failed body may carry (Codex's `resets_in_seconds` and `resets_at`, others'
 * `retry_after`). A field of the wrong type is read as absent, not as a refusal of the body: the
 * other fields may still say when to retry.
 */
const ResetFieldsSchema = z.object({
  resets_in_seconds: z.number().optional().catch(undefined),
  retry_after: z.number().optional().catch(undefined),
  resets_at: z.union([z.number(), z.string().trim()]).optional().catch(undefined)
})

/** A failed body: the reset fields at the top level, and again under `error`, where most put them. */
const ResetBodySchema = ResetFieldsSchema.extend({
  error: ResetFieldsSchema.optional().catch(undefined)
})

/**
 * Reads the wait from a JSON error body's own fields, at the top level or under `error`.
 *
 * @param body - the parsed body
 * @param now - the current time
 * @returns the wait in milliseconds, or `undefined`
 */
function fromBodyFields(body: unknown, now: number): number | undefined {
  const parsed = ResetBodySchema.safeParse(body)
  if (!parsed.success) return undefined
  const scopes = [parsed.data, parsed.data.error].filter((scope) => scope !== undefined)
  for (const scope of scopes) {
    if (scope.resets_in_seconds !== undefined) return scope.resets_in_seconds * MS_PER_SECOND
    if (scope.retry_after !== undefined) return scope.retry_after * MS_PER_SECOND
    const resetsAt = parseResetValue(scope.resets_at, now)
    if (resetsAt !== undefined) return resetsAt
  }
  return undefined
}

/** Google's error detail that says when to retry: `google.rpc.RetryInfo`. */
const GOOGLE_RETRY_INFO = 'type.googleapis.com/google.rpc.RetryInfo'

/**
 * Google's error body, as far as its retry delay goes: `error.details`, each detail typed by its
 * `@type`, and RetryInfo's `retryDelay` a protobuf Duration in JSON (`"30s"`, `"2970.938s"`).
 * Anything else in it is read as absent.
 */
const GoogleErrorDetailsSchema = z.object({
  error: z.object({
    details: z.array(
      z
        .object({
          '@type': z.string().trim().optional(),
          'retryDelay': z.string().trim().optional()
        })
        .catch({})
    )
  })
})

/**
 * Reads the wait from Google's `RetryInfo` detail, which its 429 `RESOURCE_EXHAUSTED` carries.
 *
 * @param body - the parsed body
 * @returns the wait in milliseconds, or `undefined`
 */
function fromGoogleRetryInfo(body: unknown): number | undefined {
  const parsed = GoogleErrorDetailsSchema.safeParse(body)
  if (!parsed.success) return undefined
  const delay = parsed.data.error.details.find(
    (detail) => detail['@type'] === GOOGLE_RETRY_INFO
  )?.retryDelay
  return delay === undefined ? undefined : parseDuration(delay)
}

/**
 * Says whether a reset header's bucket still has room, by its `*-remaining` twin
 * (`x-ratelimit-reset-tokens` → `x-ratelimit-remaining-tokens`).
 *
 * @param headers - the response headers
 * @param resetHeader - the reset header's name
 * @returns whether the twin is present and above 0; a bucket with no twin may be the full one
 */
function bucketHasRoom(headers: Headers, resetHeader: string): boolean {
  const remaining = headers.get(resetHeader.replace(/reset/i, 'remaining'))
  const left = remaining === null ? undefined : parsePlainNumber(remaining)
  return left !== undefined && left > 0
}

/**
 * Reads the latest of the providers' reset headers, for the buckets that may be full.
 *
 * @remarks
 * OpenAI and Anthropic send a reset time for every bucket (requests, tokens, …), full or not, so
 * a bucket whose `*-remaining` header is above 0 is passed over: its reset is not what the 429 is
 * waiting on.
 *
 * @param headers - the response headers
 * @param now - the current time
 * @returns the longest wait those give, or `undefined` when there is none
 */
function fromResetHeaders(headers: Headers, now: number): number | undefined {
  let latest: number | undefined
  for (const [headerName, headerValue] of headers) {
    if (!/ratelimit.*reset/i.test(headerName) || bucketHasRoom(headers, headerName)) continue
    const wait = parseResetValue(headerValue, now)
    if (wait !== undefined && (latest === undefined || wait > latest)) latest = wait
  }
  return latest
}

/**
 * Reads the wait a message states in words: "try again in 20s".
 *
 * @param body - the body text, JSON or not
 * @returns the wait in milliseconds, or `undefined`
 */
function fromMessage(body: string): number | undefined {
  const phrase = WAIT_PHRASE.exec(body)?.[1]?.replace(/[\s,]+$/, '')
  return phrase === undefined ? undefined : parseDuration(phrase)
}

/**
 * Reads how long a failed response says to wait before trying the provider again.
 *
 * @remarks
 * The sources are tried in order, and the first that gives a usable wait counts. A
 * `retry-after: 0` or a time already past falls through to the body and the reset headers, and
 * so does a wait ending after {@link LATEST_DATE_MS}: that is no real reset time (#181 review).
 *
 * @param response - the failed response
 * @param now - the current time, in milliseconds since the epoch; `Date.now()` by default
 * @returns the wait in milliseconds, at least 1, or `undefined` when the response gives none
 */
export function resetAfterMs(
  response: FailedResponse,
  now: number = Date.now()
): number | undefined {
  let body: { readonly parsed: unknown } | undefined
  const parsedBody = (): unknown => {
    body ??= { parsed: parseJsonOrUndefined(response.body) }
    return body.parsed
  }
  const sources: readonly (() => number | undefined)[] = [
    () => fromRetryAfterMs(response.headers),
    () => fromRetryAfter(response.headers, now),
    () => fromBodyFields(parsedBody(), now),
    () => fromGoogleRetryInfo(parsedBody()),
    () => fromResetHeaders(response.headers, now),
    () => fromMessage(response.body)
  ]
  for (const source of sources) {
    const wait = source()
    if (wait !== undefined && wait > 0 && now + wait <= LATEST_DATE_MS) return Math.ceil(wait)
  }
  return undefined
}

/**
 * Reads the start of a response's body from a clone: at most {@link BODY_LIMIT} characters, for at
 * most {@link BODY_READ_MS}. Cancelling the clone leaves the original for pi to read.
 *
 * @param response - the response; its clone is read, never it
 * @returns what arrived in time, or `''`
 */
async function readBodyStart(response: Response): Promise<string> {
  const reader: ReadableStreamDefaultReader<Uint8Array> | undefined = response
    .clone()
    .body?.getReader()
  if (reader === undefined) return ''
  const decoder = new TextDecoder()
  const timer = setTimeout(() => {
    reader.cancel().catch(() => undefined)
  }, BODY_READ_MS)
  let text = ''
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      text += decoder.decode(chunk.value, { stream: true })
      if (text.length >= BODY_LIMIT) break
    }
  } catch {
    // Aborted with the request, or the stream failed: keep what arrived.
  } finally {
    clearTimeout(timer)
    reader.cancel().catch(() => undefined)
  }
  return text.slice(0, BODY_LIMIT)
}

/**
 * Wraps `fetch` so that a 429, 503 or 529 response is copied to `onFailure` before pi reads it.
 *
 * @remarks
 * The body is read from a clone, so pi and the provider SDK still read the original. Only those
 * statuses are cloned: a successful stream is passed through untouched.
 *
 * @param onFailure - receives each captured response
 * @param base - the `fetch` to wrap; the global one by default
 * @returns the wrapped `fetch`, for pi's `fetch` stream option
 */
export function capturingFetch(
  onFailure: (response: FailedResponse) => void,
  base: typeof globalThis.fetch = globalThis.fetch
): typeof globalThis.fetch {
  return async (input, init) => {
    const response = await base(input, init)
    if (CAPTURED_STATUSES.has(response.status)) {
      onFailure({
        status: response.status,
        headers: response.headers,
        body: await readBodyStart(response)
      })
    }
    return response
  }
}

/**
 * Returns pi's `onResponse` hook for its Bedrock adapter, which takes no custom `fetch` (it sends
 * through the AWS SDK, and since pi 1.9.0 fails a request given one) but calls the hook for every
 * response, failed ones too. A 429, 503 or 529 is copied to `onFailure` as {@link capturingFetch}
 * copies it, but with an empty body, which pi does not pass; every response's headers go to
 * `onHeaders`.
 *
 * @param onFailure - receives each captured response, when set
 * @param onHeaders - receives each response's headers, when set
 * @returns the hook, for pi's `onResponse` stream option
 */
export function capturingResponseHook(
  onFailure: ((response: FailedResponse) => void) | undefined,
  onHeaders: ((headers: Headers) => void) | undefined
): (response: ProviderResponse) => void {
  return (response) => {
    const headers = new Headers(response.headers)
    if (onFailure !== undefined && CAPTURED_STATUSES.has(response.status)) {
      onFailure({ status: response.status, headers, body: '' })
    }
    onHeaders?.(headers)
  }
}
