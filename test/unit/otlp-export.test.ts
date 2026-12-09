/**
 * The usage export (#403): route events become OTLP/HTTP JSON log records on a local collector, in
 * batches, with drops counted and warned about, and never a header value in a log line.
 */

import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'

import type { Usage } from '@earendil-works/pi-ai'
import { resetSync } from '@logtape/logtape'
import { configureLogging } from '@proxy/logging'
import { clearLoginHealth, noteCredentialFailure, noteCredentialOk } from '@proxy/pi/login-health'
import {
  clearRouteTotals,
  type RouteKey,
  recordRouteFailure,
  recordRouteUsage
} from '@proxy/server/route-totals'
import { startUsageExport, stopUsageExports, type UsageExport } from '@proxy/stats/otlp-export'
import { isRecord } from '@proxy/utils/guards'
import { afterEach, describe, expect, test } from 'vite-plus/test'

import { freePort, listenOnLoopback, onRequestBody } from '../fixtures/local-server'

/** A fixed clock: 2023-11-14T22:13:20.123Z, in epoch milliseconds. */
const NOW_MS = 1_700_000_000_123
/** The same instant as OTLP's nanoseconds since the epoch. */
const NOW_NS = '1700000000123000000'
/** How often a test polls for a condition before it gives up. */
const POLL_MS = 5
/** How long a test waits for a condition before failing. */
const WAIT_TIMEOUT_MS = 3000
/** Records the size threshold sends at once. */
const BATCH_SIZE = 200
/** The buffer's capacity. */
const BUFFER_CAPACITY = 5000
/** A timer long enough that only the size threshold or stop can flush. */
const TIMER_NEVER_MS = 3_600_000
/** A timer short enough for a test to see its flush. */
const TIMER_FAST_MS = 10
/** A stand-in for a collector's API key: must never reach a log line. */
const SECRET_HEADER_VALUE = 'secret-key-7f3a'
/** The key that names a job, a project and an alias. */
const KEY_WITH_JOB: RouteKey = {
  alias: 'coding',
  provider: 'anthropic-2',
  model: 'anthropic/claude-x',
  project: 'j5',
  job: 'job-42'
}
/** Version reported on the resource, distinct from the package's. */
const TEST_VERSION = '9.9.9-test'
/** Instance ID reported on the resource. */
const TEST_INSTANCE = 'instance-x'
/** The collector's response for a healthy post. */
const OK_STATUS = 200
/** The collector's response when it fails. */
const FAILED_STATUS = 500

/** How the collector answers: healthy, failing, or never answering. */
type CollectorMode = 'ok' | 'fail' | 'hang'

/** One request the collector received. */
interface Post {
  /** The request path. */
  readonly path: string | undefined
  /** The request headers. */
  readonly headers: IncomingHttpHeaders
  /** The parsed JSON body. */
  readonly payload: unknown
}

/** A local collector and what it received. */
interface Collector {
  /** The collector's base URL. */
  readonly origin: string
  /** Every request, in arrival order. */
  readonly posts: Post[]
  /** How the collector answers; changed by a test. */
  mode: CollectorMode
  /** Closes the collector, dropping any held response. */
  close: () => Promise<void>
}

/** Log lines written during a test, as parsed records. */
let logs: Record<string, unknown>[] = []
/** Exports started by a test; stopped after it. */
const exports: UsageExport[] = []
/** Collectors started by a test; closed after it. */
const collectors: Collector[] = []

/**
 * Starts a local collector that records each post and answers by its `mode`.
 *
 * @returns the collector
 */
async function startCollector(): Promise<Collector> {
  const posts: Post[] = []
  const held: ServerResponse[] = []
  const state: { mode: CollectorMode } = { mode: 'ok' }
  const server = createServer((request, response) => {
    onRequestBody(request, (body) => {
      const payload: unknown = JSON.parse(body.toString())
      posts.push({ path: request.url, headers: request.headers, payload })
      if (state.mode === 'hang') {
        held.push(response)
        return
      }
      response.statusCode = state.mode === 'fail' ? FAILED_STATUS : OK_STATUS
      response.end('{}')
    })
  })
  const origin = await listenOnLoopback(server)
  const collector: Collector = {
    origin,
    posts,
    get mode() {
      return state.mode
    },
    set mode(mode: CollectorMode) {
      state.mode = mode
    },
    close: async () => {
      for (const response of held) response.destroy()
      server.closeAllConnections()
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve()
        })
      })
    }
  }
  collectors.push(collector)
  return collector
}

/**
 * Reads a field of an unknown JSON value.
 *
 * @param value - the value
 * @param key - the field's name
 * @returns the field, or `undefined` when the value is not an object or lacks it
 */
function field(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined
}

/**
 * Reads a JSON array, or an empty list when the value is not one.
 *
 * @param value - the value
 * @returns the array's items
 */
function listOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * Collects every log record the collector received, across its posts.
 *
 * @param posts - the collector's posts
 * @returns the log records, in arrival order
 */
function postedRecords(posts: readonly Post[]): unknown[] {
  return posts.flatMap((post) =>
    listOf(field(post.payload, 'resourceLogs')).flatMap((resource) =>
      listOf(field(resource, 'scopeLogs')).flatMap((scope) => listOf(field(scope, 'logRecords')))
    )
  )
}

/**
 * Turns an OTLP attribute list into a map from key to its typed value.
 *
 * @param attributes - the attribute list
 * @returns each attribute's value, by its key
 */
function attributeMap(attributes: unknown): Record<string, unknown> {
  const map: Record<string, unknown> = {}
  for (const attribute of listOf(attributes)) {
    const key = field(attribute, 'key')
    if (typeof key === 'string') map[key] = field(attribute, 'value')
  }
  return map
}

/**
 * Starts an export to a collector, with the test's fixed clock and version.
 *
 * @param endpoint - the collector's base URL
 * @param options - overrides for the export's options
 * @returns the running export
 */
function startTestExport(
  endpoint: string,
  options: { flushMs?: number; headers?: Record<string, string> } = {}
): UsageExport {
  const running = startUsageExport(
    { endpoint, ...(options.headers === undefined ? {} : { headers: options.headers }) },
    {
      serviceVersion: TEST_VERSION,
      instanceId: TEST_INSTANCE,
      now: () => NOW_MS,
      ...(options.flushMs === undefined ? {} : { flushMs: options.flushMs })
    }
  )
  exports.push(running)
  return running
}

/**
 * Waits until a condition holds, polling; fails after {@link WAIT_TIMEOUT_MS}.
 *
 * @param condition - what to wait for
 * @throws Error when the condition does not hold in time
 */
async function waitFor(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition not met in time')
    await sleep(POLL_MS)
  }
}

/**
 * A usage fixture: the tokens and cost pi reports for one upstream call.
 *
 * @param cost - the call's cost in US dollars
 * @returns the usage
 */
function usage(cost: number): Usage {
  return {
    input: 100,
    output: 20,
    cacheRead: 5,
    cacheWrite: 3,
    totalTokens: 128,
    cost: { input: cost, output: 0, cacheRead: 0, cacheWrite: 0, total: cost }
  }
}

/**
 * Captures the log lines the proxy writes at warning level or above.
 */
function captureWarnings(): void {
  logs = []
  configureLogging({
    level: 'warning',
    format: 'json',
    write: (line) => {
      const parsed: unknown = JSON.parse(line)
      if (isRecord(parsed)) logs.push(parsed)
    }
  })
}

/**
 * The drop counts the drop warnings carried, in the order they were logged.
 *
 * @returns each drop warning's count
 */
function dropWarnings(): number[] {
  return logs.flatMap((line) => {
    const message = field(line, 'message')
    const count = field(field(line, 'properties'), 'count')
    return typeof message === 'string' && message.includes('Dropped') && typeof count === 'number'
      ? [count]
      : []
  })
}

afterEach(async () => {
  for (const running of exports.splice(0)) await running.stop()
  for (const collector of collectors.splice(0)) await collector.close()
  clearRouteTotals()
  clearLoginHealth()
  resetSync()
})

describe('the usage export', () => {
  // Catches a usage record that loses its job, project, alias, login, model or tokens, or whose
  // OTLP shape is wrong (the attribute encoding, the resource, the path the collector sees).
  test('posts a usage event as an OTLP log record with its job, project, login and tokens', async () => {
    const collector = await startCollector()
    const running = startTestExport(collector.origin, {
      headers: { 'x-api-key': SECRET_HEADER_VALUE }
    })
    recordRouteUsage(KEY_WITH_JOB, usage(0.25))
    await running.stop()

    expect(collector.posts).toHaveLength(1)
    const [post] = collector.posts
    expect(post?.path).toBe('/v1/logs')
    expect(post?.headers['content-type']).toBe('application/json')
    expect(post?.headers['x-api-key']).toBe(SECRET_HEADER_VALUE)
    const resource = attributeMap(
      field(field(listOf(field(post?.payload, 'resourceLogs'))[0], 'resource'), 'attributes')
    )
    expect(resource).toEqual({
      'service.name': { stringValue: 'pi-switchboard' },
      'service.version': { stringValue: TEST_VERSION },
      'service.instance.id': { stringValue: TEST_INSTANCE }
    })
    const [record] = postedRecords(collector.posts)
    expect(field(record, 'timeUnixNano')).toBe(NOW_NS)
    expect(field(record, 'severityText')).toBe('INFO')
    expect(field(field(record, 'body'), 'stringValue')).toBe('usage')
    expect(attributeMap(field(record, 'attributes'))).toEqual({
      'switchboard.event': { stringValue: 'usage' },
      'switchboard.job': { stringValue: 'job-42' },
      'switchboard.project': { stringValue: 'j5' },
      'switchboard.alias': { stringValue: 'coding' },
      'switchboard.login': { stringValue: 'anthropic-2' },
      'switchboard.model': { stringValue: 'anthropic/claude-x' },
      'gen_ai.usage.input_tokens': { intValue: '100' },
      'gen_ai.usage.output_tokens': { intValue: '20' },
      'switchboard.cache_read_tokens': { intValue: '5' },
      'switchboard.cache_write_tokens': { intValue: '3' },
      'switchboard.cost_usd': { doubleValue: 0.25 }
    })
  })

  // Catches a job-less request being tagged with a job, or a failure carrying usage fields it has
  // none of: the attributes of a record follow the event that made it.
  test('leaves the job out of a job-less record and tags a failure with its class', async () => {
    const collector = await startCollector()
    const running = startTestExport(collector.origin)
    const jobless: RouteKey = { ...KEY_WITH_JOB, job: null, project: null, alias: null }
    recordRouteUsage(jobless, usage(0.1))
    recordRouteFailure(KEY_WITH_JOB, 'rate_limit')
    await running.stop()

    const [usageRecord, failureRecord] = postedRecords(collector.posts)
    const usageAttributes = attributeMap(field(usageRecord, 'attributes'))
    expect(Object.keys(usageAttributes)).not.toContain('switchboard.job')
    expect(Object.keys(usageAttributes)).not.toContain('switchboard.alias')
    expect(Object.keys(usageAttributes)).not.toContain('switchboard.project')
    expect(field(failureRecord, 'severityText')).toBe('WARN')
    expect(attributeMap(field(failureRecord, 'attributes'))).toEqual({
      'switchboard.event': { stringValue: 'failure' },
      'switchboard.job': { stringValue: 'job-42' },
      'switchboard.project': { stringValue: 'j5' },
      'switchboard.alias': { stringValue: 'coding' },
      'switchboard.login': { stringValue: 'anthropic-2' },
      'switchboard.model': { stringValue: 'anthropic/claude-x' },
      'switchboard.failure_class': { stringValue: 'rate_limit' }
    })
  })

  // Catches a dead login no collector hears of (#484): the first failure sends one ERROR record
  // with the login and reason, repeats send none, and working again sends one INFO record.
  test('posts a login.failing record when a login starts failing and login.working when it recovers', async () => {
    const collector = await startCollector()
    const running = startTestExport(collector.origin)
    noteCredentialOk('anthropic-3', NOW_MS - 1)
    noteCredentialFailure('anthropic-3', 'OAuth refresh failed', NOW_MS)
    noteCredentialFailure('anthropic-3', 'OAuth refresh failed', NOW_MS + 1)
    noteCredentialOk('anthropic-3', NOW_MS + 2)
    await running.stop()

    const [failing, working, ...rest] = postedRecords(collector.posts)
    expect(rest).toEqual([])
    expect(field(failing, 'severityText')).toBe('ERROR')
    expect(field(field(failing, 'body'), 'stringValue')).toBe('login.failing')
    expect(attributeMap(field(failing, 'attributes'))).toEqual({
      'switchboard.event': { stringValue: 'login.failing' },
      'switchboard.login': { stringValue: 'anthropic-3' },
      'switchboard.reason': { stringValue: 'OAuth refresh failed' }
    })
    expect(field(working, 'severityText')).toBe('INFO')
    expect(attributeMap(field(working, 'attributes'))).toEqual({
      'switchboard.event': { stringValue: 'login.working' },
      'switchboard.login': { stringValue: 'anthropic-3' }
    })
  })

  // Catches a batch that waits for the timer, or one that ignores the size threshold: the 200th
  // record goes out on its own, with the export's timer far away.
  test('posts a full batch at the size threshold without waiting for the timer', async () => {
    const collector = await startCollector()
    const running = startTestExport(collector.origin, { flushMs: TIMER_NEVER_MS })
    for (let recordIndex = 0; recordIndex < BATCH_SIZE; recordIndex += 1) {
      recordRouteUsage(KEY_WITH_JOB, usage(0.01))
    }
    await waitFor(() => collector.posts.length === 1)
    expect(postedRecords(collector.posts)).toHaveLength(BATCH_SIZE)
    await running.stop()
  })

  // Catches a queue that never flushes on the timer: a record sent alone goes out when the
  // interval fires, not only at shutdown.
  test('posts queued records when the flush timer fires', async () => {
    const collector = await startCollector()
    startTestExport(collector.origin, { flushMs: TIMER_FAST_MS })
    recordRouteUsage(KEY_WITH_JOB, usage(0.01))
    await waitFor(() => collector.posts.length === 1)
    expect(postedRecords(collector.posts)).toHaveLength(1)
  })

  // Catches a collector refusing records dropped without a word: the count and the status reach
  // the warning, and the warning names no header value.
  test('warns with the dropped count and HTTP status when the collector answers 500', async () => {
    captureWarnings()
    const collector = await startCollector()
    collector.mode = 'fail'
    const running = startTestExport(collector.origin, {
      headers: { 'x-api-key': SECRET_HEADER_VALUE }
    })
    for (let recordIndex = 0; recordIndex < 3; recordIndex += 1) {
      recordRouteUsage(KEY_WITH_JOB, usage(0.01))
    }
    await running.stop()

    expect(JSON.stringify(logs)).toContain('Dropped 3 usage records')
    expect(JSON.stringify(logs)).toContain('HTTP 500')
    expect(JSON.stringify(logs)).not.toContain(SECRET_HEADER_VALUE)
  })

  // Catches an unreachable collector that drops silently: the error code names the cause and the
  // count is still reported.
  test('warns with the dropped count and the error code when the collector is unreachable', async () => {
    captureWarnings()
    const port = await freePort()
    const running = startTestExport(`http://127.0.0.1:${String(port)}`)
    recordRouteUsage(KEY_WITH_JOB, usage(0.01))
    recordRouteUsage(KEY_WITH_JOB, usage(0.01))
    await running.stop()

    expect(JSON.stringify(logs)).toContain('Dropped 2 usage records')
    expect(JSON.stringify(logs)).toContain('ECONNREFUSED')
  })

  // Catches an unbounded queue: with a collector that never answers, records past the cap are
  // dropped and counted, and the process's memory stays bounded.
  test('drops and counts the records past the buffer cap while a post is held', async () => {
    captureWarnings()
    const collector = await startCollector()
    collector.mode = 'hang'
    const running = startTestExport(collector.origin, { flushMs: TIMER_NEVER_MS })
    const extra = 7
    const total = BATCH_SIZE + BUFFER_CAPACITY + extra
    for (let recordIndex = 0; recordIndex < total; recordIndex += 1) {
      recordRouteUsage(KEY_WITH_JOB, usage(0.01))
    }
    await running.stop()
    // The first batch is held in flight. The buffer keeps its capacity and the overflow is dropped
    // as it arrives; stop counts what it could not send. Every drop is reported, in some warning.
    const reported = dropWarnings().reduce((sum, warned) => sum + warned, 0)
    expect(reported).toBe(extra + BUFFER_CAPACITY)
  })

  // Catches a warning sent for every drop rather than once a minute: drops inside the minute are
  // held and reported when the minute allows, and nothing is lost on the way out.
  test('warns at most once a minute, with the drops counted since', async () => {
    captureWarnings()
    const collector = await startCollector()
    collector.mode = 'fail'
    const clock = { now: NOW_MS }
    const running = startUsageExport(
      { endpoint: collector.origin },
      {
        serviceVersion: TEST_VERSION,
        now: () => clock.now,
        flushMs: TIMER_FAST_MS
      }
    )
    exports.push(running)

    recordRouteUsage(KEY_WITH_JOB, usage(0.01))
    await waitFor(() => dropWarnings().length === 1)

    // A drop within the minute is counted but not yet warned about, however many ticks pass.
    clock.now = NOW_MS + 30_000
    recordRouteUsage(KEY_WITH_JOB, usage(0.01))
    await waitFor(() => collector.posts.length === 2)
    await sleep(TIMER_FAST_MS * 5)
    expect(dropWarnings()).toEqual([1])

    // Past the minute, the timer reports the held drop.
    clock.now = NOW_MS + 61_000
    await waitFor(() => dropWarnings().length === 2)
    expect(dropWarnings()).toEqual([1, 1])

    // A drop after that is held until stop reports what is left.
    recordRouteUsage(KEY_WITH_JOB, usage(0.01))
    await running.stop()
    expect(dropWarnings().reduce((sum, warned) => sum + warned, 0)).toBe(3)
  })
})

describe('ending the usage export on exit', () => {
  // Catches the forced exit (#406) losing the records of requests still running: the server's
  // `close` never comes then, so every exit ends the exports itself, sending what is queued.
  test('stopUsageExports sends what is queued and ends every running export', async () => {
    const collector = await startCollector()
    startTestExport(collector.origin, { flushMs: TIMER_NEVER_MS })
    recordRouteUsage(KEY_WITH_JOB, usage(0.01))

    await stopUsageExports()
    recordRouteUsage(KEY_WITH_JOB, usage(0.01))
    await sleep(TIMER_FAST_MS)

    expect(postedRecords(collector.posts)).toHaveLength(1)
  })
})

describe('the clear-text warning', () => {
  // Catches a collector's API key sent across the network in clear text without a word, or the
  // warning raised for a loopback collector or one with no headers.
  test.each([
    ['http beyond this machine, with headers', 'http://10.0.0.5:4318', true, 1],
    ['http on loopback, with headers', 'http://127.0.0.1:4318', true, 0],
    ['https beyond this machine, with headers', 'https://collector.example:4318', true, 0],
    ['http beyond this machine, without headers', 'http://10.0.0.5:4318', false, 0]
  ])('%s', async (_case, endpoint, withHeaders, expected) => {
    captureWarnings()
    const running = startTestExport(endpoint, {
      flushMs: TIMER_NEVER_MS,
      ...(withHeaders ? { headers: { 'x-api-key': SECRET_HEADER_VALUE } } : {})
    })
    await running.stop()

    const warned = logs.filter((line) => String(field(line, 'message')).includes('plain http'))
    expect({
      warned: warned.length,
      leaked: JSON.stringify(logs).includes(SECRET_HEADER_VALUE)
    }).toEqual({
      warned: expected,
      leaked: false
    })
  })
})
