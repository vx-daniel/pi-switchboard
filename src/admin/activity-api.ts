/**
 * The admin UI's record of changes (#434): `GET /admin/api/activity`, the changes people made from
 * the admin UI and the console, newest first and paged, and the recording of an admin write that
 * was refused (a viewer's, a value the setting can't take, a name that doesn't exist).
 *
 * @packageDocumentation
 */

import { readActivity, recordChange } from '@proxy/activity/trail'
import { HTTP_BAD_REQUEST } from '@proxy/server/http-status'
import { isRecord } from '@proxy/utils/guards'
import type { Env, Hono } from 'hono'
import * as z from 'zod'

/** The first status that refuses a request. */
const FIRST_REFUSAL_STATUS = 400
/** The most entries one page holds. */
const MAX_PAGE = 200
/** The entries a page holds when the request doesn't say. */
const DEFAULT_PAGE = 50

/** A whole number in a query string. */
const WholeSchema = z
  .string()
  .trim()
  .regex(/^\d{1,15}$/u)
  .transform(Number)

/** The query a page is read with. */
const PageQuerySchema = z.object({
  before: WholeSchema.optional(),
  limit: WholeSchema.pipe(z.int().min(1).max(MAX_PAGE)).default(DEFAULT_PAGE)
})

/** A write, as the refusal names it. */
export interface WriteRequest {
  readonly method: string
  readonly path: string
}

/**
 * Records an admin write that was refused.
 *
 * @param login - who sent it
 * @param request - the method and path
 * @param code - the refusal's code
 */
export function recordRefusal(login: string, request: WriteRequest, code: string): void {
  recordChange({
    actor: login,
    surface: 'web',
    action: 'refused',
    target: `${request.method} ${request.path}`,
    refused: code
  })
}

/**
 * Records an admin write when its answer refused it, by the answer's error code.
 *
 * @param login - who sent it
 * @param request - the method and path
 * @param response - the answer
 */
export async function recordIfRefused(
  login: string,
  request: WriteRequest,
  response: Response
): Promise<void> {
  if (response.status < FIRST_REFUSAL_STATUS) return
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => undefined)
  const error = isRecord(body) ? body['error'] : undefined
  const code = isRecord(error) && typeof error['code'] === 'string' ? error['code'] : undefined
  recordRefusal(login, request, code ?? String(response.status))
}

/**
 * Adds `GET /activity`: a page of the recorded changes, newest first. `before` (an entry's ID)
 * reads the page after the one that ended there; `limit` is 1 to {@link MAX_PAGE}.
 *
 * @typeParam E - the API's environment
 * @param api - the API app
 */
export function addActivity<E extends Env>(api: Hono<E>): void {
  api.get('/activity', (context) => {
    const query = PageQuerySchema.safeParse({
      before: context.req.query('before'),
      limit: context.req.query('limit')
    })
    if (!query.success) {
      return context.json(
        {
          error: {
            code: 'invalid_query',
            message: `\`before\` is an entry's ID; \`limit\` is 1 to ${String(MAX_PAGE)}.`
          }
        },
        HTTP_BAD_REQUEST
      )
    }
    const { before, limit } = query.data
    return context.json(readActivity(before === undefined ? { limit } : { before, limit }))
  })
}
