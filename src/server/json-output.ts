/**
 * Refuses a JSON `response_format` (`json_object`, `json_schema`) that a candidate cannot answer as
 * asked (#519), with a named 422 instead of a free-text 200 (constitution principle I).
 *
 * @remarks
 * Chat completions and the Responses API take the format in their own field. Anthropic does not,
 * so the proxy asks for it as a forced tool call (`src/pi/payload-fields.ts`), which Anthropic
 * allows only without client tools and with thinking off; any other API has no way to be asked,
 * and is refused. A `text` format is the default and is never refused.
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
 * Says why a candidate cannot answer a request's JSON `response_format`, if it cannot.
 *
 * @remarks
 * Checked for each of a route's candidates before any call ({@link fitJsonRoute}), so a fallback
 * chain never answers JSON with a model that would answer it as text. The checks, in order:
 * - the candidate's API has no way to be asked for JSON: refused under `response_format`;
 * - Anthropic, with client `tools` or a `tool_choice`: refused under `tools`, since the forced call
 *   is the only tool it can have;
 * - Anthropic, with thinking on: refused, since Anthropic refuses a forced tool call with thinking
 *   enabled ({@link thinkingRefusal}).
 *
 * @param request - the validated chat request
 * @param candidate - the model about to be called
 * @param defaultEffort - the proxy's `defaultReasoningEffort`
 * @returns the 422 body, or `undefined` when the candidate can answer the request
 */
function jsonOutputRefusal(
  request: ChatCompletionRequest,
  candidate: ExposedModel,
  defaultEffort: ReasoningEffort
): OpenAIError | undefined {
  const format = request.response_format
  if (format === undefined || format.type === 'text') return undefined
  const { api } = candidate.model
  const support = responseFormatSupport(api)
  if (support === undefined) {
    return unsupportedParameter(
      'response_format',
      `response_format ${format.type} is not supported on ${candidate.canonicalId}: its API (${api}) cannot be asked for JSON`
    )
  }
  if (support === 'native') return undefined
  if ((request.tools?.length ?? 0) > 0 || request.tool_choice !== undefined) {
    return unsupportedParameter(
      'tools',
      `response_format ${format.type} cannot be combined with tools or tool_choice on ${candidate.canonicalId}: the JSON answer is a forced tool call`
    )
  }
  return thinkingRefusal(request, candidate, defaultEffort, format.type)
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
 * @param candidate - the Anthropic model about to be called
 * @param defaultEffort - the proxy's `defaultReasoningEffort`
 * @param formatType - the request's `response_format` type, for the message
 * @returns the 422 body, or `undefined` when the candidate runs without thinking
 */
function thinkingRefusal(
  request: ChatCompletionRequest,
  candidate: ExposedModel,
  defaultEffort: ReasoningEffort,
  formatType: string
): OpenAIError | undefined {
  if (thinkingLevelFor(candidate.model, 'none').level !== 'off') {
    return unsupportedParameter(
      'response_format',
      `response_format ${formatType} needs thinking off, which ${candidate.canonicalId} cannot turn off: Anthropic refuses a forced tool call with thinking on`
    )
  }
  const effort = decidedEffortField(request, candidate, defaultEffort).decidedEffort
  if (effort === undefined || thinkingLevelFor(candidate.model, effort).level === 'off') {
    return undefined
  }
  return unsupportedParameter(
    'reasoning_effort',
    `response_format ${formatType} needs thinking off on ${candidate.canonicalId}: Anthropic refuses a forced tool call with thinking on, so send reasoning_effort none`
  )
}

/** A route ready for a request's JSON format, or the 422 its first candidate gets. */
export type JsonRoute<Route> =
  | { readonly kind: 'ready'; readonly route: Route }
  | { readonly kind: 'refused'; readonly error: OpenAIError }

/**
 * Fits a route to a request's JSON `response_format` before anything is called (#519).
 *
 * @remarks
 * The first candidate decides: when it cannot answer, the request gets its named 422 with no call
 * made. Later candidates that cannot answer are left out of the chain, so a fallback never ends in
 * a 422 that hides the failure it moved on from (a 429 would read as a request to fix) and never
 * answers JSON as free text. A request asking for no JSON keeps its route as planned.
 *
 * @typeParam Route - the route's type, kept as given
 * @param route - the planned route
 * @param request - the validated chat request
 * @param defaultEffort - the proxy's `defaultReasoningEffort`
 * @returns the route with only the candidates that can answer, or the first candidate's refusal
 */
export function fitJsonRoute<Route extends ChatRoute>(
  route: Route,
  request: ChatCompletionRequest,
  defaultEffort: ReasoningEffort
): JsonRoute<Route> {
  const [first] = route.candidates
  if (first === undefined) return { kind: 'ready', route }
  const error = jsonOutputRefusal(request, first, defaultEffort)
  if (error !== undefined) return { kind: 'refused', error }
  const candidates = route.candidates.filter(
    (candidate) => jsonOutputRefusal(request, candidate, defaultEffort) === undefined
  )
  return { kind: 'ready', route: { ...route, candidates } }
}
