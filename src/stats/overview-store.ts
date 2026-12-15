/**
 * The stats file's sums for the admin UI's Overview (#439): one range's totals over every route,
 * its finished requests by outcome, and its attempts by login (#459).
 *
 * @remarks
 * Requests, outcomes and timings come from `request_minutes`, rejected requests left out of the
 * totals as the routes' numbers leave them out; fallbacks, tokens and cost from `attempt_minutes`.
 * Averages are weighted by what they average over, so a quiet model counts for its requests.
 *
 * @packageDocumentation
 */

import type { DatabaseSync } from 'node:sqlite'

import { HTTP_INTERNAL_SERVER_ERROR, HTTP_TOO_MANY_REQUESTS } from '@proxy/server/http-status'
import { type CallCounts, callCountsOf, numberOf, textOf } from '@proxy/stats/columns'

/** A range of minutes: from `fromMinute`, up to but not including `toMinute`. */
interface Range {
  readonly fromMinute: number
  readonly toMinute: number
}

/** One range's totals over every route. */
export interface OverviewTotals {
  /** Finished requests that reached a model: rejected ones are not counted. */
  readonly requests: number
  readonly failed: number
  readonly fallbacks: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly costUsd: number
  /** Average time per request, in milliseconds; `null` with none. */
  readonly averageMs: number | null
  /** Average time to a stream's first event; `null` with no stream timed. */
  readonly averageFirstEventMs: number | null
  /** How many streams the first-event average is over. */
  readonly timedStreams: number
}

/** One login's upstream calls over a range. */
export interface LoginStats extends CallCounts {
  /** The login: the served model's provider ID, such as `anthropic-2`. */
  readonly login: string
}

/** How many finished requests ended one way. */
export interface OutcomeCount {
  /** `ok`, `failed`, `left` or `rejected`. */
  readonly outcome: string
  readonly requests: number
}

/**
 * Divides, or gives `null` for nothing to divide by.
 *
 * @param total - the total
 * @param count - how many it is over
 * @returns the average
 */
function averageOrNull(total: number, count: number): number | null {
  return count === 0 ? null : total / count
}

/**
 * Adds up a range's totals over every route.
 *
 * @param db - the database
 * @param range - the minutes
 * @returns the totals
 */
export function overviewTotalsOf(db: DatabaseSync, range: Range): OverviewTotals {
  const requests =
    db
      .prepare(
        `SELECT sum(requests) AS requests,
          sum(CASE outcome WHEN 'failed' THEN requests ELSE 0 END) AS failed,
          sum(duration_ms_total) AS duration_total,
          sum(first_event_ms_total) AS first_total, sum(first_event_count) AS first_count
        FROM request_minutes WHERE minute >= ? AND minute < ? AND outcome != 'rejected'`
      )
      .get(range.fromMinute, range.toMinute) ?? {}
  const attempts =
    db
      .prepare(
        `SELECT sum(fallbacks) AS fallbacks, sum(input_tokens) AS input,
          sum(output_tokens) AS output, sum(cache_read_tokens) AS cache_read,
          sum(cache_write_tokens) AS cache_write, sum(cost_usd) AS cost
        FROM attempt_minutes WHERE minute >= ? AND minute < ?`
      )
      .get(range.fromMinute, range.toMinute) ?? {}
  const served = numberOf(requests, 'requests')
  return {
    requests: served,
    failed: numberOf(requests, 'failed'),
    fallbacks: numberOf(attempts, 'fallbacks'),
    inputTokens: numberOf(attempts, 'input'),
    outputTokens: numberOf(attempts, 'output'),
    cacheReadTokens: numberOf(attempts, 'cache_read'),
    cacheWriteTokens: numberOf(attempts, 'cache_write'),
    costUsd: numberOf(attempts, 'cost'),
    averageMs: averageOrNull(numberOf(requests, 'duration_total'), served),
    averageFirstEventMs: averageOrNull(
      numberOf(requests, 'first_total'),
      numberOf(requests, 'first_count')
    ),
    timedStreams: numberOf(requests, 'first_count')
  }
}

/**
 * Adds up a range's attempts by the login that made them, over every alias and model.
 *
 * @param db - the database
 * @param range - the minutes
 * @returns one entry per login, most attempts first
 */
export function loginsOf(db: DatabaseSync, range: Range): LoginStats[] {
  return db
    .prepare(
      `SELECT provider AS login, sum(attempts) AS attempts, sum(failures) AS failures,
        sum(fallbacks) AS fallbacks, sum(input_tokens) AS input, sum(output_tokens) AS output,
        sum(cache_read_tokens) AS cache_read, sum(cache_write_tokens) AS cache_write,
        sum(cost_usd) AS cost
      FROM attempt_minutes WHERE minute >= ? AND minute < ?
      GROUP BY provider ORDER BY attempts DESC, provider`
    )
    .all(range.fromMinute, range.toMinute)
    .map((row) => ({ login: textOf(row, 'login'), ...callCountsOf(row) }))
}

/**
 * Counts a range's finished requests by how they ended, rejected ones included.
 *
 * @param db - the database
 * @param range - the minutes
 * @returns one count per outcome, most first
 */
export function outcomesOf(db: DatabaseSync, range: Range): OutcomeCount[] {
  return db
    .prepare(
      `SELECT outcome, sum(requests) AS requests FROM request_minutes
      WHERE minute >= ? AND minute < ? GROUP BY outcome ORDER BY requests DESC, outcome`
    )
    .all(range.fromMinute, range.toMinute)
    .map((row) => ({ outcome: textOf(row, 'outcome'), requests: numberOf(row, 'requests') }))
}

/**
 * Counts a range's requests that failed with no path through (#437): answered with a provider or
 * routing failure, a `429` or a `5xx`, once every candidate was tried or passed over. A client's
 * own `4xx` (such as `context_length_exceeded`) and a stream that failed after it started are left
 * out: neither says routing found no way.
 *
 * @param db - the database
 * @param range - the minutes
 * @returns how many
 */
export function noPathFailuresOf(db: DatabaseSync, range: Range): number {
  const row = db
    .prepare(
      `SELECT coalesce(sum(requests), 0) AS requests FROM request_minutes
      WHERE minute >= ? AND minute < ? AND outcome = 'failed'
      AND (status = ${String(HTTP_TOO_MANY_REQUESTS)} OR status >= ${String(HTTP_INTERNAL_SERVER_ERROR)})`
    )
    .get(range.fromMinute, range.toMinute)
  return row === undefined ? 0 : numberOf(row, 'requests')
}
