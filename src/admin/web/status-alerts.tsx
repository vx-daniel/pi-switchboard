/**
 * The proxy's alerts (#367), above every admin page: proxy auth off beyond this machine, a model
 * exposure config or `models.json` that does not load, and logins whose credential fails (#484):
 * each provider left with no working login, each enabled login whose credential fails, and, when
 * an editor may not log a login in again from the admin UI, the console command that does it.
 * Nothing shows while the proxy is well, as in the redesign mock.
 *
 * @packageDocumentation
 */

import type { Status } from '@proxy/admin/web/api'
import { hourMinute } from '@proxy/admin/web/format'
import { CopyButton } from '@proxy/admin/web/kit'
import { pageHash } from '@proxy/admin/web/router'
import type { ReactElement, ReactNode } from 'react'

/** One alert: its key, its tone, and what it says. */
interface Notice {
  readonly key: string
  readonly tone: 'alert-error' | 'alert-warning'
  readonly body: ReactNode
}

/**
 * A link to the Accounts page: to the login's details when it names one, else to the whole page.
 *
 * @param link - the login, if any, and the link's text
 * @param link.login - the login whose details it opens
 * @param link.label - the link's text
 * @returns the link
 */
function AccountsLink(link: { readonly login?: string; readonly label: string }): ReactElement {
  return (
    <a className="link ml-2 whitespace-nowrap" href={pageHash('accounts', link.login)}>
      {link.label}
    </a>
  )
}

/**
 * The alerts the console gives a row of their own: proxy auth off beyond this machine, a config
 * that can't be applied, the providers with no working login, the enabled logins whose credential
 * fails, and the console command to log them in again when the admin UI may not.
 *
 * @param alerts - the status
 * @param alerts.status - the proxy's status
 * @returns the alerts, or nothing
 */
export function StatusAlerts(alerts: { readonly status: Status }): ReactElement | null {
  const { status } = alerts
  const { logins } = status
  const enabledFailing = logins.failing.filter((login) => !login.disabled)
  const shown: (Notice | undefined)[] = [
    status.proxyAuth === 'off' && status.beyondLoopback
      ? {
          key: 'proxy-auth',
          tone: 'alert-error',
          body: `Proxy auth is off on ${status.address}: anyone who can reach it can use your provider logins. Set a token (PI_SWITCHBOARD_AUTH_TOKEN, or the console's p).`
        }
      : undefined,
    typeof status.exposed === 'string'
      ? {
          key: 'exposed',
          tone: 'alert-error',
          body: `The model exposure config is invalid: ${status.exposed}`
        }
      : undefined,
    status.modelsJsonError === null
      ? undefined
      : {
          key: 'models-json',
          tone: 'alert-warning',
          body: `models.json: ${status.modelsJsonError}`
        },
    ...logins.providersDown.map((provider): Notice => ({
      key: `down-${provider}`,
      tone: 'alert-error',
      body: (
        <>
          {`${provider} has no working login: requests to its models fail.`}
          <AccountsLink label="Open Logins" />
        </>
      )
    })),
    ...enabledFailing.map((login): Notice => ({
      key: `failing-${login.login}`,
      tone: 'alert-warning',
      body: (
        <>
          {`${login.label ?? login.login}: its credential fails since ${hourMinute(login.since)}. ${login.reason}`}
          <AccountsLink login={login.login} label="Open its details" />
        </>
      )
    })),
    logins.allowLogin || enabledFailing.length === 0
      ? undefined
      : {
          key: 'how-to',
          tone: 'alert-warning',
          body: (
            <span className="flex flex-col gap-2">
              <span>{logins.howTo}</span>
              <span className="flex items-start gap-2">
                <code className="min-w-0 flex-1 font-mono text-xs break-all">{logins.command}</code>
                <CopyButton text={logins.command} label="the console command" />
              </span>
            </span>
          )
        }
  ]
  const notices = shown.filter((notice): notice is Notice => notice !== undefined)
  if (notices.length === 0) return null
  return (
    <div className="flex flex-col gap-2">
      {notices.map((notice) => (
        <div key={notice.key} role="alert" className={`alert alert-soft ${notice.tone}`}>
          {notice.body}
        </div>
      ))}
    </div>
  )
}
