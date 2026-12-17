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

/** The forced tool's name for `response_format: { type: "json_object" }`, which names none. */
const JSON_OBJECT_TOOL_NAME = 'json_object'

/** The forced tool's description when the `json_schema` gives none. */
const FORCED_TOOL_DESCRIPTION = 'Answer by calling this tool: its input is your whole answer.'

/** A JSON answer's forced tool: its name, description and input schema (#519). */
interface ForcedOutputTool {
  readonly name: string
  readonly description: string
  /** The `json_schema`'s schema, or an open object for `json_object`. */
  readonly inputSchema: Record<string, unknown>
}

/**
 * The tool a JSON `response_format` is answered through on Anthropic (#519).
 *
 * @remarks
 * Anthropic has no `response_format`. Its tool use is how a gateway asks it for JSON: one tool
 * whose input schema is the answer's schema, forced with `tool_choice: { type: "tool", name }`.
 * The schema goes as the client wrote it, without Anthropic's `strict`: its strict tool use
 * refuses keywords such as `minimum`, which judge schemas use, so the model is asked for the
 * schema rather than constrained to it.
 *
 * @param request - the validated chat request
 * @returns the tool, or `undefined` when the request asks for no JSON (`text`, or no format)
 */
function forcedOutputTool(request: ChatCompletionRequest): ForcedOutputTool | undefined {
  const format = request.response_format
  if (format === undefined || format.type === 'text') return undefined
  if (format.type === 'json_object') {
    return {
      name: JSON_OBJECT_TOOL_NAME,
      description: FORCED_TOOL_DESCRIPTION,
      inputSchema: { type: 'object' }
    }
  }
  const { name, description, schema } = format.json_schema
  return {
    name,
    description: description ?? FORCED_TOOL_DESCRIPTION,
    inputSchema: schema ?? { type: 'object' }
  }
}

/**
 * The name of the forced tool that answers a request's JSON `response_format` on `api`, if any.
 *
 * @remarks
 * The answer is that tool's call (`src/pi/structured-output.ts`), so the name says which call to
 * read it from.
 *
 * @param api - the model's pi API
 * @param request - the validated chat request
 * @returns the tool's name on the Anthropic Messages API for a `json_object` or `json_schema`
 *   format; `undefined` otherwise
 */
export function forcedOutputToolName(
  api: string,
  request: ChatCompletionRequest
): string | undefined {
  return ANTHROPIC_APIS.has(api) ? forcedOutputTool(request)?.name : undefined
}

/**
 * How an API is asked for a JSON `response_format` (`json_object`, `json_schema`; #519).
 *
 * @remarks
 * - `native`: the API takes it in its own field (chat completions' `response_format`, the
 *   Responses API's and Codex's `text.format`, Google's `responseMimeType` and
 *   `responseJsonSchema`).
 * - `forced-tool`: Anthropic, through a forced tool call ({@link forcedOutputToolName}).
 * - `undefined`: the proxy has no way to ask the API for JSON (Bedrock, Google's Interactions API
 *   and the rest), so the route passes over such a model, or refuses with a named 422 when no
 *   model in the route can answer, rather than answer in free text (constitution principle I).
 *
 * @param api - the model's pi API
 * @returns how the format is sent, or `undefined` when it cannot be
 */
export function responseFormatSupport(api: string): 'native' | 'forced-tool' | undefined {
  if (
    OPENAI_FULL_PASSTHROUGH_APIS.has(api) ||
    OPENAI_RESPONSES_APIS.has(api) ||
    CODEX_APIS.has(api) ||
    GOOGLE_APIS.has(api)
  ) {
    return 'native'
  }
  if (ANTHROPIC_APIS.has(api)) return 'forced-tool'
  return undefined
}

/**
 * Builds the forced tool's `tools` and `tool_choice`: the one tool, called once.
 *
 * @param tool - the forced tool
 * @returns `tools` and `tool_choice`, which replace pi's own: the route refuses client tools beside
 *   a JSON `response_format` on Anthropic, so pi has none to send
 */
function forcedToolFields(tool: ForcedOutputTool): Record<string, unknown> {
  return {
    tools: [{ name: tool.name, description: tool.description, input_schema: tool.inputSchema }],
    tool_choice: { type: 'tool', name: tool.name, disable_parallel_tool_use: true }
  }
}

/**
 * Builds Anthropic's `tool_choice` from the request's `tool_choice` and `parallel_tool_calls`.
 *
 * @param request - the validated chat request
 * @returns `{ tool_choice }`, or nothing when the request sets neither
 */
function anthropicToolChoiceFields(request: ChatCompletionRequest): Record<string, unknown> {
  const toolChoice = translateToolChoiceForAnthropic(request.tool_choice)
  const disableParallel = request.parallel_tool_calls === false
  if (toolChoice !== undefined) {
    if (disableParallel) toolChoice['disable_parallel_tool_use'] = true
    return { tool_choice: toolChoice }
  }
  // No explicit tool_choice but parallel disabled: set auto with flag
  return disableParallel ? { tool_choice: { type: 'auto', disable_parallel_tool_use: true } } : {}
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
 * - `response_format` `json_object` or `json_schema` → the forced tool and its `tool_choice`
 *   (#519, {@link forcedToolFields}); `text` is Anthropic's own answer, so nothing is sent for it.
 *   The route refuses such a request with client tools, a `tool_choice` or thinking on.
 *
 * `user` is not here: it goes to pi as `metadata.user_id`, set in `buildStreamOptions`.
 *
 * Skipped silently, as Anthropic has no equivalent: seed, frequency_penalty, presence_penalty,
 * prediction, metadata (arbitrary keys).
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

  if (request.top_p !== undefined) {
    fields['top_p'] = request.top_p
  }

  if (request.stop !== undefined) {
    fields['stop_sequences'] = Array.isArray(request.stop) ? request.stop : [request.stop]
  }

  const forced = forcedOutputTool(request)
  Object.assign(
    fields,
    forced === undefined ? anthropicToolChoiceFields(request) : forcedToolFields(forced)
  )

  return Object.keys(fields).length > 0 ? fields : undefined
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
 * - response_format `json_object` or `json_schema` → flat `responseMimeType: "application/json"`,
 *   with the schema as `responseJsonSchema` (#520, {@link googleJsonFields})
 *
 * Skipped silently: metadata, prediction, parallel_tool_calls, user.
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
 * @returns `topP`, `stopSequences`, `seed`, `frequencyPenalty`, `presencePenalty` and the JSON
 *   format's fields, where set; empty when none is
 */
function collectGoogleGenerationFields(request: ChatCompletionRequest): Record<string, unknown> {
  const fields: Record<string, unknown> = googleJsonFields(request)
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

/**
 * The Google generation fields that ask for a JSON `response_format` (#520).
 *
 * @remarks
 * `responseMimeType: "application/json"` asks for JSON; `responseJsonSchema` gives a
 * `json_schema`'s schema as JSON Schema, which Gemini takes with keywords such as `minimum`
 * (`responseSchema` takes only Google's OpenAPI subset). `@google/genai` reads both flat on
 * `config`, as it does `topP`.
 *
 * @param request - the validated chat request
 * @returns the fields; empty for a `text` format or none
 */
function googleJsonFields(request: ChatCompletionRequest): Record<string, unknown> {
  const format = request.response_format
  if (format === undefined || format.type === 'text') return {}
  const schema = format.type === 'json_schema' ? format.json_schema.schema : undefined
  return {
    responseMimeType: 'application/json',
    ...(schema === undefined ? {} : { responseJsonSchema: schema })
  }
}

/**
 * Patches a JSON `response_format` into a Codex payload's `text`, in place (#520).
 *
 * @remarks
 * pi's Codex adapter sends `text: { verbosity }`, so the format is merged into it, in the
 * Responses API's `text.format` shape ({@link responsesTextFormat}); a flat field would replace
 * pi's verbosity. The Codex backend honours both `json_object` and a strict `json_schema` (checked
 * live on `gpt-6-luna`, 2026-12-17). A `text` format is the default, so nothing is sent for it.
 *
 * Exported for unit tests.
 *
 * @param payload - the payload pi built; changed in place
 * @param request - the validated chat request
 * @returns whether the payload was patched
 * @internal
 */
export function patchCodexPayload(
  payload: Record<string, unknown>,
  request: ChatCompletionRequest
): boolean {
  const format = request.response_format
  if (format === undefined || format.type === 'text') return false
  const text = isRecord(payload['text']) ? payload['text'] : {}
  payload['text'] = { ...text, format: responsesTextFormat(format) }
  return true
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
 * Skipped, as the API has no equivalent: top_p, frequency_penalty, presence_penalty, user,
 * metadata, prediction, parallel_tool_calls. A JSON `response_format` never reaches this: the
 * route passes over or refuses a model it cannot be asked of (`src/server/json-output.ts`, #519).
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
 * - Codex: tool_choice and parallel_tool_calls; a JSON format is patched into `text` by
 *   {@link patchCodexPayload}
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
 * Picks the function that patches an API's payload in place, for the APIs whose fields are not
 * flat ({@link collectPayloadFields} covers those).
 *
 * @param api - the model's pi API
 * @returns the Google patch ({@link patchGooglePayload}), the Interactions one
 *   ({@link patchGoogleInteractionsPayload}) or Codex's ({@link patchCodexPayload}), or `undefined`
 *   for an API patched flat or not at all
 */
export function payloadPatcher(
  api: string
): ((payload: Record<string, unknown>, request: ChatCompletionRequest) => boolean) | undefined {
  if (GOOGLE_APIS.has(api)) return patchGooglePayload
  if (api === GOOGLE_INTERACTIONS_API) return patchGoogleInteractionsPayload
  if (CODEX_APIS.has(api)) return patchCodexPayload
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
