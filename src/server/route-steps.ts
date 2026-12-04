/**
 * The steps of a request's route (#435), as the dispatch takes them: each candidate passed over or
 * called, with its login, for the request's record in memory (`active-requests.ts`), which the
 * admin UI's request detail and Accounts columns read.
 *
 * @remarks
 * A step names its login whether or not the model has another, unlike `x_pi.attempts`, which
 * names it only then: the Accounts page counts calls per login.
 *
 * @packageDocumentation
 */

import type { FailureClass } from '@proxy/config/schema'
import type { ExposedModel } from '@proxy/openai/model-exposure'
import type { EffortReport } from '@proxy/openai/reasoning-effort'
import type { Attempt } from '@proxy/openai/responses'
import type { RequestAttempt } from '@proxy/server/active-requests'

/**
 * How a called candidate ended: served, at the effort it ran at; failed, with the failure's class
 * (none for a failure that has none, such as a 400); or ended without an answer.
 */
export type CallResult =
  | { readonly outcome: 'served'; readonly effort: EffortReport | undefined }
  | { readonly outcome: 'failed'; readonly failure: FailureClass | undefined }
  | { readonly outcome: 'ended' }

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
    outcome: attempt.skipped === true ? 'skipped' : 'failed',
    failure: attempt.reason,
    at: Date.now()
  })
}

/**
 * Names a called candidate's step.
 *
 * @param candidate - the candidate called
 * @param sentAt - when it was called, in milliseconds since the epoch
 * @param result - how the call ended
 * @returns the step, timed until now
 */
export function calledStep(
  candidate: ExposedModel,
  sentAt: number,
  result: CallResult
): RequestAttempt {
  const step = {
    model: candidate.canonicalId,
    login: candidate.login,
    at: sentAt,
    durationMs: Date.now() - sentAt
  }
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
