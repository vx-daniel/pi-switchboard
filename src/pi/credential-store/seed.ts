/**
 * Seeding the shared credential store (#401): the one-time move of this proxy's own `auth.json`
 * logins into it, the console's confirmed action (constitution principle III).
 *
 * @remarks
 * The rules, as principle III gives them:
 * - It runs only from the console, after the operator has seen what will move and confirmed; never
 *   at startup, never from configuration.
 * - A login the store doesn't hold moves in, through the store's own `modify` (its lease and its
 *   version condition, as any write), and then its copy in `auth.json` is removed: one login, one
 *   spender, and a spent token can't come back if the store is turned off.
 * - A login whose name the store already holds is neither moved nor removed by the move: names
 *   such as `anthropic-2` are local labels, so it may be another account, and seeding never removes
 *   a credential the store didn't take. The operator resolves it.
 * - It reads each login through pi's own storage for the file and neither changes nor shows a
 *   credential.
 *
 * Two choices beyond those rules:
 * - A name the pool logged out keeps its record, with its version and no credential. It is not
 *   moved back in: the logout may have been deliberate (a credential thought compromised), so the
 *   operator signs in again instead.
 * - Logins left in both places (a held name, a pool logout, a copy whose removal failed) can be
 *   removed from `auth.json` only, as a second confirmed step: with the store on, nothing else
 *   reaches the file, and removing a local copy can't make a second spender.
 *
 * Whether the store holds a name is decided under that login's lease, so a sign-in on another
 * proxy between the listing and the move leaves the file's login where it is.
 *
 * @packageDocumentation
 */

import type { Credential } from '@earendil-works/pi-ai'
import { proxyLogger } from '@proxy/logging'
import { openFileLogins, type SeedFile } from '@proxy/pi/credential-store/file-logins'
import type { SharedCredentialStore } from '@proxy/pi/credential-store/shared-store'
import { errorMessage } from '@proxy/utils/guards'

/** Logger for seeding: login names and outcomes, never a credential. */
const seedLogger = proxyLogger('pi', 'credential-store')

/** What seeding would do, for the operator to confirm. */
export interface SeedPlan {
  /** The file's logins the store never held: they move in. */
  readonly move: readonly string[]
  /** The file's logins whose names the store holds: left where they are. */
  readonly held: readonly string[]
  /** The file's logins whose names the pool logged out: left where they are. */
  readonly loggedOut: readonly string[]
}

/** How seeding one login ended. */
export type SeedOutcome =
  /** In the store, and removed from `auth.json`. */
  | { readonly login: string; readonly result: 'moved' }
  /** In the store, but its copy in `auth.json` couldn't be removed. */
  | { readonly login: string; readonly result: 'moved-kept-file'; readonly reason: string }
  /** The store came to hold the name, or another write won, before the move: left in `auth.json`. */
  | { readonly login: string; readonly result: 'held' }
  /** The pool logged the name out: left in `auth.json`, to sign in again instead. */
  | { readonly login: string; readonly result: 'logged-out' }
  /** No longer in `auth.json`: nothing to move. */
  | { readonly login: string; readonly result: 'gone' }
  /** Not moved; still in `auth.json` alone. */
  | { readonly login: string; readonly result: 'failed'; readonly reason: string }

/** How removing one login's copy from `auth.json` ended. */
export type RemovalOutcome =
  /** Removed from `auth.json`; the store's record stands. */
  | { readonly login: string; readonly result: 'removed' }
  /** The store no longer knows the name, so the copy may be the only one: kept. */
  | { readonly login: string; readonly result: 'kept' }
  /** Couldn't be removed. */
  | { readonly login: string; readonly result: 'failed'; readonly reason: string }

/**
 * Lists what seeding would move, and what it would leave because the store knows the name.
 *
 * @param file - pi's storage over the proxy's `auth.json`
 * @param store - the shared store
 * @returns the plan, each list sorted
 * @throws Error when the file can't be read or the store can't be reached
 */
export async function planSeed(file: SeedFile, store: SharedCredentialStore): Promise<SeedPlan> {
  const inFile = (await file.list()).map(({ providerId }) => providerId).toSorted()
  const inStore = new Set((await store.list()).map(({ providerId }) => providerId))
  const move: string[] = []
  const held: string[] = []
  const loggedOut: string[] = []
  for (const login of inFile) {
    if (inStore.has(login)) held.push(login)
    else if ((await store.storedRecord(login)).version > 0) loggedOut.push(login)
    else move.push(login)
  }
  return { move, held, loggedOut }
}

/**
 * Says whether two credentials are the same one: the same refresh token for a subscription login,
 * the same key for an API key. By content, so a credential the store decoded afresh (a write that
 * landed but whose answer was lost, then retried) still counts as the one written.
 *
 * @param first - one credential
 * @param second - the other, if any
 * @returns whether they are one credential
 */
function sameCredential(first: Credential, second: Credential | undefined): boolean {
  if (second === undefined || first.type !== second.type) return false
  if (first.type === 'oauth' && second.type === 'oauth') return first.refresh === second.refresh
  return first.type === 'api_key' && second.type === 'api_key' && first.key === second.key
}

/** The logins left in both places, by what the store holds under each name. */
export interface Leftovers {
  /** The same credential in both: removing the file's copy loses nothing. */
  readonly same: readonly string[]
  /** Another credential in the store: another account, or an older copy of the same one. */
  readonly different: readonly string[]
  /** Logged out across the pool: the store keeps the name, with no credential. */
  readonly loggedOut: readonly string[]
}

/**
 * Sorts the logins left in both places by what the store holds under each name, for the operator
 * to see which ones need a second look; shows no credential.
 *
 * @remarks
 * Reads the backend itself, not what this process remembers of it, so an unreachable store is
 * an error here rather than a sorting from stale copies.
 *
 * @param file - pi's storage over the proxy's `auth.json`
 * @param store - the shared store
 * @param logins - the logins left in both places
 * @returns them, sorted
 * @throws Error when the store can't be reached
 */
export async function compareLeftovers(
  file: SeedFile,
  store: SharedCredentialStore,
  logins: readonly string[]
): Promise<Leftovers> {
  const same: string[] = []
  const different: string[] = []
  const loggedOut: string[] = []
  for (const login of logins) {
    const copy = await file.read(login)
    const { credential } = await store.storedRecord(login)
    if (credential === undefined) loggedOut.push(login)
    else if (copy !== undefined && sameCredential(copy, credential)) same.push(login)
    else different.push(login)
  }
  return { same, different, loggedOut }
}

/** What the move found under the lease. */
type Found =
  | { readonly kind: 'held' | 'logged-out' | 'gone' }
  | { readonly kind: 'taken'; readonly credential: Credential }

/**
 * Moves one login from the file into the store, then removes the file's copy.
 *
 * @param file - pi's storage over the proxy's `auth.json`
 * @param store - the shared store
 * @param login - the login's provider ID
 * @returns how it ended
 */
async function seedOne(
  file: SeedFile,
  store: SharedCredentialStore,
  login: string
): Promise<SeedOutcome> {
  // Set inside the store's write, which TypeScript can't follow: a holder it doesn't narrow.
  const seen: { found: Found } = { found: { kind: 'gone' } }
  let after: Credential | undefined
  try {
    after = await store.modify(login, async (current) => {
      // Decided under the lease: a name the store holds, or the pool logged out, is left alone.
      if (current !== undefined) {
        seen.found = { kind: 'held' }
        return undefined
      }
      if ((await store.storedRecord(login)).version > 0) {
        seen.found = { kind: 'logged-out' }
        return undefined
      }
      const credential = await file.read(login)
      if (credential !== undefined) seen.found = { kind: 'taken', credential }
      return credential
    })
  } catch (error) {
    return { login, result: 'failed', reason: errorMessage(error) }
  }
  const { found } = seen
  if (found.kind !== 'taken') return { login, result: found.kind }
  if (store.unsavedLogins().includes(login)) {
    // The store never took it: the file's copy is the credential, so nothing is lost by dropping
    // the copy in memory, and a later write of it would leave two spenders.
    await store.discardUnsaved(login)
    return { login, result: 'failed', reason: "the shared credential store couldn't be written" }
  }
  // Another write won (a lease lapsed in a stall): the store holds its credential, not ours.
  if (!sameCredential(found.credential, after)) return { login, result: 'held' }
  try {
    await file.delete(login)
    return { login, result: 'moved' }
  } catch (error) {
    return { login, result: 'moved-kept-file', reason: errorMessage(error) }
  }
}

/**
 * Moves the given logins from the file into the store, one at a time, each under its lease.
 *
 * @param file - pi's storage over the proxy's `auth.json`
 * @param store - the shared store
 * @param logins - the logins the operator confirmed moving
 * @returns how each ended, in the order given
 */
export async function seedStore(
  file: SeedFile,
  store: SharedCredentialStore,
  logins: readonly string[]
): Promise<readonly SeedOutcome[]> {
  const outcomes: SeedOutcome[] = []
  for (const login of logins) {
    const outcome = await seedOne(file, store, login)
    outcomes.push(outcome)
    seedLogger.info('Seeding {login} into the shared credential store: {result}', {
      login,
      result: outcome.result,
      ...('reason' in outcome ? { reason: outcome.reason } : {})
    })
  }
  return outcomes
}

/**
 * Removes the given logins' copies from `auth.json`, leaving the store's records: for logins left
 * in both places, which nothing else reaches with the store on.
 *
 * @remarks
 * Each is removed only while the store still knows its name (holds it, or logged it out): a name
 * the store forgot meanwhile may have the file's copy as its only one, so it is kept.
 *
 * @param file - pi's storage over the proxy's `auth.json`
 * @param store - the shared store
 * @param logins - the logins the operator confirmed removing
 * @returns how each ended, in the order given
 */
export async function removeFromFile(
  file: SeedFile,
  store: SharedCredentialStore,
  logins: readonly string[]
): Promise<readonly RemovalOutcome[]> {
  const outcomes: RemovalOutcome[] = []
  for (const login of logins) {
    let outcome: RemovalOutcome
    try {
      if ((await store.storedRecord(login)).version > 0) {
        await file.delete(login)
        outcome = { login, result: 'removed' }
      } else outcome = { login, result: 'kept' }
    } catch (error) {
      outcome = { login, result: 'failed', reason: errorMessage(error) }
    }
    outcomes.push(outcome)
    seedLogger.info("Removing {login} from auth.json, the shared store's copy kept: {result}", {
      login,
      result: outcome.result
    })
  }
  return outcomes
}

/**
 * Warns at startup when the proxy's `auth.json` holds logins the shared store doesn't serve: those
 * to move in, and those it leaves because the store knows the name, which can only be removed.
 *
 * @param store - the shared store
 * @param file - the proxy's `auth.json`; opened through pi when not given
 */
export async function warnUnseeded(store: SharedCredentialStore, file?: SeedFile): Promise<void> {
  try {
    const plan = await planSeed(file ?? (await openFileLogins()), store)
    if (plan.move.length > 0) {
      seedLogger.warn(
        "auth.json holds {loginCount} logins the shared credential store doesn't have: move them in from `pi-switchboard tui` (Accounts, press m)",
        { loginCount: plan.move.length, logins: plan.move }
      )
    }
    const stale = [...plan.held, ...plan.loggedOut]
    if (stale.length > 0) {
      seedLogger.warn(
        'auth.json holds {loginCount} logins whose names the shared credential store already has, or logged out; they are not served: remove them from auth.json in `pi-switchboard tui` (Accounts, press m)',
        { loginCount: stale.length, logins: stale }
      )
    }
  } catch (error) {
    seedLogger.debug("Couldn't compare auth.json with the shared credential store: {error}", {
      error: errorMessage(error)
    })
  }
}
