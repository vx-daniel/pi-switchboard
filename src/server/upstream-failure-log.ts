/**
 * How the chat dispatch logs an upstream failure the client gets: a line at the level its mapped
 * status calls for, and the text of a throw out of a started stream at debug.
 *
 * @packageDocumentation
 */

import { proxyLogger } from '@proxy/logging'
import { type MappedUpstreamError, mapUpstreamError } from '@proxy/server/errors'
import {
  HTTP_BAD_REQUEST,
  HTTP_SERVICE_UNAVAILABLE,
  HTTP_TOO_MANY_REQUESTS,
  HTTP_UNAUTHORIZED
} from '@proxy/server/http-status'

/** Logger for chat requests: the same category as the chat route's. */
const chatLogger = proxyLogger('server', 'chat')

/**
 * Logs a mapped upstream failure.
 *
 * @remarks
 * A line for the failure, plus a warning for rate limiting or overload (429, 503) so those can be
 * counted apart from real failures. A 400 is the client's doing (a field the provider refused, a
 * history too long for the model), and so is a 401 (the provider refused the client's own key),
 * so their line is a warning; any other failure is an error. The level follows the mapped status
 * on purpose: mapping decides whose fault a failure is (a credential problem a provider answers
 * with 400 maps to a 502, so it stays an error), and any future mapping to 400 is a client error
 * too. The provider's raw text is not logged here: `pi.complete` logs it once, at debug, beside
 * the line that names the call's model, alias and attempt (#339). The request's IDs come from the
 * logging context.
 *
 * @param mapped - the status and body the client gets
 * @returns `mapped`, unchanged
 */
export function reportUpstreamFailure(mapped: MappedUpstreamError): MappedUpstreamError {
  const properties = {
    status: mapped.status,
    message: mapped.body.error.message,
    code: mapped.body.error.code
  }
  if (mapped.status === HTTP_BAD_REQUEST || mapped.status === HTTP_UNAUTHORIZED) {
    chatLogger.warn('Upstream refused the request with {status}: {message}', properties)
  } else {
    chatLogger.error('Upstream call failed with {status}: {message}', properties)
  }
  if (mapped.status === HTTP_TOO_MANY_REQUESTS || mapped.status === HTTP_SERVICE_UNAVAILABLE) {
    chatLogger.warn('Upstream overloaded ({upstreamStatus}, {code})', {
      upstreamStatus: mapped.status,
      code: mapped.body.error.code ?? 'unknown'
    })
  }
  return mapped
}

/**
 * Maps and logs a throw out of a started stream, as {@link reportUpstreamFailure} does, with the
 * thrown message at debug, never higher: some providers quote parts of the request back.
 *
 * @remarks
 * The one failure whose text the route logs: such a throw ends no upstream call, so `pi.complete`
 * never sees it (#339). It reaches the route only when the call has no idle timeout; with one, the
 * relay logs the text and sends on an error event instead.
 *
 * @param err - the thrown value; an `Error`'s message is both mapped and logged as the detail
 * @returns the status and body the client gets
 */
export function reportThrownFailure(err: unknown): MappedUpstreamError {
  const mapped = reportUpstreamFailure(mapUpstreamError(err))
  if (err instanceof Error) {
    chatLogger.debug('Upstream error detail: {detail}', { detail: err.message })
  }
  return mapped
}
