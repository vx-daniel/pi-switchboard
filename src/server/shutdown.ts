/**
 * Shutting the proxy down without losing a rotated OAuth token (#405).
 *
 * @remarks
 * A refresh spends the provider's single-use refresh token before pi writes the new one to
 * `auth.json`, and pi bounds a refresh at 15 s. Exiting in between leaves only the spent token, and
 * the login is dead until someone signs in again. So every exit waits for pi's credential writes in
 * flight (`ModelRuntime.settleCredentialWrites`), the forced one after the shutdown timeout included.
 *
 * @packageDocumentation
 */

import { proxyLogger } from '@proxy/logging'
import { settleCredentialWrites } from '@proxy/pi/registry'

/** Logger for the proxy's start and stop. */
const lifecycleLogger = proxyLogger('server')

/** How long the listeners get to close before the proxy exits anyway. */
export const SHUTDOWN_TIMEOUT_MS = 10_000

/** What a shutdown does, injected so a test can stand in for the process and pi. */
export interface ShutdownDeps {
  /** Closes the listeners; the process then exits by itself once nothing else keeps it up. */
  readonly close: () => void
  /** Resolves once pi's credential writes in flight are written or failed. */
  readonly settle: () => Promise<void>
  /** Ends the process. */
  readonly exit: (code: number) => void
  /** How long to wait for the listeners before exiting anyway. */
  readonly timeoutMs: number
}

/**
 * Exits with `code` once pi's credential writes in flight are done, so a refresh that already
 * spent the provider's refresh token is written first (#405).
 *
 * @param code - the exit code
 * @param deps - how to settle and exit; pi's runtime and `process.exit` unless a test passes others
 */
export async function exitAfterCredentialWrites(
  code: number,
  deps: Pick<ShutdownDeps, 'settle' | 'exit'> = {
    settle: settleCredentialWrites,
    exit: (exitCode) => process.exit(exitCode)
  }
): Promise<void> {
  await deps.settle()
  deps.exit(code)
}

/**
 * Builds the handler for a shutdown signal: the first one closes the listeners and, after
 * `timeoutMs`, exits with code 1 once pi's credential writes in flight are done. Later ones do
 * nothing.
 *
 * @param deps - how to close, settle and exit, and the timeout
 * @returns the handler, called with the signal's name
 */
export function createShutdown(deps: ShutdownDeps): (signal: string) => void {
  let initiated = false
  return (signal) => {
    if (initiated) return
    initiated = true
    lifecycleLogger.info('Received {signal}, shutting down', { signal })
    deps.close()
    setTimeout(() => {
      lifecycleLogger.warn(
        'Shutdown timed out after {timeoutMs} ms; exiting once credential writes in flight are saved',
        { timeoutMs: deps.timeoutMs }
      )
      void exitAfterCredentialWrites(1, deps)
    }, deps.timeoutMs).unref()
  }
}
