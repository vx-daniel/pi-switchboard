/**
 * The admin UI's proxy token writes (#430): an editor generates a new proxy token, which the
 * proxy shows once, in the answer to that request, and applies at once; or turns proxy auth off,
 * which is refused while the API listener binds beyond this machine.
 *
 * @remarks
 * The token is made and saved by the same code the console's auth menu uses
 * (`src/config/auth-token.ts`). The new token is saved before it is applied, so a save that fails
 * leaves the old token working and shows no new one. Neither answer, log line nor audit entry
 * holds the token. A token a flag or env var sets is refused: that source wins at the next start.
 *
 * @packageDocumentation
 */

import { recordChange } from '@proxy/activity/trail'
import {
  fileUnusable,
  notWritten,
  type Refusal,
  refused,
  type WriteAnswer
} from '@proxy/admin/answers'
import type { AdminServerFacts } from '@proxy/admin/reads'
import { generateProxyToken, saveAuthToken } from '@proxy/config/auth-token'
import { authOffRisk, isLoopbackHost } from '@proxy/config/hosts'
import { loadConfigFromFile } from '@proxy/config/schema'
import { settingLabel } from '@proxy/config/settings'
import { proxyLogger } from '@proxy/logging'
import { HTTP_CONFLICT, HTTP_OK } from '@proxy/server/http-status'

/** Logger for the changes to proxy auth, as for every change (#383). */
const auditLogger = proxyLogger('admin', 'audit')

/** The answer to a token generated: the token, once. */
export type ProxyTokenAnswer = WriteAnswer<{ readonly token: string }>

/** The answer to proxy auth turned off. */
export type ProxyAuthOffAnswer = WriteAnswer<{ readonly proxyAuth: 'off' }>

/**
 * Refuses a change to proxy auth a flag or env var sets: it wins at the next start, so a change here
 * would change nothing.
 *
 * @param server - the running config and what overrides it
 * @returns the refusal, or `undefined` when no flag or env var sets the token
 */
function setByOverride(server: AdminServerFacts): Refusal | undefined {
  const override = server.overrides.authToken
  if (override === undefined) return undefined
  return refused(
    HTTP_CONFLICT,
    'set_by_override',
    `${override} sets ${settingLabel('authToken')}, and wins over the config file: the admin UI can't change it. Change it there, then restart.`
  )
}

/**
 * Generates a new proxy token: saves it, applies it from the next request on, and answers with it
 * once. The old token stops working at once.
 *
 * @param server - the running config, what overrides it, and the proxy auth to apply it to
 * @param login - the editor who asked, for the audit line
 * @returns the token, or why it was refused
 */
export function issueProxyToken(server: AdminServerFacts, login: string): ProxyTokenAnswer {
  const held = setByOverride(server)
  if (held !== undefined) return held
  const unusable = fileUnusable()
  if (unusable !== undefined) return unusable
  const token = generateProxyToken()
  if (!saveAuthToken(token)) return notWritten()
  server.proxyAuth.set({ kind: 'token', token })
  recordChange({
    actor: login,
    surface: 'web',
    action: 'setting',
    target: 'authToken',
    after: 'changed'
  })
  auditLogger.info('{login} changed the proxy token: the old one no longer works', { login })
  return { status: HTTP_OK, body: { token } }
}

/**
 * Turns proxy auth off, saved, from the next request on. Refused while the API listener binds
 * beyond this machine, or would at the next start: the saved bind address counts too, so saving
 * `0.0.0.0` and then turning auth off can't leave a file that starts open (#466 review).
 *
 * @param server - the running config, what overrides it, and the proxy auth to change
 * @param login - the editor who asked, for the audit line
 * @returns the answer, or why it was refused
 */
export function turnOffProxyAuth(server: AdminServerFacts, login: string): ProxyAuthOffAnswer {
  const held = setByOverride(server)
  if (held !== undefined) return held
  const unusable = fileUnusable()
  if (unusable !== undefined) return unusable
  const host = server.running.host
  const savedHost = server.overrides.host === undefined ? loadConfigFromFile().host : host
  const beyond = [host, savedHost].find((bound) => !isLoopbackHost(bound))
  if (beyond !== undefined) {
    return refused(
      HTTP_CONFLICT,
      'auth_required_beyond_loopback',
      `The API ${beyond === host ? 'listens' : 'is saved to listen'} on ${beyond}, beyond this machine: proxy auth stays on. Bind it to localhost to turn it off.`
    )
  }
  if (!saveAuthToken('')) return notWritten()
  server.proxyAuth.set({ kind: 'off' })
  recordChange({
    actor: login,
    surface: 'web',
    action: 'setting',
    target: 'authToken',
    after: 'off'
  })
  auditLogger.warn('{login} turned proxy auth off on {host}: {risk}', {
    login,
    host,
    risk: authOffRisk(host, server.running.hostOriginGuardEnabled)
  })
  return { status: HTTP_OK, body: { proxyAuth: 'off' } }
}
