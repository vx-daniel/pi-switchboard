/**
 * Runs a chat request on its model, or on an alias's fallback chain (#67), and answers it.
 *
 * @remarks
 * A request names one model, or an alias whose `{ targets, fallbackOn }` lists several; a model
 * served by several logins is one candidate per login (#227, `route-plan.ts`). Each candidate gets
 * one attempt. A failure *before the response starts* moves to the next candidate only when the
 * hop names its class ({@link failureClass}, `route-hops.ts`): the alias's `fallbackOn` between
 * models, `routing.logins.fallbackOn` between a model's logins. Principle VI says fallback follows
 * only the failures the configuration names. Anything else is answered as the single-model path
 * always has. That covers a 400 (the request's own fault), the client leaving, a class the hop
 * does not name, the last candidate's failure, and any failure after a stream started, which ends
 * the stream with an error event. A candidate cooling down (#68) or below its quota reserve (#69)
 * is skipped before it is called (`route-cooldowns.ts`, `route-reserve.ts`).
 *
 * Every hop is visible:
 * - a warning per failed attempt, naming the alias, the model, the class and the next model;
 * - `x_pi.attempts` on the answer, non-streamed and in every stream chunk;
 * - each attempt's alias and number on its upstream log lines, and the route's running totals
 *   (`route-totals.ts`, #70): its attempts, failures, fallbacks, tokens and cost.
 *
 * A request with one candidate behaves exactly as before #67. With a per-request upstream key
 * (`X-Switchboard-Upstream-Api-Key`) nothing falls back: the key is one provider's, and trying
 * another provider would send it there.
 *
 * @packageDocumentation
 */

import type { AssistantMessageEvent } from '@earendil-works/pi-ai'
import type { FailureClass, Reserve } from '@proxy/config/schema'
import { proxyLogger } from '@proxy/logging'
import type { ConversionSuccess } from '@proxy/openai/messages'
import type { ExposedModel } from '@proxy/openai/model-exposure'
import type { Attempt, ResponseRoute } from '@proxy/openai/responses'
import type { ChatCompletionRequest, ReasoningEffort } from '@proxy/openai/schemas'
import { noteAvailability } from '@proxy/pi/availability'
import { type CompletionOptions, piComplete, piStream } from '@proxy/pi/complete'
import { clearCooldowns, loginSubject } from '@proxy/pi/cooldowns'
import { noteCredentialFailure, noteCredentialOk } from '@proxy/pi/login-health'
import { canonicalModelId } from '@proxy/pi/model-id'
import { recordQuota } from '@proxy/pi/quota'
import { getRequestAuth } from '@proxy/pi/registry'
import { type FailedResponse, resetAfterMs } from '@proxy/pi/reset-time'
import { type ActiveRequestHandle, requestOutcome } from '@proxy/server/active-requests'
import { answeredEffort, effortRefusal, withCandidateEffort } from '@proxy/server/alias-effort'
import type { AnswerFormat } from '@proxy/server/answer-formats'
import {
  CREDENTIALS_MISSING,
  forClientKey,
  limitAnswer,
  type MappedUpstreamError,
  mapFailedCall,
  mapUpstreamError,
  PROXY_STOPPING,
  STORE_UNREACHABLE
} from '@proxy/server/errors'
import { type FailedAnswer, failureClass, logFallback } from '@proxy/server/failure-class'
import {
  HTTP_BAD_REQUEST,
  HTTP_SERVICE_UNAVAILABLE,
  HTTP_TOO_MANY_REQUESTS,
  HTTP_UNAUTHORIZED,
  HTTP_UNPROCESSABLE_ENTITY
} from '@proxy/server/http-status'
import { attemptOf, recordCooldown, skipCooling } from '@proxy/server/route-cooldowns'
import { nextFor, type RouteHops } from '@proxy/server/route-hops'
import type { ChatRoute } from '@proxy/server/route-plan'
import { skipBelowReserve } from '@proxy/server/route-reserve'
import {
  recordRouteAttempt,
  recordRouteFailure,
  recordRouteFallback,
  recordRouteUsage,
  routeKey,
  streamFailureCounter
} from '@proxy/server/route-totals'
import type { ProxyEnv } from '@proxy/server/types'
import { startingWith } from '@proxy/utils/async-iterables'
import type { Context } from 'hono'
import { stream as honoStream } from 'hono/streaming'

/** Logger for chat requests: the same category as the chat route's. */
const chatLogger = proxyLogger('server', 'chat')

/** The Hono context a route handler gets. */
export type ProxyContext = Context<ProxyEnv>
/** A pi `Context`: system prompt, messages and tools. */
export type PiContext = ConversionSuccess['context']

/**
 * Logs a mapped upstream failure.
 *
 * @remarks
 * A line for the failure, plus a warning for rate limiting or overload (429, 503) so those can be
 * counted apart from real failures. A 400 is the client's doing (a field the provider refused, a
 * history too long for the model), and so is a 401 (the provider refused the client's own key),
 * so their line is a warning; any other failure is an error. The level follows the mapped status
 * on purpose: mapping decides whose fault a failure is (a credential problem a provider answers
 * with 400 maps to a 502, so it stays an error), and any future mapping to 400 is a client error
 * too. The provider's raw text is not logged here: `pi.complete` logs it once, at debug, beside
 * the line that names the call's model, alias and attempt (#339). The request's IDs come from the
 * logging context.
 *
 * @param mapped - the status and body the client gets
 * @returns `mapped`, unchanged
 */
function reportUpstreamFailure(mapped: MappedUpstreamError): MappedUpstreamError {
  const properties = {
    status: mapped.status,
    message: mapped.body.error.message,
    code: mapped.body.error.code
  }
  if (mapped.status === HTTP_BAD_REQUEST || mapped.status === HTTP_UNAUTHORIZED) {
    chatLogger.warn('Upstream refused the request with {status}: {message}', properties)
  } else {
    chatLogger.error('Upstream call failed with {status}: {message}', properties)
  }
  if (mapped.status === HTTP_TOO_MANY_REQUESTS || mapped.status === HTTP_SERVICE_UNAVAILABLE) {
    chatLogger.warn('Upstream overloaded ({upstreamStatus}, {code})', {
      upstreamStatus: mapped.status,
      code: mapped.body.error.code ?? 'unknown'
    })
  }
  return mapped
}

/**
 * Maps and logs a throw out of a started stream, as {@link reportUpstreamFailure} does, with the
 * thrown message at debug, never higher: some providers quote parts of the request back.
 *
 * @remarks
 * The one failure whose text the route logs: such a throw ends no upstream call, so `pi.complete`
 * never sees it (#339). It reaches the route only when the call has no idle timeout; with one, the
 * relay logs the text and sends on an error event instead.
 *
 * @param err - the thrown value; an `Error`'s message is both mapped and logged as the detail
 * @returns the status and body the client gets
 */
function reportThrownFailure(err: unknown): MappedUpstreamError {
  const mapped = reportUpstreamFailure(mapUpstreamError(err))
  if (err instanceof Error) {
    chatLogger.debug('Upstream error detail: {detail}', { detail: err.message })
  }
  return mapped
}

/**
 * Checks that a model's provider can be authenticated before it is called.
 *
 * @remarks
 * With no per-request key, the model's provider must have a credential pi can resolve; otherwise
 * the request is refused early, with 502 `upstream_credentials_missing` (#128): the fix is a pi
 * login on the proxy's host, which the client cannot do. pi's reason is logged, never answered: it
 * can quote a key command or an install path. A check the proxy's stop cancelled (#405) is
 * {@link PROXY_STOPPING}, and one the shared credential store failed (#401) is
 * {@link STORE_UNREACHABLE}, each with nothing logged or recorded against the credential. Callers
 * end the request on a stop; on an unreachable store the chain may move on, as for `unavailable`.
 *
 * @param model - the pi model
 * @param upstreamApiKey - the `X-Switchboard-Upstream-Api-Key` value, or `undefined` when not sent
 * @returns the 502 answer when no upstream auth is available, {@link PROXY_STOPPING} when the
 *   proxy is stopping, {@link STORE_UNREACHABLE} when the shared store can't be reached, else
 *   `undefined`
 */
async function checkCredential(
  model: ExposedModel['model'],
  upstreamApiKey: string | undefined
): Promise<FailedAnswer | undefined> {
  if (upstreamApiKey !== undefined) {
    chatLogger.debug('Using per-request upstream API key for {provider}', {
      provider: model.provider
    })
    return undefined
  }
  const requestAuth = await getRequestAuth(model)
  if (requestAuth.ok) {
    chatLogger.debug('Resolved upstream auth for {provider} from pi', { provider: model.provider })
    return undefined
  }
  if ('stopping' in requestAuth) return PROXY_STOPPING
  if ('storeUnreachable' in requestAuth) return STORE_UNREACHABLE
  chatLogger.warn('Rejected chat request: no upstream auth for {provider}: {reason}', {
    provider: model.provider,
    model: canonicalModelId(model),
    reason: requestAuth.error
  })
  noteCredentialFailure(model.provider, requestAuth.error)
  return CREDENTIALS_MISSING
}

/** Where the chain starts: the first candidate whose credential resolves, or the 502 answer. */
export type CredentialedStart =
  | {
      readonly kind: 'ready'
      readonly candidates: readonly ExposedModel[]
      readonly attempts: readonly Attempt[]
    }
  | { readonly kind: 'refused'; readonly answer: FailedAnswer }

/** A route whose credentials are checked: its candidates, hops and reserve, alias and project. */
type CheckedChain = ChatRoute & {
  readonly reserve: Reserve
  readonly alias: string | undefined
  readonly project: string | undefined
}

/**
 * Moves a chain past a candidate whose credential check refused it, recording what that says.
 *
 * @remarks
 * A stop (#405) is no verdict on the login and ends the request. A refused credential is an
 * attempt that failed `auth`, as `x_pi.attempts` lists it; only the proxy's own login is checked
 * (a request's own upstream key always passes), so it cools. An unreachable store (#401) is no
 * verdict either: nothing is recorded, but a later target may need no store (an environment key, a
 * fresh token), so the chain moves on as for `unavailable`.
 *
 * @param chain - the route being checked
 * @param position - the refused candidate's index
 * @param refused - the answer the check gave
 * @param attempts - the attempts so far; the refused one is added when the chain moves on
 * @returns the next candidate's index, or `undefined` to answer with `refused`
 */
function passRefused(
  chain: CheckedChain,
  position: number,
  refused: FailedAnswer,
  attempts: Attempt[]
): number | undefined {
  const candidate = chain.candidates[position]
  if (refused === PROXY_STOPPING || candidate === undefined) return undefined
  const key = routeKey(chain.alias, candidate, chain.project)
  const failure: FailureClass = refused === STORE_UNREACHABLE ? 'unavailable' : 'auth'
  if (failure === 'auth') {
    recordRouteAttempt(key)
    recordRouteFailure(key, failureClass(refused))
    recordCooldown(candidate, 'auth', undefined)
  }
  const nextPosition = nextFor(chain.candidates, position, chain, failure)
  const next = nextPosition === undefined ? undefined : chain.candidates[nextPosition]
  if (next === undefined) return undefined
  recordRouteFallback(key)
  logFallback(chain.alias, { failed: candidate, next, failure, attempt: attempts.length + 1 })
  attempts.push({ ...attemptOf(candidate), reason: failure })
  return nextPosition
}

/**
 * Finds the first candidate whose credential resolves, moving past the others when the hop's
 * `fallbackOn` names `auth`. Run before remote images are fetched, so a request no provider can
 * take fetches nothing (#109 review). A refused credential cools its login for 2 minutes (#357),
 * so a route whose `fallbackOn` names `auth` passes it over without checking it again. A candidate
 * the dispatch would pass over, cooling down or below its quota reserve, is passed over here too,
 * before its credential is checked (#381): otherwise a login the reserve routes around could fail
 * the request with its credential. A skip
 * here is final, as a cooldown skip always was: the dispatch starts past it, so a window that
 * resets while images are fetched doesn't bring the login back, and the request keeps to what
 * `x_pi.attempts` lists (#386 review).
 *
 * @param route - the planned candidates, fallback classes and quota reserve (none when absent)
 * @param upstreamApiKey - the `X-Switchboard-Upstream-Api-Key` value, or `undefined`
 * @param alias - the alias whose chain it is, for the log
 * @param project - the project the request named, for the stats; `undefined` for none
 * @returns the candidates from that one on, with the attempts skipped, or the last 502 answer
 */
export async function findCredentialedStart(
  route: ChatRoute & { readonly reserve?: Reserve | undefined },
  upstreamApiKey: string | undefined,
  alias: string | undefined,
  project: string | undefined
): Promise<CredentialedStart> {
  const attempts: Attempt[] = []
  const chain: CheckedChain = { ...route, reserve: route.reserve ?? {}, alias, project }
  let position = 0
  while (position < route.candidates.length) {
    if (skipsCandidate(chain, position, attempts)) {
      position += 1
      continue
    }
    const candidate = route.candidates[position]
    if (candidate === undefined) break
    const refused = await checkCredential(candidate.model, upstreamApiKey)
    if (refused === undefined) {
      return { kind: 'ready', candidates: route.candidates.slice(position), attempts }
    }
    const nextPosition = passRefused(chain, position, refused, attempts)
    if (nextPosition === undefined) return { kind: 'refused', answer: refused }
    position = nextPosition
  }
  throw new Error('A chat route has at least one candidate')
}

/** Everything a chat request needs to run on its candidates. */
export interface DispatchJob extends RouteHops {
  readonly requestId: string
  /** The alias the request named (#66): reported as `x_pi.alias`. */
  readonly alias: string | undefined
  /** The project the request named (`X-Switchboard-Project`, #366), for the stats. */
  readonly project: string | undefined
  /** The candidates in order. The first one's credential was already checked. */
  readonly candidates: readonly ExposedModel[]
  /** The quota reserve per login (`routing.reserve`, #69). */
  readonly reserve: Reserve
  /** Attempts already failed, before the first candidate (credential checks). */
  readonly attempts: readonly Attempt[]
  readonly context: PiContext
  readonly request: ChatCompletionRequest
  /** How the answer is written: as a chat completion, or a Responses API response (#140). */
  readonly format: AnswerFormat
  readonly options: CompletionOptions
  /** The effort a reasoning model runs at when neither the alias nor the request sets one (#397). */
  readonly defaultReasoningEffort: ReasoningEffort
  /**
   * The request's entry among those in flight (the console's sidebar): told each attempt's model,
   * and ended by a stream when it closes. The caller ends it otherwise, once this returns.
   */
  readonly active: ActiveRequestHandle
}

/** How one attempt ended. */
type AttemptOutcome =
  /** The model accepted the request: answer the client with it. */
  | { readonly kind: 'answered'; readonly respond: (route: ResponseRoute) => Response }
  /** Failed before the response started: the chain may move on. */
  | {
      readonly kind: 'failed'
      readonly answer: FailedAnswer
      /** Logs the failure when it is the one the client gets. */
      readonly report: () => void
    }
  /** Ended for good: the client left, or the response is already decided. */
  | { readonly kind: 'final'; readonly response: Response }

/**
 * An attempt that failed with an upstream error.
 *
 * @param mapped - the mapped error
 * @param options - the call's options: with the client's own upstream key, a refused credential
 *   is answered as that key's ({@link forClientKey})
 * @returns the outcome, logging the failure only if the client gets it
 */
function upstreamFailure(mapped: MappedUpstreamError, options: CompletionOptions): AttemptOutcome {
  const answer = options.upstreamApiKey === undefined ? mapped : forClientKey(mapped)
  return {
    kind: 'failed',
    answer,
    report: () => reportUpstreamFailure(answer)
  }
}

/**
 * Relays a started stream's events, counting a failure for an `error` event: the attempt was
 * answered, but the answer broke off.
 *
 * @param events - the stream's events, from its first
 * @param countFailure - the stream's {@link streamFailureCounter}
 * @returns a generator that yields every event unchanged
 */
async function* countingFailures(
  events: AsyncIterable<AssistantMessageEvent>,
  countFailure: (failure: FailureClass | undefined) => void
): AsyncGenerator<AssistantMessageEvent> {
  for await (const event of events) {
    if (event.type === 'error') countFailure(failureClass(mapFailedCall(event.error)))
    yield event
  }
}

/**
 * Tries a streamed completion on one model.
 *
 * @remarks
 * Nothing is sent until pi's first event: every pi adapter emits `start` only once the provider
 * has accepted the request, so a failure before it (an overflow, a rate limit, bad credentials, a
 * provider that never answers) still gets its HTTP status and JSON body, as OpenAI answers a
 * streaming request it refuses, and can move to the next candidate. Once the stream has started,
 * a failure can only be an SSE error event with the same body.
 *
 * @param honoContext - the request's Hono context
 * @param candidate - the model to call
 * @param job - the pi context, request and call options
 * @returns the outcome: a stream to answer with, a failure before it started, or the client left
 */
async function attemptStream(
  honoContext: ProxyContext,
  candidate: ExposedModel,
  job: DispatchJob
): Promise<AttemptOutcome> {
  const { context, request, options, active } = job
  const start = performance.now()
  // The client's own departure aborts the call, which then fails: not an upstream failure, and
  // nobody is waiting for the answer.
  const clientLeft = (): AttemptOutcome => {
    chatLogger.debug('Client left before the stream started, after {durationMs} ms', {
      durationMs: Math.round(performance.now() - start)
    })
    return { kind: 'final', response: honoContext.body(null) }
  }

  let started: Awaited<ReturnType<typeof piStream>>
  try {
    started = await piStream(candidate.model, context, request, options)
  } catch (err: unknown) {
    if (options.signal?.aborted === true) return clientLeft()
    return upstreamFailure(mapUpstreamError(err), options)
  }
  const { first, events } = started
  if (first.done !== true && first.value.type === 'error') {
    if (options.signal?.aborted === true) return clientLeft()
    return upstreamFailure(mapFailedCall(first.value.error), options)
  }

  const key = routeKey(job.alias, candidate, job.project)
  const respond = (route: ResponseRoute): Response => {
    honoContext.header('content-type', 'text/event-stream')
    honoContext.header('cache-control', 'no-cache')
    honoContext.header('connection', 'keep-alive')
    chatLogger.debug('Streaming {model}', { model: route.model })
    return honoStream(honoContext, async (stream) => {
      // Hono starts this before `honoStream` returns, so the dispatch's `settled` sees the stream
      // and leaves its end to the `finally` below; were it never to run, `settled` ends it.
      active.streaming()
      let frameCount = 0
      let failed = false
      const countFailure = streamFailureCounter(key, options.signal)
      const formatted = job.format.stream(
        countingFailures(startingWith(first, events), (failure) => {
          failed = true
          noteAvailability(candidate.canonicalId, job.options, failure)
          countFailure(failure)
        }),
        route
      )
      try {
        for await (const frame of formatted.frames) {
          await stream.write(frame)
          frameCount += 1
        }
        chatLogger.debug('Stream finished: {frameCount} frames in {durationMs} ms', {
          frameCount,
          durationMs: Math.round(performance.now() - start),
          aborted: stream.aborted
        })
      } catch (err: unknown) {
        const mapped = reportThrownFailure(err)
        failed = true
        const thrown = failureClass(mapped)
        // The callback above records a failure pi reports as an error event; this one, a throw.
        // Should both see one failure, the second records the same state and logs nothing more.
        noteAvailability(candidate.canonicalId, job.options, thrown)
        countFailure(thrown)
        chatLogger.debug('Ending stream with an error event after {frameCount} frames', {
          frameCount,
          durationMs: Math.round(performance.now() - start)
        })
        for (const frame of formatted.fail(mapped.body)) await stream.write(frame)
      } finally {
        // A started stream is not yet an answer: a refusal can still come as an error event.
        if (!failed && options.signal?.aborted !== true) {
          noteAvailability(candidate.canonicalId, job.options, 'answered')
          if (job.options.upstreamApiKey === undefined) noteCredentialOk(candidate.login)
        }
        active.end(requestOutcome(failed, options.signal))
      }
    })
  }
  return { kind: 'answered', respond }
}

/**
 * Tries a non-streaming completion on one model.
 *
 * @param honoContext - the request's Hono context
 * @param candidate - the model to call
 * @param job - the pi context, request and call options
 * @returns the outcome: a completion to answer with, a failure, or the answer for a client that
 *   left (the failure, as before #67)
 */
async function attemptComplete(
  honoContext: ProxyContext,
  candidate: ExposedModel,
  job: DispatchJob
): Promise<AttemptOutcome> {
  const { context, request, options } = job
  const start = performance.now()
  // A client that left gets no fallback. pi ends the call `aborted` (or the SDK throws), which
  // maps to a failure; it is logged and answered as the single-model path always did, though
  // nobody reads the answer. Without the abort, a failure is returned for `dispatchChat` to
  // decide on. (The streamed path answers a client that left with an empty body instead.)
  const final = (outcome: AttemptOutcome): AttemptOutcome => {
    if (outcome.kind !== 'failed' || options.signal?.aborted !== true) return outcome
    outcome.report()
    return { kind: 'final', response: honoContext.json(outcome.answer.body, outcome.answer.status) }
  }
  try {
    const message = await piComplete(candidate.model, context, request, options)
    chatLogger.debug('Completion for {model} finished: {stopReason} in {durationMs} ms', {
      model: candidate.canonicalId,
      stopReason: message.stopReason,
      durationMs: Math.round(performance.now() - start)
    })
    if (message.stopReason === 'error' || message.stopReason === 'aborted') {
      return final(upstreamFailure(mapFailedCall(message), options))
    }
    noteAvailability(candidate.canonicalId, job.options, 'answered')
    if (job.options.upstreamApiKey === undefined) noteCredentialOk(candidate.login)
    return {
      kind: 'answered',
      respond: (route) => honoContext.json(job.format.complete(message, route))
    }
  } catch (err: unknown) {
    return final(upstreamFailure(mapUpstreamError(err), options))
  }
}

/** Where an attempt sits in the request's chain. */
interface AttemptStep {
  /** Whether to check the candidate's credential before calling it (the first's already was). */
  readonly checkFirst: boolean
  /** The attempt's number, from 1, counting the skips and refusals in `x_pi.attempts` before it. */
  readonly attempt: number
}

/**
 * Runs one candidate: its credential check (the first's was done before images were fetched),
 * then the streamed or non-streamed call, keeping a copy of a 429, 503 or 529 response for its
 * reset time (#68) and adding each upstream call's usage to the route's totals (#70).
 *
 * @param honoContext - the request's Hono context
 * @param candidate - the model to call
 * @param job - the pi context, request and call options
 * @param step - whether to check the credential first, and the attempt's number
 * @returns how the attempt ended, and the failed response the provider sent, if any
 */
async function runAttempt(
  honoContext: ProxyContext,
  candidate: ExposedModel,
  job: DispatchJob,
  step: AttemptStep
): Promise<{ outcome: AttemptOutcome; captured: FailedResponse | undefined }> {
  chatLogger.debug('Dispatching {model} as {mode}', {
    model: candidate.canonicalId,
    mode: job.request.stream === true ? 'stream' : 'complete',
    upstreamTimeoutMs: job.options.upstreamTimeoutMs
  })
  // An effort that can't reach the model ends the request with a named 422, recording nothing
  // against the model or its login (#422).
  const effortRefused = effortRefusal(job.request, candidate)
  if (effortRefused !== undefined) {
    const response = honoContext.json(effortRefused, HTTP_UNPROCESSABLE_ENTITY)
    return { outcome: { kind: 'final', response }, captured: undefined }
  }
  const refused = step.checkFirst
    ? await checkCredential(candidate.model, job.options.upstreamApiKey)
    : undefined
  if (refused === PROXY_STOPPING) {
    // The proxy is stopping: the request ends here, with no failure recorded and no next target.
    const outcome: AttemptOutcome = {
      kind: 'final',
      response: honoContext.json(refused.body, refused.status)
    }
    return { outcome, captured: undefined }
  }
  if (refused !== undefined) {
    // checkCredential already logged why.
    const outcome: AttemptOutcome = { kind: 'failed', answer: refused, report: () => undefined }
    return { outcome, captured: undefined }
  }
  let captured: FailedResponse | undefined
  const key = routeKey(job.alias, candidate, job.project)
  const capturing: DispatchJob = {
    ...job,
    request: withCandidateEffort(job.request, job.alias, candidate, job.defaultReasoningEffort),
    options: {
      ...job.options,
      // pi makes one call per attempt (its retries are off, PLAN "Cooldowns"); were it to retry,
      // the last failure is the one that says when to come back.
      onFailedResponse: (response) => {
        captured = response
      },
      route: { alias: key.alias, attempt: step.attempt },
      onResult: (message) => {
        recordRouteUsage(key, message.usage)
      },
      // A request with its own key reports that key's account, not the login others share.
      onResponseHeaders:
        job.options.upstreamApiKey === undefined
          ? (headers) => {
              recordQuota(candidate.login, headers)
            }
          : undefined
    }
  }
  const outcome = await (job.request.stream === true
    ? attemptStream(honoContext, candidate, capturing)
    : attemptComplete(honoContext, candidate, capturing))
  return { outcome, captured }
}

/**
 * Answers with the candidate that accepted the request, logging the chain that led to it.
 *
 * @param respond - the accepted attempt's responder
 * @param candidate - the model that answered
 * @param job - the alias, for the route
 * @param attempts - the failed attempts before it
 * @returns the response
 */
function answerWith(
  respond: (route: ResponseRoute) => Response,
  candidate: ExposedModel,
  job: DispatchJob,
  attempts: readonly Attempt[]
): Response {
  if (attempts.length > 0) {
    chatLogger.info(
      'Alias {alias} answered by {model} on {login} after {failedCount} failed attempts',
      {
        alias: job.alias,
        model: candidate.canonicalId,
        login: candidate.login,
        failedCount: attempts.length,
        attempts
      }
    )
  }
  const { login } = attemptOf(candidate)
  return respond({
    model: candidate.canonicalId,
    ...(login === undefined ? {} : { login }),
    ...(job.alias === undefined ? {} : { alias: job.alias }),
    attempts,
    reasoningEffort: answeredEffort(job.request, candidate, job.defaultReasoningEffort)
  })
}

/**
 * Skips a candidate the chain does not call: cooling down (#68) or below its quota reserve (#69).
 * The credential preflight and the dispatch both ask it, so they pass over the same ones (#381).
 *
 * @param chain - the candidates, fallback classes, quota reserve and alias
 * @param position - the candidate's index in `chain.candidates`
 * @param attempts - the attempts so far; a skip is added to them
 * @returns whether the candidate is skipped
 */
function skipsCandidate(
  chain: ChatRoute & { readonly reserve: Reserve; readonly alias: string | undefined },
  position: number,
  attempts: Attempt[]
): boolean {
  return skipCooling(chain, position, attempts) || skipBelowReserve(chain, position, attempts)
}

/**
 * Moves a failed attempt on to the next candidate its failure is named for: records the
 * fallback, logs the hop and lists the attempt.
 *
 * @param job - the route
 * @param position - the failed candidate's index
 * @param failed - the failure's class, or `undefined` for one that never moves on
 * @param attempts - the attempts so far; the failed one is added when the request moves on
 * @returns the next candidate's index, or `undefined` to answer with the failure
 */
function moveOn(
  job: DispatchJob,
  position: number,
  failed: FailureClass | undefined,
  attempts: Attempt[]
): number | undefined {
  const candidate = job.candidates[position]
  const nextPosition = nextFor(job.candidates, position, job, failed)
  const next = nextPosition === undefined ? undefined : job.candidates[nextPosition]
  if (candidate === undefined || next === undefined || failed === undefined) return undefined
  recordRouteFallback(routeKey(job.alias, candidate, job.project))
  logFallback(job.alias, { failed: candidate, next, failure: failed, attempt: attempts.length + 1 })
  attempts.push({ ...attemptOf(candidate), reason: failed })
  return nextPosition
}

/** How one tried candidate ended: the response to send, or the next candidate to try. */
type TriedCandidate = { readonly response: Response } | { readonly next: number }

/**
 * Tries one candidate: calls it, records its cooldown and totals, and either answers or moves on.
 *
 * @param honoContext - the request's Hono context
 * @param job - the route
 * @param position - the candidate's index
 * @param attempts - the attempts so far; a failure the request moves on from is added
 * @returns the response, or the next candidate's index
 */
async function tryCandidate(
  honoContext: ProxyContext,
  job: DispatchJob,
  position: number,
  attempts: Attempt[]
): Promise<TriedCandidate> {
  const candidate = job.candidates[position]
  if (candidate === undefined) throw new Error('A chat route has at least one candidate')
  // A request with its own upstream key isn't using the proxy's login, so its 429s and successes
  // say nothing about the login other clients share (#181 review).
  const sharedLogin = job.options.upstreamApiKey === undefined
  const sentAt = Date.now()
  const key = routeKey(job.alias, candidate, job.project)
  job.active.attempt(candidate.canonicalId, attempts.length + 1)
  recordRouteAttempt(key)
  const { outcome, captured } = await runAttempt(honoContext, candidate, job, {
    checkFirst: position > 0,
    attempt: attempts.length + 1
  })
  if (outcome.kind === 'final') return { response: outcome.response }
  if (outcome.kind === 'answered') {
    if (sharedLogin) clearCooldowns(loginSubject(candidate), sentAt)
    return { response: answerWith(outcome.respond, candidate, job, attempts) }
  }
  const failed = failureClass(outcome.answer)
  const waitMs = recordFailedCall(candidate, job, outcome.answer, captured)
  const next = moveOn(job, position, failed, attempts)
  if (next !== undefined) return { next }
  outcome.report()
  const { answer, headers } = limitAnswer(outcome.answer, waitMs)
  return { response: honoContext.json(answer.body, answer.status, headers) }
}

/**
 * Records a call that failed against its model and login: availability, the route's failure, the
 * login's cooldown, and a provider that refused the credential.
 *
 * @remarks
 * An unreachable shared store (#401) records nothing: it is no verdict on the login, and the chain
 * may still move on past it.
 *
 * @param candidate - the candidate that failed
 * @param job - the route, for the call's options
 * @param answer - the failed answer
 * @param captured - the provider's failed response, when there was one
 * @returns how long the provider asked to wait, when it said
 */
function recordFailedCall(
  candidate: ExposedModel,
  job: DispatchJob,
  answer: FailedAnswer,
  captured: FailedResponse | undefined
): number | undefined {
  if (answer === STORE_UNREACHABLE) return undefined
  const key = routeKey(job.alias, candidate, job.project)
  const failed = failureClass(answer)
  // A request with its own upstream key isn't using the proxy's login, so its 429s say nothing
  // about the login other clients share (#181 review).
  const sharedLogin = job.options.upstreamApiKey === undefined
  // Only a call that ran says anything; a credential refused before it is the `auth` class.
  noteAvailability(candidate.canonicalId, job.options, failed)
  recordRouteFailure(key, failed)
  const waitMs = captured === undefined ? undefined : resetAfterMs(captured)
  if (sharedLogin) recordCooldown(candidate, failed, waitMs)
  // The provider refused the login's credential; one pi could not resolve was recorded, with its
  // reason, when it was checked.
  const missing = answer.body.error.code === CREDENTIALS_MISSING.body.error.code
  if (sharedLogin && failed === 'auth' && !missing) {
    noteCredentialFailure(candidate.login, 'the provider refused the credential (401 or 403)')
  }
  return waitMs
}

/**
 * Runs the request on its candidates in turn and answers with the first that accepts it.
 *
 * @param honoContext - the request's Hono context
 * @param job - the candidates, fallback classes, pi context, request and call options
 * @returns the answer, or the failure the client gets
 */
export async function dispatchChat(honoContext: ProxyContext, job: DispatchJob): Promise<Response> {
  const attempts = [...job.attempts]
  let position = 0
  while (position < job.candidates.length) {
    if (skipsCandidate(job, position, attempts)) {
      position += 1
      continue
    }
    const tried = await tryCandidate(honoContext, job, position, attempts)
    if ('response' in tried) return tried.response
    position = tried.next
  }
  throw new Error('A chat route has at least one candidate')
}
