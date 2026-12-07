/**
 * The chat requests in flight now, and the latest ones that finished, in memory, for the terminal
 * console's sidebar (#61).
 *
 * @remarks
 * The chat route adds a request before it dispatches; the dispatcher (`chat-dispatch.ts`) names
 * the model each attempt goes to and marks a stream's first event. The request ends, with how it
 * ended, when the dispatch returns or, for a stream, when the stream closes (finished, failed, or
 * the client left). A chat request answered before the dispatch is recorded as rejected, by
 * `rejectedChatMiddleware` (#214). The last {@link FINISHED_KEPT} finished requests that reached a
 * model are kept, and apart from them the last {@link REJECTED_KEPT} rejected ones, oldest dropped
 * first, so a flood of rejected requests can't push out the others. No HTTP route serves this.
 *
 * An entry holds the request's ID, the route and timings, each attempt's model, login and failure
 * class (#435), and the tokens and estimated cost of its upstream calls; never message content,
 * the request's `user`, or a credential.
 *
 * @packageDocumentation
 */

import type { FailureClass } from '@proxy/config/schema'
import { proxyLogger } from '@proxy/logging'
import type { ReasoningEffort } from '@proxy/openai/schemas'
import type { RouteUsage } from '@proxy/server/route-totals'
import { notifyListeners } from '@proxy/utils/listeners'

/** Logger for a listener that throws: the chat route's category, as the dispatcher records here. */
const activeLogger = proxyLogger('server', 'chat')

/** How many finished requests that reached a model are kept: a minute's rate on a busy proxy. */
export const FINISHED_KEPT = 500
/**
 * How many rejected requests are kept, apart from the others: a flood of them (anyone who can
 * reach the port can send one without a token) must not push out the requests that reached a
 * model.
 */
export const REJECTED_KEPT = 100

/**
 * How a request ended: answered, failed (an error answer or a failed stream), the client left, or
 * rejected (answered before the proxy called a model: auth, size, validation, an unknown model, a
 * credential pi can't resolve, a remote image or a message it can't convert).
 */
export type RequestOutcome = 'ok' | 'failed' | 'left' | 'rejected'

/**
 * How one step of a request's route ended:
 * - `served`: the model accepted the request. A stream may still fail after that; the request's
 *   own outcome says whether it did.
 * - `failed`: it was called and failed before answering.
 * - `refused`: its credential check refused it, so nothing was sent: `auth` when pi can't resolve
 *   the credential, `unavailable` when the shared credential store can't be reached (#401).
 * - `skipped`: passed over without a call (cooling down, or below its quota reserve).
 * - `ended`: the request ended there without an answer (the client left, or the proxy is
 *   stopping).
 */
export type AttemptOutcome = 'served' | 'failed' | 'refused' | 'skipped' | 'ended'

/** One step of a request's route (#435), as the dispatch took it. */
export interface RequestAttempt {
  /** The canonical `provider/model-id`. */
  readonly model: string
  /** The login it went to (`anthropic`, `anthropic-2`), whether or not the model has another. */
  readonly login: string
  readonly outcome: AttemptOutcome
  /**
   * Why the route moved past it: a failure's class (absent for a failure with none, such as a
   * 400), the class it is cooling down from, or `quota` below its reserve. Absent when served.
   */
  readonly failure?: FailureClass | 'quota' | 'paused'
  /** When it was called, checked or passed over, in milliseconds since the epoch. */
  readonly at: number
  /**
   * How long the call took until the model accepted the request or it failed; absent when nothing
   * was sent (refused, skipped). A served stream's own length is the request's.
   */
  readonly durationMs?: number
  /** The effort the served model ran at (`x_pi.reasoning_effort.applied`); only when served. */
  readonly reasoningEffort?: ReasoningEffort | null
}

/** One chat request in flight. */
export interface ActiveRequest {
  /** The proxy's request ID (`X-Request-Id`). */
  readonly requestId: string
  /** The alias the request named, or `null` for a request that named a model. */
  readonly alias: string | null
  /** The canonical `provider/model-id` the current attempt goes to. */
  readonly model: string
  /** The current attempt's number, from 1. */
  readonly attempt: number
  /** Whether the client asked for a stream. */
  readonly stream: boolean
  /**
   * Whether the request sent a `prompt_cache_key` (#299): the stats count these, never the key,
   * which can be a conversation ID the client chose.
   */
  readonly promptCacheKey: boolean
  /** The project the request named (`X-Switchboard-Project`, #366), or `null`. */
  readonly project: string | null
  /** The job the request named (`X-Switchboard-Job`, #403), or `null`. */
  readonly job: string | null
  /** When the dispatch started, in milliseconds since the epoch. */
  readonly startedAt: number
  /** When a stream's first event arrived; `undefined` until then, and for a plain request. */
  readonly firstEventAt: number | undefined
  /** The steps its route took so far, in order. */
  readonly attempts: readonly RequestAttempt[]
  /** Its upstream calls' tokens and estimated cost, added up; `undefined` before the first ends. */
  readonly usage: RouteUsage | undefined
}

/**
 * One request that finished. A rejected one never reached a model: its `model` is the one the
 * request named (`''` when the proxy did not read that far), its `attempt` is 0, it never
 * streamed, and it counts as sending no `prompt_cache_key`.
 */
export interface FinishedRequest extends ActiveRequest {
  readonly outcome: RequestOutcome
  /** When it ended, in milliseconds since the epoch. */
  readonly endedAt: number
  /**
   * The HTTP status a rejected or failed request was answered with; `undefined` for any other, and
   * for a stream that failed after its `200`.
   */
  readonly status: number | undefined
}

/** What a rejected request is recorded with. */
export interface RejectedRequest {
  readonly requestId: string
  /** The model the request named, or `undefined` when the proxy did not read that far. */
  readonly model: string | undefined
  /** The HTTP status it was answered with. */
  readonly status: number
  /** When it arrived, in milliseconds since the epoch. */
  readonly startedAt: number
}

/**
 * What a request starts with: its project and job as the request context holds them, `undefined`
 * for none, and the steps its route took before the dispatch (the credential preflight's skips
 * and refusals), none when left out.
 */
export type ActiveRequestStart = Pick<
  ActiveRequest,
  'requestId' | 'alias' | 'model' | 'stream' | 'promptCacheKey'
> & {
  readonly project: string | undefined
  readonly job: string | undefined
  readonly attempts?: readonly RequestAttempt[]
}

/** The dispatcher's handle on one request in flight. */
export interface ActiveRequestHandle {
  /**
   * Names the model the next attempt goes to.
   *
   * @param model - its canonical ID
   * @param attempt - the attempt's number, from 1
   */
  attempt(model: string, attempt: number): void
  /**
   * Adds a step its route took.
   *
   * @param step - the step
   */
  attempted(step: RequestAttempt): void
  /**
   * Adds an upstream call's tokens and cost.
   *
   * @param call - the call's usage
   */
  used(call: RouteUsage): void
  /**
   * Marks the stream's first event: the request is relaying its stream, which
   * {@link ActiveRequestHandle.settled} leaves to {@link ActiveRequestHandle.end}.
   *
   * @param now - the current time; `Date.now()` by default
   */
  streaming(now?: number): void
  /**
   * Ends the request; a second call does nothing.
   *
   * @param outcome - how it ended
   * @param now - the current time; `Date.now()` by default
   */
  end(outcome: RequestOutcome, now?: number): void
  /**
   * The dispatch returned: ends the request, unless its stream is still being relayed.
   *
   * @param outcome - how it ended, if it did
   * @param now - the current time; `Date.now()` by default
   * @param status - the HTTP status it was answered with, kept for a failed request (#462 review)
   */
  settled(outcome: RequestOutcome, now?: number, status?: number): void
}

/** The requests in flight, by a key of their own: two requests can share a client's request ID. */
const requests = new Map<number, ActiveRequest>()
/**
 * A finished request as kept, with the order it finished in: many finish within one millisecond,
 * so `endedAt` alone can't order the two lists below into one.
 */
interface Kept {
  readonly sequence: number
  readonly request: FinishedRequest
}
/** The finished requests that reached a model, oldest first, at most {@link FINISHED_KEPT}. */
const finished: Kept[] = []
/** The rejected requests, oldest first, at most {@link REJECTED_KEPT}. */
const rejectedKept: Kept[] = []
/** The next finished request's place in the order. */
let nextSequence = 0
/** Who is told after each change; with the request, when the change is one finishing. */
const listeners = new Set<(finishedRequest: FinishedRequest | undefined) => void>()
/** The next request's key. */
let nextKey = 0

/**
 * Tells every listener the requests changed. A listener that throws is logged and skipped: the
 * request that caused the change must not fail for it.
 *
 * @param finishedRequest - the request that just finished, when that is the change
 */
function notify(finishedRequest?: FinishedRequest): void {
  notifyListeners(listeners, [finishedRequest], activeLogger, 'active requests')
}

/**
 * Names how a request ended.
 *
 * @param failed - whether its answer was an error, or its stream failed
 * @param signal - the client's disconnect signal; aborted, the client left, whatever the answer
 * @returns the outcome
 */
export function requestOutcome(failed: boolean, signal: AbortSignal | undefined): RequestOutcome {
  if (signal?.aborted === true) return 'left'
  return failed ? 'failed' : 'ok'
}

/**
 * Keeps a finished request, dropping the oldest of its kind past its bound
 * ({@link FINISHED_KEPT}, or {@link REJECTED_KEPT} for a rejected one), and tells the listeners.
 *
 * @param request - the request
 */
function keep(request: FinishedRequest): void {
  const [kept, bound] =
    request.outcome === 'rejected' ? [rejectedKept, REJECTED_KEPT] : [finished, FINISHED_KEPT]
  kept.push({ sequence: nextSequence, request })
  nextSequence += 1
  if (kept.length > bound) kept.shift()
  notify(request)
}

/**
 * Moves a request from in flight to finished.
 *
 * @param key - its key
 * @param outcome - how it ended
 * @param now - when
 * @param status - the HTTP status it was answered with, if known; kept only for a failed one
 */
function finish(key: number, outcome: RequestOutcome, now: number, status?: number): void {
  const request = requests.get(key)
  if (request === undefined) return
  requests.delete(key)
  keep({ ...request, outcome, endedAt: now, status: outcome === 'failed' ? status : undefined })
}

/**
 * Records a chat request the proxy answered without calling a model.
 *
 * @param rejected - its ID, the model it named, its status and when it arrived
 * @param now - when it was answered; `Date.now()` by default
 */
export function recordRejectedRequest(rejected: RejectedRequest, now: number = Date.now()): void {
  keep({
    requestId: rejected.requestId,
    alias: null,
    model: rejected.model ?? '',
    attempt: 0,
    stream: false,
    promptCacheKey: false,
    project: null,
    job: null,
    startedAt: rejected.startedAt,
    firstEventAt: undefined,
    attempts: [],
    usage: undefined,
    outcome: 'rejected',
    endedAt: now,
    status: rejected.status
  })
}

/**
 * Adds a request, before its first attempt.
 *
 * @param start - its ID, alias, the model its chain starts on, and whether it streams
 * @param now - the current time; `Date.now()` by default
 * @returns the handle the dispatcher updates and ends it with
 */
export function beginActiveRequest(
  start: ActiveRequestStart,
  now: number = Date.now()
): ActiveRequestHandle {
  const key = nextKey
  nextKey += 1
  requests.set(key, {
    ...start,
    project: start.project ?? null,
    job: start.job ?? null,
    attempt: 1,
    startedAt: now,
    firstEventAt: undefined,
    attempts: start.attempts ?? [],
    usage: undefined
  })
  notify()
  /**
   * Replaces fields of the request while it is still in flight.
   *
   * @param fields - the new values
   */
  const update = (
    fields: Partial<
      Pick<ActiveRequest, 'model' | 'attempt' | 'firstEventAt' | 'attempts' | 'usage'>
    >
  ): void => {
    const current = requests.get(key)
    if (current === undefined) return
    requests.set(key, { ...current, ...fields })
    notify()
  }
  /**
   * Changes fields of the request from what it holds now, while it is still in flight.
   *
   * @param change - the new fields, from the current request
   */
  const updateFrom = (
    change: (current: ActiveRequest) => Partial<Pick<ActiveRequest, 'attempts' | 'usage'>>
  ): void => {
    const current = requests.get(key)
    if (current !== undefined) update(change(current))
  }
  return {
    attempt: (model, attempt) => update({ model, attempt }),
    attempted: (step) => updateFrom((current) => ({ attempts: [...current.attempts, step] })),
    used: (call) => updateFrom((current) => ({ usage: addUsage(current.usage, call) })),
    streaming: (at = Date.now()) => update({ firstEventAt: at }),
    end: (outcome, at = Date.now()) => finish(key, outcome, at),
    settled: (outcome, at = Date.now(), status) => {
      if (requests.get(key)?.firstEventAt === undefined) finish(key, outcome, at, status)
    }
  }
}

/**
 * Adds one upstream call's usage to a request's.
 *
 * @param total - the request's usage so far, or `undefined` before its first call
 * @param call - the call's
 * @returns the sum
 */
function addUsage(total: RouteUsage | undefined, call: RouteUsage): RouteUsage {
  if (total === undefined) return call
  return {
    inputTokens: total.inputTokens + call.inputTokens,
    outputTokens: total.outputTokens + call.outputTokens,
    cacheReadTokens: total.cacheReadTokens + call.cacheReadTokens,
    cacheWriteTokens: total.cacheWriteTokens + call.cacheWriteTokens,
    costUsd: total.costUsd + call.costUsd
  }
}

/**
 * Returns a snapshot of the requests in flight.
 *
 * @returns them, oldest first
 */
export function activeRequests(): readonly ActiveRequest[] {
  return [...requests.values()].toSorted((left, right) => left.startedAt - right.startedAt)
}

/**
 * Returns a snapshot of the finished requests kept, rejected ones included.
 *
 * @returns them, newest first
 */
export function finishedRequests(): readonly FinishedRequest[] {
  return [...finished, ...rejectedKept]
    .toSorted((left, right) => right.sequence - left.sequence)
    .map((kept) => kept.request)
}

/** What the requests in memory say about one login (#435): its calls, and its latest failure. */
export interface LoginTraffic {
  /** Calls it answered. */
  readonly served: number
  /**
   * Calls made to it: answered, failed, or ended without an answer. A skip is no call, nor is a
   * credential check that refused it, since nothing was sent.
   */
  readonly tried: number
  /** When it was last called, in milliseconds since the epoch; `null` when it never was. */
  readonly lastUsedAt: number | null
  /**
   * Its latest failure: a failed call, or its credential refused (`auth`). When, and its class
   * (`null` for a failure with none, such as a 400).
   */
  readonly lastFailure: { readonly at: number; readonly failure: FailureClass | null } | null
}

/**
 * Says whether a step says anything of its login: a call does, and so does a refused credential,
 * since the login is broken. A skip doesn't, nor does an unreachable shared store, which is no
 * verdict on the login (#401, #449 review).
 *
 * @param step - the step
 * @returns whether its login's traffic counts it
 */
function saysOfLogin(step: RequestAttempt): boolean {
  if (step.outcome === 'skipped') return false
  return step.outcome !== 'refused' || step.failure === 'auth'
}

/**
 * Works out each login's traffic from requests' routes: only what memory holds, so it starts
 * empty after a restart.
 *
 * @param chats - the requests, in any order
 * @returns each login a request called or found refused, by login ID
 */
export function loginTraffic(chats: readonly ActiveRequest[]): ReadonlyMap<string, LoginTraffic> {
  const traffic = new Map<string, LoginTraffic>()
  for (const chat of chats) {
    for (const step of chat.attempts) {
      if (saysOfLogin(step)) traffic.set(step.login, addStep(traffic.get(step.login), step))
    }
  }
  return traffic
}

/** A login's traffic before any step. */
const NO_TRAFFIC: LoginTraffic = { served: 0, tried: 0, lastUsedAt: null, lastFailure: null }

/**
 * Keeps the later of a login's latest failure and a step's, when the step failed.
 *
 * @param latest - the latest failure so far, or `null`
 * @param step - the step
 * @returns the latest failure
 */
function laterFailure(
  latest: LoginTraffic['lastFailure'],
  step: RequestAttempt
): LoginTraffic['lastFailure'] {
  const failed = step.outcome === 'failed' || step.outcome === 'refused'
  if (!failed || (latest !== null && step.at <= latest.at)) return latest
  // A failure has the class it was called or checked for, never `quota`, which only a skip has.
  const failure =
    step.failure === undefined || step.failure === 'quota' || step.failure === 'paused'
      ? null
      : step.failure
  return { at: step.at, failure }
}

/**
 * Adds one step to a login's traffic: a call, or a refused credential.
 *
 * @param before - its traffic so far, or `undefined` for none
 * @param step - the step
 * @returns the traffic with it
 */
function addStep(before: LoginTraffic | undefined, step: RequestAttempt): LoginTraffic {
  const prior = before ?? NO_TRAFFIC
  const called = step.outcome !== 'refused'
  return {
    served: prior.served + (step.outcome === 'served' ? 1 : 0),
    tried: prior.tried + (called ? 1 : 0),
    lastUsedAt: called ? Math.max(prior.lastUsedAt ?? step.at, step.at) : prior.lastUsedAt,
    lastFailure: laterFailure(prior.lastFailure, step)
  }
}

/**
 * Subscribes to changes.
 *
 * @param listener - called after every change, with the request when one finished (the stats
 *   recorder keeps those); read {@link activeRequests} and {@link finishedRequests}
 * @returns a function that unsubscribes the listener
 */
export function onActiveRequestsChange(
  listener: (finishedRequest: FinishedRequest | undefined) => void
): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
