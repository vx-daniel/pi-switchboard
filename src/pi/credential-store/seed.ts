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
 * - A login whose name the store already holds is neither moved nor removed: names such as
 *   `anthropic-2` are local labels, so it may be another account, and seeding never removes a
 *   credential the store didn't take. The operator resolves it (another name, or a sign-in).
 * - It reads each login through pi's own storage for the file and neither changes nor shows a
 *   credential.
 *
 * Whether the store holds a name is decided under that login's lease, so a sign-in on another
 * proxy between the listing and the move leaves the file's login where it is.
 *
 * @packageDocumentation
 */

import { proxyLogger } from '@proxy/logging'
import { openFileLogins, type SeedFile } from '@proxy/pi/credential-store/file-logins'
import type { SharedCredentialStore } from '@proxy/pi/credential-store/shared-store'
import { errorMessage } from '@proxy/utils/guards'

/** Logger for seeding: login names and outcomes, never a credential. */
const seedLogger = proxyLogger('pi', 'credential-store')

/** What seeding would do, for the operator to confirm. */
export interface SeedPlan {
  /** The file's logins the store doesn't hold: they move in. */
  readonly move: readonly string[]
  /** The file's logins whose names the store already holds: left where they are. */
  readonly held: readonly string[]
}

/** How seeding one login ended. */
export type SeedOutcome =
  /** In the store, and removed from `auth.json`. */
  | { readonly login: string; readonly result: 'moved' }
  /** In the store, but its copy in `auth.json` couldn't be removed: remove it by hand. */
  | { readonly login: string; readonly result: 'moved-kept-file'; readonly reason: string }
  /** The store came to hold the name before the move: left in `auth.json`. */
  | { readonly login: string; readonly result: 'held' }
  /** No longer in `auth.json`: nothing to move. */
  | { readonly login: string; readonly result: 'gone' }
  /** Not moved; still in `auth.json` alone. */
  | { readonly login: string; readonly result: 'failed'; readonly reason: string }

/**
 * Lists what seeding would move, and what it would leave because the store holds the name.
 *
 * @param file - pi's storage over the proxy's `auth.json`
 * @param store - the shared store
 * @returns the plan, each list sorted
 * @throws Error when the file can't be read or the store can't be reached
 */
export async function planSeed(file: SeedFile, store: SharedCredentialStore): Promise<SeedPlan> {
  const inFile = (await file.list()).map(({ providerId }) => providerId)
  const inStore = new Set((await store.list()).map(({ providerId }) => providerId))
  const sorted = (logins: string[]): string[] => logins.toSorted()
  return {
    move: sorted(inFile.filter((login) => !inStore.has(login))),
    held: sorted(inFile.filter((login) => inStore.has(login)))
  }
}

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
  const seen: { found: 'held' | 'gone' | 'taken' } = { found: 'gone' }
  try {
    await store.modify(login, async (current) => {
      // Decided under the lease: a name the store holds is never overwritten.
      if (current !== undefined) {
        seen.found = 'held'
        return undefined
      }
      const credential = await file.read(login)
      if (credential !== undefined) seen.found = 'taken'
      return credential
    })
  } catch (error) {
    return { login, result: 'failed', reason: errorMessage(error) }
  }
  if (seen.found !== 'taken') return { login, result: seen.found }
  if (store.unsavedLogins().includes(login)) {
    // The store never took it: the file's copy is the credential, so nothing is lost by dropping
    // the copy in memory, and a later write of it would leave two spenders.
    await store.discardUnsaved(login)
    return { login, result: 'failed', reason: "the shared credential store couldn't be written" }
  }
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
 * Warns at startup when the proxy's `auth.json` holds logins the shared store doesn't serve: they
 * wait, unserved, until the operator seeds them in the console (constitution principle III).
 *
 * @param store - the shared store
 * @param file - the proxy's `auth.json`; opened through pi when not given
 */
export async function warnUnseeded(store: SharedCredentialStore, file?: SeedFile): Promise<void> {
  try {
    const plan = await planSeed(file ?? (await openFileLogins()), store)
    if (plan.move.length === 0 && plan.held.length === 0) return
    seedLogger.warn(
      "auth.json holds {loginCount} logins the shared credential store doesn't serve: move them in from `pi-switchboard tui` (Accounts, press m)",
      { loginCount: plan.move.length + plan.held.length, logins: [...plan.move, ...plan.held] }
    )
  } catch (error) {
    seedLogger.debug("Couldn't compare auth.json with the shared credential store: {error}", {
      error: errorMessage(error)
    })
  }
}
