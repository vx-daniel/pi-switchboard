/**
 * The admin UI's Overview (#439): one window's totals from the stats file against the earlier
 * windows' average, its requests by outcome and its calls by login (#459), and the latency of the
 * requests still in memory.
 *
 * @remarks
 * The comparison is with the same span of the earlier days (today so far against each earlier day
 * until the same time) or weeks that the stats file still holds (30 days); a window with no
 * request is no comparison. The 30-day window has none before it. p50 and p95 come from the finished
 * requests held in memory, not the stats file, which keeps sums only; the answer says how many
 * they are over. Rates are worked out here, so every figure the page shows is a field.
 *
 * @packageDocumentation
 */

import { existsSync } from 'node:fs'

import { finishedRequests } from '@proxy/server/active-requests'
import { HTTP_BAD_REQUEST } from '@proxy/server/http-status'
import type { LoginStats, OutcomeCount, OverviewTotals } from '@proxy/stats/overview-store'
import { statsFilePath } from '@proxy/stats/recorder'
import { type MinuteRange, openStatsStore, type StatsStore } from '@proxy/stats/store'
import {
  isStatsWindow,
  STATS_KEPT_DAYS,
  type StatsWindow,
  windowMinutes
} from '@proxy/stats/windows'
import { errorMessage } from '@proxy/utils/guards'
import type { Env, Hono } from 'hono'

/** Minutes in a day. */
const MINUTES_PER_DAY = 1440
/** Days in the week window. */
const WEEK_DAYS = 7
/** Each window's earlier windows: how many days one spans, and how many fit in the file. */
const EARLIER: Readonly<Record<StatsWindow, { readonly days: number; readonly count: number }>> = {
  today: { days: 1, count: STATS_KEPT_DAYS - 1 },
  week: { days: WEEK_DAYS, count: Math.floor(STATS_KEPT_DAYS / WEEK_DAYS) - 1 },
  all: { days: STATS_KEPT_DAYS, count: 0 }
}
/** The median, as a share. */
const P50 = 0.5
/** The 95th percentile, as a share. */
const P95 = 0.95

/** A window's totals, with the rates the page shows. */
interface OverviewFigures extends OverviewTotals {
  /** Requests that did not fail, of all; `null` with none. */
  readonly successRate: number | null
  /** Fallbacks per request; `null` with none. */
  readonly fallbackRate: number | null
  /** Prompt tokens read from the cache, of all prompt tokens; `null` with none. */
  readonly cacheHitRate: number | null
}

/** Latency over the finished requests held in memory. */
interface MemoryLatency {
  readonly p50Ms: number
  readonly p95Ms: number
  /** How many requests they are over. */
  readonly count: number
}

/** The Overview's data. */
interface OverviewSnapshot {
  readonly window: StatsWindow
  /** Whether the stats file could be read: `off` with `--no-stats`, `missing` before a write. */
  readonly stats: 'ok' | 'off' | 'missing' | 'unreadable'
  readonly now: OverviewFigures | null
  /** The earlier windows' average; `null` when none had a request. */
  readonly earlier: OverviewFigures | null
  /** How many earlier windows the average is over. */
  readonly earlierWindows: number
  readonly outcomes: readonly OutcomeCount[]
  /** The window's upstream calls, tokens and cost by login, most calls first. */
  readonly logins: readonly LoginStats[]
  readonly latency: MemoryLatency | null
  /** Why the stats file could not be read, when it couldn't. */
  readonly reason?: string
}

/**
 * Divides, or gives `null` for nothing to divide by.
 *
 * @param part - the part
 * @param whole - the whole
 * @returns the share
 */
function share(part: number, whole: number): number | null {
  return whole === 0 ? null : part / whole
}

/**
 * Adds the rates to a window's totals.
 *
 * @param totals - the totals
 * @returns the figures
 */
function figuresOf(totals: OverviewTotals): OverviewFigures {
  const prompt = totals.inputTokens + totals.cacheReadTokens + totals.cacheWriteTokens
  return {
    ...totals,
    successRate: share(totals.requests - totals.failed, totals.requests),
    fallbackRate: share(totals.fallbacks, totals.requests),
    cacheHitRate: share(totals.cacheReadTokens, prompt)
  }
}

/**
 * Weighs an average by what it is over, for adding averages up.
 *
 * @param average - the average, or `null`
 * @param count - what it is over
 * @returns the total it stands for
 */
function weighed(average: number | null, count: number): number {
  return (average ?? 0) * count
}

/**
 * Averages windows' totals: each count over the windows, each time weighed by what it is over.
 *
 * @param windows - the windows, each with a request
 * @returns their average
 */
function averageOf(windows: readonly OverviewTotals[]): OverviewTotals {
  const sum = (field: (totals: OverviewTotals) => number): number =>
    windows.reduce((total, totals) => total + field(totals), 0)
  const requests = sum((totals) => totals.requests)
  const timed = sum((totals) => totals.timedStreams)
  const per = (total: number): number => total / windows.length
  return {
    requests: per(requests),
    failed: per(sum((totals) => totals.failed)),
    fallbacks: per(sum((totals) => totals.fallbacks)),
    inputTokens: per(sum((totals) => totals.inputTokens)),
    outputTokens: per(sum((totals) => totals.outputTokens)),
    cacheReadTokens: per(sum((totals) => totals.cacheReadTokens)),
    cacheWriteTokens: per(sum((totals) => totals.cacheWriteTokens)),
    costUsd: per(sum((totals) => totals.costUsd)),
    averageMs: share(
      sum((totals) => weighed(totals.averageMs, totals.requests)),
      requests
    ),
    averageFirstEventMs: share(
      sum((totals) => weighed(totals.averageFirstEventMs, totals.timedStreams)),
      timed
    ),
    timedStreams: per(timed)
  }
}

/**
 * Reads the earlier windows that had a request: the window's own span moved back a day (or a
 * week) at a time, so today until 09:00 is compared with each earlier day until 09:00, not with
 * whole days (#458 review).
 *
 * @param store - the stats file
 * @param window - the window
 * @param range - the window's minutes
 * @returns each earlier window's totals, newest first
 */
function earlierTotals(
  store: StatsStore,
  window: StatsWindow,
  range: MinuteRange
): OverviewTotals[] {
  const { days, count } = EARLIER[window]
  const step = days * MINUTES_PER_DAY
  return Array.from({ length: count }, (_, back) => {
    const shift = (back + 1) * step
    return store.totals({ fromMinute: range.fromMinute - shift, toMinute: range.toMinute - shift })
  }).filter((totals) => totals.requests > 0)
}

/**
 * Picks a percentile of sorted values by nearest rank.
 *
 * @param sorted - the values, smallest first, at least one
 * @param percentile - the share, 0 to 1
 * @returns the value
 */
function nearestRank(sorted: readonly number[], percentile: number): number {
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil(percentile * sorted.length)))
  return sorted[rank - 1] ?? 0
}

/**
 * Works out p50 and p95 of the finished requests held in memory that reached a model.
 *
 * @returns the latency, or `null` with none
 */
function memoryLatency(): MemoryLatency | null {
  const durations = finishedRequests()
    .filter((request) => request.outcome !== 'rejected')
    .map((request) => request.endedAt - request.startedAt)
    .toSorted((left, right) => left - right)
  if (durations.length === 0) return null
  return {
    p50Ms: nearestRank(durations, P50),
    p95Ms: nearestRank(durations, P95),
    count: durations.length
  }
}

/**
 * Reads the Overview's data for a window.
 *
 * @param statsEnabled - whether the proxy keeps stats
 * @param window - the window
 * @param now - the current time
 * @returns the snapshot
 */
function overviewSnapshot(
  statsEnabled: boolean,
  window: StatsWindow,
  now: number
): OverviewSnapshot {
  const none = { window, now: null, earlier: null, earlierWindows: 0, outcomes: [], logins: [] }
  const latency = memoryLatency()
  if (!statsEnabled) return { ...none, stats: 'off', latency }
  const path = statsFilePath()
  if (!existsSync(path)) return { ...none, stats: 'missing', latency }
  try {
    const store = openStatsStore(path, { readOnly: true })
    try {
      const range = windowMinutes(window, now)
      const earlier = earlierTotals(store, window, range)
      return {
        window,
        stats: 'ok',
        now: figuresOf(store.totals(range)),
        earlier: earlier.length === 0 ? null : figuresOf(averageOf(earlier)),
        earlierWindows: earlier.length,
        outcomes: store.outcomes(range),
        logins: store.logins(range),
        latency
      }
    } finally {
      store.close()
    }
  } catch (error) {
    return { ...none, stats: 'unreadable', latency, reason: errorMessage(error) }
  }
}

/**
 * Adds `GET /overview?window=today|week|all`.
 *
 * @typeParam E - the API's environment
 * @param api - the API app
 * @param deps - whether stats are on, and the clock
 * @param deps.statsEnabled - whether the proxy keeps stats
 * @param deps.now - the current time
 */
export function addOverview<E extends Env>(
  api: Hono<E>,
  deps: { readonly statsEnabled: boolean; readonly now: () => number }
): void {
  api.get('/overview', (context) => {
    const asked = context.req.query('window') ?? 'today'
    if (!isStatsWindow(asked)) {
      return context.json(
        { error: { code: 'invalid_window', message: '`window` must be `today`, `week` or `all`' } },
        HTTP_BAD_REQUEST
      )
    }
    return context.json(overviewSnapshot(deps.statsEnabled, asked, deps.now()))
  })
}
