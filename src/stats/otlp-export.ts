/**
 * The opt-in export of usage records (#403): each upstream call's usage and each failed attempt
 * sent to an OTLP collector the operator runs, as OTLP/HTTP JSON log records.
 *
 * @remarks
 * The exporter listens to the route totals ({@link onRouteTotalsChange}) and queues one log record
 * per `usage` and `failure` event. A record carries the job, project, alias, login, model, tokens,
 * cache tokens and cost of that event, and never message content, tool arguments or a credential.
 * It also listens to the logins' credential health ({@link onLoginHealthChange}, #484) and queues
 * a `login.failing` record (ERROR) when a login starts failing and a `login.working` record (INFO)
 * when it works again, with the login and, for a failure, the summary a response may carry, so a
 * collector can alert on a dead login.
 * The header values in the config are sent with each post and never logged.
 *
 * Policy: a request never waits for the export. Records queue in a buffer of
 * {@link BUFFER_CAPACITY}; when it is full the incoming record is the one dropped, which keeps the
 * queued records in order and the memory bounded. Records go out in batches of {@link BATCH_SIZE},
 * one POST at a time, when the buffer reaches a batch or on the timer ({@link FLUSH_INTERVAL_MS}).
 * A batch the collector refuses or cannot be reached for is dropped, not retried, so an outage
 * cannot pile up. Every drop is counted, and a warning names the count and the collector's HTTP
 * status or error code at most once a minute. The warning never names the URL or the headers.
 *
 * @packageDocumentation
 */

import { isLoopbackHost } from '@proxy/config/schema'
import type { OtlpExportConfig } from '@proxy/config/usage-export-schema'
import { proxyLogger } from '@proxy/logging'
import { type LoginHealthChange, onLoginHealthChange } from '@proxy/pi/login-health'
import { onRouteTotalsChange, type RouteEvent, type RouteKey } from '@proxy/server/route-totals'
import { errorCode, isRecord } from '@proxy/utils/guards'

/** Logger for the usage export (`stats` category). */
const exportLogger = proxyLogger('stats')

/** Records per POST, and the buffer's size at which a flush starts without waiting for the timer. */
const BATCH_SIZE = 200
/** Most records held at once; a record past it is dropped and counted. */
const BUFFER_CAPACITY = 5000
/** How often the buffer is flushed, when it holds records. */
const FLUSH_INTERVAL_MS = 5000
/** How long one POST may take before it is abandoned and its batch dropped. */
const POST_TIMEOUT_MS = 10_000
/** How long a stop may spend on its last flush, so a stopping proxy is not held up. */
const SHUTDOWN_FLUSH_TIMEOUT_MS = 2000
/** The least time between two drop warnings. */
const WARN_INTERVAL_MS = 60_000
/** Nanoseconds in a millisecond: OTLP times are nanoseconds since the epoch. */
const NS_PER_MS = 1_000_000n

/** The service name on the resource, and the instrumentation scope's name. */
const SERVICE_NAME = 'pi-switchboard'
/** The OTLP/HTTP logs path, appended to the configured endpoint. */
const LOGS_PATH = '/v1/logs'
/**
 * OpenTelemetry severity for a usage record (INFO), a failed attempt (WARN), a login that starts
 * failing (ERROR) and one that works again (INFO).
 */
const SEVERITY = {
  usage: { number: 9, text: 'INFO' },
  failure: { number: 13, text: 'WARN' },
  failing: { number: 17, text: 'ERROR' },
  working: { number: 9, text: 'INFO' }
} as const

/** An OTLP JSON `AnyValue`: 64-bit integers are strings in the JSON encoding. */
type AnyValue =
  | { readonly stringValue: string }
  | { readonly intValue: string }
  | { readonly doubleValue: number }

/** One OTLP attribute. */
interface OtlpAttribute {
  readonly key: string
  readonly value: AnyValue
}

/** One OTLP JSON log record. */
interface OtlpLogRecord {
  readonly timeUnixNano: string
  readonly observedTimeUnixNano: string
  readonly severityNumber: number
  readonly severityText: string
  readonly body: { readonly stringValue: string }
  readonly attributes: readonly OtlpAttribute[]
}

/** A route event the export records: a usage or a failure. */
type ExportedRouteEvent = Extract<RouteEvent, { kind: 'usage' | 'failure' }>

/**
 * A string attribute.
 *
 * @param key - the attribute's name
 * @param value - its text
 * @returns the attribute
 */
function stringAttribute(key: string, value: string): OtlpAttribute {
  return { key, value: { stringValue: value } }
}

/**
 * An integer attribute, encoded as OTLP JSON does (a string).
 *
 * @param key - the attribute's name
 * @param value - its count
 * @returns the attribute
 */
function intAttribute(key: string, value: number): OtlpAttribute {
  return { key, value: { intValue: String(value) } }
}

/**
 * The attributes every record of a route carries: the labels the request was tagged with and the
 * route. The job and project are present only when the request named them; the alias only when
 * the request named one.
 *
 * @param event - the usage or failure event
 * @returns the attributes, in a fixed order
 */
function routeAttributes(event: ExportedRouteEvent): OtlpAttribute[] {
  const key: RouteKey = event.key
  const attributes: OtlpAttribute[] = [stringAttribute('switchboard.event', event.kind)]
  if (key.job !== null) attributes.push(stringAttribute('switchboard.job', key.job))
  if (key.project !== null) attributes.push(stringAttribute('switchboard.project', key.project))
  if (key.alias !== null) attributes.push(stringAttribute('switchboard.alias', key.alias))
  attributes.push(
    stringAttribute('switchboard.login', key.provider),
    stringAttribute('switchboard.model', key.model)
  )
  return attributes
}

/**
 * Turns a usage or failure event into one OTLP log record, timed at `timeMs`.
 *
 * @param event - the usage or failure event
 * @param timeMs - when the event was seen, in epoch milliseconds
 * @returns the record, with the usage tokens and cost, or the failure class, as its attributes
 */
function routeLogRecord(event: ExportedRouteEvent, timeMs: number): OtlpLogRecord {
  const attributes = routeAttributes(event)
  if (event.kind === 'usage') {
    const usage = event.usage
    attributes.push(
      intAttribute('gen_ai.usage.input_tokens', usage.inputTokens),
      intAttribute('gen_ai.usage.output_tokens', usage.outputTokens),
      intAttribute('switchboard.cache_read_tokens', usage.cacheReadTokens),
      intAttribute('switchboard.cache_write_tokens', usage.cacheWriteTokens),
      { key: 'switchboard.cost_usd', value: { doubleValue: usage.costUsd } }
    )
  } else if (event.failure !== undefined) {
    attributes.push(stringAttribute('switchboard.failure_class', event.failure))
  }
  const time = (BigInt(timeMs) * NS_PER_MS).toString()
  const severity = SEVERITY[event.kind]
  return {
    timeUnixNano: time,
    observedTimeUnixNano: time,
    severityNumber: severity.number,
    severityText: severity.text,
    body: { stringValue: event.kind },
    attributes
  }
}

/**
 * Turns a login that starts failing or works again into one OTLP log record, timed at `timeMs`.
 *
 * @param change - the login and its new status, with the failure's summary
 * @param timeMs - when the change was seen, in epoch milliseconds
 * @returns the record: `login.failing` or `login.working`, with the login and the reason
 */
function loginLogRecord(change: LoginHealthChange, timeMs: number): OtlpLogRecord {
  const name = `login.${change.status}`
  const attributes = [
    stringAttribute('switchboard.event', name),
    stringAttribute('switchboard.login', change.login)
  ]
  if (change.status === 'failing') {
    attributes.push(stringAttribute('switchboard.reason', change.reason))
  }
  const time = (BigInt(timeMs) * NS_PER_MS).toString()
  const severity = SEVERITY[change.status]
  return {
    timeUnixNano: time,
    observedTimeUnixNano: time,
    severityNumber: severity.number,
    severityText: severity.text,
    body: { stringValue: name },
    attributes
  }
}

/**
 * The OTLP JSON body of one export request: the records under the proxy's resource.
 *
 * @param records - the records, in the order they were seen
 * @param serviceVersion - the proxy's package version
 * @param instanceId - the proxy's instance ID, when it has one
 * @returns the body, ready to be stringified
 */
function otlpLogsPayload(
  records: readonly OtlpLogRecord[],
  serviceVersion: string,
  instanceId: string | undefined
): object {
  const resourceAttributes = [
    stringAttribute('service.name', SERVICE_NAME),
    stringAttribute('service.version', serviceVersion)
  ]
  if (instanceId !== undefined) {
    resourceAttributes.push(stringAttribute('service.instance.id', instanceId))
  }
  return {
    resourceLogs: [
      {
        resource: { attributes: resourceAttributes },
        scopeLogs: [{ scope: { name: SERVICE_NAME }, logRecords: records }]
      }
    ]
  }
}

/** What {@link startUsageExport} takes beside the config. */
interface UsageExportOptions {
  /** The proxy's package version, for the resource's `service.version`. */
  readonly serviceVersion: string
  /** The proxy's instance ID, for the resource's `service.instance.id`, when it has one. */
  readonly instanceId?: string
  /** How often the buffer is flushed; the default {@link FLUSH_INTERVAL_MS}. */
  readonly flushMs?: number
  /** The clock, in epoch milliseconds; the default `Date.now`. */
  readonly now?: () => number
  /** How posts are sent; the default the global `fetch`. */
  readonly fetch?: typeof globalThis.fetch
}

/** The running export: {@link UsageExport.stop} ends it, with one last flush. */
export interface UsageExport {
  /**
   * Stops listening and sends what is queued, for at most {@link SHUTDOWN_FLUSH_TIMEOUT_MS}. What
   * is still queued after that is dropped and counted.
   *
   * @returns when the last flush has ended or timed out
   */
  readonly stop: () => Promise<void>
}

/**
 * The error code a failed post reports: the transport's cause when the fetch wraps one (such as
 * `ECONNREFUSED`), else the error's own code or name (such as `TimeoutError`).
 *
 * @param error - the error the post threw
 * @returns the code, never the message
 */
function transportCode(error: unknown): string {
  if (isRecord(error) && error['cause'] !== undefined) return errorCode(error['cause'])
  return errorCode(error)
}

/**
 * Waits until `promise` settles or `ms` pass, whichever is first. The promise must not reject.
 *
 * @param promise - what to wait for
 * @param ms - the most time to wait, in milliseconds
 */
async function settledWithin(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  const expired = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms)
  })
  await Promise.race([promise, expired])
  clearTimeout(timer)
}

/** The queue, the posts and the drop accounting of one running export. */
class UsageBatcher {
  /** Records waiting to be posted, oldest first. */
  private readonly buffer: OtlpLogRecord[] = []
  /** Records dropped since the last warning. */
  private dropped = 0
  /** Why the last drop happened: an HTTP status, an error code, or a full buffer. */
  private lastReason = ''
  /** When the last drop warning was logged, in epoch milliseconds. */
  private lastWarnedAt: number | undefined
  /** The POST in flight, if any: never more than one. */
  private inFlight: Promise<boolean> | undefined
  /** Set by {@link stop}: nothing is posted after it. */
  private stopped = false

  /**
   * Holds the export's queue for one collector.
   *
   * @param url - the collector's logs URL
   * @param headers - the configured headers, sent with each post and never logged
   * @param options - the proxy's version and instance, the clock and the fetch
   */
  constructor(
    private readonly url: string,
    private readonly headers: Readonly<Record<string, string>>,
    private readonly options: UsageExportOptions
  ) {}

  /**
   * Queues a record, or drops it and counts it when the buffer is full. Never waits.
   *
   * @param record - the record to queue
   */
  enqueue(record: OtlpLogRecord): void {
    if (this.stopped) return
    if (this.buffer.length >= BUFFER_CAPACITY) {
      this.countDrop(1, 'buffer full')
      return
    }
    this.buffer.push(record)
    if (this.buffer.length >= BATCH_SIZE) this.pump()
  }

  /**
   * Starts a post of the queued records if none is in flight, then keeps posting until the buffer
   * is empty. A failed post drops its batch and ends the run; the next timer tick tries again.
   */
  pump(): void {
    if (this.stopped || this.inFlight !== undefined || this.buffer.length === 0) return
    const batch = this.buffer.splice(0, BATCH_SIZE)
    this.inFlight = this.post(batch, POST_TIMEOUT_MS).then((sent) => {
      this.inFlight = undefined
      if (sent) this.pump()
      return sent
    })
  }

  /**
   * The timer's tick: flushes what is queued and warns about drops the rate limit held back.
   */
  tick(): void {
    this.pump()
    this.warnAboutDrops(false)
  }

  /**
   * Posts a batch. Resolves `true` when the collector accepted it; otherwise counts the batch as
   * dropped and resolves `false`.
   *
   * @param batch - the records to post
   * @param timeoutMs - how long the post may take
   * @returns whether the collector accepted the batch
   */
  private async post(batch: readonly OtlpLogRecord[], timeoutMs: number): Promise<boolean> {
    const fetchFn = this.options.fetch ?? globalThis.fetch
    try {
      const response = await fetchFn(this.url, {
        method: 'POST',
        headers: { ...this.headers, 'content-type': 'application/json' },
        body: JSON.stringify(
          otlpLogsPayload(batch, this.options.serviceVersion, this.options.instanceId)
        ),
        signal: AbortSignal.timeout(timeoutMs)
      })
      // Read the body so the connection is reused; its text is never logged.
      await response.arrayBuffer()
      if (response.ok) return true
      this.countDrop(batch.length, `HTTP ${String(response.status)}`)
    } catch (error) {
      this.countDrop(batch.length, transportCode(error))
    }
    return false
  }

  /**
   * Counts records as dropped, remembers why, and warns when the minute since the last warning allows.
   *
   * @param count - how many records were dropped
   * @param reason - the HTTP status, error code or full buffer that dropped them
   */
  private countDrop(count: number, reason: string): void {
    this.dropped += count
    this.lastReason = reason
    this.warnAboutDrops(false)
  }

  /**
   * Warns about the drops since the last warning, at most once a minute unless `force` is set.
   *
   * @param force - warn now, even within a minute of the last warning
   */
  warnAboutDrops(force: boolean): void {
    if (this.dropped === 0) return
    const at = (this.options.now ?? Date.now)()
    if (!force && this.lastWarnedAt !== undefined && at - this.lastWarnedAt < WARN_INTERVAL_MS) {
      return
    }
    exportLogger.warn('Dropped {count} usage records not sent to the collector: {reason}', {
      count: this.dropped,
      reason: this.lastReason
    })
    this.dropped = 0
    this.lastWarnedAt = at
  }

  /**
   * Ends the export: no more posts, then one last post of what is queued, bounded by
   * {@link SHUTDOWN_FLUSH_TIMEOUT_MS}; what does not go out is dropped and counted. Resolves when
   * the last flush has ended or timed out.
   */
  async stop(): Promise<void> {
    const started = (this.options.now ?? Date.now)()
    const remaining = (): number =>
      Math.max(0, SHUTDOWN_FLUSH_TIMEOUT_MS - ((this.options.now ?? Date.now)() - started))
    if (this.inFlight !== undefined) await settledWithin(this.inFlight, remaining())
    this.stopped = true
    while (this.buffer.length > 0 && remaining() > 0) {
      const batch = this.buffer.splice(0, BATCH_SIZE)
      const sent = await this.post(batch, remaining())
      if (!sent) break
    }
    if (this.buffer.length > 0) this.countDrop(this.buffer.length, 'shutdown')
    this.buffer.length = 0
    this.warnAboutDrops(true)
  }
}

/** The exports running in this process, so every exit can end them ({@link stopUsageExports}). */
const running = new Set<UsageExport>()

/**
 * Ends every running export, each with its last flush bounded to
 * {@link SHUTDOWN_FLUSH_TIMEOUT_MS}: called on every exit (#405's `exitAfterCredentialWrites`),
 * the forced one included, where the server's `close` never comes because streams are still open.
 * Ending one twice is harmless.
 */
export async function stopUsageExports(): Promise<void> {
  await Promise.all([...running].map(async (exporting) => exporting.stop()))
}

/**
 * Warns once when the collector is reached over plain `http` beyond this machine while headers
 * are set: they may hold its API key, and would cross the network in clear text. Allowed, as an
 * operator may run a collector on a trusted network; never names the URL or the headers.
 *
 * @param config - the OTLP section
 */
function warnIfClearText(config: OtlpExportConfig): void {
  const url = new URL(config.endpoint)
  const hostname = url.hostname.replace(/^\[|\]$/gu, '')
  const headerCount = Object.keys(config.headers ?? {}).length
  if (url.protocol !== 'http:' || isLoopbackHost(hostname) || headerCount === 0) return
  exportLogger.warn(
    'The usage export sends {headerCount} configured headers over plain http beyond this machine: use https for a collector on another host',
    { headerCount }
  )
}

/**
 * Starts exporting usage and failure records to the configured collector.
 *
 * @remarks
 * Called once at startup, when the config has a `usageExport.otlp` section. The route totals are
 * subscribed to for as long as the export runs; the timer is unref'd, so it never keeps the
 * process alive on its own.
 *
 * @param config - the OTLP section: the collector's endpoint and its headers
 * @param options - the proxy's version and instance, and the clock, timer and fetch (tests)
 * @returns the running export, to stop at shutdown
 */
export function startUsageExport(
  config: OtlpExportConfig,
  options: UsageExportOptions
): UsageExport {
  const url = `${config.endpoint.replace(/\/+$/u, '')}${LOGS_PATH}`
  const batcher = new UsageBatcher(url, config.headers ?? {}, options)
  const now = options.now ?? Date.now
  const unsubscribeRoutes = onRouteTotalsChange((event) => {
    if (event.kind === 'usage' || event.kind === 'failure') {
      batcher.enqueue(routeLogRecord(event, now()))
    }
  })
  const unsubscribeLogins = onLoginHealthChange((change) => {
    batcher.enqueue(loginLogRecord(change, now()))
  })
  const timer = setInterval(() => {
    batcher.tick()
  }, options.flushMs ?? FLUSH_INTERVAL_MS)
  timer.unref()
  exportLogger.info('Exporting usage records to an OTLP collector')
  warnIfClearText(config)
  const exporting: UsageExport = {
    stop: async () => {
      running.delete(exporting)
      unsubscribeRoutes()
      unsubscribeLogins()
      clearInterval(timer)
      await batcher.stop()
    }
  }
  running.add(exporting)
  return exporting
}
