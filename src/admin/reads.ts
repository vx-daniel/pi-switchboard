/**
 * What the admin UI's read-only pages show (#367, phase 1), read from the running proxy as the
 * console reads it: the requests in memory, the logins with their quota, reserve, cooldowns and
 * routing place, the exposed models and aliases, and the doctor's report.
 *
 * @remarks
 * The admin listener runs in the proxy's process, so these read the same in-memory stores and the
 * same config file the API listener uses. Nothing here calls a provider, resolves a credential or
 * writes a file, and nothing returns a credential: the logins are pi's credential statuses (as
 * `/healthz/creds` serves them), the models are what `GET /v1/switchboard/models` serves, and the
 * requests hold no message content. Stats come from the usage reader (`src/server/usage.ts`).
 *
 * @packageDocumentation
 */

import { getSupportedThinkingLevels } from '@earendil-works/pi-ai'
import { readLoginTestTimes } from '@proxy/activity/trail'
import { type AliasOptions, aliasOptions } from '@proxy/admin/aliases'
import { type CredentialHealthView, credentialHealthView } from '@proxy/admin/login-alerts'
import type { ServerConfig } from '@proxy/config/env'
import { type LoginPlace, loginPlaces } from '@proxy/config/login-routing'
import type { AliasTarget, FamilyTarget } from '@proxy/config/schema'
import {
  configFileProblem,
  describeConfigFileProblem,
  loadConfigFromFile
} from '@proxy/config/schema'
import type { SettingOverrides } from '@proxy/config/settings'
import { readStats, judgeDoctorInputs, serverSettingsOf } from '@proxy/doctor/collect'
import type { DoctorReport } from '@proxy/doctor/findings'
import type { AliasDiagnostic } from '@proxy/openai/model-aliases'
import { computeModelExposure, type ModelExposureOutcome } from '@proxy/openai/model-exposure'
import { type LoginDiagnostic, loginBase } from '@proxy/openai/model-logins'
import { buildPiModelList, type PiModelList } from '@proxy/openai/models'
import { activeCooldowns, type Cooldown } from '@proxy/pi/cooldowns'
import { lastLoginTest, type LoginTestResult } from '@proxy/pi/login-tests'
import { providerQuota, type ProviderQuota } from '@proxy/pi/quota'
import {
  getAvailableModels,
  getCredentialStatuses,
  getModelsJsonError,
  type ProviderCredentialStatus
} from '@proxy/pi/registry'
import {
  activeRequests,
  type ActiveRequest,
  type FinishedRequest,
  finishedRequests,
  type LoginTraffic,
  loginTraffic
} from '@proxy/server/active-requests'
import { type ConsoleEvent, consoleEvents } from '@proxy/server/console-events'
import { credentialsHealthReport } from '@proxy/server/health'
import { type HttpRequest, httpRequests } from '@proxy/server/http-requests'
import type { ProxyAuthSwitch } from '@proxy/server/proxy-auth'
import { previewRoute } from '@proxy/server/route-preview'
import { providerBelowReserve, type ReserveSkip } from '@proxy/server/route-reserve'
import { fileConfigReader, type RequestConfig } from '@proxy/server/routes'
import type { StatsWindow } from '@proxy/stats/windows'

/** What the API listener runs with, as the admin UI reads it. */
export interface AdminServerFacts {
  /** The config the API listener started with: a change to the file applies on a restart. */
  readonly running: ServerConfig
  /** The settings a flag or env var holds, which a change to the file doesn't move. */
  readonly overrides: SettingOverrides
  /** The proxy auth the API listener applies now; the admin routes change it (#430). */
  readonly proxyAuth: ProxyAuthSwitch
}

/** The Requests page: the HTTP requests, the chats behind them, and the proxy's events. */
export interface RequestsSnapshot {
  /** The HTTP requests kept and in flight, oldest first. */
  readonly requests: readonly HttpRequest[]
  /** The chat requests in flight, oldest first. */
  readonly active: readonly ActiveRequest[]
  /** The chat requests that finished, newest first. */
  readonly finished: readonly FinishedRequest[]
  /** The lifecycle events, oldest first. */
  readonly events: readonly ConsoleEvent[]
}

/** One login on the Accounts page. */
export interface AccountSnapshot extends ProviderCredentialStatus {
  /** The provider it is a login of: `anthropic` for `anthropic-account-2` (#227). */
  readonly base: string
  /** The label the operator gave it (`labels`), or `null`. */
  readonly label: string | null
  /** Its latest quota report, or `null` when it reported none. */
  readonly quota: ProviderQuota | null
  /** The share of each window it keeps free (`routing.reserve`), or `null` when it keeps none. */
  readonly reserve: number | null
  /** Why it is below its `routing.reserve`, or `null` when it is not. */
  readonly belowReserve: ReserveSkip | null
  /** Its active cooldowns, the provider's and its models'. */
  readonly cooldowns: readonly Cooldown[]
  /** Its place in its provider's routing order, or `null` when it has none. */
  readonly place: LoginPlace | null
  /**
   * What the requests in memory say of it (#435): calls answered and made, when last called, its
   * latest failure; `null` when none called it since the proxy started or they left memory.
   */
  readonly traffic: LoginTraffic | null
  /**
   * Its latest test from the admin UI (#431), with when it ran; `null` when it has not been tested
   * since the proxy started (a restart forgets it).
   */
  readonly lastTest: LoginTestResult | null
  /** Whether its credential works, from the last request, verification or test (#388, #484). */
  readonly credential: CredentialHealthView
}

/** The Models page: the exposed models and aliases, and what the config says about them. */
export interface ModelsSnapshot {
  /** The exposed models, as `GET /v1/switchboard/models` lists them. */
  readonly models: PiModelList['data']
  /** The exposed aliases, each as its target under the alias. */
  readonly aliases: PiModelList['data']
  /** The configured aliases, exposed or not. */
  readonly configured: Readonly<Record<string, AliasTarget>>
  /** The built-in `-latest` aliases (#231). */
  readonly latest: Readonly<Record<string, FamilyTarget>>
  /** Why aliases or their targets are left out. */
  readonly aliasDiagnostics: readonly AliasDiagnostic[]
  /** Login settings that name no login, and providers whose every login is disabled. */
  readonly loginDiagnostics: readonly LoginDiagnostic[]
  /** How many models pi has available, exposed or not. */
  readonly available: number
  /** Why models.json did not load, or `null`. */
  readonly modelsJsonError: string | null
  /** What the alias editor offers: the models with their efforts, the families, the failures. */
  readonly options: AliasOptions
}

/** The Models page when the exposure config can't be applied: why. */
export interface ModelsUnavailable {
  readonly unavailable: string
}

/** The too-few-calls advice's recommendation on the admin UI: its window choice. */
const HOW_TO_WIDEN = 'Try a longer window (All: 30 days), or come back after more traffic.'

/** The not-verified advice's recommendation on the admin UI, which verifies no login. */
const HOW_TO_VERIFY =
  "Run `pi-switchboard doctor --verify` in a terminal on the proxy's machine (as /healthz/creds?verify=true, it may refresh an OAuth token)."

/**
 * Reads the Requests page's snapshot from the stores the API listener fills.
 *
 * @returns the requests, the chats and the events, as they are now
 */
export function requestsSnapshot(): RequestsSnapshot {
  return {
    requests: httpRequests(),
    active: activeRequests(),
    finished: finishedRequests(),
    events: consoleEvents()
  }
}

/**
 * Reads the Accounts page's snapshot: each login pi has a credential for, from local state only
 * (no credential is resolved), with what routing knows about it.
 *
 * @param now - the current time, for quotas, reserves and cooldowns
 * @returns one entry per login, in pi's order
 */
export async function accountsSnapshot(now: number): Promise<AccountSnapshot[]> {
  const file = loadConfigFromFile()
  const accounts = await getCredentialStatuses(false)
  const places = loginPlaces(
    accounts.map((account) => account.provider),
    file.routing.logins
  )
  const cooldowns = activeCooldowns(now)
  const traffic = loginTraffic([...activeRequests(), ...finishedRequests()])
  return accounts.map((account) => ({
    ...account,
    base: loginBase(account.provider).base,
    label: file.labels[account.provider] ?? null,
    quota: providerQuota(account.provider, now) ?? null,
    belowReserve: providerBelowReserve(account.provider, file.routing.reserve, now) ?? null,
    reserve: file.routing.reserve[account.provider] ?? null,
    cooldowns: cooldowns.filter((cooldown) => cooldown.provider === account.provider),
    place: places.get(account.provider) ?? null,
    traffic: traffic.get(account.provider) ?? null,
    lastTest: lastLoginTest(account.provider) ?? null,
    credential: credentialHealthView(account.provider)
  }))
}

/**
 * Works out the exposure as a request would now, from the config file and pi's models.
 *
 * @param config - the config a caller already read; read from the file when absent
 * @returns the exposure, or why the exposure config can't be applied
 */
export async function readExposure(config?: RequestConfig): Promise<ModelExposureOutcome> {
  return computeModelExposure(
    getAvailableModels(),
    config ?? (await fileConfigReader()),
    getSupportedThinkingLevels
  )
}

/**
 * Reads the Models page's snapshot from the config file and pi's models, as a request would see
 * them now.
 *
 * @returns the snapshot, or why the exposure config can't be applied
 */
export async function modelsSnapshot(): Promise<ModelsSnapshot | ModelsUnavailable> {
  const config = await fileConfigReader()
  const exposure = await readExposure()
  if (!exposure.ok) return { unavailable: exposure.message }
  return {
    models: buildPiModelList(exposure.models, (exposed) => previewRoute(exposed, config)).data,
    aliases: buildPiModelList(exposure.aliases, (exposed) => previewRoute(exposed, config)).data,
    configured: config.aliases,
    latest: exposure.latestAliases,
    aliasDiagnostics: exposure.aliasDiagnostics,
    loginDiagnostics: exposure.loginDiagnostics,
    available: getAvailableModels().length,
    modelsJsonError: getModelsJsonError() ?? null,
    options: aliasOptions(exposure)
  }
}

/**
 * Judges the running proxy as `pi-switchboard doctor` would, from this process: the API
 * listener's settings, the config file as a request reads it, the logins from local state (none is
 * verified), and the stats file read-only over the window.
 *
 * @param server - the API listener's settings
 * @param window - the stats window
 * @param now - the current time
 * @returns the report
 */
export async function doctorSnapshot(
  server: AdminServerFacts,
  window: StatsWindow,
  now: number
): Promise<DoctorReport> {
  const problem = configFileProblem()
  return judgeDoctorInputs({
    server: serverSettingsOf(server.running, server.proxyAuth.current().kind === 'token'),
    requestConfig: await fileConfigReader(),
    credentials: { ...(await credentialsHealthReport(false)).body, howToVerify: HOW_TO_VERIFY },
    configFileProblem: problem === undefined ? undefined : describeConfigFileProblem(problem),
    stats: readStats(server.running.statsEnabled, window, now),
    window,
    now,
    loginTests: readLoginTestTimes(),
    howToWiden: HOW_TO_WIDEN
  })
}
