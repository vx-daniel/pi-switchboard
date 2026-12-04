/**
 * Where each setting's value comes from, for the admin UI's Settings page (#436): a flag, an env
 * var, the config file or the shipped default; the default itself; and the config file as the proxy
 * reads it, the token masked.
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

/** Where each setting sits in the file: top level, but for the two in `routing`. */
const FILE_PATHS: Readonly<Partial<Record<SettingKey, readonly string[]>>> = {
  reserve: ['routing', 'reserve'],
  loginFallbackOn: ['routing', 'logins', 'fallbackOn']
}

/** What the file view shows for a token, which never leaves the console. */
const TOKEN_SET = '•••• (set in the console)'
/** What the file view shows for a token that is not a string (#82). */
const TOKEN_INVALID = '(invalid: not a string; fix it in the console)'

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

/**
 * Shows the config file as the proxy reads it, every field, with the token masked.
 *
 * @param file - the file, normalized
 * @param authInvalid - whether the file's `authToken` is not a string
 * @returns the fields, in the file's order
 */
export function configFileView(file: ProxyConfig, authInvalid: boolean): Record<string, unknown> {
  let token = ''
  if (authInvalid) token = TOKEN_INVALID
  else if (file.authToken !== '') token = TOKEN_SET
  return { ...file, authToken: token }
}
