/**
 * The stats store's job usage (#403): one job's rows, added up over every minute kept.
 */

import type { JobMinute } from '@proxy/stats/job-store'
import { openStatsStore, type StatsStore } from '@proxy/stats/store'
import { afterEach, describe, expect, test } from 'vite-plus/test'

/** Stores opened by a test, closed after it. */
const opened: StatsStore[] = []

afterEach(() => {
  for (const store of opened.splice(0)) store.close()
})

/**
 * Builds a job row with one attempt and no other counts, for a test to change.
 *
 * @param fields - the row's minute, job, login and model, and any count to change
 * @returns the row
 */
function jobRow(
  fields: Partial<JobMinute> & Pick<JobMinute, 'minute' | 'job' | 'login' | 'model'>
): JobMinute {
  return {
    attempts: 1,
    failures: 0,
    rateLimited: 0,
    fallbacks: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    ...fields
  }
}

describe('the stats job usage (#403)', () => {
  // Catches a job's rows across minutes not adding up: a login and model split, the first and last
  // minute wrong, another job's rows counted in, or a job with no rows answering with an empty body
  // rather than nothing, which the route turns into a 404.
  test('sums one job over its minutes by login and model, with its first and last minute', () => {
    const store = openStatsStore(':memory:')
    opened.push(store)
    store.add({
      requests: [],
      attempts: [],
      failures: [],
      projects: [],
      jobs: [
        jobRow({
          minute: 3,
          job: 'job-a',
          login: 'alpha',
          model: 'alpha/one',
          attempts: 2,
          failures: 1,
          rateLimited: 1,
          inputTokens: 10
        }),
        jobRow({ minute: 7, job: 'job-a', login: 'alpha', model: 'alpha/one', inputTokens: 5 }),
        jobRow({ minute: 5, job: 'job-a', login: 'beta', model: 'beta/two', costUsd: 0.25 }),
        jobRow({ minute: 9, job: 'job-b', login: 'alpha', model: 'alpha/one' })
      ]
    })

    expect(store.jobUsage('job-a')).toEqual({
      job: 'job-a',
      firstMinute: 3,
      lastMinute: 7,
      logins: [
        expect.objectContaining({
          login: 'alpha',
          model: 'alpha/one',
          attempts: 3,
          failures: 1,
          rateLimited: 1,
          inputTokens: 15
        }),
        expect.objectContaining({ login: 'beta', model: 'beta/two', attempts: 1, costUsd: 0.25 })
      ]
    })
    expect(store.jobUsage('job-c')).toBeUndefined()
  })
})
