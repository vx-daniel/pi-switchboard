/**
 * Cooldowns after rate limits, overload and refused credentials (#68, #357): which providers and
 * models are failing, and until when, kept in memory for the life of the process.
 *
 * @remarks
 * - **Scope.** A 429 (`rate_limit`) cools the **login** that met it (#227), every model it serves:
 *   a subscription's limits apply to the account. So does a refused or unresolvable credential
 *   (`auth`, #357): a 401 or 403, or a token pi can't refresh. A 503 or 529 (`unavailable`) cools
 *   the **model**.
 * - **Length.** The time the failed response gives (`src/pi/reset-time.ts`), however long. When it
 *   gives none, a growing default: 60 s, then 180 s, then doubling (360 s, 720 s, …) for each
 *   failure in a row, until a time is given or a call succeeds. An `auth` cooldown is a fixed
 *   2 minutes: a dead credential stays dead, and the next look after it costs one check. It never
 *   shortens a longer cooldown its login is under (a weekly limit outlasts it).
 * - **Recorded from every request; applied only by routing.** Every 429, 503 or 529, and every
 *   refused credential, is recorded whichever request met it (a request with its own upstream key
 *   excepted), so `/healthz/models` and `/v1/switchboard/models` show it. Routing
 *   skips a cooling candidate only when the hop past it names the class (principle VI): an
 *   alias's `fallbackOn` between models, `routing.logins.fallbackOn` between a model's logins
 *   (`src/server/route-cooldowns.ts`). With neither, the model is still called.
 * - **Ended by a success.** A call that succeeds clears its login's and its model's cooldowns,
 *   when they started before the call was sent ({@link clearCooldowns}).
 * - **Ended by the operator** (#182): `DELETE /v1/switchboard/cooldowns` and the console's `c`
 *   ({@link clearCooldownsFor}), for a limit the operator knows has lifted.
 * - **Started by the operator** (#432): an editor pauses a login from the admin UI for a fixed time
 *   ({@link pauseLogin}), reason `paused`. A success does not end it; a failure's cooldown replaces
 *   it only when that one ends later.
 * - **Not kept across a restart.** The state is this module's memory: a new process starts with
 *   none, a pause included. A reload within the process (#429) keeps it, unless it calls
 *   {@link clearAllCooldowns}.
 *
 * @packageDocumentation
 */

import { proxyLogger } from '@proxy/logging'
import { LATEST_DATE_MS } from '@proxy/pi/reset-time'
import { MS_PER_SECOND } from '@proxy/utils/time'

/** Logger for routing decisions. */
const cooldownLogger = proxyLogger('server', 'chat')

/** The failure classes that start a cooldown, and `paused`: an operator's pause of a login (#432). */
export type CooldownReason = 'rate_limit' | 'unavailable' | 'auth' | 'paused'

/** The model a cooldown is recorded or looked up for. */
export interface CooldownSubject {
  /** The login: a 429 cools it, not the provider's other logins (#227). */
  readonly provider: string
  /** The canonical ID, `provider/model-id`: a 503 cools the model under every login. */
  readonly canonicalId: string
}

/**
 * The cooldown subject a routed model is: the login serving it, and the exposed model (#227).
 *
 * @param candidate - the model and the login it is called under
 * @param candidate.login - the login's provider ID
 * @param candidate.canonicalId - the exposed model's canonical ID
 * @returns the subject
 */
export function loginSubject(candidate: {
  readonly login: string
  readonly canonicalId: string
}): CooldownSubject {
  return { provider: candidate.login, canonicalId: candidate.canonicalId }
}

/** One provider's or model's cooldown. */
export interface Cooldown {
  /** `provider` after a 429, a refused credential or a pause, `model` after a 503 or 529. */
  readonly scope: 'provider' | 'model'
  readonly provider: string
  /** The canonical ID, for a model's cooldown. */
  readonly model: string | undefined
  readonly reason: CooldownReason
  /** When it started, in milliseconds since the epoch. */
  readonly since: number
  /** When it ends, in milliseconds since the epoch. */
  readonly until: number
  /**
   * Whether the failed response gave the time (`response`), the default gave it (`backoff`), or an
   * operator paused the login (`operator`, #432).
   */
  readonly source: 'response' | 'backoff' | 'operator'
  /** Failures in a row without a time, for the growing default; 0 after a response's time. */
  readonly streak: number
  /** The operator who paused the login (their GitHub login), for a pause only. */
  readonly by?: string
}

/** The first default cooldown, in milliseconds. */
const FIRST_BACKOFF_MS = 60_000
/** The second default cooldown; each later one doubles it. */
const SECOND_BACKOFF_MS = 180_000
/** Each default cooldown after the second is this many times the one before. */
const BACKOFF_GROWTH = 2
/** The streak whose cooldown is {@link SECOND_BACKOFF_MS}. */
const SECOND_STREAK = 2
/** An `auth` cooldown, in milliseconds: fixed, with no backoff (#357). */
const AUTH_COOLDOWN_MS = 120_000

/** Cooldowns by key ({@link keyOf}), active or expired; an expired one keeps its streak. */
const cooldowns = new Map<string, Cooldown>()
/** Keys whose end has been logged: a cooldown ends once, when it is next looked up. */
const endLogged = new Set<string>()

/**
 * The default cooldown for a run of failures without a time: 60 s, 180 s, then doubling.
 *
 * @param streak - the failures in a row without a time, from 1
 * @returns the cooldown in milliseconds
 */
export function backoffMs(streak: number): number {
  return streak <= 1
    ? FIRST_BACKOFF_MS
    : SECOND_BACKOFF_MS * BACKOFF_GROWTH ** (streak - SECOND_STREAK)
}

/**
 * Names what a cooldown of this scope cools: the login for a provider's, the model for a model's.
 *
 * @param scope - provider or model
 * @param subject - the model
 * @returns the login's provider ID, or the model's canonical ID
 */
function nameOf(scope: Cooldown['scope'], subject: CooldownSubject): string {
  return scope === 'provider' ? subject.provider : subject.canonicalId
}

/**
 * Names the map key of a provider's or a model's cooldown.
 *
 * @param scope - provider or model
 * @param name - the login's provider ID, or the model's canonical ID ({@link nameOf})
 * @returns the key
 */
function keyOf(scope: Cooldown['scope'], name: string): string {
  return `${scope}:${name}`
}

/**
 * Says whether the cooldown a login is under outlasts the one a failure would start, so the
 * failure keeps it: a refused credential never shortens a longer cooldown (#357), and a pause
 * outlasts a failure that ends sooner (#432).
 *
 * @param before - the login's cooldown now, if any
 * @param reason - the failure's class
 * @param until - when the failure's cooldown would end, in milliseconds since the epoch
 * @returns whether `before` stays in force
 */
function keptBefore(
  before: Cooldown | undefined,
  reason: CooldownReason,
  until: number
): before is Cooldown {
  if (before === undefined) return false
  return (reason === 'auth' || before.reason === 'paused') && before.until >= until
}

/**
 * Starts (or extends) the cooldown a failure calls for.
 *
 * @param subject - the model that failed
 * @param reason - its failure class
 * @param waitMs - the wait the failed response gave, or `undefined` when it gave none; an `auth`
 *   cooldown ignores it
 * @param now - the current time
 * @returns the cooldown now in force: an `auth` failure keeps a longer one its login is under
 */
export function startCooldown(
  subject: CooldownSubject,
  reason: CooldownReason,
  waitMs: number | undefined,
  now: number = Date.now()
): Cooldown {
  const scope = reason === 'unavailable' ? 'model' : 'provider'
  const key = keyOf(scope, nameOf(scope, subject))
  const before = cooldowns.get(key)
  const fixed = reason === 'auth'
  const streak = fixed || waitMs !== undefined ? 0 : (before?.streak ?? 0) + 1
  // A long enough streak of failures would grow the default past what a Date can hold.
  const until = Math.min(
    now + (fixed ? AUTH_COOLDOWN_MS : (waitMs ?? backoffMs(streak))),
    LATEST_DATE_MS
  )
  if (keptBefore(before, reason, until)) return before
  const cooldown: Cooldown = {
    scope,
    provider: subject.provider,
    model: scope === 'model' ? subject.canonicalId : undefined,
    reason,
    since: now,
    until,
    source: waitMs === undefined || fixed ? 'backoff' : 'response',
    streak
  }
  cooldowns.set(key, cooldown)
  endLogged.delete(key)
  cooldownLogger.info('Cooling down {scope} {name} for {seconds} s after {reason} ({source})', {
    scope,
    name: nameOf(scope, subject),
    seconds: Math.ceil((cooldown.until - now) / MS_PER_SECOND),
    reason,
    source: cooldown.source,
    streak
  })
  return cooldown
}

/**
 * Pauses a login at an operator's word (#432): routing passes it over for another login of the
 * same model until the pause ends, as for any cooldown of the login.
 *
 * @param pause - the login, how long, and who paused it
 * @param pause.login - the login's provider ID
 * @param pause.ms - how long, in milliseconds
 * @param pause.by - the operator's GitHub login
 * @param now - the current time
 * @returns the pause
 */
export function pauseLogin(
  pause: { readonly login: string; readonly ms: number; readonly by: string },
  now: number = Date.now()
): Cooldown {
  const key = keyOf('provider', pause.login)
  const before = cooldowns.get(key)
  const cooldown: Cooldown = {
    scope: 'provider',
    provider: pause.login,
    model: undefined,
    reason: 'paused',
    since: now,
    // A pause never shortens a cooldown that ends later (a weekly limit): it lasts until the
    // later of the two (#464 review).
    until: Math.max(now + pause.ms, before === undefined ? 0 : before.until),
    source: 'operator',
    streak: before?.streak ?? 0,
    by: pause.by
  }
  cooldowns.set(key, cooldown)
  endLogged.delete(key)
  cooldownLogger.info('Pausing login {name} for {seconds} s at the word of {operator}', {
    name: pause.login,
    seconds: Math.ceil((cooldown.until - now) / MS_PER_SECOND),
    operator: pause.by
  })
  return cooldown
}

/**
 * Clears a model's cooldowns after it answered: its provider's and its own, when they started
 * before the call was sent. A pause (#432) stays: an answer says nothing about why it was paused.
 *
 * @remarks
 * A call sent before a cooldown started says nothing about the limit that started it: the
 * provider took it while there was still room. Clearing on it would erase a fresh cooldown, so
 * the next request would hit the limit again (#181 review).
 *
 * @param subject - the model that answered
 * @param sentAt - when the call that answered was sent, in milliseconds since the epoch
 */
export function clearCooldowns(subject: CooldownSubject, sentAt: number): void {
  for (const scope of ['provider', 'model'] as const) {
    const key = keyOf(scope, nameOf(scope, subject))
    const cooldown = cooldowns.get(key)
    if (cooldown === undefined || cooldown.since >= sentAt || cooldown.reason === 'paused') continue
    cooldowns.delete(key)
    endLogged.delete(key)
    cooldownLogger.info('Cooldown of {scope} {name} cleared: {model} answered', {
      scope,
      name: nameOf(scope, subject),
      model: subject.canonicalId
    })
  }
}

/**
 * Looks one key up, logging its end the first time it is found expired.
 *
 * @param key - the map key
 * @param now - the current time
 * @returns the cooldown while active, else `undefined`
 */
function activeAt(key: string, now: number): Cooldown | undefined {
  const cooldown = cooldowns.get(key)
  if (cooldown === undefined) return undefined
  if (cooldown.until > now) return cooldown
  if (!endLogged.has(key)) {
    endLogged.add(key)
    cooldownLogger.info('Cooldown of {scope} {name} ended', {
      scope: cooldown.scope,
      name: cooldown.model ?? cooldown.provider
    })
  }
  return undefined
}

/**
 * Finds the cooldown a model is under: its provider's or its own, whichever ends later.
 *
 * @param subject - the model
 * @param now - the current time
 * @returns the active cooldown, or `undefined` when there is none
 */
export function activeCooldown(
  subject: CooldownSubject,
  now: number = Date.now()
): Cooldown | undefined {
  const provider = activeAt(keyOf('provider', nameOf('provider', subject)), now)
  const model = activeAt(keyOf('model', nameOf('model', subject)), now)
  if (provider === undefined) return model
  if (model === undefined) return provider
  return model.until > provider.until ? model : provider
}

/**
 * Lists every active cooldown, soonest end first.
 *
 * @param now - the current time
 * @returns the active cooldowns
 */
export function activeCooldowns(now: number = Date.now()): Cooldown[] {
  return [...cooldowns.keys()]
    .map((key) => activeAt(key, now))
    .filter((cooldown): cooldown is Cooldown => cooldown !== undefined)
    .toSorted((left, right) => left.until - right.until)
}

/** What an operator clears (#182): a login's cooldown, a model's, both, or, naming neither, all. */
export interface CooldownTarget {
  /** A login's provider ID: its cooldown after a 429. */
  readonly provider?: string | undefined
  /** A canonical model ID: the model's own cooldown after a 503 or 529, not its logins'. */
  readonly model?: string | undefined
  /**
   * Leaves an operator's pause (#432) in place: the API listener's end-now, which no activity
   * record sees, does not end what an editor started (#464 review).
   */
  readonly keepPauses?: boolean
}

/**
 * Ends cooldowns early at the operator's word (#182): the target's, or every one.
 *
 * @remarks
 * Unlike {@link clearCooldowns}, nothing is checked against a send time: the operator knows the
 * limit has lifted. The streak goes too, so the next failure without a time waits 60 s again. A
 * cooldown already over is forgotten with its streak but neither logged nor returned.
 *
 * @param target - the login and the model whose cooldowns to end; neither ends all
 * @param now - the current time
 * @returns the cooldowns that were active, soonest end first
 */
export function clearCooldownsFor(target: CooldownTarget, now: number = Date.now()): Cooldown[] {
  const named = [
    target.provider === undefined ? undefined : keyOf('provider', target.provider),
    target.model === undefined ? undefined : keyOf('model', target.model)
  ].filter((key): key is string => key !== undefined)
  const keys = named.length === 0 ? [...cooldowns.keys()] : named
  const cleared: Cooldown[] = []
  for (const key of keys) {
    const cooldown = cooldowns.get(key)
    if (cooldown === undefined) continue
    if (target.keepPauses === true && cooldown.reason === 'paused') continue
    cooldowns.delete(key)
    endLogged.delete(key)
    if (cooldown.until <= now) continue
    cleared.push(cooldown)
    cooldownLogger.info('Cooldown of {scope} {name} cleared by the operator', {
      scope: cooldown.scope,
      name: cooldown.model ?? cooldown.provider
    })
  }
  return cleared.toSorted((left, right) => left.until - right.until)
}

/**
 * Forgets every cooldown and streak, as a restart does. Tests share this process-wide state, so
 * each starts from none.
 */
export function clearAllCooldowns(): void {
  cooldowns.clear()
  endLogged.clear()
}
