/**
 * How a failed chat answer is classed for an alias's `fallbackOn` (#67), and the line a route
 * logs when it moves on: the answer a client gets when a call fails, its failure class, and the
 * fallback warning. Apart from `chat-dispatch.ts`, which routes on them.
 *
 * @packageDocumentation
 */

import type { FailureClass } from '@proxy/config/schema'
import { proxyLogger } from '@proxy/logging'
import type { ExposedModel } from '@proxy/openai/model-exposure'
import {
  CONTEXT_OVERFLOW,
  CREDENTIALS_MISSING,
  type MappedUpstreamError,
  type OpenAIError
} from '@proxy/server/errors'
import {
  HTTP_BAD_GATEWAY,
  HTTP_BAD_REQUEST,
  HTTP_GATEWAY_TIMEOUT,
  HTTP_NOT_FOUND,
  HTTP_SERVICE_UNAVAILABLE,
  HTTP_TOO_MANY_REQUESTS,
  HTTP_UNAUTHORIZED
} from '@proxy/server/http-status'

/**
 * An answer the client gets when a call fails: a mapped upstream error, the 401 for a client key
 * the provider refused, or the 502 for no credential.
 */
export interface FailedAnswer {
  readonly status: MappedUpstreamError['status']
  readonly body: OpenAIError
}

/**
 * Each failed answer's class, by status. A 400 is the request's own fault, so it has none: another
 * model is not the answer to it, unless it is a context overflow ({@link failureClass}). A 401 is
 * the client's own key refused. A 502 is `upstream_error` unless its code says the credential
 * failed or is missing ({@link failureClass}).
 */
const FAILURE_BY_STATUS: Readonly<Record<FailedAnswer['status'], FailureClass | undefined>> = {
  [HTTP_BAD_REQUEST]: undefined,
  [HTTP_UNAUTHORIZED]: 'auth',
  [HTTP_NOT_FOUND]: 'refused',
  [HTTP_TOO_MANY_REQUESTS]: 'rate_limit',
  [HTTP_BAD_GATEWAY]: 'upstream_error',
  [HTTP_SERVICE_UNAVAILABLE]: 'unavailable',
  [HTTP_GATEWAY_TIMEOUT]: 'timeout'
}

/** The 502 codes that are a credential problem, the `auth` class: refused, or missing (#128). */
const CREDENTIAL_CODES: ReadonlySet<string | null> = new Set([
  'upstream_auth_error',
  CREDENTIALS_MISSING.body.error.code
])

/**
 * Classifies a failed answer for an alias's `fallbackOn` (#67).
 *
 * @param answer - what the client would get for the failure
 * @returns the failure class, or `undefined` for one that never falls back (a 400 other than a
 *   context overflow, #504)
 */
export function failureClass(answer: FailedAnswer): FailureClass | undefined {
  if (answer.status === HTTP_BAD_GATEWAY && CREDENTIAL_CODES.has(answer.body.error.code)) {
    return 'auth'
  }
  if (
    answer.status === HTTP_BAD_REQUEST &&
    answer.body.error.code === CONTEXT_OVERFLOW.body.error.code
  ) {
    return 'context_overflow'
  }
  return FAILURE_BY_STATUS[answer.status]
}

/** Logger for fallbacks: the chat route's category. */
const fallbackLogger = proxyLogger('server', 'chat')

/** One hop of a fallback chain: the model that failed, the next one, and why (#67). */
interface FallbackHop {
  readonly failed: ExposedModel
  readonly next: ExposedModel
  /** The failure class, which the hop's `fallbackOn` names (the alias's, or the logins'). */
  readonly failure: FailureClass
  /** The attempt number, from 1. */
  readonly attempt: number
}

/**
 * Logs one failed attempt the route moves on from.
 *
 * @param alias - the alias whose chain it is, if any
 * @param hop - the model that failed, the next one, the class and the attempt number
 */
export function logFallback(alias: string | undefined, hop: FallbackHop): void {
  fallbackLogger.warn(
    'Alias {alias}: {model} on {login} failed ({failure}); trying {nextModel} on {nextLogin}',
    {
      alias,
      model: hop.failed.canonicalId,
      login: hop.failed.login,
      failure: hop.failure,
      nextModel: hop.next.canonicalId,
      nextLogin: hop.next.login,
      attempt: hop.attempt
    }
  )
}
