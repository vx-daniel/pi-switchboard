/**
 * The doctor's checks on what routing can reach (#437): an alias target left with no login to
 * call, the requests that failed with no path through in the last hour, and the logins not tested lately. Part of
 * the general section; `generalFindings` adds them, so the CLI, the console's Doctor view and the
 * admin UI report them alike.
 *
 * @remarks
 * Pure functions of what the doctor read: the login diagnostics `/healthz/models` gives, the
 * alias diagnostics, the stats file's request outcomes and the activity file's login tests.
 * A login test is read from the activity store, which keeps it 90 days, so the check survives a
 * restart and needs no running proxy. A check whose input could not be read says nothing rather
 * than guess.
 *
 * @packageDocumentation
 */

import type { Finding } from '@proxy/doctor/findings'
import type { AliasDiagnostic } from '@proxy/openai/model-aliases'
import type { LoginDiagnostic } from '@proxy/openai/model-logins'
import { MS_PER_DAY } from '@proxy/utils/time'

/** A login not tested in this many days is advice to test it again. */
const LOGIN_TEST_DAYS = 7

/** When each login was last tested, and the time to judge that from. */
export interface LoginTestsInput {
  /** The current time, in milliseconds since the epoch. */
  readonly now: number
  /** Each login's latest test, in milliseconds since the epoch; a login absent was never tested. */
  readonly lastTested: ReadonlyMap<string, number>
  /** The logins `routing.logins.disabled` names: no request reaches them, so none is advised. */
  readonly disabled: readonly string[]
}

/**
 * Says how many requests, with the right word.
 *
 * @param count - how many
 * @returns the count and `request` or `requests`
 */
function requestCount(count: number): string {
  return `${String(count)} ${count === 1 ? 'request' : 'requests'}`
}

/**
 * Lists the providers whose every login is disabled, from the login diagnostics.
 *
 * @param diagnostics - the login diagnostics `/healthz/models` gives
 * @returns the providers with no enabled login
 */
export function darkProviders(diagnostics: readonly LoginDiagnostic[]): ReadonlySet<string> {
  return new Set(
    diagnostics.flatMap((diagnostic) =>
      diagnostic.code === 'all-logins-disabled' && diagnostic.provider !== null
        ? [diagnostic.provider]
        : []
    )
  )
}

/**
 * Explains an alias target left out because every login of its provider is disabled (#437, #462
 * review): it takes the place of the `alias` check's `target-not-exposed` warning for that target,
 * so the cause is named once rather than counted twice.
 *
 * @param diagnostic - the alias's `target-not-exposed` diagnostic
 * @param dark - the providers with no enabled login ({@link darkProviders})
 * @returns the warning, or `undefined` when the target's provider has an enabled login
 */
export function aliasNoLoginFinding(
  diagnostic: AliasDiagnostic,
  dark: ReadonlySet<string>
): Finding | undefined {
  const { target } = diagnostic
  const slash = target.indexOf('/')
  // A family keyword with no provider in it (`latest`) names none.
  const provider = slash === -1 ? '' : target.slice(0, slash)
  if (provider === '' || !dark.has(provider)) return undefined
  return {
    check: 'alias-no-login',
    severity: 'warning',
    subject: diagnostic.alias,
    message: `Every login of ${provider} is disabled, so ${target} is not served and the alias skips it.`,
    recommendation: `Enable one of ${provider}'s logins in the Accounts view, or remove ${target} from the alias.`
  }
}

/**
 * Reports the requests that failed in the last hour with no path through: answered `429` or `5xx`
 * once every candidate failed or was passed over. A client's own `4xx` is not counted.
 * The stats record a request's outcome as `failed` only when no target answered, so a count above
 * none means some request had no path through.
 *
 * @param failedLastHour - how many finished requests failed in the last hour; `undefined` when
 *   the stats were not read
 * @returns one warning when there were any
 */
export function noPathFindings(failedLastHour: number | undefined): Finding[] {
  if (failedLastHour === undefined || failedLastHour === 0) return []
  return [
    {
      check: 'no-path-failures',
      severity: 'warning',
      message: `${requestCount(failedLastHour)} failed in the last hour with no path through: every model and login they could use failed or was passed over (a 429 or 5xx answer).`,
      recommendation:
        'Open them in the Requests view (outcome failed) to see each error and the targets it tried.'
    }
  ]
}

/** What the untested-login advice recommends. */
const TEST_ADVICE = 'Test it on the Accounts page: one 1-token request on its cheapest model.'

/**
 * Says how long ago a login was last tested, if longer than the window or never.
 *
 * @param login - the login
 * @param tests - the login tests and the time
 * @returns `never` or `N days ago`; `undefined` when it was tested within the window or is disabled
 */
function staleness(login: string, tests: LoginTestsInput): string | undefined {
  if (tests.disabled.includes(login)) return undefined
  const testedAt = tests.lastTested.get(login)
  if (testedAt === undefined) return 'never'
  const since = tests.now - testedAt
  if (since <= LOGIN_TEST_DAYS * MS_PER_DAY) return undefined
  return `${String(Math.floor(since / MS_PER_DAY))} days ago`
}

/**
 * Advises testing the logins not tested in {@link LOGIN_TEST_DAYS} days, or never. One login gets
 * its own line; two or more share one, so a pool proxy's Doctor page stays readable (#462
 * review). A login is judged only when the activity file could be read.
 *
 * @param providers - the logins the proxy has credentials for
 * @param tests - the login tests and the time, or `undefined` when they could not be read
 * @returns no advice, one naming the login, or one listing them all
 */
export function untestedLoginFindings(
  providers: readonly string[],
  tests: LoginTestsInput | undefined
): Finding[] {
  if (tests === undefined) return []
  const stale = providers.flatMap((login) => {
    const ago = staleness(login, tests)
    return ago === undefined ? [] : [{ login, ago }]
  })
  const [only] = stale
  if (only === undefined) return []
  if (stale.length === 1) {
    const message =
      only.ago === 'never'
        ? `${only.login} was never tested.`
        : `${only.login} was last tested ${only.ago}.`
    const finding: Finding = {
      check: 'login-untested',
      severity: 'advice',
      subject: only.login,
      message,
      recommendation: TEST_ADVICE
    }
    return [finding]
  }
  const listed = stale.map(({ login, ago }) => `${login} (${ago})`)
  return [
    {
      check: 'login-untested',
      severity: 'advice',
      message: `${String(stale.length)} logins not tested in ${String(LOGIN_TEST_DAYS)} days: ${listed.join(', ')}.`,
      recommendation:
        'Test them on the Accounts page: one 1-token request each, on its cheapest model.'
    }
  ]
}
