/**
 * When each login was last tested from the admin UI (#431), and how the test went: one completion
 * of one token on the login's cheapest model, at most once a minute per login.
 *
 * @remarks
 * - **In memory**, for the life of the process, as the login's credential health is
 *   (`login-health.ts`): after a restart no login has been tested. The activity store keeps each
 *   test, with its result, for 90 days.
 * - **Keyed by login** (`anthropic`, `anthropic-2`).
 * - **Claimed when it starts:** a second test of the login within the interval is refused, even
 *   while the first is still running.
 * - Never the reply and never a credential: whether it answered, its failure class and the proxy's
 *   error code, how long it took, and the model it ran on.
 *
 * The doctor reads {@link lastLoginTest} for its "not tested lately" check (#437).
 *
 * @packageDocumentation
 */

import type { FailureClass } from '@proxy/config/schema'

/** How long after a login's test starts before it may be tested again: a minute. */
const LOGIN_TEST_INTERVAL_MS = 60_000

/** How a login's test went. */
export interface LoginTestResult {
  /** When it started, in milliseconds since the epoch. */
  readonly testedAt: number
  /** Whether the model answered. */
  readonly ok: boolean
  /** The failure's class, or `null` when it passed or the failure has none (a `400`). */
  readonly failure: FailureClass | null
  /** The proxy's error code for the failure (`upstream_auth_error`), or `null` when it passed. */
  readonly code: string | null
  /** How long it took, in milliseconds. */
  readonly durationMs: number
  /** The model it ran on, as `provider/model-id`. */
  readonly model: string
  /**
   * Whether a client could name that model: the test runs on the login's cheapest exposed model,
   * and only when it has none on its cheapest available one (#461 review).
   */
  readonly exposed: boolean
}

/** When each login's latest test started. */
const started = new Map<string, number>()
/** Each login's latest finished test. */
const results = new Map<string, LoginTestResult>()

/**
 * Claims a test of a login: refused while its last one started under a minute ago.
 *
 * @param login - the login
 * @param now - the time, in milliseconds since the epoch
 * @returns `undefined` when the test may run, now claimed; else when it may run again
 */
export function claimLoginTest(login: string, now: number): number | undefined {
  const last = started.get(login)
  if (last !== undefined && now - last < LOGIN_TEST_INTERVAL_MS) {
    return last + LOGIN_TEST_INTERVAL_MS
  }
  started.set(login, now)
  return undefined
}

/**
 * Keeps how a login's test went.
 *
 * @param login - the login
 * @param result - how it went
 */
export function noteLoginTest(login: string, result: LoginTestResult): void {
  results.set(login, result)
}

/**
 * Reads how a login's latest test went.
 *
 * @param login - the login
 * @returns the result, or `undefined` when it has not been tested since the proxy started
 */
export function lastLoginTest(login: string): LoginTestResult | undefined {
  return results.get(login)
}

/** Forgets every test, as a restart does. Tests share this process-wide state. */
export function clearLoginTests(): void {
  started.clear()
  results.clear()
}
