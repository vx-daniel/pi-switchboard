/**
 * Builds OpenAI-compatible non-streaming responses from pi results.
 *
 * @remarks
 * - finish_reason: stop -> stop, length -> length, toolUse -> tool_calls; everything else -> stop
 * - No synthesized finish reasons pi cannot distinguish (e.g. content_filter)
 * - Usage maps pi Usage to OpenAI usage, cache reads/writes in `prompt_tokens_details`; cost and
 *   cache counts also go under `x_pi`
 * - Each choice carries `logprobs: null`, which OpenAI's spec requires; there is no
 *   `system_fingerprint`, which the spec types as a string and pi has no value for (#132)
 *
 * @packageDocumentation
 */

import type {
  AssistantMessage,
  StopReason,
  TextContent,
  ToolCall,
  Usage
} from '@earendil-works/pi-ai'
import { FailureClassSchema } from '@proxy/config/schema'
import { proxyLogger } from '@proxy/logging'
import type { EffortReport } from '@proxy/openai/reasoning-effort'
import { REASONING_EFFORTS } from '@proxy/openai/schemas'
import { unixSecondsNow } from '@proxy/utils/time'
import * as z from 'zod'

/** Logger for non-streaming response building. */
const responsesLogger = proxyLogger('openai', 'responses')

/**
 * One model of an alias's fallback chain (#67) that did not answer, before the one that did: tried
 * and failed, skipped while cooling down (#68), or skipped with its provider below its quota
 * reserve (#69). Documents the response; never parsed.
 */
const attemptSchema = z.object({
  model: z.string().trim().meta({ description: 'The canonical ID of the model.' }),
  login: z
    .string()
    .trim()
    .optional()
    .meta({
      description:
        'The login tried (`anthropic`, `anthropic-2`), when the model has more than one ' +
        '(#227). Absent otherwise.'
    }),
  reasoning_effort: z
    .enum(REASONING_EFFORTS)
    .optional()
    .meta({
      description:
        "The effort the alias's target runs it at (#230), replacing the request's. Absent when " +
        "the target sets none: an attempt names the route, so the request's `reasoning_effort` " +
        'and the `defaultReasoningEffort` filled in for it (#397) are reported only in ' +
        '`x_pi.reasoning_effort`.'
    }),
  reason: z.enum([...FailureClassSchema.options, 'quota', 'paused']).meta({
    description:
      'Why the chain moved on from it: its failure, the one it is cooling down from, `quota` ' +
      "when its provider had less than the config's `routing.reserve` left, or `paused` when " +
      'an operator paused its login (#432).'
  }),
  skipped: z
    .literal(true)
    .optional()
    .meta({
      description:
        'Not called: it was cooling down after that failure (#68), or below its quota reserve ' +
        '(#69). Absent when tried.'
    })
})

/** One model of an alias's fallback chain that did not answer (#67, #68). */
export type Attempt = z.infer<typeof attemptSchema>

/** `x_pi.attempts`: documents the response; never parsed. */
export const attemptsSchema = z
  .array(attemptSchema)
  .optional()
  .meta({
    description:
      'The models an alias tried before the one that answered, in order, and why each failed ' +
      '(#67); present only when one did.'
  })

/** `x_pi.login`: documents the response; never parsed. */
export const loginSchema = z
  .string()
  .trim()
  .optional()
  .meta({
    description:
      'The login that answered (`anthropic`, `anthropic-2`), when the model has more ' +
      'than one (#227); absent otherwise.'
  })

/** `x_pi.reasoning_effort`: documents the response; never parsed. */
export const reasoningEffortSchema = z
  .object({
    requested: z
      .enum(REASONING_EFFORTS)
      .nullable()
      .meta({ description: 'The `reasoning_effort` the request sent, or null when it sent none.' }),
    applied: z
      .enum(REASONING_EFFORTS)
      .nullable()
      .meta({
        description:
          "The effort the proxy asked pi to run the model at: the alias target's when it sets one " +
          "(#230), else `requested`, else the proxy's `defaultReasoningEffort` (default `medium`, " +
          '#397) when the model reasons; clamped to the nearest level the model supports. ' +
          "pi's adapter may still translate it for the provider. `null` when `requested` was " +
          'dropped because the model takes no effort through pi (Amazon Ergo and others on ' +
          'Bedrock, #422): it ran at its own.'
      })
  })
  .optional()
  .meta({
    description:
      'What the request asked for and what the model that answered runs at (#175); present ' +
      "when the request set `reasoning_effort`, the alias's target sets an effort (#230), or the " +
      "model that answered reasons and so runs at the proxy's `defaultReasoningEffort` (#397)."
  })

/** `x_pi.dropped_params`: documents the response; never parsed. */
export const droppedParamsSchema = z
  .array(z.string().trim())
  .readonly()
  .optional()
  .meta({
    description:
      'The request fields the proxy removed instead of refusing them, sorted, array indexes ' +
      'written `[]` (`messages[].cache_control`), with `unsupportedParams: "drop"` (#507); ' +
      'present only when it removed one.'
  })

/** Which model answered a request, and how the request got to it (#66, #67, #227). */
export interface ResponseRoute {
  /** The canonical ID of the model that answered, reported as `model`. */
  readonly model: string
  /** The login that answered, reported as `x_pi.login` when the model has more than one. */
  readonly login?: string
  /** The alias the request named, reported as `x_pi.alias`. */
  readonly alias?: string
  /** The alias's failed attempts before `model`, reported as `x_pi.attempts`. */
  readonly attempts?: readonly Attempt[]
  /** The effort asked for and applied on `model`, reported as `x_pi.reasoning_effort`. */
  readonly reasoningEffort?: EffortReport | undefined
  /** The request fields removed as unsupported (#507), reported as `x_pi.dropped_params`. */
  readonly droppedParams?: readonly string[] | undefined
}

/** The `x_pi` fields a route adds. */
export interface RouteFields {
  readonly alias?: string
  readonly login?: string
  readonly attempts?: Attempt[]
  readonly reasoning_effort?: EffortReport
  readonly dropped_params?: readonly string[]
}

/**
 * Returns the `x_pi` fields a route adds: the alias, the login, the failed attempts, the effort
 * report and the fields dropped, each only when there is one, so a request without them is
 * unchanged.
 *
 * @param route - how the request got to the model that answered
 * @returns the fields to spread into `x_pi`
 */
export function routeFields(route: ResponseRoute): RouteFields {
  return {
    ...(route.alias === undefined ? {} : { alias: route.alias }),
    ...(route.login === undefined ? {} : { login: route.login }),
    ...(route.attempts === undefined || route.attempts.length === 0
      ? {}
      : { attempts: [...route.attempts] }),
    ...(route.reasoningEffort === undefined ? {} : { reasoning_effort: route.reasoningEffort }),
    ...(route.droppedParams === undefined || route.droppedParams.length === 0
      ? {}
      : { dropped_params: route.droppedParams })
  }
}

/** The finish reasons the proxy sends; pi cannot tell apart any other OpenAI one. */
export const finishReasonSchema = z.enum(['stop', 'length', 'tool_calls'])

/** A finish reason the proxy sends. */
export type FinishReason = z.infer<typeof finishReasonSchema>

/**
 * OpenAI `usage` object, with pi's cache write count added to `prompt_tokens_details`. Documents
 * the response; never parsed.
 */
export const openAIUsageSchema = z
  .object({
    prompt_tokens: z
      .int()
      .meta({ description: 'The whole prompt: uncached, cache reads and cache writes.' }),
    completion_tokens: z.int(),
    total_tokens: z.int(),
    prompt_tokens_details: z.object({
      cached_tokens: z.int(),
      cache_write_tokens: z
        .int()
        .meta({ description: "Not OpenAI's: prompt tokens written to the cache." })
    })
  })
  .meta({ id: 'CompletionUsage' })

/** OpenAI `usage` object, with pi's cache write count added to `prompt_tokens_details`. */
export type OpenAIUsage = z.infer<typeof openAIUsageSchema>

/** An OpenAI function tool call in an assistant message. Documents the response; never parsed. */
const openAIToolCallSchema = z
  .object({
    id: z.string().trim(),
    type: z.literal('function'),
    function: z.object({
      name: z.string().trim(),
      arguments: z.string().trim().meta({ description: 'The arguments, as JSON text.' })
    })
  })
  .meta({ id: 'ToolCall' })

/** An OpenAI function tool call in an assistant message. */
type OpenAIToolCall = z.infer<typeof openAIToolCallSchema>

/** One choice of a `chat.completion`. Documents the response; never parsed. */
const openAIChatCompletionChoiceSchema = z.object({
  index: z.int(),
  message: z.object({
    role: z.literal('assistant'),
    content: z.string().trim().nullable(),
    tool_calls: z.array(openAIToolCallSchema).optional()
  }),
  finish_reason: finishReasonSchema,
  logprobs: z.null().meta({
    description: 'Always `null`: pi returns no token probabilities, and `logprobs` is rejected.'
  })
})

/** One choice of a {@link OpenAIChatCompletion}. */
type OpenAIChatCompletionChoice = z.infer<typeof openAIChatCompletionChoiceSchema>

/**
 * A non-streaming `chat.completion` response, with pi cost and cache data under `x_pi`. Documents
 * the response; never parsed.
 */
export const openAIChatCompletionSchema = z
  .object({
    id: z.string().trim().meta({ description: 'The request ID, as in `x-request-id`.' }),
    object: z.literal('chat.completion'),
    created: z.int(),
    model: z.string().trim(),
    choices: z.array(openAIChatCompletionChoiceSchema),
    usage: openAIUsageSchema,
    x_pi: z
      .object({
        cost: z.object({
          input: z.number(),
          output: z.number(),
          cacheRead: z.number(),
          cacheWrite: z.number(),
          total: z.number()
        }),
        cache_read_tokens: z.int(),
        cache_write_tokens: z.int(),
        alias: z.string().trim().optional().meta({
          description: 'The alias the request named (#66); present only when it named one.'
        }),
        login: loginSchema,
        reasoning_effort: reasoningEffortSchema,
        attempts: attemptsSchema,
        dropped_params: droppedParamsSchema
      })
      .meta({
        description:
          "Not OpenAI's: pi's cost (USD) and cache token counts, the alias, login, effort " +
          'report and fallback attempts that led to the answer, and the request fields dropped.'
      })
  })
  .meta({ id: 'ChatCompletion', description: 'A non-streaming chat completion.' })

/** A non-streaming `chat.completion` response, with pi cost and cache data under `x_pi`. */
export type OpenAIChatCompletion = z.infer<typeof openAIChatCompletionSchema>

/**
 * Pi StopReason to OpenAI finish_reason.
 *
 * @remarks
 * `pending` is a response still in flight and `deferred` one the provider continues
 * asynchronously; pi only returns `deferred` when the caller sets `deferred` in the request
 * options, which this proxy never does, so neither reaches a client. They map like `error` and
 * `aborted` (a finish_reason is required, and OpenAI has no better fit).
 */
const FINISH_REASON_MAP: Record<StopReason, FinishReason> = {
  pending: 'stop',
  stop: 'stop',
  length: 'length',
  toolUse: 'tool_calls',
  error: 'stop',
  aborted: 'stop',
  deferred: 'stop'
}

/**
 * Maps a pi StopReason to an OpenAI finish_reason.
 *
 * @param reason - the pi stop reason
 * @returns the finish_reason from {@link FINISH_REASON_MAP}
 */
export function mapFinishReason(reason: StopReason): FinishReason {
  return FINISH_REASON_MAP[reason]
}

/**
 * Maps pi Usage to OpenAI usage.
 *
 * @remarks
 * Pi's `input` is only the uncached input: for Anthropic with prompt caching, cache reads and
 * writes arrive separately as `cacheRead` and `cacheWrite`. OpenAI clients expect
 * `prompt_tokens` to be the whole prompt, with the cached part broken out in
 * `prompt_tokens_details`. Reporting `input` alone made a 9,650-token prompt come back as
 * `prompt_tokens: 4`, so a client that sizes its context or triggers compaction from it (Docker
 * Agent does) saw about 0.04% of the real context.
 *
 * @param usage - pi's usage for the response
 * @returns OpenAI usage; `prompt_tokens` is input plus cache reads plus cache writes, and
 *   `total_tokens` is pi's `totalTokens`
 */
export function mapUsage(usage: Usage): OpenAIUsage {
  const cacheReadTokens = usage.cacheRead
  const cacheWriteTokens = usage.cacheWrite
  return {
    prompt_tokens: usage.input + cacheReadTokens + cacheWriteTokens,
    completion_tokens: usage.output,
    total_tokens: usage.totalTokens,
    prompt_tokens_details: {
      cached_tokens: cacheReadTokens,
      cache_write_tokens: cacheWriteTokens
    }
  }
}

/**
 * Builds a complete non-streaming OpenAI response from a pi AssistantMessage.
 *
 * @remarks
 * Text parts are concatenated (`content` is `null` when there are none); thinking parts are
 * dropped. Tool call arguments are JSON-encoded.
 *
 * @param requestId - the response `id`
 * @param message - pi's final assistant message
 * @param route - the model that answered, reported as `model`, and the alias, login, effort
 *   report and failed attempts that led to it, under `x_pi` (#66, #67, #175, #227)
 * @returns the `chat.completion` object with a single choice
 */
export function buildChatCompletion(
  requestId: string,
  message: AssistantMessage,
  route: ResponseRoute
): OpenAIChatCompletion {
  const canonicalModelId = route.model
  // Concatenate text content
  const textParts = message.content.filter((part): part is TextContent => part.type === 'text')
  const textContent =
    textParts.length > 0 ? textParts.map((textPart) => textPart.text).join('') : null

  // Convert tool calls
  const toolCallParts = message.content.filter((part): part is ToolCall => part.type === 'toolCall')
  const toolCalls: OpenAIToolCall[] = toolCallParts.map((tc) => ({
    id: tc.id,
    type: 'function' as const,
    function: {
      name: tc.name,
      arguments: JSON.stringify(tc.arguments)
    }
  }))

  const finishReason = mapFinishReason(message.stopReason)
  const usage = mapUsage(message.usage)
  responsesLogger.debug('Built chat completion: {finishReason}, {totalTokens} tokens', {
    model: canonicalModelId,
    finishReason,
    stopReason: message.stopReason,
    textChars: textContent?.length ?? 0,
    toolCallCount: toolCalls.length,
    promptTokens: usage.prompt_tokens,
    completionTokens: usage.completion_tokens,
    totalTokens: usage.total_tokens,
    cacheReadTokens: message.usage.cacheRead,
    cacheWriteTokens: message.usage.cacheWrite
  })

  const messageBody: OpenAIChatCompletionChoice['message'] =
    toolCalls.length > 0
      ? { role: 'assistant', content: textContent, tool_calls: toolCalls }
      : { role: 'assistant', content: textContent }

  return {
    id: requestId,
    object: 'chat.completion',
    created: unixSecondsNow(),
    model: canonicalModelId,
    choices: [
      {
        index: 0,
        message: messageBody,
        finish_reason: finishReason,
        logprobs: null
      }
    ],
    usage,
    x_pi: {
      cost: message.usage.cost,
      cache_read_tokens: message.usage.cacheRead,
      cache_write_tokens: message.usage.cacheWrite,
      ...routeFields(route)
    }
  }
}
