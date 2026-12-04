/**
 * Shutting the proxy down without losing a rotated OAuth token (#405).
 *
 * @remarks
 * A refresh spends the provider's single-use refresh token before pi writes the new one to
 * `auth.json`, and pi bounds a refresh at 15 s. Exiting in between leaves only the spent token, and
 * the login is dead until someone signs in again. So every exit first stops new credential use
 * (requests in flight end, and a resolution that has not started a refresh is cancelled, so none
 * starts while the proxy waits), then waits for pi's credential writes in flight
 * (`ModelRuntime.settleCredentialWrites`), the forced exit after the shutdown timeout included.
 * Once a refresh has started, the wait is at most pi's 15 s; a second signal exits at once.
 *
 * @packageDocumentation
 */

import { setImmediate as nextTick } from 'node:timers/promises'

import { proxyLogger } from '@proxy/logging'
import { settleCredentialWrites, stopNewCredentialUse } from '@proxy/pi/registry'
import { stopUsageExports } from '@proxy/stats/otlp-export'

/** Logger for the proxy's start and stop. */
const lifecycleLogger = proxyLogger('server')

/** How long the listeners get to close before the proxy exits anyway. */
export const SHUTDOWN_TIMEOUT_MS = 10_000

/** How an exit stops credential use, waits for its writes and ends the process. */
export interface ExitDeps {
  /** Ends requests in flight and cancels credential resolutions that started no refresh. */
  readonly stop: () => void
  /**
   * Resolves once pi's credential writes in flight are written or failed, and then the usage
   * export's last records sent or given up on (#403).
   */
  readonly settle: () => Promise<void>
  /** Ends the process. */
  readonly exit: (code: number) => void
}

/** What a shutdown does, injected so a test can stand in for the process and pi. */
export interface ShutdownDeps extends ExitDeps {
  /** Closes the listeners; the process then exits by itself once nothing else keeps it up. */
  readonly close: () => void
  /** How long to wait for the listeners before exiting anyway. */
  readonly timeoutMs: number
}

/** pi's runtime and the process: what the proxy itself exits with. */
export const PROCESS_EXIT: ExitDeps = {
  stop: stopNewCredentialUse,
  // The export last: requests the stop ended report their usage first, and its flush is bounded.
  settle: async () => {
    await settleCredentialWrites()
    await stopUsageExports()
  },
  exit: (code) => process.exit(code)
}

/**
 * Exits with `code` once no new credential use can start and pi's credential writes in flight are
 * done, so a refresh that already spent the provider's refresh token is written first (#405).
 *
 * @param code - the exit code
 * @param deps - how to stop, settle and exit; the proxy's own unless a test passes others
 */
export async function exitAfterCredentialWrites(
  code: number,
  deps: ExitDeps = PROCESS_EXIT
): Promise<void> {
  deps.stop()
  const writes = deps.settle()
  // Say why the exit waits, only when it does: nothing pending settles within a tick.
  const first = await Promise.race([
    writes.then(() => 'saved' as const),
    nextTick('pending' as const)
  ])
  if (first === 'pending') {
    lifecycleLogger.info('Waiting for a token refresh in flight to be saved before exiting')
  }
  await writes
  deps.exit(code)
}

/**
 * Builds the handler for a shutdown signal. The first closes the listeners and, after
 * `timeoutMs`, exits with code 1 through {@link exitAfterCredentialWrites}. A second exits at once,
 * as a second Ctrl-C conventionally does, even if a token refresh is still in flight.
 *
 * @param deps - how to close, stop, settle and exit, and the timeout
 * @returns the handler, called with the signal's name
 */
export function createShutdown(deps: ShutdownDeps): (signal: string) => void {
  let initiated = false
  return (signal) => {
    if (initiated) {
      lifecycleLogger.warn(
        'Received {signal} again; exiting now, a token refresh in flight may be lost',
        {
          signal
        }
      )
      deps.exit(1)
      return
    }
    initiated = true
    lifecycleLogger.info('Received {signal}, shutting down', { signal })
    deps.close()
    setTimeout(() => {
      lifecycleLogger.warn('Shutdown timed out after {timeoutMs} ms; ending requests in flight', {
        timeoutMs: deps.timeoutMs
      })
      void exitAfterCredentialWrites(1, deps)
    }, deps.timeoutMs).unref()
  }
}
