/**
 * Picks up logins another proxy on the pool made or removed (#401): with the shared credential
 * store on, a sign-in on one instance is served on every other without a restart.
 *
 * @remarks
 * Every {@link STORE_WATCH_MS} the proxy lists the store. When the logins it holds changed, a new
 * `{provider}-N` login gets its provider registered, as at startup, and pi's availability is
 * refreshed from the stored credentials, without network: the new login's models are served, and a
 * login logged out elsewhere stops being served. A listing that fails changes nothing; the store
 * reports itself unreachable.
 *
 * A new login's models can land a moment after a sync returns: registering its provider starts a
 * refresh of pi's own beside the one a sync awaits, and pi keeps only the latest refresh's result,
 * which may be that other one.
 *
 * @packageDocumentation
 */

import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { proxyLogger } from '@proxy/logging'
import { registerAccountProvider } from '@proxy/pi/accounts'
import { errorMessage } from '@proxy/utils/guards'

/** Logger for picking up other instances' logins. */
const watchLogger = proxyLogger('pi', 'credential-store')

/** How often the store is listed for logins made elsewhere. */
const STORE_WATCH_MS = 30_000
/** How long one listing and refresh may take. */
const SYNC_TIMEOUT_MS = 15_000

/** The runtime calls a sync makes. */
type WatchedRuntime = Pick<
  ModelRuntime,
  | 'listCredentials'
  | 'getRegisteredNativeProvider'
  | 'registerNativeProvider'
  | 'unregisterProvider'
  | 'refresh'
>

/**
 * Lists the store's logins, and when they differ from `known`, registers new logins' providers and
 * refreshes availability.
 *
 * @param runtime - pi's model runtime, over the shared store
 * @param known - the logins seen last; updated in place
 * @returns whether the logins changed
 */
export async function syncStoreLogins(
  runtime: WatchedRuntime,
  known: Set<string>
): Promise<boolean> {
  const signal = AbortSignal.timeout(SYNC_TIMEOUT_MS)
  let listed: string[]
  try {
    listed = (await runtime.listCredentials({ signal })).map(({ providerId }) => providerId)
  } catch {
    return false
  }
  const changed = listed.length !== known.size || listed.some((login) => !known.has(login))
  if (!changed) return false
  known.clear()
  for (const login of listed) {
    known.add(login)
    registerAccountProvider(runtime, login)
  }
  try {
    await runtime.refresh({ allowNetwork: false, signal })
    watchLogger.info('The shared store now holds {loginCount} logins', {
      loginCount: listed.length
    })
  } catch (error) {
    watchLogger.warn('Refreshing availability after a change in the shared store failed: {error}', {
      error: errorMessage(error)
    })
  }
  return true
}

/**
 * Lists the store every {@link STORE_WATCH_MS} for logins made elsewhere ({@link syncStoreLogins}).
 *
 * @param runtime - pi's model runtime, over the shared store
 * @param known - the logins the runtime registered at startup
 * @returns stops watching
 */
export function watchStoreLogins(runtime: WatchedRuntime, known: Iterable<string>): () => void {
  const seen = new Set(known)
  let running = false
  const timer = setInterval(() => {
    if (running) return
    running = true
    void syncStoreLogins(runtime, seen).finally(() => {
      running = false
    })
  }, STORE_WATCH_MS)
  // The proxy's own servers keep the process up; this alone never should.
  timer.unref()
  return () => {
    clearInterval(timer)
  }
}
