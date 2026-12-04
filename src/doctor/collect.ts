/**
 * Gathers what `pi-switchboard doctor` judges (#299): the config as the proxy would start with it,
 * pi's model runtime and logins, the health reports, and the stats file, read-only.
 *
 * @remarks
 * The doctor writes nothing itself: the config is only loaded, the stats file is opened read-only,
 * and pi's runtime is initialized offline. A provider is called only with `verify`, as
 * `/healthz/creds?verify=true` does: it may refresh an OAuth token, which pi saves.
 *
 * The console's Doctor tab (#325) judges its live state with the same builders:
 * {@link judgeDoctorInputs} from the running server's settings, the request config and logins the
 * console last read, and the stats its Stats view reads ({@link readDoctorStats}).
 *
 * @packageDocumentation
 */

import { existsSync } from 'node:fs'

import { readLoginTestTimes } from '@proxy/activity/trail'
import {
  type CliOverrides,
  loadConfig,
  type ServerConfig,
  UnusableProxyAuthError
} from '@proxy/config/env'
import {
  aliasFallbackOn,
  configFileProblem,
  describeConfigFileProblem,
  isLoopbackHost,
  loadConfigFromFile,
  type AliasModel,
  type AliasTarget,
  aliasModels
} from '@proxy/config/schema'
import { budgetFindings } from '@proxy/doctor/budget-findings'
import {
  type CacheInputs,
  type CatalogModel,
  type CredentialsInput,
  type DoctorReport,
  doctorReport,
  type GeneralInputs,
  type ServerSettings,
  type StatsState
} from '@proxy/doctor/findings'
import type { AliasProviders } from '@proxy/doctor/login-findings'
import { bySeverity } from '@proxy/doctor/severity'
import { loginBase } from '@proxy/openai/model-logins'
import { canonicalModelId } from '@proxy/pi/model-id'
import { getAvailableModels, initRegistry } from '@proxy/pi/registry'
import { credentialsHealthReport, modelsHealthReport } from '@proxy/server/health'
import { fileConfigReader, type RequestConfig } from '@proxy/server/routes'
import type { ProjectStats } from '@proxy/stats/project-store'
import { statsFilePath } from '@proxy/stats/recorder'
import { openStatsStore, type StatsStore } from '@proxy/stats/store'
import { type StatsWindow, lastHourMinutes, windowMinutes } from '@proxy/stats/windows'
import { errorMessage } from '@proxy/utils/guards'

/** What the doctor is asked to check. */
export interface DoctorOptions {
  /** The settings the server flags give, as `pi-switchboard` with the same flags would apply. */
  readonly overrides: CliOverrides
  /** The stats window the cache section reads. */
  readonly window: StatsWindow
  /** Resolve each credential now, as `/healthz/creds?verify=true` does. */
  readonly verify: boolean
  /** The current time, for the window. */
  readonly now: number
}

/** The stats file's state, with each alias's fallbacks and each project's spend when it was read. */
export interface DoctorStats {
  readonly state: StatsState
  readonly fallbacksByAlias: ReadonlyMap<string, number> | undefined
  /** Each project's numbers in the window (#366), for the budget check; absent without stats. */
  readonly projects?: readonly ProjectStats[]
  /** Finished requests that failed in the last hour (#437); absent without stats. */
  readonly failedLastHour?: number
}

/** Everything the doctor judges besides pi's catalog and the environment, however it was read. */
export interface DoctorInputs {
  /** The server settings, or why proxy auth can't be applied. */
  readonly server: GeneralInputs['server']
  /** The request config: the exposure, the aliases and the login routing. */
  readonly requestConfig: RequestConfig
  readonly credentials: CredentialsInput
  /** Why the config file could not be used, when it could not. */
  readonly configFileProblem: string | undefined
  readonly stats: DoctorStats
  /** The window the stats were read over. */
  readonly window: StatsWindow
  /** The time the inputs are judged at, in milliseconds since the epoch. */
  readonly now: number
  /**
   * Each login's latest test (`login.test`) in the activity file, from {@link readLoginTestTimes};
   * `undefined` when the file can't be read.
   */
  readonly loginTests: ReadonlyMap<string, number> | undefined
  /** The too-few-calls advice's recommendation, when not the CLI's {@link WINDOW_FLAG_ADVICE}. */
  readonly howToWiden?: string
}

/** The too-few-calls advice's recommendation in the CLI. */
const WINDOW_FLAG_ADVICE = 'Try a longer window (--window all), or come back after more traffic.'

/**
 * Reads the doctor's stats over the window from an open stats store: each served model's numbers,
 * each alias's fallbacks, each project's spend, and the requests that failed in the last hour.
 *
 * @param store - the open store
 * @param window - the window
 * @param now - the current time
 * @returns what was read
 * @throws whatever reading the store throws
 */
export function readDoctorStats(
  store: Pick<StatsStore, 'models' | 'aliases' | 'projects' | 'outcomes'>,
  window: StatsWindow,
  now: number
): DoctorStats {
  const range = windowMinutes(window, now)
  const fallbacksByAlias = new Map(
    store.aliases(range).map((alias) => [alias.alias, alias.fallbacks])
  )
  const failed = store.outcomes(lastHourMinutes(now)).find((bucket) => bucket.outcome === 'failed')
  return {
    state: { kind: 'read', models: store.models(range) },
    fallbacksByAlias,
    projects: store.projects(range),
    failedLastHour: failed?.requests ?? 0
  }
}

/**
 * Reads the stats file read-only over the window.
 *
 * @param enabled - whether stats are on
 * @param window - the window
 * @param now - the current time
 * @returns what could be read
 */
export function readStats(enabled: boolean, window: StatsWindow, now: number): DoctorStats {
  if (!enabled) return { state: { kind: 'off' }, fallbacksByAlias: undefined }
  const path = statsFilePath()
  if (!existsSync(path)) return { state: { kind: 'missing', path }, fallbacksByAlias: undefined }
  try {
    const store = openStatsStore(path, { readOnly: true })
    try {
      return readDoctorStats(store, window, now)
    } finally {
      store.close()
    }
  } catch (error) {
    return {
      state: { kind: 'unreadable', reason: errorMessage(error) },
      fallbacksByAlias: undefined
    }
  }
}

/**
 * Reads pi's catalog entry for each available model, by canonical ID under the login's base
 * provider (`loginBase`, as exposure groups logins): the stats record a `{provider}-N` login's
 * calls under its base's ID, which has no entry of its own when only that login has a credential
 * (#338). The first entry for an ID is kept: a built-in provider's logins share its catalog, so
 * their prices are the same; the base comes first in pi's registry, then `-2`, `-3`.
 *
 * @returns the catalog
 */
function catalog(): Map<string, CatalogModel> {
  const byId = new Map<string, CatalogModel>()
  for (const model of getAvailableModels()) {
    const id = canonicalModelId({ id: model.id, provider: loginBase(model.provider).base })
    if (!byId.has(id)) byId.set(id, { api: model.api, baseUrl: model.baseUrl, cost: model.cost })
  }
  return byId
}

/**
 * Lists each alias with the `fallbackOn` it names (empty for a single target), and
 * `routing.logins.fallbackOn`.
 *
 * @param config - the request config
 * @returns the fallback settings
 */
function fallbackSettings(config: RequestConfig): GeneralInputs['fallback'] {
  return {
    aliases: Object.entries(config.aliases).map(([alias, target]) => ({
      alias,
      fallbackOn: aliasFallbackOn(target)
    })),
    logins: config.loginFallbackOn ?? []
  }
}

/**
 * Names the provider of an alias target: the part of its model ID before the first `/`.
 *
 * @param target - one of an alias's targets
 * @returns the provider, or `undefined` for a family keyword with no provider in it
 */
function providerOfTarget(target: AliasModel): string | undefined {
  const name = 'family' in target ? target.family : target.model
  const slash = name.indexOf('/')
  return slash === -1 ? undefined : name.slice(0, slash)
}

/**
 * Lists each alias with the providers its targets name (#437), for the `alias-no-login` check.
 *
 * @param aliases - the configured aliases
 * @returns one entry per alias
 */
export function aliasProvidersOf(aliases: Readonly<Record<string, AliasTarget>>): AliasProviders[] {
  return Object.entries(aliases).map(([alias, target]) => ({
    alias,
    providers: aliasModels(target).flatMap((model) => {
      const provider = providerOfTarget(model)
      return provider === undefined ? [] : [provider]
    })
  }))
}

/**
 * Takes the settings the config checks read from a server config.
 *
 * @param config - the server config
 * @param proxyAuth - whether proxy auth needs a token; the console's `p` changes it while running
 * @returns the settings
 */
export function serverSettingsOf(
  config: Pick<ServerConfig, 'host' | 'docsUiEnabled' | 'statsEnabled'>,
  proxyAuth: boolean
): ServerSettings {
  return {
    host: config.host,
    proxyAuth,
    docsUi: config.docsUiEnabled,
    stats: config.statsEnabled
  }
}

/**
 * Loads the server settings the config checks read.
 *
 * @param overrides - the settings the flags give
 * @returns them; `{ unusableAuth }` when proxy auth is set but cannot be applied
 * @throws whatever loading the config throws, other than {@link UnusableProxyAuthError}
 */
function serverSettings(overrides: CliOverrides): GeneralInputs['server'] {
  try {
    const config = loadConfig(overrides)
    return serverSettingsOf(config, config.proxyAuth.kind === 'token')
  } catch (error) {
    if (!(error instanceof UnusableProxyAuthError)) throw error
    return { unusableAuth: error.invalid.cause }
  }
}

/**
 * Judges the doctor's inputs with pi's catalog and `PI_CACHE_RETENTION` from this process's
 * environment: the proxy's own in the console, the shell's in the CLI. With the stats read, the
 * general section also judges each project's spend against its budget (#366).
 *
 * @param inputs - what was read
 * @returns the report
 * @throws Error when pi's model runtime is not initialized
 */
export function judgeDoctorInputs(inputs: DoctorInputs): DoctorReport {
  const general: GeneralInputs = {
    models: modelsHealthReport(inputs.requestConfig).body,
    credentials: inputs.credentials,
    server: inputs.server,
    configFileProblem: inputs.configFileProblem,
    fallback: fallbackSettings(inputs.requestConfig),
    fallbacksByAlias: inputs.stats.fallbacksByAlias,
    aliasProviders: aliasProvidersOf(inputs.requestConfig.aliases),
    loginTests:
      inputs.loginTests === undefined
        ? undefined
        : {
            now: inputs.now,
            lastTested: inputs.loginTests,
            disabled: inputs.requestConfig.loginRouting?.disabled ?? []
          },
    failedLastHour: inputs.stats.failedLastHour
  }
  const cache: CacheInputs = {
    stats: inputs.stats.state,
    catalog: catalog(),
    retentionLong: process.env.PI_CACHE_RETENTION === 'long',
    howToWiden: inputs.howToWiden ?? WINDOW_FLAG_ADVICE
  }
  const report = doctorReport(general, cache, { window: inputs.window, isLoopback: isLoopbackHost })
  const { projects } = inputs.stats
  if (projects === undefined) return report
  const budgets = { budgets: loadConfigFromFile().budgets, projects, window: inputs.window }
  return { ...report, general: bySeverity([...report.general, ...budgetFindings(budgets)]) }
}

/**
 * Reads everything the doctor judges, and judges it.
 *
 * @param options - the flags' settings, the window, `verify` and the time
 * @returns the report
 */
export async function collectReport(options: DoctorOptions): Promise<DoctorReport> {
  const server = serverSettings(options.overrides)
  const fileProblem = configFileProblem()
  await initRegistry()
  const requestConfig = await fileConfigReader()
  const credentials = (await credentialsHealthReport(options.verify)).body
  // Stats are on by default; with proxy auth unusable the proxy would not start, but the file
  // may hold what an earlier run recorded.
  const statsEnabled = 'stats' in server ? server.stats : true
  return judgeDoctorInputs({
    server,
    requestConfig,
    credentials,
    configFileProblem:
      fileProblem === undefined ? undefined : describeConfigFileProblem(fileProblem),
    stats: readStats(statsEnabled, options.window, options.now),
    window: options.window,
    now: options.now,
    loginTests: readLoginTestTimes()
  })
}
