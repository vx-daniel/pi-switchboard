/**
 * `GET /v1/switchboard/usage` (#224): the stats file's usage over a window, for a proxy run
 * without the console.
 *
 * @remarks
 * Not OpenAI's API, so it lives under `/v1/switchboard/` (constitution, principle I), behind proxy
 * auth like every `/v1` route (principle III). It reads the stats store the recorder writes (#219)
 * through its own connection, opened on the first request: the file is in WAL mode, so reading
 * doesn't wait for the recorder's writes. It answers with routes, counts, timings, tokens and cost
 * only: never message content, the request's `user`, or a credential. A rejected request's model
 * and a project (#366) are the client's text, which the recorder already caps; each project comes
 * with its budget for the window, read from the config file on each request, so a change to a
 * budget shows at once.
 *
 * @packageDocumentation
 */

import type { Budgets } from '@proxy/config/projects'
import { loadConfigFromFile } from '@proxy/config/schema'
import { proxyLogger } from '@proxy/logging'
import { invalidRequest, type OpenAIError, statsUnavailable } from '@proxy/server/errors'
import { HTTP_BAD_REQUEST, HTTP_OK, HTTP_SERVICE_UNAVAILABLE } from '@proxy/server/http-status'
import {
  type BudgetedProject,
  budgetedProjects,
  type ProjectStats
} from '@proxy/stats/project-store'
import { statsFilePath } from '@proxy/stats/recorder'
import {
  type AliasStats,
  type ErrorStats,
  type ModelStats,
  openStatsStore,
  type StatsStore,
  type TimelineBucket,
  type UsageStats
} from '@proxy/stats/store'
import { isStatsWindow, type StatsWindow, windowMinutes } from '@proxy/stats/windows'
import { errorMessage } from '@proxy/utils/guards'
import { MS_PER_MINUTE } from '@proxy/utils/time'
import * as z from 'zod'

/** Logger for the usage route. */
const usageLogger = proxyLogger('stats')

/** Minutes per timeline bucket, by window: 24 hours, 28 quarter days, 30 days. */
const BUCKET_MINUTES: Readonly<Record<StatsWindow, number>> = { today: 60, week: 360, all: 1440 }
/**
 * How long one window's answer is reused, in milliseconds: the recorder writes every 5 s, so a
 * fresher read shows nothing new, and a burst of requests costs one read of the file.
 */
const SNAPSHOT_MS = 5000

/** The store's methods the route reads. */
export type UsageStore = Pick<
  StatsStore,
  'timeline' | 'models' | 'aliases' | 'errors' | 'projects' | 'close'
>

/** Tokens and cost, as both usage routes show them (#224, #403). */
export const spendFields = {
  input_tokens: z.int().meta({
    description:
      'Uncached input tokens. The prompt is these plus `cache_read_tokens` and `cache_write_tokens`.'
  }),
  output_tokens: z.int(),
  cache_read_tokens: z.int().meta({ description: "Input tokens read from the provider's cache." }),
  cache_write_tokens: z
    .int()
    .meta({ description: "Input tokens written to the provider's cache." }),
  cost_usd: z.number()
}

/** One model's or alias's numbers, as the response shows them. */
const usageFields = {
  requests: z.int().meta({ description: 'Finished requests, rejected ones excluded.' }),
  failed: z.int(),
  left: z.int().meta({ description: 'Requests the client left before the answer.' }),
  average_ms: z.number().nullable().meta({ description: 'Average time per request.' }),
  slowest_ms: z.number(),
  average_first_event_ms: z
    .number()
    .nullable()
    .meta({ description: "Average time to a stream's first event." }),
  attempts: z.int().meta({ description: 'Upstream calls, fallbacks included.' }),
  fallbacks: z.int(),
  ...spendFields
}

/** The body of `GET /v1/switchboard/usage`. */
export const usageSchema = z
  .object({
    object: z.literal('switchboard.usage'),
    window: z.enum(['today', 'week', 'all']),
    from: z.iso.datetime().meta({ description: "The window's first minute." }),
    to: z.iso.datetime().meta({ description: 'The minute after its last.' }),
    bucket_minutes: z.int().meta({ description: 'Minutes per `timeline` bucket.' }),
    models: z.array(z.object({ model: z.string().trim(), ...usageFields })),
    aliases: z.array(
      z.object({
        alias: z
          .string()
          .trim()
          .nullable()
          .meta({ description: 'The alias; `null` for requests that named a model directly.' }),
        ...usageFields
      })
    ),
    failures: z.array(z.object({ class: z.string().trim(), count: z.int() })),
    rejected: z.array(z.object({ status: z.int(), count: z.int() })),
    projects: z.array(
      z.object({
        project: z.string().trim().meta({
          description:
            'The `X-Switchboard-Project` label (counted only with proxy auth on); `(other)` for projects past the cap a minute.'
        }),
        requests: z.int().meta({ description: 'Finished requests, rejected ones excluded.' }),
        failed: z.int(),
        input_tokens: usageFields.input_tokens,
        output_tokens: z.int(),
        cache_read_tokens: usageFields.cache_read_tokens,
        cache_write_tokens: usageFields.cache_write_tokens,
        cost_usd: z.number(),
        budget_usd: z.number().nullable().meta({
          description:
            "The project's budget for this window (`budgets` in proxy-config.json), or `null`. Reported, never enforced."
        })
      })
    ),
    timeline: z.array(
      z.object({
        start: z.iso.datetime(),
        requests: z.int().meta({ description: 'Finished requests, rejected ones included.' }),
        failed: z.int(),
        rejected: z.int()
      })
    )
  })
  .meta({ id: 'SwitchboardUsage', description: "The stats file's usage over a window." })

/** The body of `GET /v1/switchboard/usage`. */
export type Usage = z.infer<typeof usageSchema>

/**
 * Formats a minute as an ISO 8601 time.
 *
 * @param minute - minutes since the epoch
 * @returns the time
 */
function isoMinute(minute: number): string {
  return new Date(minute * MS_PER_MINUTE).toISOString()
}

/**
 * Shapes one model's or alias's numbers for the response.
 *
 * @param usage - the numbers
 * @returns the response fields
 */
function usageBody(usage: UsageStats): Omit<Usage['models'][number], 'model'> {
  return {
    requests: usage.requests,
    failed: usage.failed,
    left: usage.left,
    average_ms: usage.averageMs ?? null,
    slowest_ms: usage.slowestMs,
    average_first_event_ms: usage.averageFirstEventMs ?? null,
    attempts: usage.attempts,
    fallbacks: usage.fallbacks,
    input_tokens: usage.inputTokens,
    output_tokens: usage.outputTokens,
    cache_read_tokens: usage.cacheReadTokens,
    cache_write_tokens: usage.cacheWriteTokens,
    cost_usd: usage.costUsd
  }
}

/** A window's usage as the store has it: everything but the projects, and the projects' numbers. */
interface UsageRead {
  readonly usage: Omit<Usage, 'projects'>
  readonly projects: readonly ProjectStats[]
}

/**
 * Reads a window's usage from the store and shapes the response, but for the projects, whose
 * budgets are read on each request.
 *
 * @param store - the stats store
 * @param window - the window
 * @param now - the current time, in milliseconds since the epoch
 * @returns the body without its projects, and the projects' numbers
 */
function readUsage(store: UsageStore, window: StatsWindow, now: number): UsageRead {
  const range = windowMinutes(window, now)
  const bucketMinutes = BUCKET_MINUTES[window]
  const errors: ErrorStats = store.errors(range)
  const usage: Omit<Usage, 'projects'> = {
    object: 'switchboard.usage',
    window,
    from: isoMinute(range.fromMinute),
    to: isoMinute(range.toMinute),
    bucket_minutes: bucketMinutes,
    models: store.models(range).map((model: ModelStats) => ({
      model: model.model,
      ...usageBody(model)
    })),
    aliases: store.aliases(range).map((alias: AliasStats) => ({
      alias: alias.alias === '' ? null : alias.alias,
      ...usageBody(alias)
    })),
    failures: errors.failures.map((row) => ({ class: row.failureClass, count: row.count })),
    rejected: errors.rejected.map((row) => ({ status: row.status, count: row.count })),
    timeline: store.timeline(range, bucketMinutes).map((bucket: TimelineBucket) => ({
      start: isoMinute(bucket.minute),
      requests: bucket.requests,
      failed: bucket.failed,
      rejected: bucket.rejected
    }))
  }
  return { usage, projects: store.projects(range) }
}

/**
 * Shapes one project's numbers and budget for the response.
 *
 * @param project - the project, with its budget for the window
 * @returns the response fields
 */
function projectBody(project: BudgetedProject): Usage['projects'][number] {
  return {
    project: project.project,
    requests: project.requests,
    failed: project.failed,
    input_tokens: project.inputTokens,
    output_tokens: project.outputTokens,
    cache_read_tokens: project.cacheReadTokens,
    cache_write_tokens: project.cacheWriteTokens,
    cost_usd: project.costUsd,
    budget_usd: project.budgetUsd
  }
}

/** Why usage can't be read, for the 503. */
type UsageUnavailable = 'stats-off' | 'unreadable'

/**
 * Closes a store whose read failed, logging rather than throwing: the request still gets its 503.
 *
 * @param store - the store, if one was open
 */
function closeQuietly(store: UsageStore | undefined): void {
  try {
    store?.close()
  } catch (error) {
    usageLogger.debug('Could not close the stats file after a failed read: {reason}', {
      reason: errorMessage(error)
    })
  }
}

/**
 * Creates the route's reader of the stats file: it opens the file on the first request and keeps
 * it open; a file that won't open or read is closed and tried again on the next request. One
 * window's answer is reused for a few seconds ({@link SNAPSHOT_MS}), since the reads are
 * synchronous, on the thread that serves requests.
 *
 * @param statsEnabled - whether the proxy keeps stats (`--no-stats` turns them off)
 * @param open - opens the stats file at a path
 * @returns a function that reads a window, or says why it can't
 */
function createUsageReader(
  statsEnabled: boolean,
  open: (path: string) => UsageStore
): (window: StatsWindow, now: number) => UsageRead | UsageUnavailable {
  let store: UsageStore | undefined
  let cached:
    | { readonly window: StatsWindow; readonly at: number; readonly read: UsageRead }
    | undefined
  return (window, now) => {
    if (!statsEnabled) return 'stats-off'
    if (cached?.window === window && now - cached.at < SNAPSHOT_MS) return cached.read
    try {
      store ??= open(statsFilePath())
      const read = readUsage(store, window, now)
      cached = { window, at: now, read }
      return read
    } catch (error) {
      // Closed and opened again on the next request: the file may have been fixed or unlocked.
      closeQuietly(store)
      store = undefined
      usageLogger.warn('Could not read usage from the stats file: {reason}', {
        reason: errorMessage(error)
      })
      return 'unreadable'
    }
  }
}

/** The route's answer: a status and its body. */
export type UsageAnswer =
  | { readonly status: typeof HTTP_OK; readonly body: Usage }
  | {
      readonly status: typeof HTTP_BAD_REQUEST | typeof HTTP_SERVICE_UNAVAILABLE
      readonly body: OpenAIError
    }

/** Where the answer reads its stats file and its budgets. */
export interface UsageSources {
  /** Opens the stats file at a path; `openStatsStore` but in tests. */
  readonly open?: (path: string) => UsageStore
  /** Reads the budgets; the config file's but in tests. */
  readonly budgets?: () => Budgets
}

/**
 * Creates the answer of `GET /v1/switchboard/usage`: the window's usage, a `400` for a window it
 * doesn't know, or a `503` when stats are off or the file can't be read.
 *
 * @param statsEnabled - whether the proxy keeps stats
 * @param sources - where the stats file and the budgets come from
 * @returns a function from the `window` query value (its first, when repeated) and the time to
 *   the answer
 */
export function createUsageAnswer(
  statsEnabled: boolean,
  sources: UsageSources = {}
): (window: string | undefined, now: number) => UsageAnswer {
  const readWindow = createUsageReader(statsEnabled, sources.open ?? openStatsStore)
  const budgets = sources.budgets ?? ((): Budgets => loadConfigFromFile().budgets)
  return (window, now) => {
    const asked = window ?? 'today'
    if (!isStatsWindow(asked)) {
      return {
        status: HTTP_BAD_REQUEST,
        body: invalidRequest('`window` must be `today`, `week` or `all`', 'window')
      }
    }
    const read = readWindow(asked, now)
    if (read === 'stats-off') {
      return {
        status: HTTP_SERVICE_UNAVAILABLE,
        body: statsUnavailable('Stats are off (--no-stats): the proxy keeps no usage to read')
      }
    }
    if (read === 'unreadable') {
      return {
        status: HTTP_SERVICE_UNAVAILABLE,
        body: statsUnavailable('The stats file could not be read; see the proxy log')
      }
    }
    const projects = budgetedProjects(read.projects, budgets(), asked).map(projectBody)
    return { status: HTTP_OK, body: { ...read.usage, projects } }
  }
}
