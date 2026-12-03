/**
 * The reasoning effort each candidate runs at (#230, #397) and the effort the answer reports
 * (#175): the alias target's, else the request's, else the proxy's `defaultReasoningEffort`. A
 * request that sets one for a model no effort reaches is refused (#422).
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
import { type OpenAIError, unsupportedParameter } from '@proxy/server/errors'

/** Logger for chat requests: the same category as the chat route's. */
const chatLogger = proxyLogger('server', 'chat')

/**
 * Logs a replaced client `reasoning_effort`: at info the first time per alias in this process
 * (#230), then at debug, as dropped temperatures are per model.
 */
const logReplacedEffort = firstTimeInfoLog(chatLogger)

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
 * effort to it would change what it is asked for. Nor does a model no effort reaches (#422): the
 * default would be reported as applied and never sent.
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
  if (candidate.reasoningEffort !== undefined) return candidate.reasoningEffort
  if (request.reasoning_effort !== undefined) return request.reasoning_effort
  return candidate.model.reasoning && !takesNoEffort(candidate) ? defaultEffort : undefined
}

/**
 * Refuses a request that sets `reasoning_effort` for a model no effort reaches (#422): sending it
 * on would drop the field silently (constitution principle I), and the answer would report an
 * effort the model never got.
 *
 * @param request - the client's request
 * @param candidate - the model about to be called
 * @returns the `unsupported_parameter` body to answer with as a 422, or `undefined` to call the model
 */
export function effortRefusal(
  request: ChatCompletionRequest,
  candidate: ExposedModel
): OpenAIError | undefined {
  if (request.reasoning_effort === undefined || !takesNoEffort(candidate)) return undefined
  chatLogger.warn('Refused reasoning_effort for {model}, which takes no effort through pi', {
    model: candidate.canonicalId,
    reasoningEffort: request.reasoning_effort
  })
  return unsupportedParameter(
    'reasoning_effort',
    `The model '${candidate.publicId}' runs at its own reasoning effort: the proxy can't send it one. Leave reasoning_effort out.`
  )
}

/**
 * Gives a candidate the request with the effort it runs at (#230, #397).
 *
 * @remarks
 * The alias target's effort replaces the client's `reasoning_effort` (constitution principle I
 * lists the exception): the operator chose the effort for that name, and `x_pi.reasoning_effort`
 * and the log report both. Replacing a different client value is logged at info the first time per
 * alias, then at debug, as listed drops are. The proxy's default is sent only where the request
 * named none, and is reported as `requested: null`.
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
  const effort = candidateEffort(request, candidate, defaultEffort)
  if (effort === undefined || effort === request.reasoning_effort) return request
  const requested = request.reasoning_effort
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
 * `requested` is the client's own value, so a default the proxy applied shows as `null`.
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
