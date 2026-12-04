/**
 * Files a route event under its job's row in the stats recorder (#403).
 *
 * @remarks
 * Only events of a request that named a job count: a request without an `X-Switchboard-Job` is in
 * no job row. The recorder passes the job name through its bounds first, so this file never sees
 * more distinct jobs a minute than the cap.
 *
 * @packageDocumentation
 */

import type { RouteEvent, RouteUsage } from '@proxy/server/route-totals'
import type { JobMinute } from '@proxy/stats/job-store'
import { MS_PER_MINUTE } from '@proxy/utils/time'

/** A job row while it is counted: the same fields, writable. */
type MutableJob = { -readonly [Field in keyof JobMinute]: JobMinute[Field] }

/**
 * Returns a job's row for a minute, login and model, creating an empty one the first time.
 *
 * @param jobs - the job rows being counted, keyed by their primary key as JSON
 * @param key - the minute, job, login and model
 * @param key.minute - the minute
 * @param key.job - the job, as the recorder bounds it
 * @param key.login - the login that served the call
 * @param key.model - the served model
 * @returns the row
 */
function jobRow(
  jobs: Map<string, MutableJob>,
  key: {
    readonly minute: number
    readonly job: string
    readonly login: string
    readonly model: string
  }
): MutableJob {
  const id = JSON.stringify([key.minute, key.job, key.login, key.model])
  const row = jobs.get(id) ?? {
    minute: key.minute,
    job: key.job,
    login: key.login,
    model: key.model,
    attempts: 0,
    failures: 0,
    rateLimited: 0,
    fallbacks: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0
  }
  jobs.set(id, row)
  return row
}

/**
 * Adds one upstream call's tokens and cost to a job row.
 *
 * @param row - the job row
 * @param usage - the call's usage, as the route event carries it
 */
function addJobSpend(row: MutableJob, usage: RouteUsage): void {
  row.inputTokens += usage.inputTokens
  row.outputTokens += usage.outputTokens
  row.cacheReadTokens += usage.cacheReadTokens
  row.cacheWriteTokens += usage.cacheWriteTokens
  row.costUsd += usage.costUsd
}

/**
 * Adds a route event to its job's row for the minute it happened in, if its request named a job.
 *
 * @param jobs - the job rows being counted
 * @param event - the route event
 * @param now - when it happened, in epoch milliseconds
 * @param nameJob - files the job under its bounded name
 */
export function addJobEvent(
  jobs: Map<string, MutableJob>,
  event: RouteEvent,
  now: number,
  nameJob: (minute: number, job: string) => string
): void {
  if (event.kind === 'cleared' || event.key.job === null) return
  const minute = Math.floor(now / MS_PER_MINUTE)
  const row = jobRow(jobs, {
    minute,
    job: nameJob(minute, event.key.job),
    login: event.key.provider,
    model: event.key.model
  })
  if (event.kind === 'attempt') row.attempts += 1
  else if (event.kind === 'fallback') row.fallbacks += 1
  else if (event.kind === 'usage') addJobSpend(row, event.usage)
  else {
    row.failures += 1
    if (event.failure === 'rate_limit') row.rateLimited += 1
  }
}
