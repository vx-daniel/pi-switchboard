/**
 * Shutting down without losing a rotated OAuth token (#405): every exit, the forced one after the
 * shutdown timeout included, waits for pi's credential writes in flight.
 */

import { createShutdown, exitAfterCredentialWrites } from '@proxy/server/shutdown'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

const TIMEOUT_MS = 10_000
/** pi's bound on one OAuth refresh: a write can still be in flight this long after it started. */
const PI_REFRESH_TIMEOUT_MS = 15_000

/**
 * A credential write that stays in flight until the test ends it.
 *
 * @returns the `settle` to inject, and `finish`, which writes it
 */
function pendingWrite(): { settle: () => Promise<void>; finish: () => void } {
  let finish = (): void => {}
  const written = new Promise<undefined>((resolve) => {
    finish = () => resolve(undefined)
  })
  return {
    settle: async () => {
      await written
    },
    finish: () => finish()
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('createShutdown', () => {
  // Catches the forced exit killing the process while a refresh that already spent the provider's
  // refresh token is still being written: the login would be left with only the spent token.
  test('after the timeout, exits only once the credential write in flight is saved', async () => {
    const write = pendingWrite()
    const exit = vi.fn<(code: number) => void>()
    const shutdown = createShutdown({
      close: () => {},
      settle: write.settle,
      exit,
      timeoutMs: TIMEOUT_MS
    })

    shutdown('SIGTERM')
    await vi.advanceTimersByTimeAsync(PI_REFRESH_TIMEOUT_MS)
    expect(exit).not.toHaveBeenCalled()

    write.finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(exit).toHaveBeenCalledExactlyOnceWith(1)
  })

  // Catches a second signal (Ctrl-C pressed twice, SIGTERM then SIGINT) closing the listeners again
  // or starting a second exit timer.
  test('acts on the first signal only', async () => {
    const close = vi.fn<() => void>()
    const exit = vi.fn<(code: number) => void>()
    const shutdown = createShutdown({ close, settle: async () => {}, exit, timeoutMs: TIMEOUT_MS })

    shutdown('SIGTERM')
    shutdown('SIGINT')
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS)

    expect({ closes: close.mock.calls.length, exits: exit.mock.calls }).toEqual({
      closes: 1,
      exits: [[1]]
    })
  })
})

describe('exitAfterCredentialWrites', () => {
  // Catches the console's exit (quitting it, or a crash) skipping the wait for a refresh in flight.
  test('exits with the code only after the write in flight is saved', async () => {
    const write = pendingWrite()
    const exit = vi.fn<(code: number) => void>()

    const exiting = exitAfterCredentialWrites(0, { settle: write.settle, exit })
    await vi.advanceTimersByTimeAsync(PI_REFRESH_TIMEOUT_MS)
    expect(exit).not.toHaveBeenCalled()

    write.finish()
    await exiting
    expect(exit).toHaveBeenCalledExactlyOnceWith(0)
  })
})
