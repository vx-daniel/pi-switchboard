/**
 * Starting the admin listener (#367), apart from the API's, and refusing to when it would be
 * unsafe (constitution principle III).
 *
 * @packageDocumentation
 */

import { type ServerType, serve } from '@hono/node-server'
import { createAdminApp } from '@proxy/admin/app'
import { adminAssets } from '@proxy/admin/assets'
import { type AdminUiSettings, adminUiProblems } from '@proxy/config/admin'
import type { ServerConfig } from '@proxy/config/env'
import type { SettingOverrides } from '@proxy/config/settings'
import { proxyLogger } from '@proxy/logging'
import type { ProxyAuthSwitch } from '@proxy/server/proxy-auth'
import { untilListening } from '@proxy/server/startup'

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
 * Starts the admin listener.
 *
 * @param config - the server config: its `adminUi`, with sign-in configured
 *   ({@link adminUiMayStart}), and the API listener's settings the pages read
 * @param overrides - the settings a flag or env var holds
 * @param proxyAuth - the API listener's proxy auth, which the admin routes change (#430)
 * @returns the listening server
 * @throws Error when sign-in is not configured, or the listener cannot listen (`EADDRINUSE`)
 */
export async function openAdminServer(
  config: ServerConfig,
  overrides: SettingOverrides,
  proxyAuth: ProxyAuthSwitch
): Promise<ServerType> {
  const settings = config.adminUi
  const { signIn } = settings
  if (signIn === undefined) throw new Error('The admin UI needs sign-in configured to start')
  const app = createAdminApp({
    settings: { ...settings, signIn },
    assets: await adminAssets(),
    server: { running: config, overrides, proxyAuth }
  })
  const server = serve({ fetch: app.fetch, port: settings.port, hostname: settings.host })
  await untilListening(server)
  adminLogger.info('Admin UI at {publicUrl}, listening on {host}:{port}', {
    publicUrl: settings.publicUrl,
    host: settings.host,
    port: settings.port
  })
  return server
}
