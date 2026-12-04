/**
 * The steps of a request's route (#435), as the dispatch takes them: each candidate passed over or
 * called, with its login, for the request's record in memory (`active-requests.ts`), which the
 * admin UI's request detail and Accounts columns read.
 *
 * @remarks
 * A step names its login whether or not the model has another, unlike `x_pi.attempts`, which
 * names it only then: the Accounts page counts calls per login. A candidate whose credential check
 * refused it is `refused`, never `failed`: nothing was sent to the provider (#449 review).
 *
 * @packageDocumentation
 */

import type { FailureClass } from '@proxy/config/schema'
import type { ExposedModel } from '@proxy/openai/model-exposure'
import type { EffortReport } from '@proxy/openai/reasoning-effort'
import type { Attempt } from '@proxy/openai/responses'
import type { RequestAttempt } from '@proxy/server/active-requests'
import { STORE_UNREACHABLE } from '@proxy/server/errors'
import type { FailedAnswer } from '@proxy/server/failure-class'

/**
 * How a candidate ended once the route reached it: served, at the effort it ran at; failed, with
 * the failure's class (none for a failure that has none, such as a 400); refused by its credential
 * check before anything was sent; or ended without an answer.
 */
export type CallResult =
  | { readonly outcome: 'served'; readonly effort: EffortReport | undefined }
  | { readonly outcome: 'failed'; readonly failure: FailureClass | undefined }
  | { readonly outcome: 'refused'; readonly answer: FailedAnswer }
  | { readonly outcome: 'ended' }

/**
 * Names why a credential check refused a candidate: `unavailable` when the shared store can't be
 * reached (#401), no verdict on the login; `auth` when pi can't resolve the credential.
 *
 * @param answer - the answer the check gave
 * @returns the class the route moves on for
 */
export function refusalClass(answer: FailedAnswer): 'auth' | 'unavailable' {
  return answer === STORE_UNREACHABLE ? 'unavailable' : 'auth'
}

/**
 * Passes on the step the route just added to `attempts`, a skip or a refused credential.
 *
 * @param note - where the step goes
 * @param candidate - the candidate the step was for
 * @param attempts - the attempts so far, the step's last
 */
export function noteLastStep(
  note: (step: RequestAttempt) => void,
  candidate: ExposedModel | undefined,
  attempts: readonly Attempt[]
): void {
  const attempt = attempts.at(-1)
  if (candidate === undefined || attempt === undefined) return
  note({
    model: candidate.canonicalId,
    login: candidate.login,
    // The credential preflight adds a skip or a refusal; nothing else adds a step without a call.
    outcome: attempt.skipped === true ? 'skipped' : 'refused',
    failure: attempt.reason,
    at: Date.now()
  })
}

/**
 * Names a candidate's step once the route reached it.
 *
 * @param candidate - the candidate
 * @param sentAt - when the route reached it, in milliseconds since the epoch
 * @param result - how it ended
 * @returns the step, timed until now when it was called
 */
export function calledStep(
  candidate: ExposedModel,
  sentAt: number,
  result: CallResult
): RequestAttempt {
  const named = { model: candidate.canonicalId, login: candidate.login, at: sentAt }
  if (result.outcome === 'refused') {
    return { ...named, outcome: 'refused', failure: refusalClass(result.answer) }
  }
  const step = { ...named, durationMs: Date.now() - sentAt }
  if (result.outcome === 'served') {
    const effort = result.effort === undefined ? {} : { reasoningEffort: result.effort.applied }
    return { ...step, outcome: 'served', ...effort }
  }
  if (result.outcome === 'failed') {
    const failure = result.failure === undefined ? {} : { failure: result.failure }
    return { ...step, outcome: 'failed', ...failure }
  }
  return { ...step, outcome: 'ended' }
}
