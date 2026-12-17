/**
 * The admin UI's Settings page (#367, phase 2): the settings as the console lists them
 * (`src/config/settings.ts`), each with the value an editor changes and the kind of input it takes,
 * and the one write an editor makes, saved to `proxy-config.json` and logged for audit.
 *
 * @remarks
 * Writes are checked by `src/config/setting-writes.ts` with the schemas the file is loaded with.
 * Proxy auth is shown (on or off, never the token). An editor makes a token, or turns auth off,
 * with the Proxy auth row's own routes (`src/admin/proxy-token.ts`, #430), never by typing one
 * (constitution III). A file that can't be read or parsed is never written
 * over, as in the console. The audit line names the operator, the setting and its value before and
 * after, as the Settings view shows values, so it never holds a token.
 *
 * @packageDocumentation
 */

import { getLogLevels } from '@logtape/logtape'
import { recordChange } from '@proxy/activity/trail'
import { adminWriteRefusal } from '@proxy/admin/admin-ui-settings'
import {
  badRequest,
  fileUnusable,
  notFound,
  notWritten,
  type Refusal,
  refused,
  type WriteAnswer
} from '@proxy/admin/answers'
import type { AdminServerFacts } from '@proxy/admin/reads'
import {
  configFileView,
  settingDefault,
  type SettingSource,
  settingSource,
  settingValue
} from '@proxy/admin/setting-sources'
import { resolveAdminUi } from '@proxy/config/admin'
import { AdminUiConfigSchema } from '@proxy/config/admin-schema'
import { isLoopbackHost } from '@proxy/config/hosts'
import {
  configFileAuthTokenInvalid,
  configFileProblem,
  describeConfigFileProblem,
  LoginFailureClassSchema,
  LoginStrategySchema,
  getConfigPath,
  intBounds,
  loadConfigFromFile,
  ModelExposureModeSchema,
  rawConfigFile,
  ProxyConfigSchema,
  PublicModelIdModeSchema,
  ReasoningEffortSchema,
  UnsupportedParamsSchema,
  saveConfigToFile
} from '@proxy/config/schema'
import { isWritableSetting, type WritableSetting, writeSetting } from '@proxy/config/setting-writes'
import {
  pendingRestart,
  type Section,
  SETTING_KEYS,
  type SettingKey,
  settingEnv,
  settingFlag,
  settingHelp,
  settingLabel,
  type SettingOverrides,
  type SettingRow,
  settingRows,
  savedText,
  settingSection
} from '@proxy/config/settings'
import { proxyLogger } from '@proxy/logging'
import { canonicalModelId } from '@proxy/pi/model-id'
import { getAvailableModels, getCredentialStatuses } from '@proxy/pi/registry'
import { HTTP_CONFLICT, HTTP_OK } from '@proxy/server/http-status'

/** Logger for the changes operators make. */
const auditLogger = proxyLogger('admin', 'audit')

/** The input a setting takes on the page. */
export type SettingInput =
  | { readonly kind: 'text' }
  | { readonly kind: 'int'; readonly min: number; readonly max: number }
  | { readonly kind: 'switch' }
  | { readonly kind: 'choice'; readonly options: readonly string[] }
  | { readonly kind: 'many'; readonly options: readonly string[] }
  | { readonly kind: 'prefixes'; readonly options: readonly string[] }
  | { readonly kind: 'shares'; readonly options: readonly string[] }
  | { readonly kind: 'logins' }
  | { readonly kind: 'token'; readonly beyondLoopback: boolean }

/** One setting on the page. */
export interface SettingEntry extends SettingRow {
  readonly section: Section
  readonly help: string
  /** The value an editor changes, as the file holds it; `null` for proxy auth. */
  readonly value: unknown
  /** Where the running value comes from; a flag or env var names itself in `override`. */
  readonly source: SettingSource
  /** The shipped default, as an editor would write it; `null` for proxy auth. */
  readonly defaultValue: unknown
  /** Whether the file's value is the default. */
  readonly atDefault: boolean
  readonly input: SettingInput
  /** The env var that sets it, which the Settings page names beside a locked row; `null` if none does. */
  readonly env: string | null
  /** The command-line flag that sets it, named in the row's provenance; `null` if none does. */
  readonly flag: string | null
}

/** The Settings page's data. */
export interface SettingsSnapshot {
  /** Where the settings are saved. */
  readonly path: string
  /** Why the file can't be used, so nothing is written over it; `null` when it can. */
  readonly fileProblem: string | null
  readonly settings: readonly SettingEntry[]
  /** Settings saved but not running, which a restart would apply. */
  readonly pendingRestart: number
  /** The owners (#428): editors whatever the lists say; from the environment, shown, never written. */
  readonly owners: readonly string[]
  /** The address the admin UI is at after a restart, which the admin address setting names. */
  readonly adminAddress: string
  /** Whether the admin listener is on, read-only on the page: only the config file changes it. */
  readonly adminEnabled: boolean
  /** The GitHub address the admin UI signs in with, read-only on the page (#428). */
  readonly githubUrl: string
  /**
   * Whether editors may log a login in again here (#484), as the proxy runs: read-only on the page,
   * since only the config file or the environment changes it.
   */
  readonly allowLogin: boolean
  /** The file as the proxy reads it, every field, the token masked; `null` without a usable file. */
  readonly configFile: Record<string, unknown> | null
}

/** A write's answer: the page's data after it, or why it was refused. */
export type SettingAnswer = WriteAnswer<SettingsSnapshot>

/** The file's fields, whose schemas bound the numbers. */
const FIELDS = ProxyConfigSchema.shape

/** What the page's choices are drawn from now. */
interface Choices {
  readonly models: readonly string[]
  readonly providers: readonly string[]
  readonly logins: readonly string[]
}

/**
 * What an input may depend on: the choices, and whether the API listener binds beyond this machine.
 */
interface InputContext extends Choices {
  readonly beyondLoopback: boolean
}

/**
 * Reads what the settings' choices are drawn from: the available models, their providers, and the
 * logins pi has.
 *
 * @returns the choices
 */
async function readChoices(): Promise<Choices> {
  const available = getAvailableModels()
  const accounts = await getCredentialStatuses(false)
  return {
    models: [...new Set(available.map((model) => canonicalModelId(model)))].toSorted(),
    providers: [...new Set(available.map((model) => model.provider))].toSorted(),
    logins: accounts.map((account) => account.provider)
  }
}

/** A switch's input. */
const SWITCH_INPUT: SettingInput = { kind: 'switch' }

/** Each setting's input, from the choices drawn from the proxy's models and logins. */
const INPUTS: Readonly<Record<SettingKey, (context: InputContext) => SettingInput>> = {
  host: () => ({ kind: 'text' }),
  port: () => ({ kind: 'int', ...intBounds(FIELDS.port) }),
  maxBodySizeMb: () => ({ kind: 'int', ...intBounds(FIELDS.maxBodySizeMb) }),
  upstreamTimeoutSec: () => ({ kind: 'int', ...intBounds(FIELDS.upstreamTimeoutSec) }),
  hostOriginGuard: () => SWITCH_INPUT,
  remoteImages: () => SWITCH_INPUT,
  responsesApi: () => SWITCH_INPUT,
  docsUi: () => SWITCH_INPUT,
  stats: () => SWITCH_INPUT,
  consoleLog: () => SWITCH_INPUT,
  logLevel: () => ({ kind: 'choice', options: getLogLevels() }),
  defaultReasoningEffort: () => ({ kind: 'choice', options: ReasoningEffortSchema.options }),
  unsupportedParams: () => ({ kind: 'choice', options: UnsupportedParamsSchema.options }),
  publicModelIdMode: () => ({ kind: 'choice', options: PublicModelIdModeSchema.options }),
  modelExposureMode: () => ({ kind: 'choice', options: ModelExposureModeSchema.options }),
  customModels: (context) => ({ kind: 'many', options: context.models }),
  providerPrefixes: (context) => ({ kind: 'prefixes', options: context.providers }),
  reserve: (context) => ({ kind: 'shares', options: context.logins }),
  loginFallbackOn: () => ({ kind: 'many', options: LoginFailureClassSchema.options }),
  loginStrategy: () => ({ kind: 'choice', options: LoginStrategySchema.options }),
  adminEditors: () => ({ kind: 'logins' }),
  adminViewers: () => ({ kind: 'logins' }),
  adminHost: () => ({ kind: 'text' }),
  adminPort: () => ({ kind: 'int', ...intBounds(AdminUiConfigSchema.shape.port) }),
  adminPublicUrl: () => ({ kind: 'text' }),
  authToken: ({ beyondLoopback }) => ({ kind: 'token', beyondLoopback })
}

/**
 * Reads the Settings page's data.
 *
 * @param server - the API listener's running config and what overrides it
 * @returns the settings, with their values and inputs
 */
export async function settingsSnapshot(server: AdminServerFacts): Promise<SettingsSnapshot> {
  const problem = configFileProblem()
  const raw = rawConfigFile()
  const file = loadConfigFromFile()
  const admin = resolveAdminUi(file.adminUi, process.env)
  const authInvalid = configFileAuthTokenInvalid()
  const choices = await readChoices()
  const inputContext: InputContext = {
    ...choices,
    // The saved bind address counts too, unless a flag or env var holds the host: Turn off is
    // refused for either, so the page disables it for either (#466 review).
    beyondLoopback:
      !isLoopbackHost(server.running.host) ||
      (server.overrides.host === undefined && !isLoopbackHost(file.host))
  }
  const rows = settingRows({
    file,
    running: server.running,
    authOn: server.proxyAuth.current().kind === 'token',
    authInvalid,
    overrides: server.overrides
  })
  return {
    path: getConfigPath(),
    fileProblem: problem === undefined ? null : describeConfigFileProblem(problem),
    settings: rows.map((row) => {
      const value = settingValue(file, row.key)
      const defaultValue = settingDefault(row.key)
      return {
        ...row,
        section: settingSection(row.key),
        help: settingHelp(row.key),
        value,
        source: settingSource(row.key, raw, server.overrides),
        defaultValue,
        atDefault: JSON.stringify(value) === JSON.stringify(defaultValue),
        input: INPUTS[row.key](inputContext),
        env: settingEnv(row.key),
        flag: settingFlag(row.key)
      }
    }),
    pendingRestart: pendingRestart(rows),
    configFile: raw === undefined ? null : configFileView(file, authInvalid),
    owners: server.running.adminUi.owners,
    adminAddress: admin.publicUrl,
    adminEnabled: admin.enabled,
    githubUrl: admin.githubUrl,
    allowLogin: server.running.adminUi.allowLogin
  }
}

/** What a write sends. */
export interface SettingChange {
  /** The operator, an editor, for the audit line. */
  readonly login: string
  /** The listed team that admitted them, if one did: changing it is changing their own entry. */
  readonly team?: string | null
  readonly key: string
  readonly value: unknown
  /** Whether they confirmed listening beyond this machine with proxy auth off. */
  readonly confirmed: boolean
}

/**
 * Settings the admin UI never changes, with why (#428): a changed GitHub address lets whoever runs
 * it sign in as anyone, and turning the listener off leaves no way in.
 */
const NOT_FROM_ADMIN_UI: Readonly<Partial<Record<string, string>>> = {
  'adminUi.githubUrl':
    'adminUi.githubUrl is never changed from the admin UI: a changed address lets whoever runs it sign in as anyone. Change it in proxy-config.json.',
  'adminUi.enabled':
    'adminUi.enabled is never changed from the admin UI: turning the listener off leaves no way in. Change it in proxy-config.json.',
  'adminUi.allowLogin':
    'adminUi.allowLogin is never changed from the admin UI: a stolen session must not be able to turn on logging in from the web. Change it in proxy-config.json or PI_SWITCHBOARD_ADMIN_ALLOW_LOGIN.'
}

/**
 * Finds the setting a write names, if it is one a value can change: not proxy auth, and not one a
 * flag or env var sets, which wins over the file.
 *
 * @param key - the name sent
 * @param overrides - the flags and env vars that set settings
 * @returns the setting, or the answer refusing it
 */
function writableKey(key: string, overrides: SettingOverrides): WritableSetting | Refusal {
  const notFromAdminUi = Object.hasOwn(NOT_FROM_ADMIN_UI, key) ? NOT_FROM_ADMIN_UI[key] : undefined
  if (notFromAdminUi !== undefined) return badRequest('not_from_admin_ui', notFromAdminUi)
  const setting = SETTING_KEYS.find((candidate) => candidate === key)
  if (setting === undefined) return notFound('unknown_setting', `There is no setting ${key}.`)
  if (!isWritableSetting(setting)) {
    return badRequest(
      'use_token_route',
      'Proxy auth changes through its own route: the Proxy auth row, which makes a new token or turns auth off. A token typed in is never accepted.'
    )
  }
  const override = overrides[setting]
  if (override !== undefined) {
    return refused(
      HTTP_CONFLICT,
      'set_by_override',
      `${override} sets ${settingLabel(setting)}, and wins over the config file: change it there.`
    )
  }
  return setting
}

/**
 * Changes one setting for an editor: checks it, saves it, and logs who changed what. Only an
 * editor's request reaches it (`src/admin/api.ts` refuses a viewer's write).
 *
 * @param server - the running config and what overrides it
 * @param change - who, which setting and the value
 * @returns the page's data after the change, or why it was refused
 */
export async function changeSetting(
  server: AdminServerFacts,
  change: SettingChange
): Promise<SettingAnswer> {
  const key = writableKey(change.key, server.overrides)
  if (typeof key !== 'string') return key
  const unusable = fileUnusable()
  if (unusable !== undefined) return unusable
  const file = loadConfigFromFile()
  const written = writeSetting(file, key, change.value, {
    authOn: server.proxyAuth.current().kind === 'token',
    confirmed: change.confirmed
  })
  if (!written.ok) {
    return badRequest(
      written.code === 'confirm' ? 'confirm_required' : 'invalid_value',
      written.message
    )
  }
  if (JSON.stringify(written.file) !== JSON.stringify(file)) {
    const refusal = adminWriteRefusal(key, file, written.file, {
      login: change.login,
      team: change.team ?? null,
      confirmed: change.confirmed,
      env: process.env,
      ...(server.overrides.port === undefined ? {} : { heldApiPort: server.running.port })
    })
    if (refusal !== undefined) return refusal
    if (!saveConfigToFile(written.file)) return notWritten()
    const before = savedText(file, key)
    const after = savedText(written.file, key)
    auditLogger.info('{login} changed {setting} from {before} to {after}', {
      login: change.login,
      setting: key,
      before,
      after
    })
    recordChange({
      actor: change.login,
      surface: 'web',
      action: 'setting',
      target: key,
      before,
      after
    })
  }
  return { status: HTTP_OK, body: await settingsSnapshot(server) }
}
