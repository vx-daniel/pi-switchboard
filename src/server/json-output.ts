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

/**
 * Says why a candidate cannot answer a request's JSON `response_format`, if it cannot.
 *
 * @remarks
 * Checked per candidate, before its call, so a fallback chain never answers JSON with a model that
 * would answer it as text. The checks, in order:
 * - the candidate's API has no way to be asked for JSON: refused under `response_format`;
 * - Anthropic, with client `tools` or a `tool_choice`: refused under `tools`, since the forced call
 *   is the only tool it can have;
 * - Anthropic, with thinking on for the effort the candidate runs at (the request's, the alias
 *   target's or the proxy's default): refused under `reasoning_effort`, since Anthropic refuses a
 *   forced tool call with thinking enabled. Set `reasoning_effort` to `none`, or
 *   `defaultReasoningEffort`, to run such a model without thinking.
 *
 * @param request - the validated chat request
 * @param candidate - the model about to be called
 * @param defaultEffort - the proxy's `defaultReasoningEffort`
 * @returns the 422 body, or `undefined` when the candidate can answer the request
 */
export function jsonOutputRefusal(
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
  const effort = decidedEffortField(request, candidate, defaultEffort).decidedEffort
  if (effort !== undefined && thinkingLevelFor(candidate.model, effort).level !== 'off') {
    return unsupportedParameter(
      'reasoning_effort',
      `response_format ${format.type} needs thinking off on ${candidate.canonicalId}: Anthropic refuses a forced tool call with thinking on, so send reasoning_effort none`
    )
  }
  return undefined
}
