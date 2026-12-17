/**
 * Where each setting's value comes from, for the admin UI's Settings page (#436): a flag, an env
 * var, the config file or the shipped default; the default itself; and the config file as the proxy
 * reads it, its secrets masked (the token, and the usage export's header values, #424).
 *
 * @remarks
 * A flag or env var wins over the file, so the page locks a setting one holds and the write is
 * refused: an edit there would change nothing. "The file" means the file names the setting, even
 * at its default value; a setting it leaves out runs at the default.
 *
 * @packageDocumentation
 */

import { DEFAULT_CONFIG, type ProxyConfig } from '@proxy/config/schema'
import type { SettingKey, SettingOverrides } from '@proxy/config/settings'
import { isRecord } from '@proxy/utils/guards'

/** Where a setting's running value comes from. */
export type SettingSource = 'flag' | 'env' | 'file' | 'default'

/** Where each setting sits in the file: top level, but for the routing and admin UI sections. */
const FILE_PATHS: Readonly<Partial<Record<SettingKey, readonly string[]>>> = {
  reserve: ['routing', 'reserve'],
  loginFallbackOn: ['routing', 'logins', 'fallbackOn'],
  loginStrategy: ['routing', 'logins', 'strategy'],
  adminEditors: ['adminUi', 'editors'],
  adminViewers: ['adminUi', 'viewers'],
  adminHost: ['adminUi', 'host'],
  adminPort: ['adminUi', 'port'],
  adminPublicUrl: ['adminUi', 'publicUrl']
}

/** What the file view shows for a token: that one is set, never the token. */
const TOKEN_SET = '•••• (set)'
/** What the file view shows for a token that is not a string (#82). */
const TOKEN_INVALID = '(invalid: not a string; set a new token to replace it)'

/**
 * Reads the value an editor changes, as a config holds it.
 *
 * @param config - the config: the file's, or the defaults
 * @param key - the setting
 * @returns the value; `null` for proxy auth, whose token is never sent
 */
export function settingValue(config: ProxyConfig, key: SettingKey): unknown {
  if (key === 'authToken') return null
  if (key === 'reserve') return config.routing.reserve
  if (key === 'loginFallbackOn') return config.routing.logins.fallbackOn
  if (key === 'loginStrategy') return config.routing.logins.strategy
  if (key === 'adminEditors') return config.adminUi.editors
  if (key === 'adminViewers') return config.adminUi.viewers
  if (key === 'adminHost') return config.adminUi.host
  if (key === 'adminPort') return config.adminUi.port
  if (key === 'adminPublicUrl') return config.adminUi.publicUrl
  return config[key]
}

/**
 * Reads a setting's shipped default, as an editor would write it.
 *
 * @param key - the setting
 * @returns the default; `null` for proxy auth
 */
export function settingDefault(key: SettingKey): unknown {
  return settingValue(DEFAULT_CONFIG, key)
}

/**
 * Says whether the file, as parsed, names a setting.
 *
 * @param raw - the parsed file; `undefined` when there is none
 * @param key - the setting
 * @returns whether it is there
 */
function fileNames(raw: unknown, key: SettingKey): boolean {
  let node = raw
  for (const step of FILE_PATHS[key] ?? [key]) {
    if (!isRecord(node) || !(step in node)) return false
    node = node[step]
  }
  return true
}

/**
 * Says where a setting's running value comes from.
 *
 * @param key - the setting
 * @param raw - the parsed file; `undefined` when there is none
 * @param overrides - the flags and env vars that set settings
 * @returns its source
 */
export function settingSource(
  key: SettingKey,
  raw: unknown,
  overrides: SettingOverrides
): SettingSource {
  const override = overrides[key]
  if (override !== undefined) return override.startsWith('--') ? 'flag' : 'env'
  return fileNames(raw, key) ? 'file' : 'default'
}

/** What the file view shows for a usage-export header's value (#424): a collector's API key. */
const HEADER_SET = '•••• (set in the file)'

/** How the file view shows a field: as the file holds it, or through a mask. */
type FieldView = 'shown' | ((file: ProxyConfig, authInvalid: boolean) => unknown)

/**
 * Masks the proxy token: whether one is set, or that it is not a string.
 *
 * @param file - the file, normalized
 * @param authInvalid - whether the file's `authToken` is not a string
 * @returns what the view shows for it
 */
function maskedToken(file: ProxyConfig, authInvalid: boolean): string {
  if (authInvalid) return TOKEN_INVALID
  return file.authToken === '' ? '' : TOKEN_SET
}

/**
 * Masks the usage export's secrets: each header's value (its names stay), and an endpoint's query,
 * where a collector's key could sit too.
 *
 * @param file - the file, normalized
 * @returns what the view shows for the section; `undefined` when the export is off
 */
function maskedUsageExport(file: ProxyConfig): unknown {
  if (file.usageExport === undefined) return undefined
  const { endpoint, headers } = file.usageExport.otlp
  const url = new URL(endpoint)
  const shownEndpoint = url.search === '' ? endpoint : `${url.origin}${url.pathname}?••••`
  return {
    otlp: {
      endpoint: shownEndpoint,
      ...(headers === undefined
        ? {}
        : {
            headers: Object.fromEntries(
              Object.keys(headers).map((headerName) => [headerName, HEADER_SET])
            )
          })
    }
  }
}

/**
 * How the file view shows each field. Every field of the file is named, so one added later is
 * shown only once someone decides here whether it holds a secret (constitution III).
 */
const FIELD_VIEWS: Readonly<Record<keyof ProxyConfig, FieldView>> = {
  host: 'shown',
  port: 'shown',
  authToken: maskedToken,
  hostOriginGuard: 'shown',
  remoteImages: 'shown',
  docsUi: 'shown',
  responsesApi: 'shown',
  stats: 'shown',
  consoleLog: 'shown',
  maxBodySizeMb: 'shown',
  upstreamTimeoutSec: 'shown',
  defaultReasoningEffort: 'shown',
  unsupportedParams: 'shown',
  lifetime: 'shown',
  publicModelIdMode: 'shown',
  modelExposureMode: 'shown',
  customModels: 'shown',
  providerPrefixes: 'shown',
  aliases: 'shown',
  labels: 'shown',
  budgets: 'shown',
  logLevel: 'shown',
  routing: 'shown',
  zed: 'shown',
  adminUi: 'shown',
  credentialStore: 'shown',
  usageExport: maskedUsageExport
}

/**
 * Says whether a name is one of the file's fields.
 *
 * @param key - the name
 * @returns whether {@link FIELD_VIEWS} names it
 */
function isConfigField(key: string): key is keyof ProxyConfig {
  return Object.hasOwn(FIELD_VIEWS, key)
}

/**
 * Shows the config file as the proxy reads it, every field, with its secrets masked: the proxy
 * token and the usage export's header values.
 *
 * @param file - the file, normalized
 * @param authInvalid - whether the file's `authToken` is not a string
 * @returns the fields, in the schema's order; a section that is off is left out
 */
export function configFileView(file: ProxyConfig, authInvalid: boolean): Record<string, unknown> {
  const view: Record<string, unknown> = {}
  for (const key of Object.keys(FIELD_VIEWS)) {
    if (!isConfigField(key)) continue
    const field = FIELD_VIEWS[key]
    const value = field === 'shown' ? file[key] : field(file, authInvalid)
    if (value !== undefined) view[key] = value
  }
  return view
}
