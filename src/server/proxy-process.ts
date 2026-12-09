/**
 * The headless proxy in one process (#429): its API listener and admin listener, the stats
 * recorder, and the reload that replaces the config they run with, in place.
 *
 * @remarks
 * Each listener serves an app it reads on every request. A reload checks the saved config, builds
 * the new apps and binds any listener whose address changes, all before anything changes: a refusal
 * leaves the proxy on the old config and says why. Then the swap: a listener whose address stays
 * serves the new app from its next request on; one whose address changed is retired once the new
 * one listens, so requests in flight finish on it (`src/server/retire.ts`). The admin listener's
 * old address is retired only after the reload's answer has been sent, since the answer travels
 * over it.
 *
 * Not rebuilt by a reload: pi's model runtime and model registry, read once at start
 * (`initRegistry`); the credential store watch. The usage export is started with the API
 * listener: a reload on the same address keeps it and its settings; one that moves the address
 * starts a new export with the file's current settings, and the old one stops when the old
 * listener has drained, so while requests finish there, each record is exported twice (accepted:
 * the window is the drain, #467 review). Requests in flight, cooldowns and the other module state
 * are not touched.
 *
 * @packageDocumentation
 */

import type { ServerType } from '@hono/node-server'
import { recordChange } from '@proxy/activity/trail'
import { refused, type ReloadAnswer, type Refusal } from '@proxy/admin/answers'
import { createAdminApp } from '@proxy/admin/app'
import { adminAssets } from '@proxy/admin/assets'
import { openAdminServer } from '@proxy/admin/listen'
import { revokeLoginAgain } from '@proxy/admin/login-again'
import type { AdminServerFacts } from '@proxy/admin/reads'
import { type AdminUiSettings, adminUiProblems } from '@proxy/config/admin'
import { type InvalidAuthCause, type ServerConfig, UnusableProxyAuthError } from '@proxy/config/env'
import {
  configFileAuthTokenInvalid,
  configFileProblem,
  loadConfigFromFile
} from '@proxy/config/schema'
import { pendingRestartKeys, type SettingOverrides, settingRows } from '@proxy/config/settings'
import { proxyLogger } from '@proxy/logging'
import { createApp } from '@proxy/server/app'
import { HTTP_BAD_REQUEST, HTTP_CONFLICT, HTTP_OK } from '@proxy/server/http-status'
import type { ProxyAuthSwitch } from '@proxy/server/proxy-auth'
import { retireServer } from '@proxy/server/retire'
import { type AppHolder, logEffectiveConfig, openServer } from '@proxy/server/startup'
import { recordStatsToFile } from '@proxy/stats/recorder'
import { errorMessage } from '@proxy/utils/guards'

/** Logger for the proxy's lifecycle, including reloads. */
const lifecycleLogger = proxyLogger('server')

/** A listener: its server, and the holder of the app it serves. */
interface Listener {
  readonly server: ServerType
  readonly holder: AppHolder
}

/** What a process starts with. */
export interface ProxyProcessOptions {
  /** The config the proxy starts with. */
  readonly config: ServerConfig
  /** The settings a flag or env var holds, which a reload keeps. */
  readonly overrides: SettingOverrides
  /** The proxy auth the API applies, and the admin routes change (#430). */
  readonly proxyAuth: ProxyAuthSwitch
  /**
   * Loads the config again, with the flags and env vars the process started with.
   *
   * @returns the config
   * @throws UnusableProxyAuthError when proxy auth is set but cannot be applied
   */
  readonly load: () => ServerConfig
  /**
   * Logs as the config says from now on: its level.
   *
   * @param config - the config the proxy runs
   */
  readonly logAs: (config: ServerConfig) => void
}

/** A listener that could not listen: which one, the address it wanted, and why. */
export class ListenFailure extends Error {
  /** Which listener: the API's, or the admin UI's. */
  readonly listener: 'api' | 'admin'
  /** The address it could not listen on. */
  readonly address: string
  /** Why, as the error says. */
  readonly reason: string

  /**
   * Makes the failure.
   *
   * @param listener - which listener
   * @param address - the address it could not listen on
   * @param cause - the error the listen threw
   */
  constructor(listener: 'api' | 'admin', address: string, cause: unknown) {
    super(`Cannot listen on ${address}: ${errorMessage(cause)}`, { cause })
    this.name = 'ListenFailure'
    this.listener = listener
    this.address = address
    this.reason = errorMessage(cause)
  }
}

/** The running proxy, as its owner holds it. */
export interface ProxyProcess {
  /**
   * Reloads the proxy in place for an editor (#429): applies the saved config, or answers why it
   * refused and changed nothing.
   *
   * @param login - the editor who asked
   * @returns the answer
   */
  reload(login: string): Promise<ReloadAnswer>
  /**
   * Reads the config the proxy runs with now.
   *
   * @returns the config
   */
  config(): ServerConfig
  /** Closes both listeners and the stats recorder. */
  close(): void
}

/** The config a process runs with now, which the admin UI reads on each request. */
interface Running {
  config: ServerConfig
}

/** A config a reload may apply, with the apps and the listeners it needs bound. */
interface Prepared {
  readonly config: ServerConfig
  readonly apiHolder: AppHolder
  readonly adminHolder: AppHolder
  /** The API listener on its new address, when the address changed. */
  readonly api: ServerType | undefined
  /** The admin listener on its new address, when the address changed. */
  readonly admin: ServerType | undefined
}

/**
 * Says whether a step's answer refuses the reload, rather than giving what it was asked for.
 *
 * @param value - what the step answered
 * @returns whether it is a refusal
 */
function isRefusal(value: object): value is Refusal {
  return 'status' in value
}

/** What each refused proxy auth config means, in the words the reload's answer gives. */
const UNUSABLE_AUTH: Readonly<
  Record<InvalidAuthCause['cause'], (invalid: InvalidAuthCause) => string>
> = {
  'empty-override': (invalid) =>
    `${'source' in invalid ? invalid.source : 'Its variable'} is set but empty. Set a token, or unset it to use the config file.`,
  'file-token-not-string': () => 'authToken in the config file is not a string. Fix it.',
  'file-unusable': () =>
    'The config file cannot be read or parsed, so a token in it cannot be applied.',
  'renamed-env-var': () =>
    'PI_PROXY_AUTH_TOKEN is set but no longer read: rename it PI_SWITCHBOARD_AUTH_TOKEN, or unset it.'
}

/**
 * Says what a refused proxy auth config means, in the words the reload's answer gives.
 *
 * @param invalid - why the configured auth cannot be applied
 * @returns the reason, for the operator
 */
function unusableAuthText(invalid: InvalidAuthCause): string {
  return `${UNUSABLE_AUTH[invalid.cause](invalid)} Nothing changed.`
}

/**
 * Refuses a reload whose admin UI settings this proxy can't serve: the admin UI is the page that
 * asks, so it must stay on, and its settings must be usable.
 *
 * @param settings - the admin UI settings of the new config
 * @returns the refusal, or `undefined` when the admin UI may stay on with them
 */
function adminUiRefusal(settings: AdminUiSettings): Refusal | undefined {
  if (!settings.enabled) {
    return refused(
      HTTP_BAD_REQUEST,
      'admin_ui_off',
      'The new config turns the admin UI off, and this reload is asked from it. Change adminUi.enabled in proxy-config.json and restart. Nothing changed.'
    )
  }
  const problems = adminUiProblems(settings)
  if (problems.length === 0) return undefined
  return refused(
    HTTP_BAD_REQUEST,
    'admin_ui_invalid',
    `The new config's admin UI can't run: ${problems.join('; ')}. Nothing changed.`
  )
}

/**
 * Answers a listener the saved config could not bind, which changes nothing.
 *
 * @param address - the address the proxy still runs on
 * @param failure - why the new one could not listen
 * @returns the refusal
 */
function listenRefused(address: string, failure: ListenFailure): Refusal {
  return refused(
    HTTP_CONFLICT,
    'listen_failed',
    `${failure.message}. Nothing changed: the proxy still serves the old config at ${address}.`
  )
}

/**
 * Builds the admin app holder for a config: its settings, the proxy's facts and the reload route.
 *
 * @param settings - the admin UI's settings, with sign-in configured
 * @param facts - what the API listener runs with, read on each request
 * @param reload - the reload the admin routes call
 * @returns the holder of the admin app
 */
async function adminHolderOf(
  settings: AdminUiSettings,
  facts: AdminServerFacts,
  reload: (login: string) => Promise<ReloadAnswer>
): Promise<AppHolder> {
  if (settings.signIn === undefined) throw new Error('The admin UI needs sign-in configured')
  return {
    app: createAdminApp({
      settings: { ...settings, signIn: settings.signIn },
      assets: await adminAssets(),
      server: facts,
      reload
    })
  }
}

/** The headless proxy: its listeners, the config they run with, and the stats recorder. */
class Proxy implements ProxyProcess {
  private readonly running: Running
  private readonly facts: AdminServerFacts
  private readonly options: ProxyProcessOptions
  private api: Listener
  private admin: Listener | undefined
  private stopStats: (() => void) | undefined
  /** The reload running now: a second request gets this one's answer rather than a new reload. */
  private reloading: Promise<ReloadAnswer> | undefined

  /**
   * Makes the proxy around its API listener, which is listening already; the admin listener is
   * attached once it has been bound with this proxy's reload.
   *
   * @param options - what the process starts with
   * @param running - the config it runs with, shared with the admin UI's facts
   * @param facts - what the admin UI reads of the running proxy
   * @param api - the API listener
   */
  constructor(
    options: ProxyProcessOptions,
    running: Running,
    facts: AdminServerFacts,
    api: Listener
  ) {
    this.options = options
    this.running = running
    this.facts = facts
    this.api = api
    this.stopStats = running.config.statsEnabled ? recordStatsToFile() : undefined
  }

  /**
   * Attaches the admin listener, bound with this proxy's reload.
   *
   * @param admin - the admin listener
   */
  attachAdmin(admin: Listener): void {
    this.admin = admin
  }

  /**
   * Reloads the proxy in place; a second request while one runs gets the one running.
   *
   * @param login - the editor who asked
   * @returns the answer
   */
  reload(login: string): Promise<ReloadAnswer> {
    this.reloading ??= this.reloadNow(login).finally(() => {
      this.reloading = undefined
    })
    return this.reloading
  }

  /**
   * Reads the config the proxy runs with now.
   *
   * @returns the config
   */
  config(): ServerConfig {
    return this.running.config
  }

  /** Closes both listeners and the stats recorder. */
  close(): void {
    this.stopStats?.()
    this.stopStats = undefined
    this.api.server.close()
    this.admin?.server.close()
  }

  /**
   * Checks the saved config, binds what it moves, then swaps it in.
   *
   * @param login - the editor who asked
   * @returns the answer
   */
  private async reloadNow(login: string): Promise<ReloadAnswer> {
    const next = this.savedConfig()
    if (isRefusal(next)) return next
    const applied = this.pendingKeys()
    const prepared = await this.bind(next)
    if (isRefusal(prepared)) return prepared
    return this.swap(prepared, applied, login)
  }

  /**
   * Loads the saved config, refusing one the proxy can't run with and changing nothing.
   *
   * @returns the config, or the refusal
   */
  private savedConfig(): ServerConfig | Refusal {
    if (configFileProblem() !== undefined) {
      return refused(
        HTTP_CONFLICT,
        'file_unusable',
        'proxy-config.json cannot be read or parsed: fix or remove it first. Nothing changed.'
      )
    }
    let next: ServerConfig
    try {
      next = this.options.load()
    } catch (error) {
      if (!(error instanceof UnusableProxyAuthError)) throw error
      return refused(HTTP_BAD_REQUEST, 'auth_unusable', unusableAuthText(error.invalid))
    }
    return adminUiRefusal(next.adminUi) ?? next
  }

  /**
   * Lists the saved settings the running proxy does not run yet.
   *
   * @returns their keys
   */
  private pendingKeys(): string[] {
    return pendingRestartKeys(
      settingRows({
        file: loadConfigFromFile(),
        running: this.running.config,
        authOn: this.options.proxyAuth.current().kind === 'token',
        authInvalid: configFileAuthTokenInvalid(),
        overrides: this.options.overrides
      })
    )
  }

  /**
   * Builds the apps of a config, and binds each listener whose address changes. A listener that
   * cannot bind refuses the reload, and the API listener bound for it is closed.
   *
   * @param next - the saved config
   * @returns what to swap in, or the refusal
   */
  private async bind(next: ServerConfig): Promise<Prepared | Refusal> {
    const current = this.running.config
    const apiHolder: AppHolder = {
      app: createApp(next, undefined, undefined, this.options.proxyAuth)
    }
    const adminHolder = await adminHolderOf(next.adminUi, this.facts, (login) => this.reload(login))
    let api: ServerType | undefined
    if (next.host !== current.host || next.port !== current.port) {
      const opened = await this.listenApi(next, apiHolder)
      if (isRefusal(opened)) return opened
      api = opened
    }
    const adminMoves =
      this.admin !== undefined &&
      (next.adminUi.host !== current.adminUi.host || next.adminUi.port !== current.adminUi.port)
    if (!adminMoves) return { config: next, apiHolder, adminHolder, api, admin: undefined }
    const admin = await this.listenAdmin(next, adminHolder, api)
    if (isRefusal(admin)) return admin
    return { config: next, apiHolder, adminHolder, api, admin }
  }

  /**
   * Binds the API listener on its new address.
   *
   * @param next - the saved config
   * @param holder - the app it serves
   * @returns the listener, or the refusal
   */
  private async listenApi(next: ServerConfig, holder: AppHolder): Promise<ServerType | Refusal> {
    try {
      return await openServer(next, this.options.proxyAuth, holder)
    } catch (error) {
      const current = this.running.config
      return listenRefused(
        `${current.host}:${String(current.port)}`,
        new ListenFailure('api', `${next.host}:${String(next.port)}`, error)
      )
    }
  }

  /**
   * Binds the admin listener on its new address. A failure closes the API listener bound for the
   * same reload.
   *
   * @param next - the saved config
   * @param holder - the admin app it serves
   * @param api - the API listener bound for this reload, if any
   * @returns the listener, or the refusal
   */
  private async listenAdmin(
    next: ServerConfig,
    holder: AppHolder,
    api: ServerType | undefined
  ): Promise<ServerType | Refusal> {
    try {
      return await openAdminServer(next.adminUi, holder)
    } catch (error) {
      api?.close()
      const { adminUi } = this.running.config
      return listenRefused(
        `${adminUi.host}:${String(adminUi.port)}`,
        new ListenFailure('admin', `${next.adminUi.host}:${String(next.adminUi.port)}`, error)
      )
    }
  }

  /**
   * Swaps the prepared config in: the apps, the listeners whose address changed, the proxy auth,
   * the stats recorder and the log level. Nothing is checked here: everything was bound before.
   *
   * @param prepared - the config and what it needs
   * @param applied - the settings it applies, as their keys
   * @param login - the editor who asked
   * @returns the answer
   */
  private swap(prepared: Prepared, applied: readonly string[], login: string): ReloadAnswer {
    const next = prepared.config
    if (prepared.api === undefined) {
      this.api.holder.app = prepared.apiHolder.app
    } else {
      const retiring = this.api.server
      this.api = { server: prepared.api, holder: prepared.apiHolder }
      retireServer(retiring)
    }
    // The admin listener's old address is retired only once this answer has gone over it.
    let afterAnswer: (() => void) | undefined
    if (this.admin !== undefined) {
      if (prepared.admin === undefined) {
        this.admin.holder.app = prepared.adminHolder.app
      } else {
        const retiring = this.admin.server
        this.admin = { server: prepared.admin, holder: prepared.adminHolder }
        afterAnswer = () => {
          retireServer(retiring)
        }
      }
    }
    this.options.proxyAuth.set(next.proxyAuth)
    this.swapStats(next)
    this.running.config = next
    // Logging in from the admin UI turned off: a flow that runs stops now, not on its next request.
    if (!next.adminUi.allowLogin) revokeLoginAgain()
    this.options.logAs(next)
    logEffectiveConfig(next)

    const after = applied.length === 0 ? 'none' : applied.join(', ')
    recordChange({ actor: login, surface: 'web', action: 'reload', target: '*', after })
    lifecycleLogger.info('Reloaded by {login}: {applied}', { login, applied: after })
    return {
      status: HTTP_OK,
      body: { reloaded: true, applied: [...applied], adminAddress: next.adminUi.publicUrl },
      afterAnswer
    }
  }

  /**
   * Starts or stops the stats recorder when the saved config turns stats on or off.
   *
   * @param next - the config now running
   */
  private swapStats(next: ServerConfig): void {
    if (next.statsEnabled === this.running.config.statsEnabled) return
    this.stopStats?.()
    this.stopStats = next.statsEnabled ? recordStatsToFile() : undefined
  }
}

/**
 * Starts the proxy's listeners: the API's first, the admin UI's on its own address after it, as
 * the headless server always has (#367).
 *
 * @param options - the config, its overrides and how to load and log it
 * @returns the running proxy
 * @throws ListenFailure when a listener cannot listen; the other one is closed first
 */
export async function startProxy(options: ProxyProcessOptions): Promise<ProxyProcess> {
  const running: Running = { config: options.config }
  const facts: AdminServerFacts = {
    get running() {
      return running.config
    },
    overrides: options.overrides,
    proxyAuth: options.proxyAuth
  }
  const apiHolder: AppHolder = {
    app: createApp(options.config, undefined, undefined, options.proxyAuth)
  }
  let api: ServerType
  try {
    api = await openServer(options.config, options.proxyAuth, apiHolder)
  } catch (error) {
    const { host, port } = options.config
    throw new ListenFailure('api', `${host}:${String(port)}`, error)
  }
  const proxy = new Proxy(options, running, facts, { server: api, holder: apiHolder })
  const { adminUi } = options.config
  if (!adminUi.enabled) return proxy
  const adminHolder = await adminHolderOf(adminUi, facts, (login) => proxy.reload(login))
  try {
    proxy.attachAdmin({ server: await openAdminServer(adminUi, adminHolder), holder: adminHolder })
  } catch (error) {
    api.close()
    throw new ListenFailure('admin', `${adminUi.host}:${String(adminUi.port)}`, error)
  }
  return proxy
}
