/**
 * What the admin UI says about logins whose credential fails (#484): each login's credential health
 * (#388) for the Accounts page, and for the alert over every page the enabled logins that fail and
 * the providers left with no enabled login that works.
 *
 * @remarks
 * Read from local state only, as the other pages' reads: the health a request, a verification or a
 * test last recorded, the config file's labels and disabled list, and pi's credential statuses
 * without resolving one. A login no request reaches stays as it last was.
 *
 * @packageDocumentation
 */

import { CONSOLE_LOGIN_STEPS, consoleLoginCommand } from '@proxy/admin/login-again'
import { loginPlaces } from '@proxy/config/login-routing'
import { loadConfigFromFile } from '@proxy/config/schema'
import { loginBase } from '@proxy/openai/model-logins'
import { loginHealth } from '@proxy/pi/login-health'
import { getCredentialStatuses } from '@proxy/pi/registry'

/** A login's credential health as the page shows it: `null` for what is not known. */
export interface CredentialHealthView {
  readonly status: 'working' | 'failing' | 'unknown'
  readonly lastOk: number | null
  readonly lastFailure: { readonly at: number; readonly reason: string } | null
  /** While failing, its first failure since it last worked. */
  readonly failingSince: number | null
}

/** A login whose credential fails. */
export interface FailingLogin {
  readonly login: string
  readonly label: string | null
  /** Whether routing passes it over anyway (`routing.logins.disabled`). */
  readonly disabled: boolean
  readonly since: number
  /** Why, as a response may carry it: never the credential. */
  readonly reason: string
}

/** The alerts about logins: what fails, what is down, and how to log in again. */
export interface LoginAlerts {
  /** Whether an editor may log a login in again here (`adminUi.allowLogin`). */
  readonly allowLogin: boolean
  /** How to log a login in again on the proxy's machine, around {@link LoginAlerts.command}. */
  readonly howTo: string
  /** The console command that logs a login in again on the proxy's machine. */
  readonly command: string
  /** Every login whose credential fails, enabled ones first. */
  readonly failing: readonly FailingLogin[]
  /** Providers whose every enabled login fails, so their models fail. */
  readonly providersDown: readonly string[]
}

/**
 * Reads a login's credential health for the page.
 *
 * @param login - the login
 * @returns its health, `null` for what is not known
 */
export function credentialHealthView(login: string): CredentialHealthView {
  const health = loginHealth(login)
  return {
    status: health.status,
    lastOk: health.lastOk ?? null,
    lastFailure: health.lastFailure ?? null,
    failingSince: health.failingSince ?? null
  }
}

/**
 * Reads the alerts about logins.
 *
 * @param allowLogin - whether an editor may log a login in again here
 * @returns the failing logins, the providers down, and how to log in again
 */
export async function loginAlerts(allowLogin: boolean): Promise<LoginAlerts> {
  const file = loadConfigFromFile()
  const logins = (await getCredentialStatuses(false)).map((account) => account.provider)
  const places = loginPlaces(logins, file.routing.logins)
  const failing: FailingLogin[] = []
  const enabledByBase = new Map<string, { enabled: number; failing: number }>()
  for (const login of logins) {
    const health = loginHealth(login)
    const disabled = places.get(login)?.disabled === true
    const { base } = loginBase(login)
    const counts = enabledByBase.get(base) ?? { enabled: 0, failing: 0 }
    if (!disabled) counts.enabled += 1
    if (health.status === 'failing' && health.lastFailure !== undefined) {
      if (!disabled) counts.failing += 1
      failing.push({
        login,
        label: file.labels[login] ?? null,
        disabled,
        since: health.failingSince ?? health.lastFailure.at,
        reason: health.lastFailure.reason
      })
    }
    enabledByBase.set(base, counts)
  }
  const providersDown = [...enabledByBase]
    .filter(([, counts]) => counts.enabled > 0 && counts.failing === counts.enabled)
    .map(([base]) => base)
  return {
    allowLogin,
    howTo: `On the proxy's machine, as the user the proxy runs as, run the command, ${CONSOLE_LOGIN_STEPS}`,
    command: consoleLoginCommand(),
    failing: failing.toSorted((left, right) => Number(left.disabled) - Number(right.disabled)),
    providersDown
  }
}
