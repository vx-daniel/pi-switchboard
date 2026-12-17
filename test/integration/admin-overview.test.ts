/**
 * The Overview's data (#439) against a real stats file: the window's totals and rates, the
 * earlier windows' average they are compared with, the outcomes, and p50/p95 of the requests in
 * memory.
 */

import { beginActiveRequest } from '@proxy/server/active-requests'
import { statsFilePath } from '@proxy/stats/recorder'
import type { AttemptMinute, RequestMinute } from '@proxy/stats/store'
import { openStatsStore } from '@proxy/stats/store'
import { windowMinutes } from '@proxy/stats/windows'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vite-plus/test'

import { adminApp, adminRequest } from '../fixtures/admin-app'
import { type FixtureAgentDir, loadFixtureAgentDir } from '../fixtures/agent-dir'
import { testConfig } from '../helpers'

/** Minutes in a day. */
const DAY = 1440

let agentDir: FixtureAgentDir

/**
 * The test's clock: half past midnight yesterday, so "today so far" is half an hour. Never today:
 * between midnight and 00:30 that would be ahead of the real clock, past the test session's
 * expiry (a minute from the real now), and every request would answer `not_signed_in` (#513).
 */
const NOW = new Date(new Date().setDate(new Date().getDate() - 1)).setHours(0, 30, 0, 0)

/**
 * One minute's finished requests on one route.
 *
 * @param minute - the minute
 * @param outcome - how they ended
 * @param requests - how many
 * @returns the row
 */
function requestsAt(minute: number, outcome: string, requests: number): RequestMinute {
  return {
    minute,
    alias: '',
    model: 'alpha/model',
    outcome,
    status: 0,
    requests,
    durationMsTotal: requests * 1000,
    durationMsMax: 1000,
    firstEventMsTotal: 0,
    firstEventCount: 0,
    promptCacheKeyRequests: 0
  }
}

/**
 * One minute's attempts on one route.
 *
 * @param minute - the minute
 * @param fields - the counts that are not zero
 * @returns the row
 */
function attemptsAt(minute: number, fields: Partial<AttemptMinute>): AttemptMinute {
  return {
    minute,
    alias: '',
    provider: 'alpha',
    model: 'alpha/model',
    attempts: 0,
    failures: 0,
    fallbacks: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    ...fields
  }
}

beforeAll(async () => {
  agentDir = await loadFixtureAgentDir()
  const today = windowMinutes('today', NOW).fromMinute
  const store = openStatsStore(statsFilePath())
  store.add({
    requests: [
      // Today: 4 answered, 1 failed, and 2 refused before reaching a model, which no total counts.
      requestsAt(today, 'ok', 4),
      requestsAt(today, 'failed', 1),
      requestsAt(today, 'rejected', 2),
      // Yesterday 2, the day before 4, then none: two earlier days averaging 3 by half past
      // midnight. Yesterday's 50 at 02:00 come later in the day than today has reached, so they
      // are no part of the comparison (#458 review).
      requestsAt(today - DAY, 'ok', 2),
      requestsAt(today - DAY + 120, 'ok', 50),
      requestsAt(today - 2 * DAY, 'ok', 4)
    ],
    attempts: [
      attemptsAt(today, { fallbacks: 1, inputTokens: 100, cacheReadTokens: 300, costUsd: 0.5 }),
      // A second login of the same provider on the same model in the same minute (#459).
      attemptsAt(today, { provider: 'alpha-2', attempts: 3, failures: 1, costUsd: 0.25 }),
      // Yesterday's calls are no part of today's logins.
      attemptsAt(today - DAY, { attempts: 9 })
    ],
    failures: [],
    projects: [],
    jobs: []
  })
  store.close()
})

afterAll(() => {
  agentDir.remove()
  vi.unstubAllEnvs()
})

/**
 * Reads the Overview's data.
 *
 * @param window - the window
 * @param statsEnabled - whether the proxy keeps stats
 * @returns the status and the body
 */
async function overview(
  window: string,
  statsEnabled = true
): Promise<{ readonly status: number; readonly body: unknown }> {
  const app = adminApp({ running: { ...testConfig(), statsEnabled } }, () => NOW)
  const response = await adminRequest(app, {
    method: 'GET',
    path: `/overview?window=${window}`,
    role: 'viewer'
  })
  return { status: response.status, body: await response.json() }
}

describe('the overview', () => {
  // Catches the totals or rates miscounted (a rejected request counted, the cache hit over the
  // wrong tokens), the comparison averaged over days with no traffic, or today so far compared
  // with whole days, which reads low every morning.
  test('gives today so far against the same span of the earlier days with traffic', async () => {
    const { body } = await overview('today')

    expect(body).toMatchObject({
      stats: 'ok',
      now: { requests: 5, failed: 1, successRate: 0.8, fallbacks: 1, cacheHitRate: 0.75 },
      earlier: { requests: 3, failed: 0, successRate: 1 },
      earlierWindows: 2,
      outcomes: [
        { outcome: 'ok', requests: 4 },
        { outcome: 'rejected', requests: 2 },
        { outcome: 'failed', requests: 1 }
      ]
    })
  })

  // Catches the window's calls by login missing from the answer, two logins of one model merged,
  // or calls outside the window counted (#459).
  test("gives the window's calls, failures and cost by login", async () => {
    const { body } = await overview('today')

    expect(body).toMatchObject({
      logins: [
        expect.objectContaining({ login: 'alpha-2', attempts: 3, failures: 1, costUsd: 0.25 }),
        expect.objectContaining({ login: 'alpha', attempts: 0, fallbacks: 1, costUsd: 0.5 })
      ]
    })
  })

  // Catches a comparison made up for the 30-day window, which has nothing before it in the file.
  test('has no earlier window for the 30 days', async () => {
    expect((await overview('all')).body).toMatchObject({
      now: { requests: 61 },
      earlier: null,
      earlierWindows: 0
    })
  })

  // Catches p50 and p95 worked out from the wrong requests or the wrong rank.
  test('gives p50 and p95 of the requests in memory', async () => {
    const start = Date.now()
    for (const [requestIndex, took] of [100, 1000, 300, 200, 400].entries()) {
      beginActiveRequest(
        {
          requestId: `req-${String(requestIndex)}`,
          alias: null,
          model: 'alpha/model',
          stream: false,
          promptCacheKey: false,
          project: undefined,
          job: undefined
        },
        start
      ).end('ok', start + took)
    }

    expect((await overview('today')).body).toMatchObject({
      latency: { p50Ms: 300, p95Ms: 1000, count: 5 }
    })
  })

  // Catches stats that are off answered as an empty window, or a bad window as today.
  test('says when stats are off, and refuses a window it does not know', async () => {
    expect((await overview('today', false)).body).toMatchObject({ stats: 'off', now: null })
    expect(await overview('year')).toMatchObject({
      status: 400,
      body: { error: { code: 'invalid_window' } }
    })
  })
})
