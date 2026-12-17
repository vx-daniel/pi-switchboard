/**
 * The chat and Responses routes' step that drops unsupported request fields (#507) before their
 * validator reads the body, when the operator sets `unsupportedParams: "drop"`.
 *
 * @packageDocumentation
 */

import type { UnsupportedParams } from '@proxy/config/schema'
import { proxyLogger } from '@proxy/logging'
import { dropUnsupported, type RouteDrops } from '@proxy/openai/unsupported-params'
import type { ProxyEnv } from '@proxy/server/types'
import type { Context, MiddlewareHandler } from 'hono'

/** Logger for chat requests: the category both routes' requests log under. */
const chatLogger = proxyLogger('server', 'chat')

/**
 * Creates the middleware that drops a request's unsupported fields, when the setting says to.
 *
 * @remarks
 * Mounted after `jsonBodyMiddleware` and before the route's `validator('json')`. With
 * `unsupportedParams: "refuse"` it does nothing, and the validator refuses such a field with its
 * named 422 as it always has (constitution principle I). With `drop`, the fields
 * {@link dropUnsupported} removes are gone from the body the validator reads, and their names are
 * set as `droppedParams` for `x_pi.dropped_params`. A refusal no drop answers, and a field the
 * route keeps, are left for the validator to answer.
 *
 * @param mode - the `unsupportedParams` setting the server started with
 * @param route - the route's schema, named refusals and kept fields
 * @returns the middleware
 */
export function unsupportedParamsMiddleware(
  mode: UnsupportedParams,
  route: RouteDrops
): MiddlewareHandler<ProxyEnv> {
  return async (context, next) => {
    if (mode === 'drop') await dropFromBody(context, route)
    await next()
  }
}

/**
 * Removes the body's unsupported fields and hands the validator the body without them.
 *
 * @remarks
 * Hono's validator reads the request's body itself, so the request is replaced by one with the
 * cleaned body (its `Content-Length` left out, as the length changed) and the cached body
 * cleared. A body that is not JSON is left alone: the validator refuses it with its usual 400.
 *
 * @param context - the request's Hono context
 * @param route - the route's schema, named refusals and kept fields
 */
async function dropFromBody(context: Context<ProxyEnv>, route: RouteDrops): Promise<void> {
  let body: unknown
  try {
    body = await context.req.json()
  } catch {
    return
  }
  const { dropped } = dropUnsupported(body, route)
  if (dropped.length === 0) return
  const { raw } = context.req
  const headers = new Headers(raw.headers)
  headers.delete('content-length')
  context.req.bodyCache = {}
  // Only the chat and Responses routes mount this, and both are POST.
  context.req.raw = new Request(raw, { method: 'POST', headers, body: JSON.stringify(body) })
  context.set('droppedParams', dropped)
  // Field names only, never their values.
  chatLogger.info('Dropped unsupported fields {fields}', { fields: dropped })
}
