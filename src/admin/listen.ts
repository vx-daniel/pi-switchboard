/**
 * Starting the admin listener (#367), apart from the API's, and refusing to when it would be
 * unsafe (constitution principle III).
 *
 * @packageDocumentation
 */

import { type ServerType, serve } from '@hono/node-server'
import { type AdminUiSettings, adminUiProblems } from '@proxy/config/admin'
import { proxyLogger } from '@proxy/logging'
import { endConnectionsOnceRetired } from '@proxy/server/retire'
import { type AppHolder, untilListening } from '@proxy/server/startup'

/** Logger for the admin listener. */
const adminLogger = proxyLogger('admin')

/**
 * Says whether the headless server may start with these admin UI settings, logging each reason
 * it may not at `fatal`.
 *
 * @param settings - the resolved admin UI settings
 * @returns `true` when the admin UI is off or may start; `false` when the proxy must not start
 */
export function adminUiMayStart(settings: AdminUiSettings): boolean {
  const problems = adminUiProblems(settings)
  for (const problem of problems) {
    adminLogger.fatal('Refusing to start: the admin UI is on, but {problem}', { problem })
  }
  return problems.length === 0
}

/**
 * Starts the admin listener, serving the app it is given: a reload replaces that app, not the
 * listener (#429).
 *
 * @param settings - the admin UI's settings, with sign-in configured ({@link adminUiMayStart})
 * @param holder - the admin app the listener serves
 * @returns the listening server
 * @throws Error when sign-in is not configured, or the listener cannot listen (`EADDRINUSE`)
 */
export async function openAdminServer(
  settings: AdminUiSettings,
  holder: AppHolder
): Promise<ServerType> {
  if (settings.signIn === undefined) {
    throw new Error('The admin UI needs sign-in configured to start')
  }
  const server = serve({
    fetch: (request, env) => holder.app.fetch(request, env),
    port: settings.port,
    hostname: settings.host
  })
  await untilListening(server)
  endConnectionsOnceRetired(server)
  adminLogger.info('Admin UI at {publicUrl}, listening on {host}:{port}', {
    publicUrl: settings.publicUrl,
    host: settings.host,
    port: settings.port
  })
  return server
}
