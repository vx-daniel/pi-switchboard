/**
 * One setting's row on the Settings page (#367, #436, #445): its icon in its section's tone, its
 * name and key, its help, the tags that say where its value comes from and what state it is in,
 * and on the right its control for an editor or its value otherwise. The value shown is what runs:
 * when a flag or env var holds the setting, that is the running value, not the file's.
 *
 * @packageDocumentation
 */

import type { Setting } from '@proxy/admin/web/api'
import type { IconName } from '@proxy/admin/web/icons'
import { type Tone, ToneIcon } from '@proxy/admin/web/kit'
import { ProxyAuthActions } from '@proxy/admin/web/proxy-auth-actions'
import { settingRowId } from '@proxy/admin/web/router'
import {
  LONG_LIST_OPTIONS,
  ChoiceControl,
  IntControl,
  LoginsControl,
  ManyControl,
  PrefixesControl,
  SharesControl,
  SwitchControl,
  TextControl
} from '@proxy/admin/web/setting-controls'
import { isChangedFromDefault, isWaitingForReload } from '@proxy/admin/web/settings-filter'
import type { ReactElement } from 'react'

/** The icon a setting shows when its section's icon would not say what it is. */
const SETTING_ICONS: Readonly<Record<string, IconName>> = {
  host: 'globe',
  port: 'plug',
  hostOriginGuard: 'shield',
  maxBodySizeMb: 'box',
  upstreamTimeoutSec: 'clock',
  logLevel: 'list',
  lifetime: 'clock',
  remoteImages: 'file',
  responsesApi: 'box',
  docsUi: 'book',
  stats: 'chart',
  consoleLog: 'file',
  defaultReasoningEffort: 'cpu',
  unsupportedParams: 'shield',
  authToken: 'key',
  publicModelIdMode: 'eye',
  modelExposureMode: 'list',
  customModels: 'list',
  providerPrefixes: 'tag',
  reserve: 'sliders',
  loginFallbackOn: 'refresh',
  loginStrategy: 'sliders',
  adminEnabled: 'power',
  adminHost: 'globe',
  adminPort: 'plug',
  adminPublicUrl: 'link',
  githubUrl: 'link',
  adminEditors: 'users',
  adminViewers: 'users'
}

/** A row's frame by its state: a saved value waiting for a reload, one edited, or neither. */
const ROW_STATE = {
  waiting: 'my-1 rounded-field border border-warning/60 bg-warning/5 px-3',
  edited: 'my-1 rounded-field border border-primary/55 bg-primary/5 px-3',
  plain: 'border-b border-line/50 last:border-b-0'
} as const

/**
 * The state a row's frame shows: waiting for a reload wins over edited, and a row in neither is plain.
 *
 * @param setting - the setting
 * @returns the state, which picks the row's frame in `ROW_STATE`
 */
function rowState(setting: Setting): keyof typeof ROW_STATE {
  if (isWaitingForReload(setting)) return 'waiting'
  if (isEditedRow(setting)) return 'edited'
  return 'plain'
}

/**
 * Says whether a setting is marked as edited: changed from its default in the file. Proxy auth is
 * left out (its actions say on or off), and so is a setting a flag or env var holds, whose file
 * value is not what runs.
 *
 * @param setting - the setting
 * @returns whether its row is marked as edited
 */
export function isEditedRow(setting: Setting): boolean {
  return (
    isChangedFromDefault(setting) &&
    setting.input.kind !== 'token' &&
    setting.override === undefined
  )
}

/**
 * The value a row shows: what runs when a flag or env var holds the setting, else what the file
 * saves (a saved value that waits for a reload says what runs in its own tag).
 *
 * @param setting - the setting
 * @returns the value as shown
 */
function shownValue(setting: Setting): string {
  return setting.override === undefined ? setting.saved : (setting.running ?? setting.saved)
}

/**
 * The flag and env var that can set a setting, as its tag names them: the flag, then the env var,
 * each only when the setting has one. The tag shows them whether or not one holds the setting.
 *
 * @param setting - the setting
 * @returns the names, in the order the tag shows them
 */
function sourceNames(setting: Setting): string[] {
  const names: string[] = []
  if (setting.flag !== null) names.push(setting.flag)
  if (setting.env !== null && setting.env !== setting.flag) names.push(setting.env)
  return names
}

/**
 * The control an editor changes a setting with.
 *
 * @param edit - the setting, and how to save it
 * @param edit.setting - the setting
 * @param edit.save - saves a new value
 * @param edit.busy - whether a save is under way
 * @returns the control, or `null` for proxy auth, whose actions the row gives
 */
function Control(edit: {
  readonly setting: Setting
  readonly save: (value: unknown) => void
  readonly busy: boolean
}): ReactElement | null {
  const { setting, save, busy } = edit
  const { input } = setting
  switch (input.kind) {
    case 'text':
      return <TextControl setting={{ ...setting, input }} save={save} busy={busy} />
    case 'int':
      return <IntControl setting={{ ...setting, input }} save={save} busy={busy} />
    case 'switch':
      return <SwitchControl setting={{ ...setting, input }} save={save} busy={busy} />
    case 'choice':
      return <ChoiceControl setting={{ ...setting, input }} save={save} busy={busy} />
    case 'many':
      return <ManyControl setting={{ ...setting, input }} save={save} busy={busy} />
    case 'prefixes':
      return <PrefixesControl setting={{ ...setting, input }} save={save} busy={busy} />
    case 'shares':
      return <SharesControl setting={{ ...setting, input }} save={save} busy={busy} />
    case 'logins':
      return <LoginsControl setting={{ ...setting, input }} save={save} busy={busy} />
    case 'token':
    default:
      return null
  }
}

/**
 * The value a row shows, as text: what runs.
 *
 * @param value - the setting
 * @param value.setting - the setting
 * @returns the value
 */
function ValueText(value: { readonly setting: Setting }): ReactElement {
  return <span className="font-mono text-sm">{shownValue(value.setting)}</span>
}

/**
 * The tags that say where a setting's value comes from and what state it is in: when it applies,
 * the flag and env var that can set it, whether one holds it, whether it waits for a reload and
 * whether it is changed from its default.
 *
 * @param tags - the setting
 * @param tags.setting - the setting
 * @returns the tags
 */
function Provenance(tags: { readonly setting: Setting }): ReactElement {
  const { setting } = tags
  const names = sourceNames(setting)
  return (
    <div className="flex flex-wrap gap-1.5">
      <span className="badge badge-ghost badge-sm font-id">
        {setting.applies === 'restart' ? 'restart' : 'next request'}
      </span>
      {names.length === 0 ? null : (
        <span className="badge badge-sm border-line bg-raise font-mono">{names.join(' · ')}</span>
      )}
      {setting.override === undefined ? null : (
        <span className="badge badge-warning badge-soft badge-sm">set by {setting.override}</span>
      )}
      {isWaitingForReload(setting) ? (
        <span
          className="badge badge-warning badge-sm"
          title={`The proxy runs ${setting.running ?? ''}; the saved value applies on a reload.`}
        >
          waiting for reload
        </span>
      ) : null}
      {isEditedRow(setting) ? (
        <span
          className="badge badge-info badge-soft badge-sm"
          title={`The default is ${JSON.stringify(setting.defaultValue)}.`}
        >
          changed from default
        </span>
      ) : null}
    </div>
  )
}

/**
 * What an editor may do to a setting: its control and, when it is changed from its default, a way
 * back to the default; for proxy auth, its actions; or, when a flag or env var holds it, its value
 * and the note that says where to change it.
 *
 * @param edit - the setting, and how to save it
 * @param edit.setting - the setting
 * @param edit.save - saves a new value
 * @param edit.busy - whether a save is under way
 * @returns the editor's part of the row
 */
function RowEdit(edit: {
  readonly setting: Setting
  readonly save: (value: unknown) => void
  readonly busy: boolean
}): ReactElement {
  const { setting, save, busy } = edit
  if (setting.override !== undefined) {
    return (
      <div className="flex max-w-xs flex-col items-end gap-1 text-right">
        <ValueText setting={setting} />
        <span className="text-xs text-base-content/60">
          Locked: {setting.override} sets it, so the admin UI can't change it. Change it there, then
          restart.
        </span>
      </div>
    )
  }
  if (setting.input.kind === 'token') {
    return (
      <>
        <ValueText setting={setting} />
        <ProxyAuthActions
          on={(setting.running ?? setting.saved) === 'on'}
          beyondLoopback={setting.input.beyondLoopback}
        />
      </>
    )
  }
  return (
    <>
      {/* Keyed by the saved value: the text, number and list controls keep a draft, which a reset
          from outside them would otherwise leave showing the old value. */}
      <Control key={JSON.stringify(setting.value)} setting={setting} save={save} busy={busy} />
      {isChangedFromDefault(setting) ? (
        <button
          type="button"
          className="btn btn-ghost btn-xs"
          aria-label="Reset to default"
          title="Reset to default"
          disabled={busy}
          onClick={() => {
            save(setting.defaultValue)
          }}
        >
          Default
        </button>
      ) : null}
    </>
  )
}

/**
 * One setting: its icon, name and key, help, tags and, on the right, its control for an editor or
 * its value.
 *
 * @param row - the setting and the edit
 * @param row.setting - the setting
 * @param row.editor - whether the operator may change it
 * @param row.save - saves a new value
 * @param row.busy - whether a save is under way
 * @param row.error - why the last save of this setting was refused, if it was
 * @param row.named - whether the address names it (`#/settings/{key}`), which marks the row
 * @param row.tone - the section's tone
 * @param row.icon - the section's icon, for a setting with none of its own
 * @returns the row
 */
export function SettingRow(row: {
  readonly setting: Setting
  readonly editor: boolean
  readonly save: (value: unknown) => void
  readonly busy: boolean
  readonly error: string | undefined
  readonly named: boolean
  readonly tone: Tone
  readonly icon: IconName
}): ReactElement {
  const { setting } = row
  const state = rowState(setting)
  // A list of many options takes a row of its own: its control sits under the label, full width.
  const wide = setting.input.kind === 'many' && setting.input.options.length > LONG_LIST_OPTIONS
  return (
    <div
      id={settingRowId(setting.key)}
      tabIndex={-1}
      aria-current={row.named ? 'location' : undefined}
      className={`grid items-start gap-x-3 gap-y-2 py-3.5 outline-none aria-[current]:rounded-field aria-[current]:bg-primary/10 aria-[current]:px-3 aria-[current]:ring-1 aria-[current]:ring-primary/60 ${wide ? 'grid-cols-[auto_minmax(0,1fr)]' : 'grid-cols-[auto_minmax(0,1fr)_auto]'} ${ROW_STATE[state]}`}
    >
      <span className={wide ? 'row-span-2 -mt-0.5' : '-mt-0.5'}>
        <ToneIcon
          icon={SETTING_ICONS[setting.key] ?? row.icon}
          tone={row.error === undefined ? row.tone : 'red'}
        />
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <p>
          <span className="font-semibold">{setting.label}</span>
          <span className="ml-1.5 font-mono text-[11px] text-base-content/60">{setting.key}</span>
        </p>
        <p className="text-[12.5px] leading-relaxed text-base-content/60">{setting.help}</p>
        <Provenance setting={setting} />
        {row.error === undefined ? null : (
          <div role="alert" className="alert alert-error alert-soft text-sm">
            {row.error}
          </div>
        )}
      </div>
      <div className={`flex flex-wrap items-center gap-2 ${wide ? 'col-start-2' : 'justify-end'}`}>
        {row.editor ? (
          <RowEdit setting={setting} save={row.save} busy={row.busy} />
        ) : (
          <ValueText setting={setting} />
        )}
      </div>
    </div>
  )
}
