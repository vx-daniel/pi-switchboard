/**
 * The labels a chat request's usage is counted under: `X-Switchboard-Project` (#366), for the
 * stats, `GET /v1/switchboard/usage` and the budgets, and `X-Switchboard-Job` (#403), for a job's
 * own usage (`GET /v1/switchboard/jobs/{job}/usage`) and the usage export.
 *
 * @remarks
 * A label is the client's word, so it is read only while proxy auth asks for a token: without one,
 * any program that can reach the proxy could charge its traffic to any project or job. With auth
 * off the headers are ignored (the request counts under neither) and the log says why, once per
 * header and server. With auth on, a label that is not one ({@link ProjectLabelSchema},
 * {@link JobKeySchema}) is refused with a `400` naming the header, never cut or cleaned. #177 kept
 * client-supplied keys out of usage; these are the two exceptions, bounded by each label's shape
 * and by the stats' cap on distinct labels a minute. Neither is sent upstream.
 *
 * @packageDocumentation
 */

import { JobKeySchema } from '@proxy/config/jobs'
import { ProjectLabelSchema } from '@proxy/config/projects'
import { proxyLogger } from '@proxy/logging'
import { invalidRequest } from '@proxy/server/errors'
import { HTTP_BAD_REQUEST } from '@proxy/server/http-status'
import type { ProxyAuthSwitch } from '@proxy/server/proxy-auth'
import type { ProxyEnv } from '@proxy/server/types'
import type { MiddlewareHandler } from 'hono'
import type * as z from 'zod'

/** Logger for the headers' decisions. */
const httpLogger = proxyLogger('server', 'http')

/** One label header: its name, its shape, where the request keeps it, and what it counts. */
interface TagHeader {
  readonly header: string
  readonly schema: z.ZodType<string>
  readonly variable: 'project' | 'job'
  /** The rule a refused value is told, after "The header must be". */
  readonly rule: string
}

/** The two label headers. */
const TAG_HEADERS: readonly TagHeader[] = [
  {
    header: 'X-Switchboard-Project',
    schema: ProjectLabelSchema,
    variable: 'project',
    rule: '1 to 64 characters: a letter or digit, then letters, digits and ._:/@-'
  },
  {
    header: 'X-Switchboard-Job',
    schema: JobKeySchema,
    variable: 'job',
    rule: '1 to 256 characters: a letter or digit, then letters, digits and ._:/@#+=-'
  }
]

/**
 * Creates the middleware that reads a chat request's project and job.
 *
 * @param proxyAuth - the auth the server applies now; a label counts only while it asks for a
 *   token
 * @returns the middleware: sets `project` and `job`, or answers `400` for a label that is not one
 */
export function requestTagsMiddleware(proxyAuth: ProxyAuthSwitch): MiddlewareHandler<ProxyEnv> {
  const toldIgnored = new Set<string>()
  return async (context, next) => {
    for (const { header, schema, variable, rule } of TAG_HEADERS) {
      const sent = context.req.header(header)
      if (sent === undefined) continue
      if (proxyAuth.current().kind === 'off') {
        if (!toldIgnored.has(header)) {
          toldIgnored.add(header)
          httpLogger.warn(
            'Ignoring {header}: proxy auth is off, so any client could claim any {label}. Set a token to count usage by {label}',
            { header, label: variable }
          )
        }
        continue
      }
      const label = schema.safeParse(sent)
      if (!label.success) {
        httpLogger.warn('Rejected a request with an invalid {header} header', { header })
        return context.json(
          invalidRequest(`The ${header} header must be ${rule}`),
          HTTP_BAD_REQUEST
        )
      }
      context.set(variable, label.data)
    }
    return next()
  }
}
