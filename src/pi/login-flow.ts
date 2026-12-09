/**
 * pi's login flow (`ModelRuntime.login`) for one login, wherever its prompts are shown: the
 * console's screens (#61), or the admin UI's login again (#484). pi runs the flow and stores the
 * credential; this module registers a login slot first when it is new, and refreshes the provider's
 * model list after, as pi does.
 *
 * @packageDocumentation
 */

import type { AuthInteraction, AuthType } from '@earendil-works/pi-ai'
import { CredentialSynchronizationError, type ModelRuntime } from '@earendil-works/pi-coding-agent'
import { proxyLogger } from '@proxy/logging'
import { registerAccountProvider, unregisterAccountProvider } from '@proxy/pi/accounts'
import { noteCredentialReplaced } from '@proxy/pi/login-health'
import { recordConsoleEvent } from '@proxy/server/console-events'

/** Logger for logins (`tui.login`, where the console's logins have always logged). */
const loginLogger = proxyLogger('tui', 'login')

/** How long the catalog refresh after a login may take. */
const CATALOG_REFRESH_MS = 15_000

/** Which login pi runs: the provider, the login type, and this installation's device ID. */
export interface PiLogin {
  readonly providerId: string
  readonly type: AuthType
  readonly deviceId: () => string
}

/**
 * How a login that pi stored ended: `synchronized` when pi also brought its own model and auth
 * state up to date, `stored-unsynchronized` when pi stored the credential but could not (its
 * `CredentialSynchronizationError`: cancelled, or a provider that failed to recompose).
 */
export type PiLoginOutcome = 'synchronized' | 'stored-unsynchronized'

/**
 * Runs pi's login, and tells a login pi stored apart from one it did not: pi's
 * `CredentialSynchronizationError` for a login means the credential was written before pi's local
 * state failed to follow. Neither the error, its cause nor its credential is logged.
 *
 * @param runtime - the proxy's model runtime
 * @param login - the provider, the login type, and this installation's device ID
 * @param interaction - where pi's prompts and events go
 * @returns whether pi's state followed the stored credential
 * @throws Error when pi stored nothing: the login failed or was cancelled
 */
async function piLogin(
  runtime: ModelRuntime,
  login: PiLogin,
  interaction: AuthInteraction
): Promise<PiLoginOutcome> {
  try {
    await runtime.login(login.providerId, login.type, interaction, { getDeviceId: login.deviceId })
    return 'synchronized'
  } catch (error) {
    if (error instanceof CredentialSynchronizationError && error.operation === 'login') {
      loginLogger.warn(
        'pi stored the login for {provider}, but its model list did not follow; refreshing it',
        { provider: login.providerId }
      )
      return 'stored-unsynchronized'
    }
    throw error
  }
}

/**
 * Runs pi's login for one provider, then refreshes its model list.
 *
 * @remarks
 * pi stores the credential (in `auth.json`, or the shared store) and updates the runtime the server
 * answers from, so the provider's models are served at once, with no restart. A failed catalog
 * refresh is logged and keeps the cached list, as pi does; it runs after the credential is stored
 * and outside the interaction's signal, so cancelling the login cannot reach it. A login slot
 * (`anthropic-2`, #227) is registered as a provider first, and dropped again if its login stores
 * nothing. The login's credential health (#388) starts over, since the credential is new; a login
 * that was failing still reports working again on its first success (#484). A login pi stored but
 * could not synchronize (cancelled in between, or its provider failed to recompose) counts as
 * stored: `onStored` is called, and the outcome says so.
 *
 * @param runtime - the proxy's model runtime
 * @param login - the provider, the login type, and this installation's device ID
 * @param interaction - where pi's prompts and events go; its `signal` cancels the login
 * @param onStored - called once pi has stored the credential, before the catalog refresh
 * @returns whether pi's own state followed the stored credential
 * @throws Error when the login fails or is cancelled before pi stores anything
 */
export async function runPiLogin(
  runtime: ModelRuntime,
  login: PiLogin,
  interaction: AuthInteraction,
  onStored?: () => void
): Promise<PiLoginOutcome> {
  const { providerId, type } = login
  const registered = registerAccountProvider(runtime, providerId)
  let outcome: PiLoginOutcome
  try {
    outcome = await piLogin(runtime, login, interaction)
  } catch (error) {
    if (registered) unregisterAccountProvider(runtime, providerId)
    throw error
  }
  onStored?.()
  loginLogger.info('Logged in to {provider} ({type})', { provider: providerId, type })
  recordConsoleEvent(`Logged in to ${providerId} (${type})`)
  noteCredentialReplaced(providerId)
  const refreshed = await runtime.refresh({
    providers: [providerId],
    signal: AbortSignal.timeout(CATALOG_REFRESH_MS)
  })
  if (refreshed.aborted || refreshed.errors.size > 0) {
    loginLogger.warn(
      'Model catalog for {provider} not refreshed after login; using cached models',
      { provider: providerId }
    )
  }
  return outcome
}
