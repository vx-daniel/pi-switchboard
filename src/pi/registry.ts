/**
 * Pi ModelRuntime and SettingsManager integration.
 *
 * @remarks
 * Initializes pi's model runtime (file-based auth and models.json storage) and reads the
 * `enabledModels` setting from pi's SettingsManager, both from the proxy's own directory
 * (`switchboardAgentDir`, #408), never pi's: the paths are passed to pi, so the operator's pi
 * setup and `PI_CODING_AGENT_DIR` don't change what the proxy serves. It exposes lookup functions
 * used by the proxy routes. pi's async `ModelRuntime` (pi 1.x) owns credentials, catalogs and
 * request authentication in one place.
 *
 * @packageDocumentation
 */

import { join } from 'node:path'

import type { Api, Model } from '@earendil-works/pi-ai'
import { ModelRuntime, SettingsManager } from '@earendil-works/pi-coding-agent'
import { piAgentDir, switchboardAgentDir } from '@proxy/config/agent-dir'
import { loadConfigFromFile } from '@proxy/config/schema'
import { proxyLogger } from '@proxy/logging'
import { registerStoredAccounts } from '@proxy/pi/accounts'
import { openCredentialStore } from '@proxy/pi/credential-store/open'
import { warnUnseeded } from '@proxy/pi/credential-store/seed'
import type {
  SharedCredentialStore,
  SharedStoreStatus
} from '@proxy/pi/credential-store/shared-store'
import { watchStoreLogins } from '@proxy/pi/credential-store/watch'
import { noteCredentialFailure, noteCredentialOk } from '@proxy/pi/login-health'
import { errorMessage } from '@proxy/utils/guards'
import * as z from 'zod'

/** Logger for runtime setup and credential lookups. */
const registryLogger = proxyLogger('pi', 'registry')

/** pi's model runtime; set by {@link initRegistry}. */
let runtime: ModelRuntime | undefined
/** pi's settings manager for the process's working directory; set by {@link initRegistry}. */
let settingsManager: SettingsManager | undefined
/**
 * Why `{provider}-N` logins were not registered at startup, or `undefined` when they were (or
 * there were none); set by {@link initRegistry}.
 */
let loginListingFailure: string | undefined
/** The shared credential store (#401) when it is on; set by {@link initRegistry}. */
let sharedStore: SharedCredentialStore | undefined
/** Where the shared store keeps its logins, while it is on. */
let sharedStorePlace: { readonly table: string; readonly pool: string } | undefined

/**
 * Returns the shared credential store when it is on (#401), and where it keeps its logins, for the
 * console's seeding.
 *
 * @returns the store, its table and pool; `undefined` with the store off
 */
export function getSharedStore():
  | { readonly store: SharedCredentialStore; readonly table: string; readonly pool: string }
  | undefined {
  return sharedStore === undefined || sharedStorePlace === undefined
    ? undefined
    : { store: sharedStore, ...sharedStorePlace }
}
/** Stops listing the shared store for logins made elsewhere; set by {@link initRegistry}. */
let stopStoreWatch: (() => void) | undefined

/**
 * Lists the shared credential store when it is on (#401), then reports it: whether it is reachable
 * now, and each login's version and lease holder, never a credential.
 *
 * @returns the status, or `undefined` with the store off
 */
export async function getSharedStoreStatus(): Promise<SharedStoreStatus | undefined> {
  if (sharedStore === undefined) return undefined
  // A failure is recorded in the status, which is what this reports.
  await sharedStore
    .list({ signal: AbortSignal.timeout(CREDENTIAL_LIST_TIMEOUT_MS) })
    .catch(() => [])
  return sharedStore.status()
}

/**
 * Outcome of resolving request auth for a model: usable, or why not. `error` is already
 * summarized (`summarizeAuthError`), so a route may put it in a response.
 */
export type RequestAuthResult =
  | { ok: true }
  | { ok: false; error: string }
  /** The check was cancelled because the proxy is stopping (#405): no verdict on the credential. */
  | { ok: false; stopping: true }
  /**
   * The shared credential store can't be reached (#401), so pi could not refresh: no verdict on
   * the credential either.
   */
  | { ok: false; storeUnreachable: true }

/** pi appends the file's path to every models.json error after this separator. */
const MODELS_JSON_FILE_SEPARATOR = '\n\nFile: '
/** The start of pi's message for a models.json that is not valid JSON. */
const MODELS_JSON_PARSE_PREFIX = 'Failed to parse models.json:'
/** Where some engines' JSON.parse messages put the fault: `(line N column M)`. */
const JSON_ERROR_LINE_COLUMN = /\(line (\d+) column (\d+)\)/
/** Where other JSON.parse messages put the fault: `position N`. */
const JSON_ERROR_OFFSET = /position (\d+)/
/**
 * JavaScriptCore's JSON.parse messages (the Bun binary) that quote nothing from the file, captured
 * from Bun 1.4.4. JavaScriptCore gives no location, so this phrase is all there is to keep.
 *
 * @remarks
 * An allowlist, not a denylist: other JavaScriptCore messages quote the file (`Unexpected
 * identifier "notarealsec"`, `Invalid escape character q`, `"\uZZZZ" is not a valid unicode
 * escape`, `Unrecognized token '#'`). `Unexpected token` is kept only for JSON's own punctuation.
 */
const JSON_ERROR_JSC_REASON =
  /^JSON Parse error: (Unexpected EOF|Expected '[}\]]'|Expected ':' before value in object property definition|Unterminated string|Unexpected comma at the end of array expression|Property name must be a string literal|Unable to parse JSON string|Single quotes \('\) are not allowed in JSON|Invalid number|Invalid digits after decimal point|\\u must be followed by 4 hex digits|Unexpected token '[{}[\]:,]')$/

/**
 * Splits pi's models.json error into its message and the file's path.
 *
 * @remarks
 * The last separator is the one pi appended: a parse snippet before it is file content and could,
 * in principle, contain the same text.
 *
 * @param error - pi's models.json error
 * @returns the message, and the path or `undefined` when the error carries none
 */
function splitModelsJsonError(error: string): { detail: string; path: string | undefined } {
  const separator = error.lastIndexOf(MODELS_JSON_FILE_SEPARATOR)
  return separator === -1
    ? { detail: error, path: undefined }
    : {
        detail: error.slice(0, separator),
        path: error.slice(separator + MODELS_JSON_FILE_SEPARATOR.length)
      }
}

/**
 * Reduces pi's models.json error to what cannot quote the file.
 *
 * @remarks
 * JSON.parse messages can include a slice of the text around the fault (`Unexpected token 'o',
 * ..."apiKey": notarealsec"... is not valid JSON`), which is often a key, so a parse error keeps
 * only where it is (V8) or, when the engine gives no location (JavaScriptCore, the Bun binary),
 * its reason if that is one known to quote nothing ({@link JSON_ERROR_JSC_REASON}). Load errors
 * (the fs message) and schema errors (property paths, which name the user's providers and models,
 * and pi-schema's fixed messages, which quote the schema's values and never the file's) quote no
 * values and pass through. The file's path is dropped; callers that log it take it separately.
 *
 * @param error - pi's models.json error, as `ModelRuntime.getError()` returns it
 * @returns the reduced message
 */
export function describeModelsJsonError(error: string): string {
  const { detail } = splitModelsJsonError(error)
  if (!detail.startsWith(MODELS_JSON_PARSE_PREFIX)) return detail
  const lineColumn = JSON_ERROR_LINE_COLUMN.exec(detail)
  if (lineColumn !== null) {
    return `models.json is not valid JSON at line ${String(lineColumn[1])} column ${String(lineColumn[2])}`
  }
  const offset = JSON_ERROR_OFFSET.exec(detail)
  if (offset !== null) return `models.json is not valid JSON at position ${String(offset[1])}`
  const reason = JSON_ERROR_JSC_REASON.exec(detail.slice(MODELS_JSON_PARSE_PREFIX.length).trim())
  return reason === null
    ? 'models.json is not valid JSON'
    : `models.json is not valid JSON: ${String(reason[1])}`
}

/** How long listing pi's stored credentials at startup may take. */
const CREDENTIAL_LIST_TIMEOUT_MS = 15_000

/**
 * Initializes the runtime and settings from the proxy's directory. Call once at startup.
 *
 * @remarks
 * Every `{provider}-N` credential in pi's store gets its provider registered (#227) before
 * the availability snapshot is taken. A store that cannot be listed is not retried; see
 * {@link getLoginRegistration}. A directory with no login and no model says why and how to sign
 * in ({@link warnNoLogins}). With the shared credential store on (#401), pi's credentials are the
 * store's, `auth.json` unread; pi's own directory is refused first.
 *
 * @returns the models.json error ({@link describeModelsJsonError}), or `undefined` on success
 * @throws CredentialStoreRefusal when the shared store is on but can't be used; the proxy must not
 *   start
 */
export async function initRegistry(): Promise<string | undefined> {
  const cwd = process.cwd()
  const directory = switchboardAgentDir()
  const storeConfig = loadConfigFromFile().credentialStore
  // With the shared store on (#401), pi's logins are the store's alone: auth.json is not read.
  sharedStore = storeConfig === undefined ? undefined : await openCredentialStore(storeConfig)
  sharedStorePlace =
    storeConfig === undefined ? undefined : { table: storeConfig.table, pool: storeConfig.pool }
  runtime = await ModelRuntime.create({
    ...(sharedStore === undefined
      ? { authPath: join(directory, 'auth.json') }
      : { credentials: sharedStore }),
    modelsPath: join(directory, 'models.json')
  })
  // A project's .pi/settings.json (pi merges it over the global one) must not change what the
  // proxy serves: only the proxy's own directory does (#408).
  settingsManager = SettingsManager.create(cwd, directory, { projectTrusted: false })
  const rawError = runtime.getError()
  const loadError = rawError === undefined ? undefined : describeModelsJsonError(rawError)
  if (rawError !== undefined) {
    registryLogger.warn('models.json failed to load; using built-in models only: {error}', {
      error: loadError,
      path: splitModelsJsonError(rawError).path
    })
  }
  const stored = await registerStoredAccounts(
    runtime,
    AbortSignal.timeout(CREDENTIAL_LIST_TIMEOUT_MS)
  )
  // Nothing re-runs the listing after startup, so a failed one stands until restart;
  // `/healthz/creds` says so rather than reading as "no logins".
  loginListingFailure = stored.listed ? undefined : stored.reason
  if (stored.listed && stored.accounts.length > 0) {
    // A registered provider is only provisionally available until the next availability pass;
    // this one settles it, from the stored credentials alone, before the snapshot is read. Should
    // it fail, the proxy starts anyway: the provisional entries stand until the next pass.
    try {
      await runtime.refresh({ allowNetwork: false })
    } catch (error) {
      registryLogger.warn('Refreshing availability after registering logins failed: {reason}', {
        reason: errorMessage(error)
      })
    }
  }
  // With the shared store on, logins another instance makes or removes are picked up (#401).
  stopStoreWatch?.()
  stopStoreWatch =
    sharedStore === undefined
      ? undefined
      : watchStoreLogins(
          runtime,
          sharedStore.status().logins.map(({ login }) => login)
        )
  const availableModelCount = runtime.getAvailableSnapshot().length
  registryLogger.info('Model runtime ready with {availableModelCount} available models', {
    availableModelCount,
    agentDir: directory,
    settingsCwd: cwd,
    modelsJsonLoaded: loadError === undefined
  })
  const empty = stored.listed && stored.stored === 0 && availableModelCount === 0
  await warnAtStart(directory, empty)
  return loadError
}

/**
 * Says, at startup, what an operator must do before the proxy serves its logins: sign in when it
 * has none, and with the shared store on, seed the `auth.json` logins it no longer serves.
 *
 * @param directory - the proxy's directory
 * @param empty - whether it has no stored login and no model
 */
async function warnAtStart(directory: string, empty: boolean): Promise<void> {
  if (sharedStore === undefined || sharedStorePlace === undefined) {
    if (empty) warnNoLogins(directory)
    return
  }
  if (empty) {
    // pi's own login command would write an auth.json this proxy doesn't read.
    registryLogger.warn(
      'No logins in the shared credential store (table {table}, pool {pool}). Sign in with `pi-switchboard tui` (press n), here or on any proxy of the pool',
      sharedStorePlace
    )
  }
  await warnUnseeded(sharedStore)
}

/**
 * Says that the proxy's directory has no login, where it is, and how to sign in (#408).
 *
 * @remarks
 * A proxy upgraded from one that read pi's own directory starts here with nothing, and would
 * otherwise serve no model without saying why. It never copies a login from pi's directory: a
 * copy rotates the refresh token under the other one (#400). A `proxy-config.json` left there has
 * its own warning (`warnPiConfigLeftBehind`), since a proxy with models still needs it.
 *
 * @param directory - the proxy's directory
 */
function warnNoLogins(directory: string): void {
  const piDirectory = piAgentDir()
  registryLogger.warn(
    "No logins in pi-switchboard's directory {agentDir}. Sign in with `pi-switchboard tui` (press n), or `PI_CODING_AGENT_DIR={agentDir} pi auth login <provider>`",
    { agentDir: directory }
  )
  if (piDirectory === directory) return
  registryLogger.warn(
    "pi-switchboard runs from its own directory, not pi's {piAgentDir} (#408). To serve pi's logins as before, set PI_SWITCHBOARD_AGENT_DIR={piAgentDir}",
    { piAgentDir: piDirectory }
  )
}

/**
 * Whether the startup registration of `{provider}-N` logins ran: `registered: false` with the
 * failure's code or name (never its message, which can quote a path).
 */
export type LoginRegistration = { registered: true } | { registered: false; reason: string }

/**
 * Says whether the startup registration of `{provider}-N` logins was skipped because pi's
 * credential store could not be listed.
 *
 * @remarks
 * Not the same as having no such login. The listing is not retried, so a failure stands until the
 * proxy restarts.
 *
 * @returns `registered: true`, or `registered: false` with the failure's code or name
 */
export function getLoginRegistration(): LoginRegistration {
  return loginListingFailure === undefined
    ? { registered: true }
    : { registered: false, reason: loginListingFailure }
}

/**
 * Returns the initialized model runtime, which also runs completions (see `src/pi/complete.ts`).
 *
 * @returns the runtime
 * @throws Error when {@link initRegistry} has not run
 */
export function getRuntime(): ModelRuntime {
  if (runtime === undefined) {
    throw new Error('ModelRuntime not initialized. Call initRegistry() first.')
  }
  return runtime
}

/**
 * Aborted once the proxy stops (#405): a credential resolution that has not started a token
 * refresh yet is cancelled, waiting for `auth.json`'s lock included, so none starts after it.
 */
const stopping = new AbortController()

/** The signal {@link stopNewCredentialUse} aborts; requests in flight end on it. */
export const stoppingSignal: AbortSignal = stopping.signal

/**
 * Stops new credential use before the proxy exits (#405): requests in flight end, and a credential
 * resolution that has not started a token refresh is cancelled. A refresh already started runs on
 * (pi ignores the signal once the provider may have spent the refresh token), and
 * {@link settleCredentialWrites} waits for it.
 */
export function stopNewCredentialUse(): void {
  stopping.abort()
}

/**
 * Waits for pi's credential writes in flight, such as an OAuth refresh, so exiting does not lose a
 * rotated token (#405). Before {@link initRegistry} ran there are none, and it resolves at once.
 */
export async function settleCredentialWrites(): Promise<void> {
  await runtime?.settleCredentialWrites()
  // A refreshed credential the store never took dies with the process: say which, and why.
  for (const login of sharedStore?.unsavedLogins() ?? []) {
    registryLogger.error(
      '{login} was refreshed but the shared credential store never took it; sign it in again',
      { login }
    )
  }
}

/**
 * Returns the initialized settings manager.
 *
 * @returns the settings manager
 * @throws Error when {@link initRegistry} has not run
 */
function getSettingsManager(): SettingsManager {
  if (settingsManager === undefined) {
    throw new Error('SettingsManager not initialized. Call initRegistry() first.')
  }
  return settingsManager
}

/**
 * Returns this installation's device ID, created on first use and kept in pi's settings, as pi's
 * own `/login` does. Sign in with ChatGPT refuses to start without one.
 *
 * @returns the device ID (a UUID)
 * @throws Error when {@link initRegistry} has not run
 */
export function getLoginDeviceId(): string {
  return getSettingsManager().getOrCreateDeviceId()
}

/**
 * Returns every model available (with auth configured).
 *
 * @remarks
 * Reads the runtime's availability snapshot. pi updates it when this process logs in or out
 * (`ModelRuntime.login`, `logout`) or refreshes availability; a credential another process adds,
 * such as pi's own `/login`, appears after a restart. Listing stays synchronous and cheap, as pi
 * 0.x's synchronous `getAvailable()` was.
 *
 * @returns a copy of the available models
 * @throws Error when {@link initRegistry} has not run
 */
export function getAvailableModels(): Model<Api>[] {
  return [...getRuntime().getAvailableSnapshot()]
}

/** Longest credential error line logged at debug. */
const MAX_AUTH_ERROR_LENGTH = 500
/** Longest summary an HTTP response carries, before the status suffix. */
const MAX_AUTH_SUMMARY_LENGTH = 200

/**
 * Pi's credential errors run `<summary>. url=…; body=…; details=…; stack=…`: the body and details
 * quote the token endpoint's response, and the stack names files of the install. The HTTP response
 * gets the summary up to the first of those fields, or the first JSON or array literal for an
 * error worded some other way, plus the upstream status when there is one.
 */
const AUTH_ERROR_DETAIL = /[;\s](?:body|details|stack|response)=|[{[\n]/
/** The upstream HTTP status in a credential error: `status=NNN`. */
const AUTH_ERROR_STATUS = /\bstatus=(\d{3})\b/

/**
 * Returns the first line of a message, capped for the debug log.
 *
 * @param message - the error message
 * @returns its first line, at most {@link MAX_AUTH_ERROR_LENGTH} characters
 */
function firstLine(message: string): string {
  const [line = message] = message.split('\n')
  return line.slice(0, MAX_AUTH_ERROR_LENGTH)
}

/**
 * Reduces a credential error to what an HTTP response may carry: no upstream body, no stack.
 *
 * @param message - pi's credential error message
 * @returns the summary (at most {@link MAX_AUTH_SUMMARY_LENGTH} characters), plus ` (HTTP NNN)`
 *   when the message names an upstream status
 */
export function summarizeAuthError(message: string): string {
  const [summary = message] = message.split(AUTH_ERROR_DETAIL)
  const trimmed = summary
    .trim()
    .replace(/[;:,]$/, '')
    .slice(0, MAX_AUTH_SUMMARY_LENGTH)
  const status = AUTH_ERROR_STATUS.exec(message)?.[1]
  return status === undefined ? trimmed : `${trimmed} (HTTP ${status})`
}

/** Which credential lookup failed: one for a model's chat request, or a provider's health check. */
interface AuthFailureSource {
  readonly action: 'resolution' | 'verification'
  readonly provider: string
  readonly modelId?: string
}

/**
 * Logs a credential failure and returns what an HTTP response may carry.
 *
 * @remarks
 * The warning names the provider (and model, for a chat request) and the summary; the raw first
 * line, which can quote the token endpoint's response, goes to debug only, like other upstream
 * error text. pi's stack trace goes nowhere.
 *
 * @param source - which lookup failed, for which provider and model
 * @param error - what the lookup threw
 * @returns the summary ({@link summarizeAuthError})
 */
function reportAuthFailure(source: AuthFailureSource, error: unknown): string {
  const message = errorMessage(error)
  const summary = summarizeAuthError(message)
  registryLogger.warn('Credential {action} failed for provider {provider}: {reason}', {
    ...source,
    reason: summary,
    credentialsResolved: false
  })
  registryLogger.debug('Credential {action} error for {provider}: {error}', {
    ...source,
    error: firstLine(message.split('; stack=')[0] ?? message)
  })
  return summary
}

/**
 * Checks that pi can authenticate a request to this model right now.
 *
 * @remarks
 * Completions resolve their own auth through the runtime (API keys, OAuth with refresh,
 * model-specific headers, dynamic models.json headers); this exists so a route can answer 401
 * before starting a response, instead of failing mid-stream with a less actionable error.
 *
 * @param model - the pi model the request is for
 * @returns `{ ok: true }`, or `{ ok: false, error }` with a summary safe for a response
 * @throws Error when {@link initRegistry} has not run
 */
export async function getRequestAuth(model: Model<Api>): Promise<RequestAuthResult> {
  const { provider, id: modelId } = model
  try {
    const credentials = await getRuntime().getAuth(model, { signal: stoppingSignal })
    if (credentials === undefined) {
      registryLogger.debug('No credentials configured for provider {provider}', {
        provider,
        modelId,
        credentialsResolved: false
      })
      return { ok: false, error: `no credentials configured for provider '${model.provider}'` }
    }
    registryLogger.debug('Credentials resolved for provider {provider}', {
      provider,
      modelId,
      credentialsResolved: true
    })
    return { ok: true }
  } catch (error) {
    // Cancelled by the stop (#405), not a credential that failed: nothing to report.
    if (stoppingSignal.aborted) return { ok: false, stopping: true }
    // The store, not the login, failed: pi could not read or refresh through it.
    if (sharedStore?.status().reachable === false) return { ok: false, storeUnreachable: true }
    return {
      ok: false,
      error: reportAuthFailure({ action: 'resolution', provider, modelId }, error)
    }
  }
}

/**
 * Reads the `enabledModels` patterns from pi's global settings, reloading them first.
 *
 * @remarks
 * Usually canonical model IDs (e.g. "anthropic/claude-sonnet-4-6") saved by pi's `/scoped-models`
 * selector (Ctrl+S by default).
 *
 * @returns the patterns, or `undefined` when no filter is configured (all models enabled)
 * @throws Error when {@link initRegistry} has not run
 */
export async function getEnabledModels(): Promise<readonly string[] | undefined> {
  const manager = getSettingsManager()
  await manager.reload()
  const enabledModels = manager.getEnabledModels()
  registryLogger.debug('Read enabledModels from pi settings: {enabledModelCount} patterns', {
    enabledModelCount: enabledModels?.length ?? 0,
    filterConfigured: enabledModels !== undefined && enabledModels.length > 0
  })
  return enabledModels
}

/**
 * Returns why models.json failed to load.
 *
 * @remarks
 * Reduced by {@link describeModelsJsonError}, so a response or a log line may carry it.
 *
 * @returns the reduced error, or `undefined` when it loaded (or there is none)
 */
export function getModelsJsonError(): string | undefined {
  const error = getRuntime().getError()
  return error === undefined ? undefined : describeModelsJsonError(error)
}

/**
 * How one provider is authenticated, for the health endpoint. Never the credential itself. The
 * schema documents `/healthz/creds` and is never parsed.
 */
export const providerCredentialStatusSchema = z.object({
  provider: z.string().trim(),
  type: z
    .enum(['oauth', 'api_key'])
    .meta({ description: '`oauth` for a subscription login, `api_key` otherwise.' }),
  source: z.string().trim().optional().meta({
    description: 'Where pi found the credential: `stored`, `environment`, `models_json_key`, …'
  }),
  availableModelCount: z.int(),
  verified: z
    .boolean()
    .optional()
    .meta({
      description:
        'Only with `?verify=true`: whether pi resolved a usable credential just now, which may ' +
        'refresh an OAuth token over the network. `error` says why not.'
    }),
  error: z.string().trim().optional()
})

/** How one provider is authenticated, for the health endpoint. Never the credential itself. */
export type ProviderCredentialStatus = z.infer<typeof providerCredentialStatusSchema>

/**
 * Resolves one provider's credential now, which may refresh an OAuth token over the network, and
 * records the result as the login's credential health (#388): a failure, or for an OAuth login a
 * success (an API key that resolves is only set, not shown good).
 *
 * @param provider - the provider ID
 * @returns `verified: true`, or `verified: false` with a summary of why
 */
async function verifyProvider(
  provider: string
): Promise<Pick<ProviderCredentialStatus, 'verified' | 'error'>> {
  try {
    const resolved = await getRuntime().getAuth(provider, { signal: stoppingSignal })
    if (resolved === undefined) {
      noteCredentialFailure(provider, 'no credentials configured')
      return { verified: false, error: 'no credentials configured' }
    }
    if (getRuntime().isUsingOAuth(provider)) noteCredentialOk(provider)
    return { verified: true }
  } catch (error) {
    if (stoppingSignal.aborted) return { verified: false, error: 'the proxy is stopping' }
    const reason = reportAuthFailure({ action: 'verification', provider }, error)
    noteCredentialFailure(provider, reason)
    return { verified: false, error: reason }
  }
}

/**
 * Lists every provider pi has a credential for, with how it is configured and how many of its
 * models are available.
 *
 * @param verify - whether to resolve each credential now (which may refresh an OAuth token over
 *   the network); `false` reads local state only
 * @returns one status per configured provider; never the credential itself
 */
export async function getCredentialStatuses(verify: boolean): Promise<ProviderCredentialStatus[]> {
  const modelRuntime = getRuntime()
  const availableByProvider = new Map<string, number>()
  for (const model of modelRuntime.getAvailableSnapshot()) {
    availableByProvider.set(model.provider, (availableByProvider.get(model.provider) ?? 0) + 1)
  }
  const configured = modelRuntime
    .getProviders()
    .filter((provider) => modelRuntime.hasConfiguredAuth(provider.id))
  const statuses = await Promise.all(
    configured.map(async ({ id }): Promise<ProviderCredentialStatus> => {
      const base: ProviderCredentialStatus = {
        provider: id,
        type: modelRuntime.isUsingOAuth(id) ? 'oauth' : 'api_key',
        source: modelRuntime.getProviderAuthStatus(id).source,
        availableModelCount: availableByProvider.get(id) ?? 0
      }
      return verify ? { ...base, ...(await verifyProvider(id)) } : base
    })
  )
  registryLogger.debug('Credential status for {providerCount} providers', {
    providerCount: statuses.length,
    verify
  })
  return statuses
}
