/**
 * The doctor's checks on what routing can reach (#437): an alias left with no login to call, the
 * requests that failed with no answer in the last hour, and the logins not tested lately. Part of
 * the general section; `generalFindings` adds them, so the CLI, the console's Doctor view and the
 * admin UI report them alike.
 *
 * @remarks
 * Pure functions of what the doctor read: the login diagnostics `/healthz/models` gives, the
 * alias targets from the config, the stats file's outcomes and the activity file's login tests.
 * A login test is read from the activity store, which keeps it 90 days, so the check survives a
 * restart and needs no running proxy. A check whose input could not be read says nothing rather
 * than guess.
 *
 * @packageDocumentation
 */

import type { Finding } from '@proxy/doctor/findings'
import type { LoginDiagnostic } from '@proxy/openai/model-logins'
import { MS_PER_DAY } from '@proxy/utils/time'

/** A login not tested in this many days is advice to test it again. */
const LOGIN_TEST_DAYS = 7

/** An alias, and the providers its targets name: the logins routing may call for it. */
export interface AliasProviders {
  /** The alias, as the config names it. */
  readonly alias: string
  /** The providers of its targets, in the order the alias lists them; may repeat. */
  readonly providers: readonly string[]
}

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
 * Finds the aliases with a target whose every login is disabled: routing has no login to call
 * for that target, so it is skipped and the alias's fallback chain is cut short. An alias with a
 * second enabled login of the provider is not judged.
 *
 * @param aliases - each alias with the providers its targets name
 * @param diagnostics - the login diagnostics `/healthz/models` gives; its `all-logins-disabled`
 *   entries name the providers with no enabled login
 * @returns one warning per alias naming the providers it has no login for
 */
export function aliasLoginFindings(
  aliases: readonly AliasProviders[],
  diagnostics: readonly LoginDiagnostic[]
): Finding[] {
  const dark = new Set(
    diagnostics
      .filter((diagnostic) => diagnostic.code === 'all-logins-disabled')
      .map((diagnostic) => diagnostic.provider)
  )
  return aliases.flatMap(({ alias, providers }): Finding[] => {
    const none = [...new Set(providers)].filter((provider) => dark.has(provider))
    if (none.length === 0) return []
    return [
      {
        check: 'alias-no-login',
        severity: 'warning',
        subject: alias,
        message: `Every login of ${none.join(', ')} is disabled, so the alias skips its target there and has no fallback on that provider.`,
        recommendation:
          'Enable one of those providers’ logins in the Accounts view, or remove the target from the alias.'
      }
    ]
  })
}

/**
 * Reports the requests that failed in the last hour with no answer served (`outcome` `failed`).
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
      message: `${requestCount(failedLastHour)} failed in the last hour with no answer served.`,
      recommendation:
        'Open them in the Requests view (outcome failed) to see each error and the targets it tried.'
    }
  ]
}

/**
 * Advises testing each login not tested in {@link LOGIN_TEST_DAYS} days, or never. A login is
 * judged only when the activity file could be read.
 *
 * @param providers - the logins the proxy has credentials for
 * @param tests - the login tests and the time, or `undefined` when they could not be read
 * @returns one advice per login never tested, or last tested longer ago than the window
 */
export function untestedLoginFindings(
  providers: readonly string[],
  tests: LoginTestsInput | undefined
): Finding[] {
  if (tests === undefined) return []
  return providers.flatMap((login): Finding[] => {
    if (tests.disabled.includes(login)) return []
    const testedAt = tests.lastTested.get(login)
    if (testedAt === undefined) {
      return [
        {
          check: 'login-untested',
          severity: 'advice',
          subject: login,
          message: `${login} was never tested.`,
          recommendation: 'Test it on the Accounts page: one 1-token request on its cheapest model.'
        }
      ]
    }
    const since = tests.now - testedAt
    if (since <= LOGIN_TEST_DAYS * MS_PER_DAY) return []
    const days = Math.floor(since / MS_PER_DAY)
    return [
      {
        check: 'login-untested',
        severity: 'advice',
        subject: login,
        message: `${login} was last tested ${String(days)} days ago.`,
        recommendation: 'Test it on the Accounts page: one 1-token request on its cheapest model.'
      }
    ]
  })
}
