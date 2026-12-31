/**
 * Validates chat-completion request bodies and turns schema failures into OpenAI-style errors.
 *
 * @remarks
 * Explicitly rejected fields, a value other than an honored one (`store: true`, `n: 2`), a value
 * in an assistant field accepted only empty, and unknown fields get 422; any other schema
 * failure (wrong type, out-of-range value, missing field) gets 400.
 *
 * @packageDocumentation
 */

import { proxyLogger } from '@proxy/logging'
import {
  type ChatCompletionRequest,
  chatCompletionRequestSchema,
  N_OTHER_THAN_ONE_REFUSAL,
  OBFUSCATION_REFUSAL,
  rejectedFields,
  STORE_TRUE_REFUSAL
} from '@proxy/openai/schemas'
import { isRecord } from '@proxy/utils/guards'
import type * as z from 'zod'

/** Logger for request validation. */
const validateLogger = proxyLogger('openai', 'validate')

/**
 * Accepted fields the proxy does not interpret; `src/pi/payload-fields.ts` forwards them to
 * OpenAI-compatible APIs only. Listed here for the debug log.
 */
const PASSTHROUGH_FIELDS = ['metadata', 'prediction'] as const

/**
 * Fields accepted only at the value the proxy honors (constitution principle I), and the named
 * 422 for any other value. `store: true` is refused the same way on the Responses API
 * (`responsesRequestRejection`), with the same message.
 */
const HONORED_VALUE_FIELDS: readonly {
  readonly path: readonly string[]
  readonly refuses: (value: unknown) => boolean
  readonly message: string
}[] = [
  { path: ['store'], refuses: (value) => value === true, message: STORE_TRUE_REFUSAL },
  {
    path: ['n'],
    refuses: (value) => value !== undefined && value !== null && value !== 1,
    message: N_OTHER_THAN_ONE_REFUSAL
  },
  {
    path: ['stream_options', 'include_obfuscation'],
    refuses: (value) => value === true,
    message: OBFUSCATION_REFUSAL
  }
]

/**
 * Reads the value at a path of object keys.
 *
 * @param body - the parsed JSON request body
 * @param path - the keys, from the body down
 * @returns the value, or `undefined` when a key is missing or its parent is no object
 */
function valueAt(body: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>((value, key) => (isRecord(value) ? value[key] : undefined), body)
}

/** A request field's place: object keys and array indexes, from the body down. */
export type FieldPath = readonly PropertyKey[]

/**
 * Failed validation: the HTTP status, a client-facing message, the offending parameter, and the
 * fields to delete to get past it when the operator drops unsupported fields (#507).
 */
export interface ValidationError {
  readonly ok: false
  readonly status: number
  readonly message: string
  readonly param: string | null
  /**
   * The fields whose removal answers this refusal, when it is an unsupported or unknown field;
   * absent for a value that is malformed, which no drop fixes.
   */
  readonly drop?: readonly FieldPath[]
}

/**
 * Logs a chat request that passed validation, at debug.
 *
 * @param data - the parsed request
 */
export function logValidatedChatRequest(data: ChatCompletionRequest): void {
  validateLogger.debug('Validated chat request for {model}', () => ({
    model: data.model,
    stream: data.stream === true,
    messageCount: data.messages.length,
    toolCount: data.tools?.length ?? 0,
    fields: Object.keys(data),
    passthroughFields: PASSTHROUGH_FIELDS.filter((field) => data[field] !== undefined)
  }))
}

/**
 * Says why a body that failed {@link chatCompletionRequestSchema} is rejected.
 *
 * @remarks
 * Fields in {@link rejectedFields} are checked first so they get a named 422 instead of the
 * generic unknown-parameter error, and so is a value other than the one a field in
 * {@link HONORED_VALUE_FIELDS} accepts (`store: true`, `n: 2`), which the schema refuses as a
 * mere invalid value. An accepted value (`n: 1`) is not blamed for another field's error. Only
 * the first Zod issue is reported.
 *
 * @param body - the parsed JSON request body, which does not match the schema
 * @returns a 422 for rejected/unknown fields, or a 400 for any other invalid value (with the
 *   dotted path as `param`, or `null` at the root)
 */
export function chatRequestRejection(body: unknown): ValidationError {
  const named = namedChatRefusal(body)
  if (named === undefined) return schemaRejection(chatCompletionRequestSchema, body)
  validateLogger.warn('Rejected unsupported field {field}', { field: named.param })
  return named
}

/**
 * Says why a body fails a request schema: its first issue, made specific.
 *
 * @param schema - the route's request schema
 * @param body - the parsed JSON request body, which does not match the schema
 * @returns a 422 for unknown fields, or a 400 for any other invalid value (with the dotted path
 *   as `param`, or `null` at the root)
 */
export function schemaRejection(schema: z.ZodType, body: unknown): ValidationError {
  const result = schema.safeParse(body)
  // Report only the first Zod issue, for a clean message
  const issues = result.success ? [] : result.error.issues
  const firstIssue = issues[0]
  if (firstIssue !== undefined) return issueRejection(specificIssue(firstIssue), issues.length)

  validateLogger.warn('Rejected request body with no validation issue detail')
  return { ok: false, status: 400, message: 'Invalid request body', param: null }
}

/**
 * Finds the first field a chat request sets at a value the proxy refuses by name: any value of a
 * field in {@link rejectedFields}, or a value other than the honored one of a field in
 * {@link HONORED_VALUE_FIELDS}. Logs nothing: the caller says what became of it.
 *
 * @param body - the parsed JSON request body
 * @returns its named 422, or `undefined` when the body sets none
 */
export function namedChatRefusal(body: unknown): ValidationError | undefined {
  if (!isRecord(body)) return undefined
  const honored = HONORED_VALUE_FIELDS.find(({ path, refuses }) => refuses(valueAt(body, path)))
  if (honored !== undefined) {
    return {
      ok: false,
      status: 422,
      message: honored.message,
      param: paramPath(honored.path),
      drop: [honored.path]
    }
  }
  const field = rejectedFields.find((rejectedField) => body[rejectedField] !== undefined)
  if (field === undefined) return undefined
  return {
    ok: false,
    status: 422,
    message: `'${field}' is not supported in this version of the proxy`,
    param: field,
    drop: [[field]]
  }
}

/**
 * Assistant fields accepted only empty, as SDKs echo them back, and what each accepts: pi has
 * nowhere to put a refusal, an audio reply, a function call in the deprecated form, or annotations.
 */
const EMPTY_ONLY_FIELDS: ReadonlyMap<string, string> = new Map([
  ['refusal', 'null'],
  ['audio', 'null'],
  ['function_call', 'null'],
  ['annotations', 'null or []']
])

/**
 * The fields of {@link EMPTY_ONLY_FIELDS} a dropping proxy may take off a past assistant message
 * (#507): what the model said or attached. Not `function_call`, a call in the deprecated form:
 * the turn would lose the call its tool result answers.
 */
const DROPPABLE_EMPTY_ONLY_FIELDS: ReadonlySet<PropertyKey> = new Set([
  'refusal',
  'audio',
  'annotations'
])

/** The path length of a field on a message: `messages`, its index, the field. */
const MESSAGE_FIELD_DEPTH = 3

/**
 * Picks the most specific issue inside a union's: the one the input got furthest into.
 *
 * @remarks
 * A union reports one `invalid_union` issue at its own path, with each branch's issues inside. A
 * user message's parts are a union of a string and an array, so an unknown key on a part would
 * otherwise read as "invalid input" at `messages[0].content`. Branches the input says it is not
 * are set aside first: one whose `type` or `role` the input does not have (#318; a Responses
 * `assistant` message with a bad `logprobs` was blamed on `reasoning`'s `content[0].type`). Of the
 * rest, the branch whose issue has the longest path is the one the input matched the shape of;
 * its issue is reported, at the full path. On a tie the first branch's issue wins: `toSorted` is
 * stable, as the language requires. When every branch is set aside, all of them are compared.
 *
 * @param issue - a Zod issue
 * @returns the issue to report
 */
export function specificIssue(issue: z.core.$ZodIssue): z.core.$ZodIssue {
  if (issue.code !== 'invalid_union') return issue
  const claimed = issue.errors.filter((branch) => !branch.some(isDiscriminatorMismatch))
  const deepest = (claimed.length > 0 ? claimed : issue.errors)
    .flat()
    .toSorted((left, right) => right.path.length - left.path.length)[0]
  if (deepest === undefined || deepest.path.length === 0) return issue
  return specificIssue({ ...deepest, path: [...issue.path, ...deepest.path] })
}

/** The keys whose value says which branch of a union an object is. */
const DISCRIMINATOR_KEYS: ReadonlySet<PropertyKey> = new Set(['type', 'role'])

/**
 * Checks whether a union branch's issue says the input is not that branch: its own `type` or
 * `role` has another value.
 *
 * @param issue - one issue of a union branch, its path relative to the union
 * @returns whether it is that mismatch
 */
function isDiscriminatorMismatch(issue: z.core.$ZodIssue): boolean {
  const [key, ...rest] = issue.path
  return (
    issue.code === 'invalid_value' &&
    rest.length === 0 &&
    key !== undefined &&
    DISCRIMINATOR_KEYS.has(key)
  )
}

/**
 * Writes a request path in OpenAI's `param` form: an array index in brackets, a key after a dot
 * (`messages[0].content[1].type`).
 *
 * @param path - the path's segments, from the body down
 * @param key - a key below it, when the issue names one
 * @returns the path, or `null` at the root
 */
function paramPath(path: readonly PropertyKey[], key?: string): string | null {
  let joined = ''
  for (const segment of key === undefined ? path : [...path, key]) {
    if (typeof segment === 'number') {
      joined += `[${String(segment)}]`
    } else {
      joined += joined.length > 0 ? `.${String(segment)}` : String(segment)
    }
  }
  return joined.length > 0 ? joined : null
}

/**
 * Finds the fields whose removal answers a schema issue (#507): an unknown field, or a value in an
 * assistant field accepted only empty that may be dropped ({@link DROPPABLE_EMPTY_ONLY_FIELDS}).
 *
 * @param issue - a Zod issue, made specific by {@link specificIssue}
 * @returns the fields, or `undefined` for an issue no drop answers (a malformed value)
 */
export function issueDropPaths(issue: z.core.$ZodIssue): readonly FieldPath[] | undefined {
  if (issue.code === 'unrecognized_keys') return issue.keys.map((key) => [...issue.path, key])
  const field = issue.path.at(-1)
  const onMessage = issue.path[0] === 'messages' && issue.path.length === MESSAGE_FIELD_DEPTH
  return onMessage && field !== undefined && DROPPABLE_EMPTY_ONLY_FIELDS.has(field)
    ? [issue.path]
    : undefined
}

/**
 * Turns the first schema issue into the client's error: a 422 for unknown fields and for a value
 * in an assistant field accepted only empty ({@link EMPTY_ONLY_FIELDS}), a 400 for anything else.
 *
 * @param issue - the first Zod issue, made specific by {@link specificIssue}
 * @param issueCount - how many issues the body had, for the log
 * @returns the rejection
 */
function issueRejection(issue: z.core.$ZodIssue, issueCount: number): ValidationError {
  if (issue.code === 'unrecognized_keys') {
    const fields = issue.keys.map((key) => paramPath(issue.path, key) ?? key)
    validateLogger.warn('Rejected unknown fields {fields}', { fields })
    return {
      ok: false,
      status: 422,
      message: `Unknown parameter(s): ${fields.join(', ')}`,
      param: fields[0] ?? null
    }
  }
  const path = paramPath(issue.path)
  const field = issue.path.at(-1)
  const accepted = typeof field === 'string' ? EMPTY_ONLY_FIELDS.get(field) : undefined
  const onMessage = issue.path[0] === 'messages' && issue.path.length === MESSAGE_FIELD_DEPTH
  if (accepted !== undefined && onMessage) {
    validateLogger.warn('Rejected unsupported field {field}', { field: path })
    return {
      ok: false,
      status: 422,
      message: `'${path ?? ''}' is not supported in this version of the proxy; only ${accepted} is accepted`,
      param: path
    }
  }
  // The issue code and path only: an issue message can quote the rejected value.
  validateLogger.warn('Rejected invalid value at {path} ({code})', {
    path: path ?? '(root)',
    code: issue.code,
    issueCount
  })
  return {
    ok: false,
    status: 400,
    message: `Invalid value for '${path ?? ''}': ${issue.message}`,
    param: path
  }
}
