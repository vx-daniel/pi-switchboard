/**
 * The reasoning effort each candidate runs at (#230, #397) and the effort the answer reports
 * (#175): the alias target's, else the request's, else the proxy's `defaultReasoningEffort`. On a
 * model no effort reaches, the request's is dropped and reported as not applied (#422).
 *
 * @packageDocumentation
 */

import { firstTimeInfoLog, proxyLogger } from '@proxy/logging'
import type { ExposedModel } from '@proxy/openai/model-exposure'
import {
  type EffortReport,
  effortReport,
  supportedReasoningEfforts
} from '@proxy/openai/reasoning-effort'
import type { ChatCompletionRequest, ReasoningEffort } from '@proxy/openai/schemas'

/** Logger for chat requests: the same category as the chat route's. */
const chatLogger = proxyLogger('server', 'chat')

/**
 * Logs a replaced client `reasoning_effort`: at info the first time per alias in this process
 * (#230), then at debug, as dropped temperatures are per model.
 */
const logReplacedEffort = firstTimeInfoLog(chatLogger)

/**
 * Logs a dropped `reasoning_effort` on a model no effort reaches (#422): at info the first time
 * per model in this process, then at debug, as dropped temperatures are.
 */
const logDroppedEffort = firstTimeInfoLog(chatLogger)

/**
 * Says whether no reasoning effort reaches a model that reasons: pi sends it none, whatever is
 * asked (#422; Amazon Ergo and others on Bedrock), so it runs at its own.
 *
 * @param candidate - the model about to be called
 * @returns whether it reasons and lists no effort it runs at as asked
 */
function takesNoEffort(candidate: ExposedModel): boolean {
  return candidate.model.reasoning && supportedReasoningEfforts(candidate.model).length === 0
}

/**
 * The effort a candidate runs at (#230, #397): the alias target's when it sets one, else the
 * request's `reasoning_effort`, else `defaultEffort` when the model reasons.
 *
 * @remarks
 * A model without reasoning gets no default: pi would have nothing to run it at, and sending an
 * effort to it would change what it is asked for. A model no effort reaches gets none at all
 * (#422): pi would send it nothing, and the answer would report an effort the model never got.
 *
 * @param request - the client's request
 * @param candidate - the model about to be called
 * @param defaultEffort - the proxy's `defaultReasoningEffort`
 * @returns the effort, or `undefined` when neither the request nor the default sets one
 */
function candidateEffort(
  request: ChatCompletionRequest,
  candidate: ExposedModel,
  defaultEffort: ReasoningEffort
): ReasoningEffort | undefined {
  if (takesNoEffort(candidate)) return undefined
  if (candidate.reasoningEffort !== undefined) return candidate.reasoningEffort
  if (request.reasoning_effort !== undefined) return request.reasoning_effort
  return candidate.model.reasoning ? defaultEffort : undefined
}

/**
 * Takes a request's `reasoning_effort` off for a model no effort reaches (#422), logging the drop:
 * constitution principle I lists it, since clients that send one effort to every model would
 * otherwise get a `422` from every such model.
 *
 * @param request - the client's request, which sets an effort
 * @param candidate - the model about to be called
 * @returns the request without it
 */
function withoutEffort(
  request: ChatCompletionRequest,
  candidate: ExposedModel
): ChatCompletionRequest {
  const { reasoning_effort: requested, ...rest } = request
  logDroppedEffort(
    candidate.canonicalId,
    'Dropped reasoning_effort {reasoningEffort} for {model}: pi sends it no effort, so it runs at its own',
    { model: candidate.canonicalId, reasoningEffort: requested }
  )
  return rest
}

/**
 * Gives a candidate the request with the effort it runs at (#230, #397).
 *
 * @remarks
 * The alias target's effort replaces the client's `reasoning_effort` (constitution principle I
 * lists the exception): the operator chose the effort for that name, and `x_pi.reasoning_effort`
 * and the log report both. Replacing a different client value is logged at info the first time per
 * alias, then at debug, as listed drops are. The proxy's default is sent only where the request
 * named none, and is reported as `requested: null`. On a model no effort reaches, the request's is
 * dropped (#422).
 *
 * @param request - the client's request
 * @param alias - the alias it named, for the log
 * @param candidate - the model about to be called
 * @param defaultEffort - the proxy's `defaultReasoningEffort`
 * @returns the request to send it: unchanged when it already carries the effort
 */
export function withCandidateEffort(
  request: ChatCompletionRequest,
  alias: string | undefined,
  candidate: ExposedModel,
  defaultEffort: ReasoningEffort
): ChatCompletionRequest {
  const requested = request.reasoning_effort
  if (requested !== undefined && takesNoEffort(candidate)) return withoutEffort(request, candidate)
  const effort = candidateEffort(request, candidate, defaultEffort)
  if (effort === undefined || effort === requested) return request
  if (requested !== undefined) {
    const name = alias ?? candidate.canonicalId
    logReplacedEffort(
      name,
      'Alias {alias} runs {model} at reasoning_effort {aliasEffort}, not the requested {reasoningEffort}',
      { alias: name, model: candidate.canonicalId, aliasEffort: effort, reasoningEffort: requested }
    )
  }
  return { ...request, reasoning_effort: effort }
}

/**
 * Reports the effort the candidate that answered ran at, as `x_pi.reasoning_effort`.
 *
 * @remarks
 * The model that answered decides it (#175), not the one the request named. The report's
 * `requested` is the client's own value, so a default the proxy applied shows as `null`. On a
 * model no effort reaches, a requested effort is reported with `applied: null` (#422).
 *
 * @param request - the client's request
 * @param candidate - the model that answered
 * @param defaultEffort - the proxy's `defaultReasoningEffort`
 * @returns what was asked and what ran, or `undefined` when no effort applies to the model
 */
export function answeredEffort(
  request: ChatCompletionRequest,
  candidate: ExposedModel,
  defaultEffort: ReasoningEffort
): EffortReport | undefined {
  if (request.reasoning_effort !== undefined && takesNoEffort(candidate)) {
    return { requested: request.reasoning_effort, applied: null }
  }
  return effortReport(
    candidate.model,
    request.reasoning_effort,
    candidateEffort(request, candidate, defaultEffort)
  )
}

/**
 * The effort the first candidate runs at, as a field of the chat route's "resolved" log line
 * (#397), so a defaulted effort shows beside the request's and the alias target's.
 *
 * @param request - the client's request
 * @param candidate - the model the request goes to first
 * @param defaultEffort - the proxy's `defaultReasoningEffort`
 * @returns `{ decidedEffort }`, or an empty object when no effort applies to the model
 */
export function decidedEffortField(
  request: ChatCompletionRequest,
  candidate: ExposedModel,
  defaultEffort: ReasoningEffort
): { decidedEffort?: ReasoningEffort } {
  const effort = candidateEffort(request, candidate, defaultEffort)
  return effort === undefined ? {} : { decidedEffort: effort }
}
