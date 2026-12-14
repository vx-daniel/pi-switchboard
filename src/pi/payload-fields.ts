/**
 * Translation of a request's OpenAI fields into each pi API's payload: passed through for
 * OpenAI-compatible chat APIs, reshaped for OpenAI's Responses API, translated for Anthropic and
 * Google, narrowed for Codex.
 *
 * @remarks
 * `src/pi/complete.ts` applies these through pi's `onPayload` hook (`passthroughHook`).
 *
 * @packageDocumentation
 */

import type { ChatCompletionRequest } from '@proxy/openai/schemas'
import { isRecord } from '@proxy/utils/guards'

/**
 * APIs that get every OpenAI passthrough field ({@link OPENAI_PASSTHROUGH_FIELDS}) verbatim, as
 * top-level payload properties: they speak chat completions.
 */
const OPENAI_FULL_PASSTHROUGH_APIS = new Set(['openai-completions', 'mistral-conversations'])

/**
 * APIs that speak OpenAI's Responses API: they get the passthrough fields it defines, in its
 * shapes ({@link collectResponsesPayloadFields}). A chat-completions field it lacks (`stop`,
 * `seed`, `frequency_penalty`, `presence_penalty`, `prediction`) is not sent (#365).
 */
const OPENAI_RESPONSES_APIS = new Set(['openai-responses', 'azure-openai-responses'])

/**
 * APIs that get only `tool_choice` and `parallel_tool_calls`.
 *
 * @remarks
 * The Codex Responses API rejects other standard fields (top_p, seed, stop, user,
 * frequency_penalty, etc.) with "Unsupported parameter". pi 1.4.0 sends
 * `tool_choice: options.toolChoice ?? "auto"` and hardcodes `parallel_tool_calls: true`;
 * onPayload overrides both when the client sends explicit values.
 */
const CODEX_APIS = new Set(['openai-codex-responses'])

/** APIs whose passthrough fields are translated to Anthropic's names and shapes. */
export const ANTHROPIC_APIS = new Set(['anthropic-messages'])

/** APIs whose passthrough fields are patched onto Google's `config` by {@link patchGooglePayload}. */
const GOOGLE_APIS = new Set(['google-generative-ai', 'google-vertex'])

/**
 * Google's Interactions API (the Google AI Ultra plan, pi 1.10): its fields are patched onto the
 * payload's `generation_config` by {@link patchGoogleInteractionsPayload}, a different shape from
 * {@link GOOGLE_APIS}'.
 */
const GOOGLE_INTERACTIONS_API = 'google-interactions'

// ---------------------------------------------------------------------------
// OpenAI-compatible payload fields
// ---------------------------------------------------------------------------

/** Request fields forwarded verbatim to OpenAI-compatible APIs, in payload order. */
const OPENAI_PASSTHROUGH_FIELDS = [
  'stop',
  'user',
  'top_p',
  'frequency_penalty',
  'presence_penalty',
  'seed',
  'response_format',
  'tool_choice',
  'parallel_tool_calls',
  'metadata',
  'prediction'
] as const satisfies readonly (keyof ChatCompletionRequest)[]

/**
 * Collects the OpenAI passthrough fields the request sets, for flat injection into the payload.
 *
 * @remarks
 * Exported for unit tests.
 *
 * @param request - the validated chat request
 * @returns the set fields under their OpenAI names, or `undefined` when none is set
 * @internal
 */
export function collectOpenAIPayloadFields(
  request: ChatCompletionRequest
): Record<string, unknown> | undefined {
  const fields: Record<string, unknown> = {}
  let hasFields = false

  for (const key of OPENAI_PASSTHROUGH_FIELDS) {
    const value = request[key]
    if (value !== undefined) {
      fields[key] = value
      hasFields = true
    }
  }

  return hasFields ? fields : undefined
}

// ---------------------------------------------------------------------------
// OpenAI Responses API payload translation
// ---------------------------------------------------------------------------

/** Request fields the Responses API takes under the same name and in the same shape. */
const RESPONSES_SAME_FIELDS = [
  'top_p',
  'user',
  'parallel_tool_calls',
  'metadata'
] as const satisfies readonly (keyof ChatCompletionRequest)[]

/** A `tool_choice` in the Responses API's shape: a mode, or `{ type: "function", name }`. */
type ResponsesToolChoice = 'none' | 'auto' | 'required' | { type: 'function'; name: string }

/**
 * Translates a chat `tool_choice` to the Responses API's (#365): a mode is the same, and a forced
 * function names it at the top level, where chat completions nests it under `function`.
 *
 * @param toolChoice - the request's `tool_choice`
 * @returns the Responses API's `tool_choice`
 */
function responsesToolChoice(
  toolChoice: NonNullable<ChatCompletionRequest['tool_choice']>
): ResponsesToolChoice {
  return typeof toolChoice === 'string'
    ? toolChoice
    : { type: 'function', name: toolChoice.function.name }
}

/**
 * Translates a chat `response_format` to the Responses API's `text.format` (#365): a JSON schema's
 * fields sit at the top level there, where chat completions nests them under `json_schema`.
 *
 * @param format - the request's `response_format`
 * @returns the `text.format` object; a `strict` of `null` is left out, as chat's default
 */
function responsesTextFormat(
  format: NonNullable<ChatCompletionRequest['response_format']>
): Record<string, unknown> {
  if (format.type !== 'json_schema') return { type: format.type }
  const { name, description, schema, strict } = format.json_schema
  return {
    type: 'json_schema',
    name,
    ...(description === undefined ? {} : { description }),
    ...(schema === undefined ? {} : { schema }),
    ...(strict === undefined || strict === null ? {} : { strict })
  }
}

/**
 * Collects the passthrough fields OpenAI's Responses API defines, in its shapes.
 *
 * @remarks
 * `top_p`, `user`, `parallel_tool_calls` and `metadata` go as they are; `tool_choice` and
 * `response_format` (as `text.format`) are translated. pi's Responses adapters send no `text`, so
 * it is set whole. The rest of {@link OPENAI_PASSTHROUGH_FIELDS} has no equivalent there and is
 * not sent: OpenAI refuses an unknown top-level field.
 *
 * Exported for unit tests.
 *
 * @param request - the validated chat request
 * @returns the fields to set on the payload, or `undefined` when none is set
 * @internal
 */
export function collectResponsesPayloadFields(
  request: ChatCompletionRequest
): Record<string, unknown> | undefined {
  const fields: Record<string, unknown> = {}
  for (const key of RESPONSES_SAME_FIELDS) {
    const value = request[key]
    if (value !== undefined) fields[key] = value
  }
  if (request.tool_choice !== undefined) {
    fields['tool_choice'] = responsesToolChoice(request.tool_choice)
  }
  if (request.response_format !== undefined) {
    fields['text'] = { format: responsesTextFormat(request.response_format) }
  }
  return Object.keys(fields).length > 0 ? fields : undefined
}

// ---------------------------------------------------------------------------
// Anthropic payload translation
// ---------------------------------------------------------------------------

/**
 * Translates OpenAI `tool_choice` to Anthropic's `tool_choice` format.
 *
 * @remarks
 * - `"auto"` → `{ type: "auto" }`
 * - `"none"` → `{ type: "none" }` (Anthropic skips tool calling)
 * - `"required"` → `{ type: "any" }` (forces tool use)
 * - `{ type: "function", function: { name } }` → `{ type: "tool", name }`
 *
 * Exported for unit tests.
 *
 * @param toolChoice - the request's `tool_choice`, or `undefined` when not sent
 * @returns a new Anthropic `tool_choice` object, or `undefined` when `toolChoice` is
 * @internal
 */
export function translateToolChoiceForAnthropic(
  toolChoice: ChatCompletionRequest['tool_choice']
): Record<string, unknown> | undefined {
  if (toolChoice === undefined) {
    return undefined
  }
  if (toolChoice === 'auto') {
    return { type: 'auto' }
  }
  if (toolChoice === 'none') {
    return { type: 'none' }
  }
  if (toolChoice === 'required') {
    return { type: 'any' }
  }
  // Named function choice: { type: "function", function: { name } }
  return { type: 'tool', name: toolChoice.function.name }
}

/**
 * Collects Anthropic-format fields translated from the OpenAI request.
 *
 * @remarks
 * Translations:
 * - `top_p` → `top_p` (same name)
 * - `stop` → `stop_sequences` (always an array)
 * - `tool_choice` → Anthropic's `tool_choice` ({@link translateToolChoiceForAnthropic})
 * - `parallel_tool_calls: false` → `disable_parallel_tool_use: true` on `tool_choice` (with
 *   `{ type: "auto" }` when the request sets no `tool_choice`)
 *
 * `user` is not here: it goes to pi as `metadata.user_id`, set in `buildStreamOptions`.
 *
 * Skipped silently, as Anthropic has no equivalent: seed, frequency_penalty, presence_penalty,
 * response_format, prediction, metadata (arbitrary keys).
 *
 * Exported for unit tests.
 *
 * @param request - the validated chat request
 * @returns the translated fields, or `undefined` when none applies
 * @internal
 */
export function collectAnthropicPayloadFields(
  request: ChatCompletionRequest
): Record<string, unknown> | undefined {
  const fields: Record<string, unknown> = {}
  let hasFields = false

  if (request.top_p !== undefined) {
    fields['top_p'] = request.top_p
    hasFields = true
  }

  if (request.stop !== undefined) {
    const sequences = Array.isArray(request.stop) ? request.stop : [request.stop]
    fields['stop_sequences'] = sequences
    hasFields = true
  }

  // Build tool_choice with optional disable_parallel_tool_use
  const toolChoice = translateToolChoiceForAnthropic(request.tool_choice)
  const disableParallel = request.parallel_tool_calls === false

  if (toolChoice !== undefined) {
    if (disableParallel) {
      toolChoice['disable_parallel_tool_use'] = true
    }
    fields['tool_choice'] = toolChoice
    hasFields = true
  } else if (disableParallel) {
    // No explicit tool_choice but parallel disabled: set auto with flag
    fields['tool_choice'] = { type: 'auto', disable_parallel_tool_use: true }
    hasFields = true
  }

  return hasFields ? fields : undefined
}

// ---------------------------------------------------------------------------
// Google payload translation
// ---------------------------------------------------------------------------

/**
 * Translates OpenAI `tool_choice` to a Google `FunctionCallingConfigMode` string.
 *
 * @remarks
 * `"auto"` → `"AUTO"`, `"none"` → `"NONE"`, `"required"` → `"ANY"`. A named function also gives
 * `"ANY"`: the name is not passed on, so the model must call a tool but may pick any.
 *
 * @param toolChoice - the request's `tool_choice`, or `undefined` when not sent
 * @returns the mode, or `undefined` when `toolChoice` is
 */
function translateToolChoiceForGoogle(
  toolChoice: ChatCompletionRequest['tool_choice']
): string | undefined {
  if (toolChoice === undefined) {
    return undefined
  }
  if (toolChoice === 'auto') {
    return 'AUTO'
  }
  if (toolChoice === 'none') {
    return 'NONE'
  }
  // "required" or named function -> force tool use
  return 'ANY'
}

/**
 * Patches the translated passthrough fields into Google's payload, in place.
 *
 * @remarks
 * pi 1.4.0 builds `{ model, contents, config }`, with its own generation fields (temperature,
 * maxOutputTokens) flat on `config` and `toolConfig` beside them (pi-ai
 * dist/api/google-generative-ai.js and google-vertex.js, `buildParams`). `@google/genai` turns
 * those flat keys into the wire request's `generationConfig`; it does not read a nested
 * `config.generationConfig` (#110). This function writes:
 * - top_p, stop, seed, frequency_penalty, presence_penalty → flat on `config`
 *   (`topP`, `stopSequences`, `seed`, `frequencyPenalty`, `presencePenalty`)
 * - tool_choice → `config.toolConfig.functionCallingConfig.mode`
 *
 * A request field overrides a same-named key pi set: the client asked for that value. pi 1.4.0
 * sets none of the generation keys, but sets `toolConfig.functionCallingConfig.mode` whenever the
 * request has tools (the proxy passes it no `toolChoice`), so `tool_choice` replaces that mode.
 *
 * Skipped silently: response_format, metadata, prediction, parallel_tool_calls, user.
 *
 * Exported for unit tests.
 *
 * @param payload - the payload pi built; changed in place
 * @param request - the validated chat request
 * @returns whether anything was patched; `false` when the payload has no `config` object
 * @internal
 */
export function patchGooglePayload(
  payload: Record<string, unknown>,
  request: ChatCompletionRequest
): boolean {
  // Without a `config` object there is nothing to patch
  const config = isRecord(payload['config']) ? payload['config'] : undefined
  if (config === undefined) {
    return false
  }

  let patched = false
  // Flat on `config`, beside pi's own fields: @google/genai builds the wire request's
  // generationConfig from these keys and never reads a `config.generationConfig` object (#110).
  const genFields = collectGoogleGenerationFields(request)
  if (Object.keys(genFields).length > 0) {
    Object.assign(config, genFields)
    patched = true
  }

  // Tool choice -> toolConfig.functionCallingConfig.mode
  const mode = translateToolChoiceForGoogle(request.tool_choice)
  if (mode !== undefined) {
    const toolConfig = isRecord(config['toolConfig']) ? config['toolConfig'] : {}
    const funcConfig = isRecord(toolConfig['functionCallingConfig'])
      ? toolConfig['functionCallingConfig']
      : {}
    funcConfig['mode'] = mode
    toolConfig['functionCallingConfig'] = funcConfig
    config['toolConfig'] = toolConfig
    patched = true
  }

  return patched
}

/**
 * Collects the Google generation fields (camelCase) translated from the request.
 *
 * @param request - the validated chat request
 * @returns `topP`, `stopSequences`, `seed`, `frequencyPenalty` and `presencePenalty`, where set;
 *   empty when none is
 */
function collectGoogleGenerationFields(request: ChatCompletionRequest): Record<string, unknown> {
  const fields: Record<string, unknown> = {}
  if (request.top_p !== undefined) {
    fields['topP'] = request.top_p
  }
  if (request.stop !== undefined) {
    fields['stopSequences'] = Array.isArray(request.stop) ? request.stop : [request.stop]
  }
  if (request.seed !== undefined) {
    fields['seed'] = request.seed
  }
  if (request.frequency_penalty !== undefined) {
    fields['frequencyPenalty'] = request.frequency_penalty
  }
  if (request.presence_penalty !== undefined) {
    fields['presencePenalty'] = request.presence_penalty
  }
  return fields
}

// ---------------------------------------------------------------------------
// Google Interactions API payload translation
// ---------------------------------------------------------------------------

/**
 * Translates OpenAI `tool_choice` to the Interactions API's `generation_config.tool_choice`.
 *
 * @remarks
 * A mode keeps its name, `required` is `any`, and a named function is `allowed_tools` with mode
 * `any` and that one name, so the model must call it and no other (Google's ToolChoiceConfig).
 *
 * @param toolChoice - the request's `tool_choice`
 * @returns the Interactions API's `tool_choice`
 */
function translateToolChoiceForInteractions(
  toolChoice: NonNullable<ChatCompletionRequest['tool_choice']>
): string | Record<string, unknown> {
  if (toolChoice === 'required') return 'any'
  if (typeof toolChoice === 'string') return toolChoice
  return { allowed_tools: { mode: 'any', tools: [toolChoice.function.name] } }
}

/**
 * Patches the translated passthrough fields into an Interactions API payload, in place.
 *
 * @remarks
 * pi 1.10.0 builds `{ model, store, stream, tools, generation_config, … }`
 * (pi-ai dist/api/google-interactions.js, `buildRequest`) and sends `generation_config.tool_choice`
 * only from its own `toolChoice` option, which takes no `any`; the proxy passes it none. Written:
 * - tool_choice → `generation_config.tool_choice`, when the payload has tools (as pi does)
 * - stop → `generation_config.stop_sequences` (always an array)
 * - seed → `generation_config.seed`
 *
 * Skipped, as the API has no equivalent: top_p, frequency_penalty, presence_penalty,
 * response_format, user, metadata, prediction, parallel_tool_calls.
 *
 * Exported for unit tests.
 *
 * @param payload - the payload pi built; changed in place
 * @param request - the validated chat request
 * @returns whether anything was patched
 * @internal
 */
export function patchGoogleInteractionsPayload(
  payload: Record<string, unknown>,
  request: ChatCompletionRequest
): boolean {
  const fields: Record<string, unknown> = {}
  const hasTools = Array.isArray(payload['tools']) && payload['tools'].length > 0
  if (request.tool_choice !== undefined && hasTools) {
    fields['tool_choice'] = translateToolChoiceForInteractions(request.tool_choice)
  }
  if (request.stop !== undefined) {
    fields['stop_sequences'] = Array.isArray(request.stop) ? request.stop : [request.stop]
  }
  if (request.seed !== undefined) fields['seed'] = request.seed
  if (Object.keys(fields).length === 0) return false

  const config = isRecord(payload['generation_config']) ? payload['generation_config'] : {}
  Object.assign(config, fields)
  payload['generation_config'] = config
  return true
}

// ---------------------------------------------------------------------------
// Codex Responses API (restricted passthrough)
// ---------------------------------------------------------------------------

/**
 * Collects the restricted set of fields the Codex Responses API accepts.
 *
 * @remarks
 * Only tool_choice and parallel_tool_calls are supported. pi sends tool_choice "auto" unless told
 * otherwise and hardcodes parallel_tool_calls: true; these overrides let clients control tool
 * behavior explicitly (`required`, a named tool, `parallel_tool_calls: false`). A named tool is
 * sent in the Responses API's shape, `{ type: "function", name }` (#365).
 *
 * Exported for unit tests.
 *
 * @param request - the validated chat request
 * @returns `tool_choice` and `parallel_tool_calls` where set, or `undefined` when neither is
 * @internal
 */
export function collectCodexPayloadFields(
  request: ChatCompletionRequest
): Record<string, unknown> | undefined {
  const fields: Record<string, unknown> = {}
  let hasFields = false

  if (request.tool_choice !== undefined) {
    fields['tool_choice'] = responsesToolChoice(request.tool_choice)
    hasFields = true
  }
  if (request.parallel_tool_calls !== undefined) {
    fields['parallel_tool_calls'] = request.parallel_tool_calls
    hasFields = true
  }

  return hasFields ? fields : undefined
}

// ---------------------------------------------------------------------------
// Unified dispatch
// ---------------------------------------------------------------------------

/**
 * Collects the flat payload fields for the target API from an OpenAI request.
 *
 * @remarks
 * Dispatches on the API:
 * - OpenAI-compatible chat completions: every standard field, same names
 * - OpenAI Responses: the fields it defines, in its shapes
 * - Codex: tool_choice and parallel_tool_calls only
 * - Anthropic: translated field names and formats
 * - Google: none here; `config` is patched in onPayload by {@link patchGooglePayload}, and an
 *   Interactions payload's `generation_config` by {@link patchGoogleInteractionsPayload}
 * - Others (Bedrock, …): no passthrough
 *
 * Exported for unit tests.
 *
 * @param request - the validated chat request
 * @param api - the model's pi API, such as `openai-completions`
 * @returns the fields to assign onto the payload, or `undefined` when there are none
 * @internal
 */
export function collectPayloadFields(
  request: ChatCompletionRequest,
  api: string
): Record<string, unknown> | undefined {
  if (OPENAI_FULL_PASSTHROUGH_APIS.has(api)) {
    return collectOpenAIPayloadFields(request)
  }
  if (OPENAI_RESPONSES_APIS.has(api)) {
    return collectResponsesPayloadFields(request)
  }
  if (CODEX_APIS.has(api)) {
    return collectCodexPayloadFields(request)
  }
  if (ANTHROPIC_APIS.has(api)) {
    return collectAnthropicPayloadFields(request)
  }
  // Google and others: no flat field collection
  // (Google uses patchGooglePayload directly in the onPayload callback)
  return undefined
}

/**
 * Reports whether an API's payload is patched the Google way ({@link patchGooglePayload}).
 *
 * @param api - the model's pi API
 * @returns whether `api` is in {@link GOOGLE_APIS}
 */
export function isGoogleApi(api: string): boolean {
  return GOOGLE_APIS.has(api)
}

/**
 * Picks the function that patches an API's payload in place, for the APIs whose fields are not
 * flat ({@link collectPayloadFields} covers those).
 *
 * @param api - the model's pi API
 * @returns the Google patch ({@link patchGooglePayload}) or the Interactions one
 *   ({@link patchGoogleInteractionsPayload}), or `undefined` for an API patched flat or not at all
 */
export function payloadPatcher(
  api: string
): ((payload: Record<string, unknown>, request: ChatCompletionRequest) => boolean) | undefined {
  if (GOOGLE_APIS.has(api)) return patchGooglePayload
  if (api === GOOGLE_INTERACTIONS_API) return patchGoogleInteractionsPayload
  return undefined
}

/**
 * Names the payload passthrough strategy an API gets, for logging. Mirrors
 * {@link collectPayloadFields}.
 *
 * @param api - the model's pi API
 * @returns the strategy name; `none` for an API with no passthrough
 */
export function passthroughStrategy(
  api: string
): 'openai' | 'responses' | 'codex' | 'anthropic' | 'google' | 'google-interactions' | 'none' {
  if (OPENAI_FULL_PASSTHROUGH_APIS.has(api)) return 'openai'
  if (OPENAI_RESPONSES_APIS.has(api)) return 'responses'
  if (CODEX_APIS.has(api)) return 'codex'
  if (ANTHROPIC_APIS.has(api)) return 'anthropic'
  if (GOOGLE_APIS.has(api)) return 'google'
  if (api === GOOGLE_INTERACTIONS_API) return 'google-interactions'
  return 'none'
}
