/**
 * `GET /v1/switchboard/jobs/{job}/usage` (#403): one job's upstream calls by the login that served
 * them and the model, from the stats file.
 *
 * @remarks
 * Not OpenAI's API, so it lives under `/v1/switchboard/` (constitution, principle I), behind proxy
 * auth like every `/v1` route (principle III). The job is the key a client sent in
 * `X-Switchboard-Job` (URL-encoded in the path), counted only with proxy auth on. It answers with
 * routes, counts, tokens and cost only: never message content, or a credential. The stats file is
 * read through a connection kept open, as the usage route does (#224), so the recorder's writes
 * are not waited on.
 *
 * @packageDocumentation
 */

import { proxyLogger } from '@proxy/logging'
import { invalidRequest, type OpenAIError, statsUnavailable } from '@proxy/server/errors'
import type { HTTP_BAD_REQUEST } from '@proxy/server/http-status'
import { HTTP_NOT_FOUND, HTTP_OK, HTTP_SERVICE_UNAVAILABLE } from '@proxy/server/http-status'
import { spendFields } from '@proxy/server/usage'
import type { JobLoginStats, JobUsage } from '@proxy/stats/job-store'
import { statsFilePath } from '@proxy/stats/recorder'
import { openStatsStore, type StatsStore } from '@proxy/stats/store'
import { errorMessage } from '@proxy/utils/guards'
import { MS_PER_MINUTE } from '@proxy/utils/time'
import * as z from 'zod'

/** Logger for the job usage route. */
const jobUsageLogger = proxyLogger('stats')

/** One login and model's numbers for a job, as the response shows them. */
const jobLoginSchema = z.object({
  login: z.string().trim().meta({
    description: 'The login that served the calls: the provider ID, such as `anthropic-2`.'
  }),
  model: z.string().trim().meta({ description: 'The served model, as `provider/model-id`.' }),
  attempts: z.int().meta({ description: 'Upstream calls, fallbacks included.' }),
  failures: z.int(),
  rate_limited: z.int().meta({
    description: 'Of the failures, the rate limits: a 429, or a usage limit.'
  }),
  fallbacks: z.int(),
  ...spendFields
})

/** The body of `GET /v1/switchboard/jobs/{job}/usage`. */
export const jobUsageSchema = z
  .object({
    object: z.literal('switchboard.job_usage'),
    job: z.string().trim(),
    first_minute: z.iso.datetime().meta({ description: 'The first minute the job has a row in.' }),
    last_minute: z.iso.datetime().meta({ description: 'The last minute the job has a row in.' }),
    logins: z.array(jobLoginSchema).meta({
      description: "The job's numbers by login, then model, over every minute the stats keep."
    })
  })
  .meta({ id: 'SwitchboardJobUsage', description: "One job's usage, from the stats file." })

/** The body of `GET /v1/switchboard/jobs/{job}/usage`. */
type JobUsageBody = z.infer<typeof jobUsageSchema>

/** The store's method the route reads. */
type JobUsageStore = Pick<StatsStore, 'jobUsage' | 'close'>

/** The route's answer: a status and its body. */
type JobUsageAnswer =
  | { readonly status: typeof HTTP_OK; readonly body: JobUsageBody }
  | {
      readonly status:
        | typeof HTTP_BAD_REQUEST
        | typeof HTTP_NOT_FOUND
        | typeof HTTP_SERVICE_UNAVAILABLE
      readonly body: OpenAIError
    }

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
 * Shapes one login and model's numbers for the response.
 *
 * @param stats - the numbers
 * @returns the response fields
 */
function loginBody(stats: JobLoginStats): JobUsageBody['logins'][number] {
  return {
    login: stats.login,
    model: stats.model,
    attempts: stats.attempts,
    failures: stats.failures,
    rate_limited: stats.rateLimited,
    fallbacks: stats.fallbacks,
    input_tokens: stats.inputTokens,
    output_tokens: stats.outputTokens,
    cache_read_tokens: stats.cacheReadTokens,
    cache_write_tokens: stats.cacheWriteTokens,
    cost_usd: stats.costUsd
  }
}

/**
 * Shapes a job's usage for the response.
 *
 * @param usage - the job's usage from the store
 * @returns the response body
 */
function usageBody(usage: JobUsage): JobUsageBody {
  return {
    object: 'switchboard.job_usage',
    job: usage.job,
    first_minute: isoMinute(usage.firstMinute),
    last_minute: isoMinute(usage.lastMinute),
    logins: usage.logins.map(loginBody)
  }
}

/**
 * Closes a store whose read failed, logging rather than throwing: the request still gets its 503.
 *
 * @param store - the store, if one was open
 */
function closeQuietly(store: JobUsageStore | undefined): void {
  try {
    store?.close()
  } catch (error) {
    jobUsageLogger.debug('Could not close the stats file after a failed read: {reason}', {
      reason: errorMessage(error)
    })
  }
}

/**
 * Creates the answer of `GET /v1/switchboard/jobs/{job}/usage`: the job's usage, a `404` when the
 * stats hold no rows for it, or a `503` when stats are off or the file can't be read.
 *
 * @param statsEnabled - whether the proxy keeps stats (`--no-stats` turns them off)
 * @param open - opens the stats file at a path; `openStatsStore` but in tests
 * @returns a function from a job key to the answer
 */
export function createJobUsageAnswer(
  statsEnabled: boolean,
  open: (path: string) => JobUsageStore = openStatsStore
): (job: string) => JobUsageAnswer {
  let store: JobUsageStore | undefined
  return (job) => {
    if (!statsEnabled) {
      return {
        status: HTTP_SERVICE_UNAVAILABLE,
        body: statsUnavailable('Stats are off (--no-stats): the proxy keeps no usage to read')
      }
    }
    try {
      store ??= open(statsFilePath())
      const usage = store.jobUsage(job)
      if (usage === undefined) {
        return {
          status: HTTP_NOT_FOUND,
          body: invalidRequest(`The stats hold no usage for the job '${job}'`, 'job')
        }
      }
      return { status: HTTP_OK, body: usageBody(usage) }
    } catch (error) {
      // Closed and opened again on the next request: the file may have been fixed or unlocked.
      closeQuietly(store)
      store = undefined
      jobUsageLogger.warn('Could not read job usage from the stats file: {reason}', {
        reason: errorMessage(error)
      })
      return {
        status: HTTP_SERVICE_UNAVAILABLE,
        body: statsUnavailable('The stats file could not be read; see the proxy log')
      }
    }
  }
}
