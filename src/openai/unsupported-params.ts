/**
 * Dropping unsupported request fields (#507), when the operator sets `unsupportedParams: "drop"`:
 * the fields the proxy would refuse with a named 422 as unsupported or unknown are removed from
 * the body instead, so a client that sends fields by habit is answered.
 *
 * @remarks
 * - **Only what a drop answers.** A refusal is dropped only when the field's removal is the
 *   answer to it: an unknown field, a field the proxy refuses by name, a value other than the one
 *   an honored field accepts, or a past assistant message's refusal, audio or annotations. A
 *   malformed value (a wrong type, an out-of-range number, a missing field) stays a 400.
 * - **Never what changes the answer unseen.** Each route lists top-level fields that are never
 *   dropped, nor anything inside them ({@link CHAT_DROPS}, {@link RESPONSES_DROPS}): output the
 *   client asked for and would not get without knowing (`response_format`, `tools`, `n`,
 *   `logprobs`, `web_search_options`, `modalities`, `audio`, the Responses API's `include`), and
 *   state the proxy does not keep (`store`, `previous_response_id`). They are still refused, with
 *   their named or unknown-field 422.
 * - **Reported, never silent.** The fields dropped are returned by name, array indexes written
 *   `[]` (`messages[].cache_control`), for `x_pi.dropped_params` and the log.
 *
 * The body is checked against the route's own named refusals and schema, so a field is dropped
 * exactly when strict mode would refuse it for that reason, and the route's validator then reads
 * the cleaned body as it reads any other.
 *
 * @packageDocumentation
 */

import { namedResponsesRefusal } from '@proxy/openai/responses-api/request'
import { createResponseRequestSchema } from '@proxy/openai/responses-api/request-schema'
import { chatCompletionRequestSchema } from '@proxy/openai/schemas'
import {
  type FieldPath,
  issueDropPaths,
  namedChatRefusal,
  specificIssue,
  type ValidationError
} from '@proxy/openai/validate'
import { isRecord } from '@proxy/utils/guards'
import type * as z from 'zod'

/** What a route's body is checked against when its unsupported fields are dropped. */
export interface RouteDrops {
  /** The route's request schema. */
  readonly schema: z.ZodType
  /** The route's named refusals, checked before the schema as its rejection checks them. */
  readonly named: (body: unknown) => ValidationError | undefined
  /** Top-level fields never dropped, nor anything inside them. */
  readonly kept: ReadonlySet<PropertyKey>
}

/** `POST /v1/chat/completions`. */
export const CHAT_DROPS: RouteDrops = {
  schema: chatCompletionRequestSchema,
  named: namedChatRefusal,
  kept: new Set([
    'n',
    'store',
    'logprobs',
    'top_logprobs',
    'functions',
    'function_call',
    'tools',
    'tool_choice',
    'response_format',
    // OpenAI output options the request schema does not model: dropped, the client would get a
    // different answer without knowing (#510 review).
    'web_search_options',
    'modalities',
    'audio'
  ])
}

/** `POST /v1/responses`. */
export const RESPONSES_DROPS: RouteDrops = {
  schema: createResponseRequestSchema,
  named: namedResponsesRefusal,
  kept: new Set([
    'store',
    'previous_response_id',
    'conversation',
    'background',
    'prompt',
    'top_logprobs',
    'moderation',
    'tools',
    'tool_choice',
    'text',
    // Every value but `reasoning.encrypted_content` asks for output the proxy does not produce
    // (`message.output_text.logprobs`, search results): kept, as `top_logprobs` is.
    'include'
  ])
}

/**
 * The most passes over one body: each removes at least one field, and a named refusal is answered
 * one per pass. A body still refused after this many is left to the route's validator.
 */
const MAX_PASSES = 32

/** A body with its unsupported fields removed, and the names of those fields. */
export interface DroppedFields {
  /** The body, changed in place. */
  readonly body: unknown
  /** The fields removed, sorted, each once, array indexes written `[]`. */
  readonly dropped: readonly string[]
}

/**
 * Removes from a request body every field the route would refuse as unsupported or unknown,
 * other than the ones it keeps.
 *
 * @remarks
 * The body is changed in place: it is the request's own parsed JSON. A refusal the route keeps is
 * left in the body for the validator to answer as it always does. A kept named refusal (`n: 2`)
 * ends the drops there, as the validator answers it before looking further; a malformed value
 * does not, so the droppable fields beside it are still removed and the client is told about the
 * field that stopped the request rather than one loose mode would have dropped.
 *
 * @param body - the parsed JSON request body
 * @param route - the route's schema, named refusals and kept fields
 * @returns the body and the fields removed from it
 */
export function dropUnsupported(body: unknown, route: RouteDrops): DroppedFields {
  const dropped = new Set<string>()
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const paths = droppablePaths(body, route)
    if (paths.length === 0) break
    for (const path of paths) {
      removeAt(body, path)
      dropped.add(fieldName(path))
    }
  }
  return { body, dropped: [...dropped].toSorted() }
}

/**
 * Finds the fields one pass removes: the first named refusal's, or else every schema issue's that
 * a drop answers.
 *
 * @param body - the request body as it stands
 * @param route - the route's schema, named refusals and kept fields
 * @returns the fields to remove; none when the body is valid or only kept refusals remain
 */
function droppablePaths(body: unknown, route: RouteDrops): readonly FieldPath[] {
  const named = route.named(body)
  if (named !== undefined) return allowed(named.drop, route)
  const result = route.schema.safeParse(body)
  if (result.success) return []
  return result.error.issues.flatMap((issue) =>
    allowed(issueDropPaths(specificIssue(issue)), route)
  )
}

/**
 * Keeps the fields of one refusal that may be dropped: all of them, or none when one lies in a
 * field the route keeps.
 *
 * @param paths - the fields whose removal answers the refusal, or `undefined` when none does
 * @param route - the route, for the fields it keeps
 * @returns the fields to remove
 */
function allowed(paths: readonly FieldPath[] | undefined, route: RouteDrops): readonly FieldPath[] {
  const kept = (path: FieldPath): boolean => {
    const [top] = path
    return top === undefined || route.kept.has(top)
  }
  return paths === undefined || paths.some(kept) ? [] : paths
}

/**
 * Removes one field from the body: an object's key, or an array's element.
 *
 * @param body - the request body, changed in place
 * @param path - where the field is
 */
function removeAt(body: unknown, path: FieldPath): void {
  const last = path.at(-1)
  let parent: unknown = body
  for (const segment of path.slice(0, -1)) {
    if (Array.isArray(parent) && typeof segment === 'number') parent = parent[segment]
    else parent = isRecord(parent) && typeof segment === 'string' ? parent[segment] : undefined
  }
  if (Array.isArray(parent) && typeof last === 'number') {
    parent.splice(last, 1)
  } else if (isRecord(parent) && last !== undefined) {
    Reflect.deleteProperty(parent, last)
  }
}

/**
 * Names a dropped field as `x_pi.dropped_params` lists it: keys joined by dots, each array index
 * written `[]`, so a field dropped from every message is named once.
 *
 * @param path - where the field was
 * @returns its name (`messages[].cache_control`)
 */
function fieldName(path: FieldPath): string {
  let name = ''
  for (const segment of path) {
    if (typeof segment === 'number') name += '[]'
    else name += name.length > 0 ? `.${String(segment)}` : String(segment)
  }
  return name
}
