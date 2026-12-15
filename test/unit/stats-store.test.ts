import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import type { ProjectMinute } from '@proxy/stats/project-store'
import {
  type AttemptMinute,
  openStatsStore,
  type RequestMinute,
  type StatsStore
} from '@proxy/stats/store'
import { afterEach, describe, expect, test } from 'vite-plus/test'

/** Stores opened by a test, closed after it. */
const opened: StatsStore[] = []
/** Directories made by a test, removed after it. */
const directories: string[] = []
/** Schema version 1's tables, as pi-switchboard 0.4.0 created them, before the first migration. */
const V1_SCHEMA = `
CREATE TABLE request_minutes (
  minute INTEGER NOT NULL,
  alias TEXT NOT NULL,
  model TEXT NOT NULL,
  outcome TEXT NOT NULL,
  status INTEGER NOT NULL,
  requests INTEGER NOT NULL,
  duration_ms_total INTEGER NOT NULL,
  duration_ms_max INTEGER NOT NULL,
  first_event_ms_total INTEGER NOT NULL,
  first_event_count INTEGER NOT NULL,
  PRIMARY KEY (minute, alias, model, outcome, status)
) WITHOUT ROWID;
CREATE TABLE attempt_minutes (
  minute INTEGER NOT NULL,
  alias TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  failures INTEGER NOT NULL,
  fallbacks INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL,
  cost_usd REAL NOT NULL,
  PRIMARY KEY (minute, alias, model)
) WITHOUT ROWID;
CREATE TABLE failure_minutes (
  minute INTEGER NOT NULL,
  model TEXT NOT NULL,
  failure_class TEXT NOT NULL,
  failures INTEGER NOT NULL,
  PRIMARY KEY (minute, model, failure_class)
) WITHOUT ROWID;
`

afterEach(() => {
  for (const store of opened.splice(0)) store.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/**
 * Opens a store that lives in memory for one test.
 *
 * @returns the store
 */
function memoryStore(): StatsStore {
  const store = openStatsStore(':memory:')
  opened.push(store)
  return store
}

/**
 * Builds one minute's finished requests, zero except for the given fields.
 *
 * @param fields - the minute, route, outcome and any counts
 * @returns the row
 */
function requestRow(
  fields: Partial<RequestMinute> & Pick<RequestMinute, 'minute' | 'model'>
): RequestMinute {
  return {
    alias: '',
    outcome: 'ok',
    status: 0,
    requests: 1,
    durationMsTotal: 0,
    durationMsMax: 0,
    firstEventMsTotal: 0,
    firstEventCount: 0,
    promptCacheKeyRequests: 0,
    ...fields
  }
}

/**
 * Builds one minute's attempts, zero except for the given fields.
 *
 * @param fields - the minute, route and any counts
 * @returns the row
 */
function attemptRow(
  fields: Partial<AttemptMinute> & Pick<AttemptMinute, 'minute' | 'model'>
): AttemptMinute {
  return {
    alias: '',
    provider: fields.model.split('/')[0] ?? '',
    attempts: 1,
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

/**
 * Builds one minute of the project `j5`: one request, no tokens, unless fields say otherwise.
 *
 * @param fields - the minute and any counts
 * @returns the row
 */
function projectRow(fields: Partial<ProjectMinute> & Pick<ProjectMinute, 'minute'>): ProjectMinute {
  return {
    project: 'j5',
    requests: 1,
    failed: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    ...fields
  }
}

describe('the stats store', () => {
  // Catches a second batch for the same minute and route replacing the first instead of adding to
  // it, or the slowest time being summed instead of kept as the largest.
  test('adds batches for the same minute and route together', () => {
    const store = memoryStore()
    const row = requestRow({ minute: 10, model: 'a/m', durationMsTotal: 100, durationMsMax: 100 })
    store.add({ requests: [row], attempts: [], failures: [], projects: [], jobs: [] })
    store.add({
      requests: [{ ...row, durationMsTotal: 300, durationMsMax: 300 }],
      attempts: [],
      failures: [],
      projects: [],
      jobs: []
    })

    expect(store.models({ fromMinute: 0, toMinute: 60 })).toEqual([
      expect.objectContaining({ model: 'a/m', requests: 2, averageMs: 200, slowestMs: 300 })
    ])
  })

  // Catches a timeline with gaps where nothing happened (a chart would squash time), buckets on the
  // wrong minutes, or rows outside the range counted.
  test('counts requests per bucket, with empty buckets filled in', () => {
    const store = memoryStore()
    store.add({
      requests: [
        requestRow({ minute: 100, model: 'a/m', requests: 2 }),
        requestRow({ minute: 104, model: 'a/m', outcome: 'failed' }),
        requestRow({ minute: 111, model: '', outcome: 'rejected', status: 401, requests: 3 }),
        requestRow({ minute: 120, model: 'a/m', requests: 9 })
      ],
      attempts: [],
      failures: [],
      projects: [],
      jobs: []
    })

    expect(store.timeline({ fromMinute: 100, toMinute: 120 }, 5)).toEqual([
      { minute: 100, requests: 3, failed: 1, rejected: 0 },
      { minute: 105, requests: 0, failed: 0, rejected: 0 },
      { minute: 110, requests: 3, failed: 0, rejected: 3 },
      { minute: 115, requests: 0, failed: 0, rejected: 0 }
    ])
  })

  // Catches a model's numbers mixing in rejected requests (which never reached it), averages taken
  // over the wrong count, or tokens and cost from its attempts left out or put on another model.
  test('adds up each model: requests, timings, tokens and cost', () => {
    const store = memoryStore()
    store.add({
      requests: [
        requestRow({
          minute: 1,
          model: 'a/fast',
          requests: 4,
          durationMsTotal: 2000,
          durationMsMax: 900,
          firstEventMsTotal: 600,
          firstEventCount: 3
        }),
        requestRow({ minute: 2, model: 'a/fast', outcome: 'left', durationMsTotal: 100 }),
        requestRow({ minute: 2, model: 'a/fast', outcome: 'rejected', status: 404, requests: 7 }),
        requestRow({ minute: 3, model: 'b/slow', outcome: 'failed', durationMsTotal: 5000 })
      ],
      attempts: [
        attemptRow({ minute: 1, model: 'a/fast', attempts: 5, inputTokens: 1000, costUsd: 0.5 }),
        attemptRow({
          minute: 2,
          model: 'a/fast',
          alias: 'coding',
          cacheReadTokens: 40,
          cacheWriteTokens: 15,
          costUsd: 0.25
        }),
        attemptRow({ minute: 3, model: 'b/slow', fallbacks: 1, outputTokens: 7 }),
        attemptRow({ minute: 3, model: 'c/refused', failures: 1 })
      ],
      failures: [],
      projects: [],
      jobs: []
    })

    expect(store.models({ fromMinute: 0, toMinute: 10 })).toEqual([
      {
        model: 'a/fast',
        requests: 5,
        promptCacheKeyRequests: 0,
        failed: 0,
        left: 1,
        averageMs: 420,
        slowestMs: 900,
        averageFirstEventMs: 200,
        attempts: 6,
        fallbacks: 0,
        inputTokens: 1000,
        outputTokens: 0,
        cacheReadTokens: 40,
        cacheWriteTokens: 15,
        coldCacheWriteTokens: 0,
        costUsd: 0.75
      },
      expect.objectContaining({
        model: 'b/slow',
        requests: 1,
        failed: 1,
        fallbacks: 1,
        outputTokens: 7
      }),
      // Only attempted (every attempt failed and the chain moved on): no finished request of its own.
      expect.objectContaining({
        model: 'c/refused',
        requests: 0,
        averageMs: undefined,
        attempts: 1
      })
    ])
  })

  // Catches failures by class or rejections by status miscounted, or listed in no useful order.
  test('adds up failures by class and rejected requests by status, most first', () => {
    const store = memoryStore()
    store.add({
      requests: [
        requestRow({ minute: 1, model: '', outcome: 'rejected', status: 401 }),
        requestRow({ minute: 2, model: 'x/y', outcome: 'rejected', status: 404, requests: 3 })
      ],
      attempts: [],
      failures: [
        { minute: 1, model: 'a/m', failureClass: 'timeout', failures: 1 },
        { minute: 1, model: 'a/m', failureClass: 'rate_limit', failures: 2 },
        { minute: 2, model: 'b/m', failureClass: 'rate_limit', failures: 1 }
      ],
      projects: [],
      jobs: []
    })

    expect(store.errors({ fromMinute: 0, toMinute: 10 })).toEqual({
      failures: [
        { failureClass: 'rate_limit', count: 3 },
        { failureClass: 'timeout', count: 1 }
      ],
      rejected: [
        { status: 404, count: 3 },
        { status: 401, count: 1 }
      ]
    })
  })

  // Catches the retention deleting rows it should keep, or keeping old ones in any table.
  test('prunes every table before a minute, and keeps that minute', () => {
    const store = memoryStore()
    store.add({
      requests: [requestRow({ minute: 5, model: 'a/m' }), requestRow({ minute: 6, model: 'a/m' })],
      attempts: [attemptRow({ minute: 5, model: 'a/m' }), attemptRow({ minute: 6, model: 'a/m' })],
      failures: [
        { minute: 5, model: 'a/m', failureClass: 'timeout', failures: 1 },
        { minute: 6, model: 'a/m', failureClass: 'timeout', failures: 1 }
      ],
      projects: [projectRow({ minute: 5 }), projectRow({ minute: 6 })],
      jobs: []
    })
    store.prune(6)

    expect(store.models({ fromMinute: 0, toMinute: 10 })).toEqual([
      expect.objectContaining({ requests: 1, attempts: 1 })
    ])
    expect(store.errors({ fromMinute: 0, toMinute: 10 }).failures).toEqual([
      { failureClass: 'timeout', count: 1 }
    ])
    expect(store.projects({ fromMinute: 0, toMinute: 10 })).toEqual([
      expect.objectContaining({ project: 'j5', requests: 1 })
    ])
  })

  // Catches stats that don't survive a restart (the point of the file), or a file from a newer
  // proxy being written over instead of refused.
  test('keeps its counts across a reopen, and refuses a newer schema', () => {
    const directory = mkdtempSync(join(tmpdir(), 'pi-switchboard-stats-'))
    directories.push(directory)
    const path = join(directory, 'stats.sqlite')
    const first = openStatsStore(path)
    first.add({
      requests: [requestRow({ minute: 1, model: 'a/m' })],
      attempts: [],
      failures: [],
      projects: [],
      jobs: []
    })
    first.close()

    const second = openStatsStore(path)
    opened.push(second)
    expect(second.models({ fromMinute: 0, toMinute: 10 })).toEqual([
      expect.objectContaining({ model: 'a/m', requests: 1 })
    ])
    second.close()

    const newer = new DatabaseSync(path)
    newer.exec('PRAGMA user_version = 99')
    newer.close()
    expect(() => openStatsStore(path)).toThrow(/newer than this pi-switchboard's \(5\): upgrade/)
    expect(() => openStatsStore(path, { readOnly: true })).toThrow(/upgrade/)
  })

  // Catches the migrations (#299, #366) losing an existing file's rows, leaving a new column or
  // table out (every later write would fail), or not recording the new version (they would run
  // again).
  test('migrates a version 1 file in place, keeping its rows', () => {
    const directory = mkdtempSync(join(tmpdir(), 'pi-switchboard-stats-'))
    directories.push(directory)
    const path = join(directory, 'stats.sqlite')
    const v1 = new DatabaseSync(path)
    v1.exec(V1_SCHEMA)
    v1.exec(`INSERT INTO request_minutes VALUES (1, 'coding', 'a/m', 'ok', 0, 4, 400, 200, 0, 0)`)
    v1.exec('PRAGMA user_version = 1')
    v1.close()
    // Read-only, nothing is migrated: the doctor says to start the proxy instead.
    expect(() => openStatsStore(path, { readOnly: true })).toThrow(/older.*start the proxy/)

    const store = openStatsStore(path)
    opened.push(store)
    store.add({
      requests: [
        requestRow({ minute: 1, alias: 'coding', model: 'a/m', promptCacheKeyRequests: 1 })
      ],
      attempts: [],
      failures: [],
      projects: [projectRow({ minute: 1 })],
      jobs: []
    })

    expect(store.models({ fromMinute: 0, toMinute: 10 })).toEqual([
      expect.objectContaining({
        model: 'a/m',
        requests: 5,
        promptCacheKeyRequests: 1,
        averageMs: 80
      })
    ])
    expect(store.projects({ fromMinute: 0, toMinute: 10 })).toEqual([
      expect.objectContaining({ project: 'j5', requests: 1 })
    ])
    const check = new DatabaseSync(path, { readOnly: true })
    expect(check.prepare('PRAGMA user_version').get()).toEqual({ user_version: 5 })
    check.close()
  })

  // Catches the 3 → 4 migration (#403) dropping a version 3 file's rows, or not adding the job
  // table, so the recorder's job writes would fail on every flush.
  test('migrates a version 3 file to the current version, keeping its rows', () => {
    const directory = mkdtempSync(join(tmpdir(), 'pi-switchboard-stats-'))
    directories.push(directory)
    const path = join(directory, 'stats.sqlite')
    const current = openStatsStore(path)
    current.add({
      requests: [],
      attempts: [],
      failures: [],
      projects: [projectRow({ minute: 1 })],
      jobs: []
    })
    current.close()
    // A version 3 file: the same tables, without the job table.
    const v3 = new DatabaseSync(path)
    v3.exec('DROP TABLE job_minutes')
    v3.exec('PRAGMA user_version = 3')
    v3.close()

    const store = openStatsStore(path)
    opened.push(store)
    store.add({
      requests: [],
      attempts: [],
      failures: [],
      projects: [],
      jobs: [
        {
          minute: 2,
          job: 'job-a',
          login: 'alpha',
          model: 'alpha/one',
          attempts: 1,
          failures: 0,
          rateLimited: 0,
          fallbacks: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0
        }
      ]
    })

    expect(store.projects({ fromMinute: 0, toMinute: 10 })).toEqual([
      expect.objectContaining({ project: 'j5', requests: 1 })
    ])
    expect(store.jobUsage('job-a')).toEqual(expect.objectContaining({ job: 'job-a' }))
    const check = new DatabaseSync(path, { readOnly: true })
    expect(check.prepare('PRAGMA user_version').get()).toEqual({ user_version: 5 })
    check.close()
  })

  // Catches two proxies starting on one older file: both read version 1 before either locks it,
  // and the second ran the migration the first had just committed (`duplicate column`), so that
  // proxy lost its stats (#328 review). The other proxy is a child process holding the write lock
  // while it migrates; this one reads the version, waits for the lock, and must not migrate again.
  // The child holds the lock for half a second, past the 250 ms a recorded write waits: opening
  // must wait longer, or a slow migration elsewhere (a loaded CI runner) costs this proxy its stats.
  test('opens a file another process migrated while it waited', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'pi-switchboard-stats-'))
    directories.push(directory)
    const path = join(directory, 'stats.sqlite')
    const v1 = new DatabaseSync(path)
    v1.exec(V1_SCHEMA)
    v1.exec('PRAGMA user_version = 1')
    // A proxy's file is in WAL mode, so a reader isn't blocked by the other proxy's lock.
    v1.exec('PRAGMA journal_mode = WAL')
    v1.close()
    const otherProxy = [
      "const { DatabaseSync } = require('node:sqlite')",
      `const db = new DatabaseSync(${JSON.stringify(path)})`,
      "db.exec('BEGIN IMMEDIATE')",
      "process.stdout.write('locked\\n')",
      'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)',
      "db.exec('ALTER TABLE request_minutes ADD COLUMN prompt_cache_key_requests INTEGER NOT NULL DEFAULT 0')",
      "db.exec('PRAGMA user_version = 2')",
      "db.exec('COMMIT')"
    ].join(';')
    const child = spawn(process.execPath, ['-e', otherProxy], {
      stdio: ['ignore', 'pipe', 'inherit']
    })
    await once(child.stdout, 'data')

    const store = openStatsStore(path)
    opened.push(store)
    const [exitCode] = await once(child, 'exit')

    expect(exitCode).toBe(0)
    expect(store.models({ fromMinute: 0, toMinute: 10 })).toEqual([])
  })

  // Catches the doctor's read-only store writing to the file, leaving files beside it (a reader
  // of a closed WAL file would create `-wal` and `-shm`), or missing rows a running proxy wrote.
  test('reads a file read-only, beside a writer or alone, and writes nothing', () => {
    const directory = mkdtempSync(join(tmpdir(), 'pi-switchboard-stats-'))
    directories.push(directory)
    const path = join(directory, 'stats.sqlite')
    const writer = openStatsStore(path)
    writer.add({
      requests: [requestRow({ minute: 1, model: 'a/m' })],
      attempts: [],
      failures: [],
      projects: [],
      jobs: []
    })
    const whileWriting = openStatsStore(path, { readOnly: true })
    expect(whileWriting.models({ fromMinute: 0, toMinute: 10 })).toEqual([
      expect.objectContaining({ model: 'a/m', requests: 1 })
    ])
    whileWriting.close()
    writer.close()
    const files = readdirSync(directory)

    const reader = openStatsStore(path, { readOnly: true })
    opened.push(reader)
    expect(reader.models({ fromMinute: 0, toMinute: 10 })).toEqual([
      expect.objectContaining({ model: 'a/m', requests: 1 })
    ])
    expect(() => {
      reader.add({
        requests: [requestRow({ minute: 2, model: 'a/m' })],
        attempts: [],
        failures: [],
        projects: [],
        jobs: []
      })
    }).toThrow(/readonly/i)
    reader.close()
    expect(readdirSync(directory)).toEqual(files)
  })

  // Catches docs/caching.md's `cold_pct` numerator summed over the wrong rows: only the writes of
  // a minute and route that wrote more than it read are cold.
  test('adds up the cache writes made in minutes that wrote more than they read', () => {
    const store = memoryStore()
    store.add({
      requests: [],
      attempts: [
        attemptRow({ minute: 1, model: 'a/m', cacheReadTokens: 10, cacheWriteTokens: 300 }),
        attemptRow({ minute: 2, model: 'a/m', cacheReadTokens: 500, cacheWriteTokens: 100 }),
        attemptRow({
          minute: 2,
          model: 'a/m',
          alias: 'x',
          cacheReadTokens: 0,
          cacheWriteTokens: 50
        })
      ],
      failures: [],
      projects: [],
      jobs: []
    })

    expect(store.models({ fromMinute: 0, toMinute: 10 })).toEqual([
      expect.objectContaining({ cacheWriteTokens: 450, coldCacheWriteTokens: 350 })
    ])
  })

  // Catches a write that waits seconds for another connection's lock: node:sqlite waits on the
  // thread that serves requests, so a long wait would stall every request in flight.
  test('gives up a write quickly when another connection holds the lock', () => {
    const directory = mkdtempSync(join(tmpdir(), 'pi-switchboard-stats-'))
    directories.push(directory)
    const path = join(directory, 'stats.sqlite')
    const store = openStatsStore(path)
    opened.push(store)
    const other = new DatabaseSync(path)
    other.exec('BEGIN IMMEDIATE')
    const started = performance.now()

    expect(() => {
      store.add({
        requests: [requestRow({ minute: 1, model: 'a/m' })],
        attempts: [],
        failures: [],
        projects: [],
        jobs: []
      })
    }).toThrow(/locked|busy/i)
    expect(performance.now() - started).toBeLessThan(2000)
    other.exec('ROLLBACK')
    other.close()
  })
})
