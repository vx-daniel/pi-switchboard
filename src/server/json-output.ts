/**
 * Fits a route to a JSON `response_format` (`json_object`, `json_schema`) before any call (#519):
 * models that cannot answer it are passed over, and a request no model can answer as asked gets a
 * named 422 instead of a free-text 200 (constitution principle I).
 *
 * @remarks
 * Chat completions, the Responses API, Codex and Google take the format in their own fields.
 * Anthropic does not, so the proxy asks for it as a forced tool call (`src/pi/payload-fields.ts`),
 * which Anthropic allows only without client tools and with thinking off. Bedrock and Google's
 * Interactions API have no way to be asked. A `text` format is the default and is never refused.
 *
 * @packageDocumentation
 */

import type { ExposedModel } from '@proxy/openai/model-exposure'
import { thinkingLevelFor } from '@proxy/openai/reasoning-effort'
import type { ChatCompletionRequest, ReasoningEffort } from '@proxy/openai/schemas'
import { responseFormatSupport } from '@proxy/pi/payload-fields'
import { decidedEffortField } from '@proxy/server/alias-effort'
import { type OpenAIError, unsupportedParameter } from '@proxy/server/errors'
import type { ChatRoute } from '@proxy/server/route-plan'

/**
 * Why a candidate cannot answer a JSON format: the 422 it gives, and whether the client can change
 * the request so it can (`fixable`: client tools, or an effort that leaves thinking on) or the
 * model never can (its API has no way to be asked, or it always thinks).
 */
interface JsonRefusal {
  readonly error: OpenAIError
  readonly fixable: boolean
}

/**
 * Says why a candidate cannot answer a request's JSON `response_format`, if it cannot.
 *
 * @remarks
 * The checks, in order:
 * - the candidate's API has no way to be asked for JSON: refused under `response_format`;
 * - Anthropic, with client `tools` or a `tool_choice`: refused under `tools`, since the forced call
 *   is the only tool it can have;
 * - Anthropic, with thinking on: refused, since Anthropic refuses a forced tool call with thinking
 *   enabled ({@link thinkingRefusal}).
 *
 * @param request - the validated chat request, whose `response_format` asks for JSON
 * @param formatType - that format's type, for the message
 * @param candidate - the model about to be called
 * @param defaultEffort - the proxy's `defaultReasoningEffort`
 * @returns the refusal, or `undefined` when the candidate can answer the request
 */
function jsonRefusal(
  request: ChatCompletionRequest,
  formatType: string,
  candidate: ExposedModel,
  defaultEffort: ReasoningEffort
): JsonRefusal | undefined {
  const { api } = candidate.model
  const support = responseFormatSupport(api)
  if (support === undefined) {
    const error = unsupportedParameter(
      'response_format',
      `response_format ${formatType} is not supported on ${candidate.canonicalId}: its API (${api}) cannot be asked for JSON`
    )
    return { error, fixable: false }
  }
  if (support === 'native') return undefined
  if ((request.tools?.length ?? 0) > 0 || request.tool_choice !== undefined) {
    const error = unsupportedParameter(
      'tools',
      `response_format ${formatType} cannot be combined with tools or tool_choice on ${candidate.canonicalId}: the JSON answer is a forced tool call`
    )
    return { error, fixable: true }
  }
  return thinkingRefusal(request, formatType, candidate, defaultEffort)
}

/**
 * Says why an Anthropic candidate would think through a forced tool call, which Anthropic refuses.
 *
 * @remarks
 * - A model pi cannot turn thinking off on (its `thinkingLevelMap` has `off: null`, such as
 *   `claude-sonnet-5-5`) thinks whatever the effort, even with none sent: refused under
 *   `response_format`, as no `reasoning_effort` helps.
 * - Any other model thinks when the effort it runs at (the request's, the alias target's or the
 *   proxy's default) is not `none`: refused under `reasoning_effort`, which the client can set to
 *   `none` (or the operator, on the alias or as `defaultReasoningEffort`).
 *
 * @param request - the validated chat request
 * @param formatType - the request's `response_format` type, for the message
 * @param candidate - the Anthropic model about to be called
 * @param defaultEffort - the proxy's `defaultReasoningEffort`
 * @returns the refusal, or `undefined` when the candidate runs without thinking
 */
function thinkingRefusal(
  request: ChatCompletionRequest,
  formatType: string,
  candidate: ExposedModel,
  defaultEffort: ReasoningEffort
): JsonRefusal | undefined {
  if (thinkingLevelFor(candidate.model, 'none').level !== 'off') {
    const error = unsupportedParameter(
      'response_format',
      `response_format ${formatType} needs thinking off, which ${candidate.canonicalId} cannot turn off: Anthropic refuses a forced tool call with thinking on`
    )
    return { error, fixable: false }
  }
  const effort = decidedEffortField(request, candidate, defaultEffort).decidedEffort
  if (effort === undefined || thinkingLevelFor(candidate.model, effort).level === 'off') {
    return undefined
  }
  const error = unsupportedParameter(
    'reasoning_effort',
    `response_format ${formatType} needs thinking off on ${candidate.canonicalId}: Anthropic refuses a forced tool call with thinking on, so send reasoning_effort none`
  )
  return { error, fixable: true }
}

/** A route ready for a request's JSON format, or the 422 it gets. */
export type JsonRoute<Route> =
  | { readonly kind: 'ready'; readonly route: Route }
  | { readonly kind: 'refused'; readonly error: OpenAIError }

/**
 * Fits a route to a request's JSON `response_format` before anything is called (#519, #520).
 *
 * @remarks
 * - A model that can never answer it (its API has no way to be asked, or it always thinks) is
 *   passed over wherever it stands in the route, as a text-only model is for an image.
 * - Of the rest, the first decides: when the request keeps it from answering (client tools, or
 *   thinking left on), the client gets that 422, which says what to change, rather than a model
 *   the request did not name first. Later ones the request keeps from answering are left out, so
 *   a fallback ends in the failure it moved on from (a 429 would otherwise read as a request to
 *   fix) and never answers JSON as free text.
 * - When no model can ever answer, the client gets the first one's 422.
 *
 * A request asking for no JSON keeps its route as planned.
 *
 * @typeParam Route - the route's type, kept as given
 * @param route - the planned route
 * @param request - the validated chat request
 * @param defaultEffort - the proxy's `defaultReasoningEffort`
 * @returns the route with only the candidates that can answer, or the 422
 */
export function fitJsonRoute<Route extends ChatRoute>(
  route: Route,
  request: ChatCompletionRequest,
  defaultEffort: ReasoningEffort
): JsonRoute<Route> {
  const format = request.response_format
  if (format === undefined || format.type === 'text') return { kind: 'ready', route }
  const checked = route.candidates.map((candidate) => ({
    candidate,
    refusal: jsonRefusal(request, format.type, candidate, defaultEffort)
  }))
  const able = checked.filter(({ refusal }) => refusal?.fixable !== false)
  const [first] = able
  if (first === undefined) {
    const [never] = checked
    if (never?.refusal === undefined) return { kind: 'ready', route }
    return { kind: 'refused', error: never.refusal.error }
  }
  if (first.refusal !== undefined) return { kind: 'refused', error: first.refusal.error }
  const candidates = able
    .filter(({ refusal }) => refusal === undefined)
    .map(({ candidate }) => candidate)
  return { kind: 'ready', route: { ...route, candidates } }
}
