/**
 * The config's closed choices: the failure classes a fallback chain or a model's logins move on
 * (#67, #227, #504), how a model's logins are ordered (#511), and what the proxy does with an
 * unsupported request field (#507). Part of the package's `./config` entry through
 * `src/config/schema.ts`.
 *
 * @packageDocumentation
 */

import * as z from 'zod'

/**
 * The upstream failures an alias's fallback chain can name (#67). A failure before the response
 * starts moves to the next target only when the alias names its class:
 * - `rate_limit`: 429, or a usage limit (a ChatGPT login's Codex limit, #190)
 * - `unavailable`: 503, 529 overloaded, or a provider saying it is out of capacity
 * - `timeout`: 504, or the upstream idle timeout
 * - `auth`: the credential fails (no credential pi can resolve, or the provider's 401 or 403)
 * - `refused`: the login can't run the model (`404 model_not_found`, #156)
 * - `upstream_error`: any other upstream failure, a network failure included
 * - `context_overflow`: the request is longer than the model's context window (`400
 *   context_length_exceeded`, #40), so a later model with a larger window may take it (#504).
 *   Never between logins of one model ({@link LoginFailureClassSchema}): they share its window
 *
 * Any other 400 (the request's own fault), the client leaving, and a failure after the stream
 * started never fall back.
 */
export const FailureClassSchema = z.enum([
  'rate_limit',
  'unavailable',
  'timeout',
  'auth',
  'refused',
  'upstream_error',
  'context_overflow'
])
/** One of {@link FailureClassSchema}'s classes. */
export type FailureClass = z.infer<typeof FailureClassSchema>

/**
 * The classes that may move a request between logins of one model (`routing.logins.fallbackOn`):
 * every class but `context_overflow`, since another login of the model has the same context
 * window (#504).
 */
export const LoginFailureClassSchema = FailureClassSchema.exclude(['context_overflow'])

/**
 * How a model's logins are ordered (#511): `order` as `routing.logins.order` lists them, or
 * `most-left`, the share left in each login's tightest quota window, most first (ties keep
 * `order`).
 */
export const LoginStrategySchema = z.enum(['order', 'most-left'])
/** How a model's logins are ordered; see {@link LoginStrategySchema}. */
export type LoginStrategy = z.infer<typeof LoginStrategySchema>

/**
 * What the proxy does with a request field it does not support (#507): `refuse` answers a named
 * 422 (constitution principle I), `drop` removes it and reports it in `x_pi.dropped_params`
 * (`src/openai/unsupported-params.ts`).
 */
export const UnsupportedParamsSchema = z.enum(['refuse', 'drop'])
/** What the proxy does with an unsupported field; see {@link UnsupportedParamsSchema}. */
export type UnsupportedParams = z.infer<typeof UnsupportedParamsSchema>

/**
 * Checks whether a string names what to do with unsupported request fields (#507).
 *
 * @param value - `refuse` or `drop`, or anything else.
 * @returns Whether `value` is an {@link UnsupportedParams}.
 */
export function isUnsupportedParams(value: string): value is UnsupportedParams {
  return UnsupportedParamsSchema.safeParse(value).success
}
