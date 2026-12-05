/**
 * Tests one login from the admin UI (#431): one completion of one token on the login's cheapest
 * model, through pi the way a request is served (`piComplete`, the chat route's own call), and
 * keeps the answer: whether it passed, the failure class, the time taken. Never the reply, never a
 * credential.
 *
 * @remarks
 * A login is tested at most once a minute (`src/pi/login-tests.ts`); a second test inside that is
 * refused with `429` `test_too_soon` and when it may run again. The test refreshes the login's
 * quota bars, as a request does (its response headers are recorded), and a passing one counts as
 * the login's credential working (`login-health.ts`). Each test that runs is recorded in the
 * activity store; a refused one is recorded by the API's refusal recording.
 *
 * @packageDocumentation
 */

import type { Api, Model } from '@earendil-works/pi-ai'
import { recordChange } from '@proxy/activity/trail'
import { type Refusal, refused } from '@proxy/admin/answers'
import { knownLogins } from '@proxy/admin/logins'
import { readExposure } from '@proxy/admin/reads'
import { proxyLogger } from '@proxy/logging'
import { convertMessages } from '@proxy/openai/messages'
import type { ChatCompletionRequest } from '@proxy/openai/schemas'
import { type CompletionOptions, piComplete } from '@proxy/pi/complete'
import { noteCredentialFailure, noteCredentialOk } from '@proxy/pi/login-health'
import { claimLoginTest, type LoginTestResult, noteLoginTest } from '@proxy/pi/login-tests'
import { canonicalModelId } from '@proxy/pi/model-id'
import { recordQuota } from '@proxy/pi/quota'
import { getAvailableModels, getRequestAuth } from '@proxy/pi/registry'
import {
  CREDENTIALS_MISSING,
  type MappedUpstreamError,
  mapFailedCall,
  PROXY_STOPPING,
  STORE_UNREACHABLE
} from '@proxy/server/errors'
import { failureClass } from '@proxy/server/failure-class'
import {
  HTTP_CONFLICT,
  HTTP_SERVICE_UNAVAILABLE,
  HTTP_TOO_MANY_REQUESTS
} from '@proxy/server/http-status'
import { reportThrownFailure, reportUpstreamFailure } from '@proxy/server/upstream-failure-log'
import { MS_PER_SECOND } from '@proxy/utils/time'

/** Logger for the login tests an operator makes. */
const auditLogger = proxyLogger('admin', 'audit')

/** The message the test sends: a short one, whose reply is never kept. */
const TEST_PROMPT = 'Reply with OK.'

/** The request a test makes: one token of output, no stream, on the login's model. */
const TEST_REQUEST: ChatCompletionRequest = {
  model: 'login-test',
  messages: [{ role: 'user', content: TEST_PROMPT }],
  max_tokens: 1
}

/** A test's inputs: who asks, which login, the clock and the upstream timeout. */
export interface LoginTestChange {
  /** The operator, an editor, for the audit line and the activity record. */
  readonly operator: string
  /** The login, as pi names it. */
  readonly login: string
  /** The time, in milliseconds since the epoch. */
  readonly now: number
  /** The longest the provider may go without sending anything, as a request has it. */
  readonly upstreamTimeoutMs: number
}

/** What a test answered: a result to show, or a refusal with the status and message to send. */
export type LoginTestOutcome =
  | { readonly kind: 'answered'; readonly result: LoginTestResult }
  | {
      readonly kind: 'refused'
      readonly refusal: Refusal
      /** Seconds until the test may run again, for a `Retry-After` header. */
      readonly retryAfterSeconds?: number
    }

/** The model a test runs on, and whether the exposure config exposes it. */
interface TestModel {
  readonly model: Model<Api>
  /** Whether a client could name it: `false` when the login's exposed models are none. */
  readonly exposed: boolean
}

/**
 * Picks the cheapest of some models: the lowest price of input plus output tokens.
 *
 * @param models - the models
 * @returns the cheapest, or `undefined` for none
 */
function cheapestOf(models: readonly Model<Api>[]): Model<Api> | undefined {
  return models.toSorted(
    (left, right) => left.cost.input + left.cost.output - (right.cost.input + right.cost.output)
  )[0]
}

/**
 * Lists the models the exposure config exposes under a login, disabled logins included: a
 * `{provider}-N` login's models are its base's, listed once with each login beside them.
 *
 * @param login - the login
 * @returns its exposed models; empty when none is, or the exposure config can't be applied
 */
async function exposedModels(login: string): Promise<Model<Api>[]> {
  const exposure = await readExposure()
  if (!exposure.ok) return []
  return exposure.models.flatMap((exposed) =>
    [...(exposed.logins ?? [exposed]), ...(exposed.disabledLogins ?? [])]
      .filter((candidate) => candidate.login === login)
      .map((candidate) => candidate.model)
  )
}

/**
 * Picks a login's cheapest exposed model, so a test never calls a model the operator hid
 * (#461 review, principle VI's spirit); only when the login has no exposed model, its cheapest
 * available one, and the result says so.
 *
 * @param login - the login
 * @returns the model and whether it is exposed, or `undefined` when the login has none available
 */
async function testModel(login: string): Promise<TestModel | undefined> {
  const exposed = cheapestOf(await exposedModels(login))
  if (exposed !== undefined) return { model: exposed, exposed: true }
  const available = cheapestOf(getAvailableModels().filter((model) => model.provider === login))
  return available === undefined ? undefined : { model: available, exposed: false }
}

/**
 * Keeps what a test says about the login's credential, as a request's call does: a pass marks it
 * working, a refused credential (`auth`) failing. Cooldowns are left as they are.
 *
 * @param login - the login
 * @param failed - the test's failure, or `undefined` when it passed
 * @param now - the time
 */
function noteHealth(login: string, failed: MappedUpstreamError | undefined, now: number): void {
  if (failed === undefined) noteCredentialOk(login, now)
  else if (failureClass(failed) === 'auth') {
    noteCredentialFailure(login, failed.body.error.code ?? failed.body.error.message, now)
  }
}

/**
 * Makes the one-token call, as a chat request makes its call, and says how it failed.
 *
 * @param model - the login's cheapest model
 * @param login - the login, whose quota the response headers report
 * @param upstreamTimeoutMs - the longest the provider may go without sending anything
 * @returns the mapped failure, or `undefined` when the model answered
 */
async function oneTokenCall(
  model: Model<Api>,
  login: string,
  upstreamTimeoutMs: number
): Promise<MappedUpstreamError | undefined> {
  const conversion = convertMessages(TEST_REQUEST.messages)
  if (!conversion.ok) throw new Error('The test message does not convert')
  const options: CompletionOptions = {
    upstreamTimeoutMs,
    route: { alias: null, attempt: 1 },
    onResponseHeaders: (headers) => {
      recordQuota(login, headers)
    }
  }
  try {
    const message = await piComplete(model, conversion.context, TEST_REQUEST, options)
    if (message.stopReason === 'error' || message.stopReason === 'aborted') {
      return reportUpstreamFailure(mapFailedCall(message))
    }
    return undefined
  } catch (error: unknown) {
    return reportThrownFailure(error)
  }
}

/**
 * Tests a login's credential first, as a chat request does before it calls the model: a login
 * pi has no usable credential for fails `auth`, and a stopping proxy or unreachable store fails as
 * the chat route answers them.
 *
 * @param model - the login's cheapest model
 * @returns `undefined` when the credential resolves, else the failure or `'stopping'`
 */
async function credentialFailure(
  model: Model<Api>
): Promise<MappedUpstreamError | 'stopping' | undefined> {
  const auth = await getRequestAuth(model)
  if (auth.ok) return undefined
  if ('stopping' in auth) return 'stopping'
  if ('storeUnreachable' in auth) return STORE_UNREACHABLE
  return CREDENTIALS_MISSING
}

/**
 * Keeps and records a test that ran: the login's last result, the audit line, and the activity
 * record, which says the result and never the reply.
 *
 * @param change - the test's inputs
 * @param result - how it went
 */
function keepResult(change: LoginTestChange, result: LoginTestResult): void {
  noteLoginTest(change.login, result)
  const outcome = result.ok
    ? `pass in ${String(result.durationMs)} ms`
    : `fail: ${result.failure ?? result.code ?? 'unknown'} in ${String(result.durationMs)} ms`
  auditLogger.info('{operator} tested login {login} on {model}: {outcome}', {
    operator: change.operator,
    login: change.login,
    model: result.model,
    outcome
  })
  recordChange({
    actor: change.operator,
    surface: 'web',
    action: 'login.test',
    target: change.login,
    after: outcome
  })
}

/**
 * Tests a login with one 1-token completion on its cheapest model, unless it was tested less than
 * a minute ago.
 *
 * @param change - the operator, the login, the clock and the upstream timeout
 * @returns the result, or the refusal: an unknown login (`404`), a login with no model (`409`),
 *   a test too soon (`429`, with when it may run again), or a proxy that is stopping (`503`)
 */
export async function testLogin(change: LoginTestChange): Promise<LoginTestOutcome> {
  const { login, now, upstreamTimeoutMs } = change
  const logins = await knownLogins(login)
  if ('status' in logins) return { kind: 'refused', refusal: logins }
  const chosen = await testModel(login)
  if (chosen === undefined) {
    return {
      kind: 'refused',
      refusal: refused(HTTP_CONFLICT, 'no_model', `Login ${login} has no model to test with.`)
    }
  }
  const { model } = chosen
  const retryAt = claimLoginTest(login, now)
  if (retryAt !== undefined) {
    const retryAfterSeconds = Math.ceil((retryAt - now) / MS_PER_SECOND)
    return {
      kind: 'refused',
      refusal: refused(
        HTTP_TOO_MANY_REQUESTS,
        'test_too_soon',
        `Login ${login} was tested less than a minute ago; test it again in ${String(retryAfterSeconds)} s.`
      ),
      retryAfterSeconds
    }
  }
  const credential = await credentialFailure(model)
  if (credential === 'stopping') {
    return {
      kind: 'refused',
      refusal: refused(
        HTTP_SERVICE_UNAVAILABLE,
        'proxy_stopping',
        PROXY_STOPPING.body.error.message
      )
    }
  }
  const started = performance.now()
  const failed = credential ?? (await oneTokenCall(model, login, upstreamTimeoutMs))
  const durationMs = Math.round(performance.now() - started)
  const failure = failed === undefined ? null : failureClass(failed)
  noteHealth(login, failed, now)
  const result: LoginTestResult = {
    testedAt: now,
    ok: failed === undefined,
    failure: failure ?? null,
    code: failed === undefined ? null : failed.body.error.code,
    durationMs,
    model: canonicalModelId(model),
    exposed: chosen.exposed
  }
  keepResult(change, result)
  return { kind: 'answered', result }
}
