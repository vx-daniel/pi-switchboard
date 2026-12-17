/**
 * The proxy's settings as an editor lists them (#288, #367): every `proxy-config.json` setting a
 * standalone proxy uses, grouped by when a change applies, with the value saved, the value running
 * when a restart is still to apply it, and the flag or env var that wins over the file.
 *
 * @remarks
 * The one model of the settings that the console's Settings view (`src/tui/settings-view.ts`,
 * which renders it) and the admin UI (#367) share, so the two can never disagree on what a
 * setting is called, when it applies or what overrides it. Free of terminal code. Aliases, login
 * labels and the logins' order and disabled list (`routing.logins.order` and `.disabled`, #233)
 * are edited beside what they name; `lifetime` and `zed` matter only to the pi package and are
 * left out.
 *
 * The admin UI's own settings (#428, section `admin`) are listed by the admin UI alone
 * ({@link CONSOLE_SETTING_KEYS} leaves them out): the console runs no admin listener, so its
 * restart would apply none of them. `adminUi.enabled` and `adminUi.githubUrl` are not listed: no
 * admin route may change them, and the console has no use for them.
 *
 * @packageDocumentation
 */

import { listenerOrigin } from '@proxy/config/admin'
import type { CliOverrides, ServerConfig } from '@proxy/config/env'
import { BYTES_PER_MB, type ProxyConfig } from '@proxy/config/schema'
import { MS_PER_SECOND } from '@proxy/utils/time'

/** The settings, in the view's order. */
export const SETTING_KEYS = [
  'host',
  'hostOriginGuard',
  'port',
  'maxBodySizeMb',
  'upstreamTimeoutSec',
  'logLevel',
  'remoteImages',
  'responsesApi',
  'docsUi',
  'stats',
  'consoleLog',
  'defaultReasoningEffort',
  'unsupportedParams',
  'authToken',
  'publicModelIdMode',
  'modelExposureMode',
  'customModels',
  'providerPrefixes',
  'reserve',
  'loginFallbackOn',
  'loginStrategy',
  'adminEditors',
  'adminViewers',
  'adminHost',
  'adminPort',
  'adminPublicUrl'
] as const

/** One of the settings the view lists. */
export type SettingKey = (typeof SETTING_KEYS)[number]

/** The admin UI's own settings (#428), which the console leaves out. */
type AdminSettingKey = Extract<SettingKey, `admin${string}`>

/** One of the settings the console lists: all but the admin UI's. */
export type ConsoleSettingKey = Exclude<SettingKey, AdminSettingKey>

/**
 * Says whether a setting is one the console lists.
 *
 * @param key - the setting
 * @returns whether it is not one of the admin UI's own
 */
function isConsoleSetting(key: SettingKey): key is ConsoleSettingKey {
  return !key.startsWith('admin')
}

/** The settings the console lists, in its order: all but the admin UI's own (#428). */
export const CONSOLE_SETTING_KEYS: readonly ConsoleSettingKey[] =
  SETTING_KEYS.filter(isConsoleSetting)

/** The groups of settings an editor lists them in. */
export type Section = 'server' | 'features' | 'auth' | 'models' | 'routing' | 'admin'

/** When a change to a setting applies. */
export type Applies = 'live' | 'restart'

/** Each group's heading, and when its settings apply. */
const SECTIONS: Readonly<Record<Section, { readonly title: string; readonly applies: Applies }>> = {
  server: { title: 'SERVER', applies: 'restart' },
  features: { title: 'FEATURES', applies: 'restart' },
  auth: { title: 'PROXY AUTH', applies: 'live' },
  models: { title: 'MODELS', applies: 'live' },
  routing: { title: 'ROUTING', applies: 'live' },
  admin: { title: 'ADMIN UI', applies: 'restart' }
}

/** What the heading says about when its settings apply. */
const APPLIES_NOTE: Readonly<Record<Applies, string>> = {
  live: 'applies to the next request',
  restart: 'applies when the server restarts (r)'
}

/** What a setting is, how the view shows it, and what overrides it. */
interface SettingSpec {
  readonly section: Section
  readonly label: string
  /** One or two sentences under the list for the selected setting. */
  readonly help: string
  /**
   * Shows the value the config file holds.
   *
   * @param file - the config file, as loaded
   * @returns the value as the view shows it
   */
  readonly saved: (file: ProxyConfig) => string
  /**
   * Shows the value the server runs with, for a setting read at startup.
   *
   * @param config - the running config
   * @returns the value as the view shows it
   */
  readonly running?: (config: ServerConfig) => string
  /** The flag that sets it, which wins over the file. */
  readonly flag?: string
  /** The env var that sets it, which wins over the file. */
  readonly env?: string
}

/**
 * Shows a switch.
 *
 * @param on - whether it is on
 * @returns `on` or `off`
 */
function onOff(on: boolean): string {
  return on ? 'on' : 'off'
}

/**
 * Shows a list, or `none` when it is empty.
 *
 * @param items - the entries
 * @returns them joined, or `none`
 */
function listed(items: readonly string[]): string {
  return items.length === 0 ? 'none' : items.join(', ')
}

/** Every setting the view lists. */
const SPECS: Readonly<Record<SettingKey, SettingSpec>> = {
  host: {
    section: 'server',
    label: 'Bind address',
    help: 'Where the proxy listens: 127.0.0.1 for this machine only, 0.0.0.0 for every interface.',
    saved: (file) => file.host,
    running: (config) => config.host,
    flag: '--host',
    env: 'PI_SWITCHBOARD_HOST'
  },
  hostOriginGuard: {
    section: 'server',
    label: 'Host/origin guard',
    help: 'Refuse requests a web page could send (a DNS-rebinding Host, another Origin). For a proxy without a token; a token stops web pages anyway.',
    saved: (file) => onOff(file.hostOriginGuard),
    running: (config) => onOff(config.hostOriginGuardEnabled),
    flag: '--host-origin-guard',
    env: 'PI_SWITCHBOARD_HOST_ORIGIN_GUARD'
  },
  port: {
    section: 'server',
    label: 'Port',
    help: 'The TCP port the proxy listens on, 1 to 65535.',
    saved: (file) => String(file.port),
    running: (config) => String(config.port),
    flag: '--port',
    env: 'PI_SWITCHBOARD_PORT'
  },
  maxBodySizeMb: {
    section: 'server',
    label: 'Max request body',
    help: 'The largest request body the proxy reads, 1 to 500 MB; a larger one is refused.',
    saved: (file) => `${String(file.maxBodySizeMb)} MB`,
    running: (config) => `${String(Math.round(config.maxBodySize / BYTES_PER_MB))} MB`,
    flag: '--max-body-size',
    env: 'PI_SWITCHBOARD_MAX_BODY_SIZE'
  },
  upstreamTimeoutSec: {
    section: 'server',
    label: 'Upstream idle timeout',
    help: 'How long a provider may send nothing before the call is aborted, 5 to 600 seconds.',
    saved: (file) => `${String(file.upstreamTimeoutSec)} s`,
    running: (config) => `${String(Math.round(config.upstreamTimeoutMs / MS_PER_SECOND))} s`,
    flag: '--upstream-timeout',
    env: 'PI_SWITCHBOARD_UPSTREAM_TIMEOUT_MS'
  },
  logLevel: {
    section: 'server',
    label: 'Log level',
    help: 'The lowest level the proxy logs, from trace to fatal.',
    saved: (file) => file.logLevel,
    running: (config) => config.logLevel,
    flag: '--log-level',
    env: 'PI_SWITCHBOARD_LOG_LEVEL'
  },
  remoteImages: {
    section: 'features',
    label: 'Remote images',
    help: 'Fetch image URLs for clients and inline them, from public http and https hosts only. Off, a request with one is refused.',
    saved: (file) => onOff(file.remoteImages),
    running: (config) => onOff(config.remoteImagesEnabled),
    flag: '--remote-images',
    env: 'PI_SWITCHBOARD_REMOTE_IMAGES'
  },
  responsesApi: {
    section: 'features',
    label: 'Responses API',
    help: 'Answer the experimental POST /v1/responses.',
    saved: (file) => onOff(file.responsesApi),
    running: (config) => onOff(config.responsesApiEnabled),
    flag: '--responses-api',
    env: 'PI_SWITCHBOARD_RESPONSES_API'
  },
  docsUi: {
    section: 'features',
    label: 'Docs page',
    help: 'Serve Swagger UI at /docs, without proxy auth; its scripts load from a CDN.',
    saved: (file) => onOff(file.docsUi),
    running: (config) => onOff(config.docsUiEnabled),
    flag: '--docs-ui',
    env: 'PI_SWITCHBOARD_DOCS_UI'
  },
  stats: {
    section: 'features',
    label: 'Stats',
    help: 'Keep per-minute traffic stats for the Stats view in pi-switchboard-stats.sqlite: counts, timings, tokens and cost, never content.',
    saved: (file) => onOff(file.stats),
    running: (config) => onOff(config.statsEnabled),
    flag: '--stats',
    env: 'PI_SWITCHBOARD_STATS'
  },
  consoleLog: {
    section: 'features',
    label: 'Console log file',
    help: "Also write pi-switchboard tui's log to pi-switchboard.log in the proxy's directory (PI_SWITCHBOARD_CONSOLE_LOG_FILE moves it): JSON Lines, owner-only, two files of 20 MiB at most. Redacted like every log.",
    saved: (file) => onOff(file.consoleLog),
    running: (config) => onOff(config.consoleLogEnabled),
    env: 'PI_SWITCHBOARD_CONSOLE_LOG'
  },
  defaultReasoningEffort: {
    section: 'features',
    label: 'Default reasoning effort',
    help: "The effort a reasoning model runs at when a request names none: none turns thinking off, medium is OpenAI's default. A model without reasoning is left alone.",
    saved: (file) => file.defaultReasoningEffort,
    running: (config) => config.defaultReasoningEffort,
    flag: '--default-reasoning-effort',
    env: 'PI_SWITCHBOARD_DEFAULT_REASONING_EFFORT'
  },
  unsupportedParams: {
    section: 'features',
    label: 'Unsupported fields',
    help: 'What a request field the proxy does not support gets: refuse answers a named 422; drop removes it, lists it in the response as x_pi.dropped_params and logs it. Fields whose loss would change the answer unseen (tools, response_format, n, logprobs, store) are refused either way.',
    saved: (file) => file.unsupportedParams,
    running: (config) => config.unsupportedParams,
    flag: '--unsupported-params',
    env: 'PI_SWITCHBOARD_UNSUPPORTED_PARAMS'
  },
  authToken: {
    section: 'auth',
    label: 'Proxy auth',
    help: 'The bearer token clients must send.',
    // The view shows whether a token is set, never the token.
    saved: (file) => onOff(file.authToken.length > 0),
    flag: '--auth-token',
    env: 'PI_SWITCHBOARD_AUTH_TOKEN'
  },
  publicModelIdMode: {
    section: 'models',
    label: 'Public model IDs',
    help: 'collision-prefixed adds the provider prefix only where providers share a model name; universal never prefixes; always-prefixed always does.',
    saved: (file) => file.publicModelIdMode
  },
  modelExposureMode: {
    section: 'models',
    label: 'Exposed models',
    help: "scoped serves the models pi's enabledModels selects (every model with a login without one); all serves every model with a login; custom serves the list below.",
    saved: (file) => file.modelExposureMode
  },
  customModels: {
    section: 'models',
    label: 'Custom model list',
    help: 'The models custom exposure serves, as provider/model-id. Other modes ignore it.',
    saved: (file) => {
      const count = `${String(file.customModels.length)} ${file.customModels.length === 1 ? 'model' : 'models'}`
      return file.modelExposureMode === 'custom' ? count : `${count} (custom mode only)`
    }
  },
  providerPrefixes: {
    section: 'models',
    label: 'Provider prefixes',
    help: "The prefix a provider's public model IDs take instead of the provider's name.",
    saved: (file) =>
      listed(
        Object.entries(file.providerPrefixes).map(([provider, prefix]) => `${provider}=${prefix}`)
      )
  },
  reserve: {
    section: 'routing',
    label: 'Quota reserve',
    help: 'The share of each quota window, 0 to 1, a fallback chain leaves free on a login: below it, the chain moves on.',
    saved: (file) =>
      listed(
        Object.entries(file.routing.reserve).map(([login, share]) => `${login} ${String(share)}`)
      )
  },
  loginFallbackOn: {
    section: 'routing',
    label: 'Login fallback',
    help: "The failures that move a request to the next login of the model's provider.",
    saved: (file) => listed(file.routing.logins.fallbackOn)
  },
  loginStrategy: {
    section: 'routing',
    label: 'Login order',
    help: "Which of a model's logins goes first: order, as listed; most-left, the one with the most of its tightest quota window left, ties as listed. A login with no quota figure counts as full.",
    saved: (file) => file.routing.logins.strategy
  },
  adminEditors: {
    section: 'admin',
    label: 'Editors',
    help: 'GitHub logins and org/team names that may change settings on the admin UI. The owners are editors besides them, so with owners set the list may be empty.',
    saved: (file) => listed(file.adminUi.editors),
    running: (config) => listed(config.adminUi.editors),
    env: 'PI_SWITCHBOARD_ADMIN_EDITORS'
  },
  adminViewers: {
    section: 'admin',
    label: 'Viewers',
    help: 'GitHub logins and org/team names that may only read the admin UI.',
    saved: (file) => listed(file.adminUi.viewers),
    running: (config) => listed(config.adminUi.viewers),
    env: 'PI_SWITCHBOARD_ADMIN_VIEWERS'
  },
  adminHost: {
    section: 'admin',
    label: 'Admin bind address',
    help: 'Where the admin listener listens. Beyond this machine its address must be https.',
    saved: (file) => file.adminUi.host,
    running: (config) => config.adminUi.host,
    env: 'PI_SWITCHBOARD_ADMIN_HOST'
  },
  adminPort: {
    section: 'admin',
    label: 'Admin port',
    help: "The admin listener's TCP port, apart from the API's, 1 to 65535.",
    saved: (file) => String(file.adminUi.port),
    running: (config) => String(config.adminUi.port),
    env: 'PI_SWITCHBOARD_ADMIN_PORT'
  },
  adminPublicUrl: {
    section: 'admin',
    label: 'Admin address',
    help: "The address operators open, which GitHub returns them to after sign-in: an origin, such as https://admin.example.com. Empty: the listener's own.",
    saved: (file) =>
      file.adminUi.publicUrl === ''
        ? listenerOrigin(file.adminUi.host, file.adminUi.port)
        : new URL(file.adminUi.publicUrl).origin,
    running: (config) => config.adminUi.publicUrl,
    env: 'PI_SWITCHBOARD_ADMIN_URL'
  }
}

/** What the view reads: the config file, the running config and auth, and what overrides what. */
export interface SettingsInput {
  /** The config file, as loaded. */
  readonly file: ProxyConfig
  /** The config the server runs with. */
  readonly running: ServerConfig
  /** Whether the server asks for a token now: the auth menu can change it without a restart. */
  readonly authOn: boolean
  /** Whether the file's `authToken` is not a string (#82): the proxy keeps it, and says so. */
  readonly authInvalid: boolean
  /** The settings a flag or env var sets. */
  readonly overrides: SettingOverrides
}

/** Setting -> the flag or env var that sets it, which wins over the config file. */
export type SettingOverrides = Readonly<Partial<Record<SettingKey, string>>>

/** One setting as the view lists it. */
export interface SettingRow {
  readonly key: SettingKey
  readonly label: string
  /** The value the config file holds. */
  readonly saved: string
  /** The value running now, when it differs from the saved one. */
  readonly running?: string
  /** The flag or env var that wins over the saved value. */
  readonly override?: string
  readonly applies: Applies
}

/** The settings a flag sets: {@link CliOverrides} names them as the config file does. */
const FLAG_SETTINGS = [
  'host',
  'port',
  'authToken',
  'hostOriginGuard',
  'remoteImages',
  'docsUi',
  'responsesApi',
  'stats',
  'maxBodySizeMb',
  'upstreamTimeoutSec',
  'logLevel',
  'defaultReasoningEffort',
  'unsupportedParams'
] as const satisfies readonly (keyof CliOverrides & SettingKey)[]

/**
 * Finds the settings a flag or env var sets: those the config file can't change. A flag is named
 * rather than an env var for the same setting, since it wins.
 *
 * @param cli - the settings the flags set
 * @param env - the environment
 * @returns setting -> the flag or env var
 */
export function settingOverrides(
  cli: CliOverrides,
  env: Readonly<Record<string, string | undefined>>
): SettingOverrides {
  const overrides: Partial<Record<SettingKey, string>> = {}
  for (const key of SETTING_KEYS) {
    const envName = SPECS[key].env
    if (envName !== undefined && env[envName] !== undefined) overrides[key] = envName
  }
  for (const key of FLAG_SETTINGS) {
    const flag = SPECS[key].flag
    if (flag !== undefined && cli[key] !== undefined) overrides[key] = flag
  }
  return overrides
}

/**
 * Shows the auth the server applies now, or that the file's token is invalid.
 *
 * @param input - the view's input
 * @returns the saved and running values
 */
function authValues(input: SettingsInput): { saved: string; running: string } {
  const saved = input.authInvalid ? 'invalid' : SPECS.authToken.saved(input.file)
  return { saved, running: onOff(input.authOn) }
}

/**
 * Lists the settings as the view shows them.
 *
 * @param input - the config file, the running config and auth, and the overrides
 * @returns one row per setting, in {@link SETTING_KEYS} order
 */
export function settingRows(input: SettingsInput): SettingRow[] {
  return SETTING_KEYS.map((key) => {
    const spec = SPECS[key]
    const { saved, running } = rowValues(input, key)
    const override = input.overrides[key]
    return {
      key,
      label: spec.label,
      saved,
      ...(running === undefined || running === saved ? {} : { running }),
      ...(override === undefined ? {} : { override }),
      applies: SECTIONS[spec.section].applies
    }
  })
}

/**
 * Reads a setting's saved and running values. An empty `adminUi.publicUrl` follows the admin
 * listener's address, whatever holds its host and port (the file, or an env var): the address
 * shown is the running one, and only the host and port rows wait for a reload (#465 review), so
 * an env-held port no longer leaves this row pending forever.
 *
 * @param input - the config file, the running config and auth, and the overrides
 * @param key - the setting
 * @returns the value saved and the value running
 */
function rowValues(
  input: SettingsInput,
  key: SettingKey
): { readonly saved: string; readonly running: string | undefined } {
  const spec = SPECS[key]
  if (key === 'authToken') return authValues(input)
  if (key === 'adminPublicUrl' && input.file.adminUi.publicUrl === '') {
    return { saved: input.running.adminUi.publicUrl, running: undefined }
  }
  return { saved: spec.saved(input.file), running: spec.running?.(input.running) }
}

/**
 * Counts the settings a restart would change: saved, not running, and not held by a flag or env var.
 *
 * @param rows - the rows
 * @returns how many
 */
export function pendingRestart(rows: readonly SettingRow[]): number {
  return pendingRestartKeys(rows).length
}

/**
 * Lists the settings a restart would change: saved, not running, and not held by a flag or env var.
 *
 * @param rows - the rows
 * @returns their keys, in the order of the rows
 */
export function pendingRestartKeys(rows: readonly SettingRow[]): SettingKey[] {
  return rows
    .filter(
      (row) => row.applies === 'restart' && row.running !== undefined && row.override === undefined
    )
    .map((row) => row.key)
}

/**
 * Says whether a setting applies only when the server restarts.
 *
 * @param key - the setting
 * @returns whether a restart applies it
 */
export function appliesOnRestart(key: SettingKey): boolean {
  return SECTIONS[SPECS[key].section].applies === 'restart'
}

/**
 * Names a setting, for dialogs.
 *
 * @param key - the setting
 * @returns its label
 */
export function settingLabel(key: SettingKey): string {
  return SPECS[key].label
}

/**
 * Names the env var that sets a setting, for the Settings page to show beside a locked row.
 *
 * @param key - the setting
 * @returns the env var, or `null` when no env var sets it
 */
export function settingEnv(key: SettingKey): string | null {
  return SPECS[key].env ?? null
}

/**
 * Names the command-line flag that sets a setting, for the Settings page's provenance tags.
 *
 * @param key - the setting
 * @returns the flag, such as `--port`, or `null` when no flag sets it
 */
export function settingFlag(key: SettingKey): string | null {
  return SPECS[key].flag ?? null
}

/**
 * Shows a setting's value in a config file, as the Settings view shows it: for the record of
 * changes. Proxy auth shows on or off, never the token.
 *
 * @param file - the config file
 * @param key - the setting
 * @returns the value as shown
 */
export function savedText(file: ProxyConfig, key: SettingKey): string {
  return SPECS[key].saved(file)
}

/**
 * Says which group a setting is listed in.
 *
 * @param key - the setting
 * @returns its group
 */
export function settingSection(key: SettingKey): Section {
  return SPECS[key].section
}

/**
 * Says what a setting is for, in one or two sentences.
 *
 * @param key - the setting
 * @returns its help
 */
export function settingHelp(key: SettingKey): string {
  return SPECS[key].help
}

/**
 * Names a group and says when its settings apply.
 *
 * @param section - the group
 * @returns its heading and its note
 */
export function sectionHeading(section: Section): { title: string; note: string } {
  const { title, applies } = SECTIONS[section]
  return { title, note: APPLIES_NOTE[applies] }
}
