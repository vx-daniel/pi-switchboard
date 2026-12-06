/**
 * The proxy's alerts (#367), above every admin page: proxy auth off beyond this machine, and a
 * model exposure config or `models.json` that does not load. Nothing shows while the proxy is well,
 * as in the redesign mock.
 *
 * @packageDocumentation
 */

import type { Status } from '@proxy/admin/web/api'
import type { ReactElement } from 'react'

/**
 * The alerts the console gives a row of their own: proxy auth off beyond this machine, and a
 * config that can't be applied.
 *
 * @param alerts - the status
 * @param alerts.status - the proxy's status
 * @returns the alerts, or nothing
 */
export function StatusAlerts(alerts: { readonly status: Status }): ReactElement | null {
  const { status } = alerts
  const shown = [
    status.proxyAuth === 'off' && status.beyondLoopback
      ? {
          tone: 'alert-error',
          text: `Proxy auth is off on ${status.address}: anyone who can reach it can use your provider logins. Set a token (PI_SWITCHBOARD_AUTH_TOKEN, or the console's p).`
        }
      : undefined,
    typeof status.exposed === 'string'
      ? { tone: 'alert-error', text: `The model exposure config is invalid: ${status.exposed}` }
      : undefined,
    status.modelsJsonError === null
      ? undefined
      : { tone: 'alert-warning', text: `models.json: ${status.modelsJsonError}` }
  ].filter((alert) => alert !== undefined)
  if (shown.length === 0) return null
  return (
    <div className="flex flex-col gap-2">
      {shown.map((alert) => (
        <div key={alert.text} role="alert" className={`alert alert-soft ${alert.tone}`}>
          {alert.text}
        </div>
      ))}
    </div>
  )
}
