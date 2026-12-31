/**
 * Zod schemas for the subset of the OpenAI chat-completions request the proxy accepts.
 *
 * @remarks
 * Accepted top-level fields:
 * - Core: model, messages, stream, temperature, max_tokens, max_completion_tokens, stop, user,
 *   stream_options
 * - Tools: tools, tool_choice, parallel_tool_calls
 * - Model control: reasoning_effort, top_p, frequency_penalty, presence_penalty, seed,
 *   response_format, prompt_cache_key
 * - Honored values only: store (`false` or `null`), n (`1` or `null`) (#197)
 * - Client interop (accepted, not interpreted): metadata, prediction
 *
 * Unknown top-level fields fail the strict schema (422 in `validate.ts`). Explicitly rejected
 * with a named error: logprobs, top_logprobs, logit_bias, functions, function_call, and any
 * `store` or `n` value other than the honored one.
 *
 * @packageDocumentation
 */

import { textSchema } from '@proxy/openai/text-schemas'
import * as z from 'zod'

// --- Message content parts ---

/**
 * OpenAI's `prompt_cache_breakpoint` on a content part (`PromptCacheBreakpointParam`): it marks the
 * exact end of a reusable prompt prefix. Forwarded where the API has a slot for it (OpenAI's own
 * chat completions and Responses); dropped, and logged, everywhere else (`src/pi/cache-breakpoints.ts`).
 */
export const promptCacheBreakpointSchema = z.object({ mode: z.literal('explicit') }).strict()

/** A parsed `prompt_cache_breakpoint`. */
export type PromptCacheBreakpoint = z.infer<typeof promptCacheBreakpointSchema>

// Every message and part schema is strict, as the request is (#146): a field OpenAI defines that
// the proxy does not take, or one OpenAI does not define, gets a named 422 instead of being
// dropped. The two OpenAI fields pi has no equivalent for, `name` on a message and
// `image_url.detail`, are accepted and dropped, as constitution principle I lists them.

/**
 * A `text` content part of a user, system or developer message. docker-agent puts a
 * `prompt_cache_breakpoint` on each system part it sends a `gpt-*` model.
 */
const textContentPartSchema = z
  .object({
    type: z.literal('text'),
    text: textSchema,
    prompt_cache_breakpoint: promptCacheBreakpointSchema.optional()
  })
  .strict()

/** An `image_url` content part of a user message; `detail` is accepted and dropped. */
const imageUrlContentPartSchema = z
  .object({
    type: z.literal('image_url'),
    image_url: z
      .object({
        url: z.string().trim(),
        detail: z.enum(['auto', 'low', 'high']).optional()
      })
      .strict(),
    prompt_cache_breakpoint: promptCacheBreakpointSchema.optional()
  })
  .strict()

/** A user-message content part: text or image URL. */
const contentPartSchema = z.discriminatedUnion('type', [
  textContentPartSchema,
  imageUrlContentPartSchema
])

// --- Messages ---

/**
 * The content of a `system` or `developer` message: a string, or text parts, which OpenAI's chat
 * completions API accepts in place of one. docker-agent sends parts for `gpt-*` models and a
 * string for Claude ones.
 */
const instructionContentSchema = z.union([textSchema, z.array(textContentPartSchema).min(1)])

/** A message's `name`: OpenAI's participant name. Accepted and dropped, as pi has no equivalent. */
const participantNameSchema = z.string().trim().optional()

/** A `system` message with string or text-part content. */
const systemMessageSchema = z
  .object({
    role: z.literal('system'),
    content: instructionContentSchema,
    name: participantNameSchema
  })
  .strict()

/** A `developer` message with string or text-part content. */
const developerMessageSchema = z
  .object({
    role: z.literal('developer'),
    content: instructionContentSchema,
    name: participantNameSchema
  })
  .strict()

/** A `user` message: string content, or an array of text and image parts. */
const userMessageSchema = z
  .object({
    role: z.literal('user'),
    content: z.union([textSchema, z.array(contentPartSchema)]),
    name: participantNameSchema
  })
  .strict()

/**
 * An array that must be empty: what an SDK echoes back for a response field the proxy never sets
 * (`annotations`, `logprobs`). Not `z.tuple([])`, whose JSON Schema (`prefixItems: []`) is invalid
 * under 2020-12 and stops schema-driven tools from testing the routes that use it (#207).
 */
export const emptyArraySchema = z.array(z.never()).max(0)

/**
 * An `assistant` message: optional (nullable) text content and optional function tool calls.
 *
 * @remarks
 * The fields an OpenAI SDK puts on a reply it echoes back in history are accepted when empty, as
 * it sends them: `refusal`, `audio`, the deprecated `function_call` and `tool_calls` as `null`, and
 * the response-only `annotations` as `null` or `[]` (#146). openai-python's `ChatCompletionMessage`
 * (`types/chat/chat_completion_message.py`) declares each as optional, `None` by default, and
 * `model_dump()` writes them all out; a proxy reply never sets them. A value in any but
 * `tool_calls` is refused with a named 422 (`chatRequestRejection`), as pi has nowhere to put it.
 */
const assistantMessageSchema = z
  .object({
    role: z.literal('assistant'),
    content: textSchema.nullable().optional(),
    name: participantNameSchema,
    refusal: z.null().optional(),
    audio: z.null().optional(),
    function_call: z.null().optional(),
    annotations: emptyArraySchema.nullable().optional(),
    tool_calls: z
      .array(
        z
          .object({
            id: z.string().trim(),
            type: z.literal('function'),
            function: z.object({ name: z.string().trim(), arguments: z.string().trim() }).strict()
          })
          .strict()
      )
      .nullable()
      .optional()
  })
  .strict()

/**
 * A `tool` message carrying the result for one `tool_call_id`: a string, or text parts (#416), as
 * OpenAI's chat completions API takes it and docker-agent sends it (the images a tool read go in a
 * `user` message after the results). A part's `prompt_cache_breakpoint` is carried as a user
 * part's is (`@proxy/pi/cache-breakpoints`).
 */
const toolMessageSchema = z
  .object({
    role: z.literal('tool'),
    content: z.union([textSchema, z.array(textContentPartSchema).min(1)]),
    tool_call_id: z.string().trim()
  })
  .strict()

/**
 * Any accepted chat message, told apart by `role`, so an invalid field is reported at its own
 * path (`messages[2].refusal`) rather than at the message.
 */
const messageSchema = z.discriminatedUnion('role', [
  systemMessageSchema,
  developerMessageSchema,
  userMessageSchema,
  assistantMessageSchema,
  toolMessageSchema
])

/** A chat message as accepted by {@link chatCompletionRequestSchema}. */
export type OpenAIMessage = z.infer<typeof messageSchema>

// --- Stream options ---

/**
 * The `stream_options` object. `include_obfuscation` (padding against traffic analysis) is accepted
 * only as `false`, which asks for what the proxy does anyway; `true` is a named 422
 * ({@link OBFUSCATION_REFUSAL}).
 */
const streamOptionsSchema = z
  .object({
    include_usage: z.boolean().optional(),
    include_obfuscation: z.literal(false).optional()
  })
  .strict()

// --- Function tool definition ---

/** What a tool's function and a `json_schema` response format both carry beside their schema. */
const NAMED_SCHEMA_FIELDS = {
  name: z.string().trim(),
  description: textSchema.optional(),
  strict: z.boolean().nullable().optional()
}

/**
 * OpenAI function tool definition.
 *
 * @remarks
 * `parameters` is only checked to be an object here; its schema is checked against the supported
 * subset in `tool-schema.ts`.
 */
const functionToolSchema = z
  .object({
    type: z.literal('function'),
    function: z
      .object({
        ...NAMED_SCHEMA_FIELDS,
        parameters: z.record(z.string().trim(), z.unknown()).optional()
      })
      .strict()
  })
  .strict()

/** A function tool definition as accepted in the request `tools` array. */
export type OpenAIFunctionTool = z.infer<typeof functionToolSchema>

// --- Tool choice ---

/** A named `tool_choice`: `{ type: "function", function: { name } }`. */
const namedToolChoiceSchema = z
  .object({
    type: z.literal('function'),
    function: z.object({ name: z.string().trim() }).strict()
  })
  .strict()

/** The `tool_choice` field: `"none"`, `"auto"`, `"required"`, or a named function. */
const toolChoiceSchema = z.union([z.enum(['none', 'auto', 'required']), namedToolChoiceSchema])

// --- Response format ---

/** A `json_schema` response format with its name, optional schema and `strict` flag. */
const jsonSchemaResponseFormatSchema = z
  .object({
    type: z.literal('json_schema'),
    json_schema: z
      .object({
        ...NAMED_SCHEMA_FIELDS,
        schema: z.record(z.string().trim(), z.unknown()).optional()
      })
      .strict()
  })
  .strict()

/** The `response_format` field: `text`, `json_object` or `json_schema`. */
const responseFormatSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text') }).strict(),
  z.object({ type: z.literal('json_object') }).strict(),
  jsonSchemaResponseFormatSchema
])

/** Upper bound of `temperature`. */
export const MAX_TEMPERATURE = 2
/** Maximum number of `stop` sequences. */
const MAX_STOP_SEQUENCES = 4
/** Lower bound of `frequency_penalty` and `presence_penalty`. */
const MIN_PENALTY = -2
/** Upper bound of `frequency_penalty` and `presence_penalty`. */
const MAX_PENALTY = 2

/**
 * Longest `prompt_cache_key` accepted: pi-ai's `OPENAI_PROMPT_CACHE_KEY_MAX_LENGTH` (1.4.0), which
 * its root entry point does not export.
 */
const PROMPT_CACHE_KEY_MAX_LENGTH = 64

/**
 * `prompt_cache_key`, on chat completions and the Responses API: becomes pi's `sessionId`
 * (`buildStreamOptions`), which pi sends as the provider's cache or session key where it has one
 * (#39). At most {@link PROMPT_CACHE_KEY_MAX_LENGTH} characters, because pi cuts a longer key
 * itself, silently merging keys that share their first 64.
 */
export const promptCacheKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(PROMPT_CACHE_KEY_MAX_LENGTH)
  .nullable()
  .optional()

/**
 * `store`, on chat completions and the Responses API (#197): the proxy stores nothing, so "don't
 * store" is what it already does. `false` and `null` are accepted and never sent upstream (pi sets
 * `store` itself where the API takes it); `true` is a named 422 ({@link STORE_TRUE_REFUSAL}).
 * pi's own OpenAI adapter sends `false` to any host it doesn't know, this one included.
 */
export const storeSchema = z.literal(false).nullable().optional()

/**
 * `n` (#197): the proxy answers with one choice, so `1` (OpenAI's default) is what it already
 * does. `1` and `null` are accepted and never sent upstream; any other value is a named 422
 * ({@link N_OTHER_THAN_ONE_REFUSAL}).
 */
const nSchema = z.literal(1).nullable().optional()

/** OpenAI's `reasoning_effort` values, lowest first (OpenAI's `ReasoningEffort` schema, #132). */
export const REASONING_EFFORTS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
] as const
/** One of the {@link REASONING_EFFORTS} values. */
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number]

// --- Top-level request ---

/** Strict schema for a chat-completions request body; unknown keys fail parsing at any depth. */
export const chatCompletionRequestSchema = z
  .object({
    model: z.string().trim(),
    messages: z.array(messageSchema).min(1),
    stream: z.boolean().optional(),
    temperature: z.number().min(0).max(MAX_TEMPERATURE).optional(),
    max_tokens: z.int().positive().optional(),
    max_completion_tokens: z.int().positive().optional(),
    stop: z.union([textSchema, z.array(textSchema).max(MAX_STOP_SEQUENCES)]).optional(),
    user: z.string().trim().optional(),
    stream_options: streamOptionsSchema.nullable().optional(),
    // Tools and model control
    tools: z.array(functionToolSchema).optional(),
    tool_choice: toolChoiceSchema.optional(),
    parallel_tool_calls: z.boolean().optional(),
    reasoning_effort: z.enum(REASONING_EFFORTS).optional(),
    top_p: z.number().min(0).max(1).optional(),
    frequency_penalty: z.number().min(MIN_PENALTY).max(MAX_PENALTY).optional(),
    presence_penalty: z.number().min(MIN_PENALTY).max(MAX_PENALTY).optional(),
    seed: z.int().optional(),
    response_format: responseFormatSchema.optional(),
    prompt_cache_key: promptCacheKeySchema,
    store: storeSchema,
    n: nSchema,
    // Passthrough fields sent by real clients; accepted but not interpreted
    metadata: z.record(z.string().trim(), z.unknown()).optional(),
    prediction: z
      .object({
        type: z.literal('content'),
        content: z.union([
          textSchema,
          z.array(z.object({ type: z.literal('text'), text: textSchema }).strict())
        ])
      })
      .strict()
      .optional()
  })
  .strict()

/** A parsed chat-completions request body. */
export type ChatCompletionRequest = z.infer<typeof chatCompletionRequestSchema>

/** The 422 message for `store: true`, on chat completions and the Responses API alike (#197). */
export const STORE_TRUE_REFUSAL =
  "'store: true' is not supported: the proxy stores nothing; send false"

/** The 422 message for an `n` other than `1` (#197). */
export const N_OTHER_THAN_ONE_REFUSAL =
  "'n' other than 1 is not supported: the proxy returns one choice; send 1 or leave it out"

/** The 422 message for `stream_options.include_obfuscation: true`. */
export const OBFUSCATION_REFUSAL =
  "'stream_options.include_obfuscation: true' is not supported: the proxy adds no obfuscation; send false or leave it out"

// --- Rejected fields ---

/**
 * Fields rejected with a named 422 error instead of the generic unknown-parameter error.
 *
 * @remarks
 * `logprobs`, `top_logprobs`, `logit_bias`: the proxy returns no token probability data, so
 * accepting these would need response-side changes.
 *
 * `functions`, `function_call`: deprecated OpenAI fields, superseded by `tools` and
 * `tool_choice`.
 */
export const rejectedFields = [
  'logprobs',
  'top_logprobs',
  'logit_bias',
  'functions',
  'function_call'
] as const
