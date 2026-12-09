/**
 * Whether each login's credential works (#388): the last time it was shown good and the last time
 * it failed, kept in memory for the life of the process and shown on `/v1/switchboard/models`.
 *
 * @remarks
 * - **Keyed by login** (`anthropic`, `anthropic-2`): a credential is one login's.
 * - **Good:** a whole answer under the login, or a passing `/healthz/creds?verify=true` of an
 *   OAuth login (its token resolved, refreshed when due). An API key that resolves proves only
 *   that it is set, so its verification says nothing here.
 * - **Failed:** pi could not resolve the credential (a refresh rejected, a key command that prints
 *   nothing), whether for a request or a verification, or the provider refused it (401 or 403).
 *   The reason is the summary a response may carry (`summarizeAuthError`): never the credential,
 *   never the token endpoint's body.
 * - **Latest wins.** A login is `failing` while its last failure is newer than its last good
 *   result, `working` while the good one is newer, `unknown` before either. Nothing is learned
 *   without a call: a login no request reaches stays as it last was, which is why a verification
 *   counts.
 * - **Only the shared login writes it.** A request with the client's own upstream key says
 *   nothing about the proxy's login.
 * - **Started over** when the console or the admin UI logs the login in again, since the credential
 *   is new ({@link noteCredentialReplaced}), and **forgotten** when it is logged out.
 * - **Told** to listeners ({@link onLoginHealthChange}) when a login starts failing and when it
 *   works again (#484), for the usage export's alert records. A login logged in again while failing
 *   reads `unknown`, and its first success still tells that it works again, so a collector's
 *   incident closes on proof, not on the sign-in.
 *
 * @packageDocumentation
 */

import { proxyLogger } from '@proxy/logging'

/** Logger for the credential going bad or good again: the chat category, as for cooldowns. */
const healthLogger = proxyLogger('server', 'chat')

/** What is known of a login's credential. */
export interface LoginHealth {
  /** `failing` while the last failure is the latest result, `working` while a success is. */
  readonly status: 'working' | 'failing' | 'unknown'
  /** When it was last shown good, in milliseconds since the epoch. */
  readonly lastOk: number | undefined
  /** Its last failure: when, and why. */
  readonly lastFailure: { readonly at: number; readonly reason: string } | undefined
  /** While failing, its first failure since it last worked (#484); otherwise `undefined`. */
  readonly failingSince: number | undefined
}

/** A login that started failing, or works again (#484). */
export type LoginHealthChange =
  | { readonly login: string; readonly status: 'failing'; readonly reason: string }
  | { readonly login: string; readonly status: 'working' }

/** What is kept of a login: its results, and the first failure of the failing run it is in. */
type KeptHealth = Omit<LoginHealth, 'status'>

/** Each login's results, by login ID. */
const health = new Map<string, KeptHealth>()

/** Who hears a login start failing or work again. */
const listeners = new Set<(change: LoginHealthChange) => void>()

/** Logins logged in again while failing: their next success is told as working again. */
const awaitingRecovery = new Set<string>()

/**
 * Tells every listener of a change.
 *
 * @param change - the change
 */
function tell(change: LoginHealthChange): void {
  for (const listener of listeners) listener(change)
}

/**
 * Hears each login start failing or work again.
 *
 * @param listener - called once per change, as it happens
 * @returns a function that unsubscribes the listener
 */
export function onLoginHealthChange(listener: (change: LoginHealthChange) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Records that a login's credential worked.
 *
 * @param login - the login
 * @param now - when; now by default
 */
export function noteCredentialOk(login: string, now: number = Date.now()): void {
  const before = loginHealth(login)
  // A login logged in again while failing works again on its first success (#484).
  const recovered = awaitingRecovery.delete(login) || before.status === 'failing'
  health.set(login, { lastOk: now, lastFailure: before.lastFailure, failingSince: undefined })
  if (recovered) {
    healthLogger.info('The credential of {login} works again', { login })
    tell({ login, status: 'working' })
  }
}

/**
 * Records that a login's credential failed.
 *
 * @param login - the login
 * @param reason - why, as a response may carry it
 * @param now - when; now by default
 */
export function noteCredentialFailure(
  login: string,
  reason: string,
  now: number = Date.now()
): void {
  const before = loginHealth(login)
  awaitingRecovery.delete(login)
  health.set(login, {
    lastOk: before.lastOk,
    lastFailure: { at: now, reason },
    failingSince: before.failingSince ?? now
  })
  if (before.status !== 'failing') {
    healthLogger.warn('The credential of {login} fails: {reason}', { login, reason })
    tell({ login, status: 'failing', reason })
  }
}

/**
 * Reports what is known of a login's credential.
 *
 * @param login - the login
 * @returns its status, its last good result, its last failure, and since when it fails
 */
export function loginHealth(login: string): LoginHealth {
  const known = health.get(login)
  const lastOk = known?.lastOk
  const lastFailure = known?.lastFailure
  if (lastFailure !== undefined && (lastOk === undefined || lastFailure.at >= lastOk)) {
    return { status: 'failing', lastOk, lastFailure, failingSince: known?.failingSince }
  }
  return {
    status: lastOk === undefined ? 'unknown' : 'working',
    lastOk,
    lastFailure,
    failingSince: undefined
  }
}

/**
 * Starts a login's results over: it was logged in again, so its credential is new. A login that
 * was failing is told working again on its next success.
 *
 * @param login - the login
 */
export function noteCredentialReplaced(login: string): void {
  if (loginHealth(login).status === 'failing') awaitingRecovery.add(login)
  health.delete(login)
}

/**
 * Forgets a login's results: it was logged out.
 *
 * @param login - the login
 */
export function forgetLoginHealth(login: string): void {
  awaitingRecovery.delete(login)
  health.delete(login)
}

/** Forgets every login's results, for tests. */
export function clearLoginHealth(): void {
  awaitingRecovery.clear()
  health.clear()
}
