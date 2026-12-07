/**
 * The admin UI's login routing (#367, phase 2): setting the order a provider's logins are called
 * in (#433), disabling or enabling a login, labelling it, and ending cooldowns, through the
 * console's own writers (`src/config/login-routing.ts`, `clearCooldownsAnswer`), each logged for
 * audit.
 *
 * @remarks
 * None of these touches a credential: a disabled login keeps its credential in pi's store, and a
 * label is the operator's note beside the proxy's settings. Disabling a provider's only enabled
 * login withdraws its models, so it needs a confirmation, as the console asks for one.
 *
 * @packageDocumentation
 */

import { recordChange } from '@proxy/activity/trail'
import { badRequest, fileUnusable, notFound, notWritten, type Refusal } from '@proxy/admin/answers'
import {
  loginPlaces,
  providerOrder,
  saveLoginDisabled,
  saveLoginLabel,
  saveLoginOrder
} from '@proxy/config/login-routing'
import { loadConfigFromFile } from '@proxy/config/schema'
import { proxyLogger } from '@proxy/logging'
import type { ModelExposureResult } from '@proxy/openai/model-exposure'
import { pauseLogin } from '@proxy/pi/cooldowns'
import { getCredentialStatuses } from '@proxy/pi/registry'
import { clearCooldownsAnswer, type CooldownView } from '@proxy/server/cooldowns'
import { HTTP_OK } from '@proxy/server/http-status'
import { MS_PER_MINUTE } from '@proxy/utils/time'

/** Logger for the changes operators make. */
const auditLogger = proxyLogger('admin', 'audit')

/** The shortest pause an editor may start, in minutes (#432). */
const SHORTEST_PAUSE_MINUTES = 15
/** The pause of an hour, in minutes (#432). */
const HOUR_PAUSE_MINUTES = 60
/** The longest pause, four hours, in minutes (#432). */
const LONGEST_PAUSE_MINUTES = 240
/** The pauses an editor may start, in minutes: 15, 1 hour and 4 hours (#432). */
const PAUSE_MINUTES: readonly number[] = [
  SHORTEST_PAUSE_MINUTES,
  HOUR_PAUSE_MINUTES,
  LONGEST_PAUSE_MINUTES
]

/** A change to one login: who makes it, and which login. */
export interface LoginChange {
  /** The operator, an editor, for the audit line. */
  readonly operator: string
  /** The login, as pi names it (`anthropic-account-2`). */
  readonly login: string
}

/**
 * Reads the logins pi has a credential for, and refuses a change to any other.
 *
 * @param login - the login the change names
 * @returns every login, or the refusal
 */
export async function knownLogins(login: string): Promise<readonly string[] | Refusal> {
  const logins = (await getCredentialStatuses(false)).map((account) => account.provider)
  return logins.includes(login) ? logins : notFound('unknown_login', `There is no login ${login}.`)
}

/**
 * Checks that a change can be made: the file can be written, and the login exists.
 *
 * @param login - the login
 * @returns every login, or the refusal
 */
async function writable(login: string): Promise<readonly string[] | Refusal> {
  return fileUnusable() ?? (await knownLogins(login))
}

/** A provider's new login order: who sets it, which provider, and its logins first to last. */
export interface LoginOrderChange {
  /** The operator, an editor, for the audit line. */
  readonly operator: string
  /** The base provider (`groq`). */
  readonly provider: string
  readonly order: readonly string[]
}

/**
 * Says why a list is not a provider's logins in some order: each must be one of them, once, and
 * none left out.
 *
 * @param provider - the base provider
 * @param current - its logins now
 * @param order - the list sent
 * @returns the reason, or `undefined` when the list will do
 */
function orderProblem(
  provider: string,
  current: readonly string[],
  order: readonly string[]
): string | undefined {
  const stranger = order.find((login) => !current.includes(login))
  if (stranger !== undefined) return `${stranger} is not a login of ${provider}.`
  if (new Set(order).size !== order.length) return 'A login is listed twice.'
  const missing = current.find((login) => !order.includes(login))
  return missing === undefined
    ? undefined
    : `${missing} is missing: list every login of ${provider}.`
}

/**
 * Sets the order routing tries a provider's logins in: the full list, first called first.
 *
 * @param change - who, which provider, and the order
 * @returns why it was refused, or `undefined` when it was saved
 */
export async function setLoginOrder(change: LoginOrderChange): Promise<Refusal | undefined> {
  const unusable = fileUnusable()
  if (unusable !== undefined) return unusable
  const logins = (await getCredentialStatuses(false)).map((account) => account.provider)
  const before = providerOrder(change.provider, logins)
  if (before.length === 0) {
    return notFound('unknown_provider', `There is no login of ${change.provider}.`)
  }
  const problem = orderProblem(change.provider, before, change.order)
  if (problem !== undefined) return badRequest('invalid_order', problem)
  if (!saveLoginOrder(change.provider, change.order)) return notWritten()
  const was = before.join(', ')
  const now = change.order.join(', ')
  auditLogger.info('{operator} ordered the logins of {provider}: {before} to {after}', {
    operator: change.operator,
    provider: change.provider,
    before: was,
    after: now
  })
  recordChange({
    actor: change.operator,
    surface: 'web',
    action: 'login.order',
    target: change.provider,
    before: was,
    after: now
  })
  return undefined
}

/** Disabling or enabling a login. */
export interface LoginDisabledChange extends LoginChange {
  readonly disabled: boolean
  /** Whether the operator confirmed disabling the provider's only enabled login. */
  readonly confirmed: boolean
}

/**
 * Disables a login, so routing never calls it, or enables it again.
 *
 * @param change - who, which login, and whether to disable it
 * @returns why it was refused, or `undefined` when it was saved
 */
export async function setLoginDisabled(change: LoginDisabledChange): Promise<Refusal | undefined> {
  const logins = await writable(change.login)
  if ('status' in logins) return logins
  const place = loginPlaces(logins, loadConfigFromFile().routing.logins).get(change.login)
  if (change.disabled && place?.lastEnabled === true && !change.confirmed) {
    return badRequest(
      'confirm_required',
      `${change.login} is its provider's only enabled login: disabling it withdraws the provider's models.`
    )
  }
  if (!saveLoginDisabled(change.login, change.disabled)) return notWritten()
  auditLogger.info(
    change.disabled ? '{operator} disabled login {login}' : '{operator} enabled login {login}',
    {
      operator: change.operator,
      login: change.login
    }
  )
  recordChange({
    actor: change.operator,
    surface: 'web',
    action: change.disabled ? 'login.disable' : 'login.enable',
    target: change.login
  })
  return undefined
}

/**
 * Sets a login's label, or removes it when the label is empty.
 *
 * @param change - who, and which login
 * @param label - the label; empty removes it
 * @returns why it was refused, or `undefined` when it was saved
 */
export async function setLoginLabel(
  change: LoginChange,
  label: string
): Promise<Refusal | undefined> {
  const logins = await writable(change.login)
  if ('status' in logins) return logins
  const before = loadConfigFromFile().labels[change.login] ?? 'none'
  if (!saveLoginLabel(change.login, label)) return notWritten()
  const after = label.trim() === '' ? 'none' : label.trim()
  auditLogger.info('{operator} labelled login {login}: {before} to {after}', {
    ...change,
    before,
    after
  })
  recordChange({
    actor: change.operator,
    surface: 'web',
    action: 'login.label',
    target: change.login,
    before,
    after
  })
  return undefined
}

/** A pause of one login by an editor (#432): how long, in minutes, from {@link PAUSE_MINUTES}. */
interface LoginPauseChange extends LoginChange {
  /** The pause's length in minutes. */
  readonly minutes: number
  /** The time the pause starts, in milliseconds since the epoch. */
  readonly now: number
}

/**
 * Pauses a login for 15 minutes, an hour or four hours: routing passes it over for another login
 * of the same model until the pause ends, and ending cooldowns ends it early (#432).
 *
 * @param change - who, which login, for how long, and when
 * @returns why it was refused, or `undefined` when the pause started
 */
export async function pauseLoginFor(change: LoginPauseChange): Promise<Refusal | undefined> {
  if (!PAUSE_MINUTES.includes(change.minutes)) {
    return badRequest(
      'invalid_duration',
      `A pause lasts ${PAUSE_MINUTES.join(', ')} minutes, not ${String(change.minutes)}.`
    )
  }
  const logins = await knownLogins(change.login)
  if ('status' in logins) return logins
  const pause = pauseLogin(
    {
      login: change.login,
      ms: change.minutes * MS_PER_MINUTE,
      by: change.operator
    },
    change.now
  )
  const until = new Date(pause.until).toISOString()
  auditLogger.info('{operator} paused login {login} for {minutes} minutes, until {until}', {
    operator: change.operator,
    login: change.login,
    minutes: change.minutes,
    until
  })
  recordChange({
    actor: change.operator,
    surface: 'web',
    action: 'login.pause',
    target: change.login,
    after: until
  })
  return undefined
}

/** Which cooldowns to end: a login's, a model's, or (neither named) every one. */
export interface CooldownsChange {
  /** The operator, an editor, for the audit line. */
  readonly operator: string
  readonly provider: string | undefined
  readonly model: string | undefined
}

/**
 * Ends cooldowns early, as the console's `c` and `DELETE /v1/switchboard/cooldowns` do.
 *
 * @param change - who, and which cooldowns
 * @param exposure - reads the exposure, to check a name no cooldown matches
 * @param now - the current time
 * @returns the cooldowns ended, or why the name was refused
 */
export async function endCooldowns(
  change: CooldownsChange,
  exposure: () => Promise<ModelExposureResult>,
  now: number
): Promise<readonly CooldownView[] | Refusal> {
  const answer = await clearCooldownsAnswer(
    { provider: change.provider, model: change.model },
    exposure,
    now
  )
  if (answer.status !== HTTP_OK) {
    const { param, message } = answer.body.error
    return notFound(param === 'model' ? 'unknown_model' : 'unknown_login', message)
  }
  const scope = change.provider ?? change.model ?? 'every login'
  auditLogger.info('{operator} ended {ended} cooldowns of {scope}', {
    operator: change.operator,
    ended: answer.body.data.length,
    scope
  })
  recordChange({
    actor: change.operator,
    surface: 'web',
    action: 'cooldowns.end',
    target: scope,
    after: `${String(answer.body.data.length)} ended`
  })
  return answer.body.data
}
