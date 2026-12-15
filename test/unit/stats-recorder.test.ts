import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import type { Usage } from '@earendil-works/pi-ai'
import { beginActiveRequest, recordRejectedRequest } from '@proxy/server/active-requests'
import { consoleEvents } from '@proxy/server/console-events'
import {
  recordRouteAttempt,
  recordRouteFailure,
  recordRouteFallback,
  recordRouteUsage
} from '@proxy/server/route-totals'
import { recordStatsToFile, startStatsRecorder } from '@proxy/stats/recorder'
import { openStatsStore, type StatsBatch, type StatsStore } from '@proxy/stats/store'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

/** The clock the recorder runs on: minute 1000 and a bit. */
const NOW = 1000 * 60_000 + 5000
/** Wide enough for every row the tests write. */
const ALL = { fromMinute: 0, toMinute: 10_000 }

/** Directories made by a test, removed after it. */
const directories: string[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/**
 * Builds one upstream call's usage.
 *
 * @param input - uncached input tokens
 * @param cost - its cost in US dollars
 * @returns the usage, as pi reports it
 */
function usage(input: number, cost: number): Usage {
  return {
    input,
    output: 10,
    cacheRead: 5,
    cacheWrite: 3,
    totalTokens: input + 18,
    cost: { input: cost, output: 0, cacheRead: 0, cacheWrite: 0, total: cost }
  }
}

describe('the stats recorder', () => {
  // Catches events lost between the proxy and the file: an attempt, a failure and its class, a
  // fallback, an upstream call's tokens and cost, a finished request's timings, and a rejected
  // request, all landing on the right minute and model once the recorder stops.
  test('writes route events and finished requests, by minute, when it stops', () => {
    const store = openStatsStore(':memory:')
    const reads = { models: store.models, errors: store.errors, timeline: store.timeline }
    // Closing is the recorder's job; keep the store readable after it.
    const stop = startStatsRecorder({ ...store, close: () => undefined }, { now: () => NOW })
    const key = { alias: 'coding', provider: 'alpha', model: 'alpha/one', project: null, job: null }
    recordRouteAttempt(key)
    recordRouteFailure(key, 'rate_limit')
    recordRouteFallback(key)
    const next = { alias: 'coding', provider: 'beta', model: 'beta/two', project: null, job: null }
    recordRouteAttempt(next)
    recordRouteUsage(next, usage(100, 0.5))
    const request = beginActiveRequest(
      {
        requestId: 'r1',
        alias: 'coding',
        model: 'alpha/one',
        stream: true,
        promptCacheKey: false,
        project: undefined,
        job: undefined
      },
      NOW - 2000
    )
    request.attempt('beta/two', 2)
    request.streaming(NOW - 1500)
    request.end('ok', NOW)
    recordRejectedRequest({ requestId: 'r2', model: undefined, status: 401, startedAt: NOW }, NOW)
    stop()

    expect(reads.models(ALL)).toEqual([
      expect.objectContaining({
        model: 'beta/two',
        requests: 1,
        averageMs: 2000,
        averageFirstEventMs: 500,
        attempts: 1,
        inputTokens: 100,
        cacheReadTokens: 5,
        cacheWriteTokens: 3,
        costUsd: 0.5
      }),
      expect.objectContaining({ model: 'alpha/one', requests: 0, attempts: 1, fallbacks: 1 })
    ])
    expect(reads.errors(ALL)).toEqual({
      failures: [{ failureClass: 'rate_limit', count: 1 }],
      rejected: [{ status: 401, count: 1 }]
    })
    expect(reads.timeline({ fromMinute: 1000, toMinute: 1001 }, 1)).toEqual([
      { minute: 1000, requests: 2, failed: 0, rejected: 1 }
    ])
    store.close()
  })

  // Catches the recorder's pending key leaving the login out (#459): two logins of one provider
  // serving one model in one minute would be added up in memory before the store could keep them
  // apart, all under whichever login came first.
  test('keeps two logins of one model apart within a minute', () => {
    const store = openStatsStore(':memory:')
    const logins = store.logins
    const stop = startStatsRecorder({ ...store, close: () => undefined }, { now: () => NOW })
    const first = { alias: null, provider: 'groq', model: 'groq/qwen', project: null, job: null }
    const second = { ...first, provider: 'groq-2' }
    recordRouteAttempt(first)
    recordRouteFailure(first, 'rate_limit')
    recordRouteFallback(first)
    recordRouteAttempt(second)
    recordRouteUsage(second, usage(100, 0.5))
    stop()

    expect(logins(ALL)).toEqual([
      expect.objectContaining({
        login: 'groq',
        attempts: 1,
        failures: 1,
        fallbacks: 1,
        costUsd: 0
      }),
      expect.objectContaining({
        login: 'groq-2',
        attempts: 1,
        failures: 0,
        inputTokens: 100,
        costUsd: 0.5
      })
    ])
    store.close()
  })

  // Catches the doctor's share of requests without a `prompt_cache_key` (#299) being wrong: a
  // request with a key not counted, one without counted, or a rejected one counted as keyless.
  test('counts the finished requests that sent a prompt_cache_key, and only those', () => {
    const store = openStatsStore(':memory:')
    const reads = { models: store.models }
    const stop = startStatsRecorder({ ...store, close: () => undefined }, { now: () => NOW })
    for (const [requestId, promptCacheKey] of [
      ['keyed-1', true],
      ['keyed-2', true],
      ['keyless', false]
    ] as const) {
      beginActiveRequest(
        {
          requestId,
          alias: null,
          model: 'alpha/one',
          stream: false,
          promptCacheKey,
          project: undefined,
          job: undefined
        },
        NOW - 1000
      ).end('ok', NOW)
    }
    recordRejectedRequest(
      { requestId: 'rejected', model: 'alpha/one', status: 400, startedAt: NOW },
      NOW
    )
    stop()

    expect(reads.models(ALL)).toEqual([
      expect.objectContaining({ model: 'alpha/one', requests: 3, promptCacheKeyRequests: 2 })
    ])
    store.close()
  })

  // Catches the doctor's no-path count reading nothing from real traffic: a failed request is
  // written with the status it was answered (502, 429), a client's own 400 is not counted, and a
  // stream that failed after its 200 carries none (#462 review).
  test('keeps a failed request’s status, so the no-path count sees real failures', () => {
    const store = openStatsStore(':memory:')
    const stop = startStatsRecorder({ ...store, close: () => undefined }, { now: () => NOW })
    const start = (requestId: string): ReturnType<typeof beginActiveRequest> =>
      beginActiveRequest(
        {
          requestId,
          alias: null,
          model: 'alpha/one',
          stream: false,
          promptCacheKey: false,
          project: undefined,
          job: undefined
        },
        NOW - 1000
      )
    start('no-path').settled('failed', NOW, 502)
    start('rate-limited').settled('failed', NOW, 429)
    start('too-long').settled('failed', NOW, 400)
    start('stream-failed').end('failed', NOW)
    start('fine').settled('ok', NOW, 200)
    stop()

    expect(store.noPathFailures(ALL)).toBe(2)
    store.close()
  })

  // Catches a store that fails a write failing the request that caused it, stopping the recorder
  // for good, or the batch being kept and written twice later.
  test('drops a batch the store refuses, and keeps recording on the next flush', () => {
    vi.useFakeTimers()
    const store = openStatsStore(':memory:')
    let refuse = true
    const flaky: StatsStore = {
      ...store,
      add: (batch: StatsBatch) => {
        if (refuse) throw new Error('disk full')
        store.add(batch)
      },
      close: () => undefined
    }
    const stop = startStatsRecorder(flaky, { now: () => NOW, flushMs: 1000 })
    recordRouteAttempt({
      alias: null,
      provider: 'alpha',
      model: 'alpha/dropped',
      project: null,
      job: null
    })
    vi.advanceTimersByTime(1000)
    refuse = false
    recordRouteAttempt({
      alias: null,
      provider: 'alpha',
      model: 'alpha/kept',
      project: null,
      job: null
    })
    vi.advanceTimersByTime(1000)

    // Written by the timer, before the stop.
    expect(store.models(ALL).map((model) => model.model)).toEqual(['alpha/kept'])
    stop()
    vi.useRealTimers()
    store.close()
  })

  // Catches a client flooding the file through rejected requests: any string it sends as the model
  // used to be kept whole, one row per distinct name per minute.
  test('cuts long rejected model names and files names past the limit as (other)', () => {
    const directory = mkdtempSync(join(tmpdir(), 'pi-switchboard-stats-'))
    directories.push(directory)
    const path = join(directory, 'stats.sqlite')
    const stop = startStatsRecorder(openStatsStore(path), { now: () => NOW })
    const rejected = (requestId: string, model: string): void => {
      recordRejectedRequest({ requestId, model, status: 404, startedAt: NOW }, NOW)
    }
    rejected('long', 'x'.repeat(5000))
    for (let nameIndex = 0; nameIndex < 30; nameIndex += 1) {
      rejected(`r${String(nameIndex)}`, `junk/${String(nameIndex)}`)
    }
    stop()

    const db = new DatabaseSync(path)
    const rows = db
      .prepare("SELECT model, requests FROM request_minutes WHERE outcome = 'rejected'")
      .all()
    db.close()
    const models = rows.map((row) => String(row['model']))
    // 20 names kept (the long one cut to 128), and the other 11 requests under one row.
    expect(models).toHaveLength(21)
    expect(models.every((model) => model.length <= 128)).toBe(true)
    expect(rows.find((row) => row['model'] === '(other)')?.['requests']).toBe(11)
  })

  // Catches a project's spend or requests filed under another project or none, traffic without a
  // project given a row, or a client adding project rows without limit (#366).
  test("files each project's requests and spend, and caps distinct projects a minute", () => {
    const store = openStatsStore(':memory:')
    const stop = startStatsRecorder({ ...store, close: () => undefined }, { now: () => NOW })
    const key = { alias: null, provider: 'alpha', model: 'alpha/one', project: 'j5', job: null }
    recordRouteUsage(key, usage(100, 0.5))
    recordRouteUsage({ ...key, project: null, job: null }, usage(7, 9))
    const finish = (
      requestId: string,
      project: string | undefined,
      outcome: 'ok' | 'failed'
    ): void => {
      beginActiveRequest(
        {
          requestId,
          alias: null,
          model: 'alpha/one',
          stream: false,
          promptCacheKey: false,
          project,
          job: undefined
        },
        NOW - 10
      ).end(outcome, NOW)
    }
    finish('j5-run', 'j5', 'failed')
    finish('unlabelled', undefined, 'ok')
    // j5 is the first of the minute's 50 projects: p0 to p48 are kept, p49 and p50 are not.
    for (let projectIndex = 0; projectIndex <= 50; projectIndex += 1) {
      finish(`p${String(projectIndex)}`, `p${String(projectIndex)}`, 'ok')
    }
    stop()

    const projects = store.projects(ALL)
    expect(projects.find((row) => row.project === 'j5')).toEqual({
      project: 'j5',
      requests: 1,
      failed: 1,
      inputTokens: 100,
      outputTokens: 10,
      cacheReadTokens: 5,
      cacheWriteTokens: 3,
      costUsd: 0.5
    })
    expect(projects).toHaveLength(51)
    expect(projects.find((row) => row.project === '(other)')?.requests).toBe(2)
    store.close()
  })

  // Catches the retention never running, so the file grows for ever, or running on the wrong
  // side and deleting the rows it should keep.
  test('prunes rows past the retention when it starts', () => {
    const store = openStatsStore(':memory:')
    const keep = { ...store, close: () => undefined }
    const row = (minute: number): StatsBatch => ({
      requests: [],
      attempts: [
        {
          minute,
          alias: '',
          provider: 'alpha',
          model: `alpha/${String(minute)}`,
          attempts: 1,
          failures: 0,
          fallbacks: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0
        }
      ],
      failures: [],
      projects: [],
      jobs: []
    })
    // One day of retention, at minute 5000: minute 5000 - 1440 is the first kept.
    store.add(row(5000 - 1441))
    store.add(row(5000 - 1440))
    startStatsRecorder(keep, { now: () => 5000 * 60_000, retentionDays: 1 })()

    expect(store.models(ALL).map((model) => model.model)).toEqual([`alpha/${String(5000 - 1440)}`])
    store.close()
  })

  // Catches an agent dir the proxy can't write to stopping the proxy, instead of running it
  // without stats, or doing so without the console's Requests table saying why (#266).
  test('runs without stats when the file cannot be opened, and says so in the console', () => {
    const directory = mkdtempSync(join(tmpdir(), 'pi-switchboard-stats-'))
    directories.push(directory)
    const notADirectory = join(directory, 'file')
    writeFileSync(notADirectory, '')
    vi.stubEnv('PI_SWITCHBOARD_AGENT_DIR', join(notADirectory, 'agent'))

    expect(recordStatsToFile()).toBeUndefined()
    expect(consoleEvents().at(-1)).toMatchObject({
      level: 'warning',
      text: expect.stringMatching(/^Stats are off: could not open .*pi-switchboard-stats\.sqlite$/u)
    })
  })
})

describe('the stats recorder: jobs (#403)', () => {
  // Catches a job's route events landing on the wrong login or model, a failure or 429 counted on
  // the wrong row, tokens dropped, or a request without a job leaking into a job's row.
  test('files each job row per login and model, with attempts, failures, 429s and tokens', () => {
    const store = openStatsStore(':memory:')
    const stop = startStatsRecorder({ ...store, close: () => undefined }, { now: () => NOW })
    const first = {
      alias: 'coding',
      provider: 'alpha',
      model: 'alpha/one',
      project: null,
      job: 'J1'
    }
    const second = { ...first, provider: 'beta', model: 'beta/two' }
    recordRouteAttempt(first)
    recordRouteFailure(first, 'rate_limit')
    recordRouteFailure(first, 'unavailable')
    recordRouteFallback(first)
    recordRouteAttempt(second)
    recordRouteUsage(second, usage(100, 0.5))
    recordRouteAttempt({ ...first, job: null })
    stop()

    expect(store.jobUsage('J1')).toEqual({
      job: 'J1',
      firstMinute: 1000,
      lastMinute: 1000,
      logins: [
        {
          login: 'alpha',
          model: 'alpha/one',
          attempts: 1,
          failures: 2,
          rateLimited: 1,
          fallbacks: 1,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0
        },
        {
          login: 'beta',
          model: 'beta/two',
          attempts: 1,
          failures: 0,
          rateLimited: 0,
          fallbacks: 0,
          inputTokens: 100,
          outputTokens: 10,
          cacheReadTokens: 5,
          cacheWriteTokens: 3,
          costUsd: 0.5
        }
      ]
    })
    store.close()
  })

  // Catches the cap on distinct jobs a minute not holding: the 101st job would get its own row
  // (an unbounded table a client can grow), or the 100 kept ones being filed under (other).
  test('files the 101st distinct job of a minute under (other)', () => {
    const store = openStatsStore(':memory:')
    const stop = startStatsRecorder({ ...store, close: () => undefined }, { now: () => NOW })
    for (let jobNumber = 1; jobNumber <= 101; jobNumber += 1) {
      recordRouteAttempt({
        alias: null,
        provider: 'alpha',
        model: 'alpha/one',
        project: null,
        job: `job-${String(jobNumber)}`
      })
    }
    stop()

    expect(store.jobUsage('job-100')?.logins[0]?.attempts).toBe(1)
    expect(store.jobUsage('job-101')).toBeUndefined()
    expect(store.jobUsage('(other)')?.logins[0]?.attempts).toBe(1)
    store.close()
  })
})
