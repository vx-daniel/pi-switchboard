/**
 * One setting's row on the Settings page (#367, #436, #445): its name and value, where the value
 * comes from, whether it waits for a reload and whether it is changed from its default, and, for an
 * editor, its control. A flag or env var locks the row and names the env var that sets it.
 *
 * @packageDocumentation
 */

import type { Setting } from '@proxy/admin/web/api'
import { ProxyAuthActions } from '@proxy/admin/web/proxy-auth-actions'
import { settingRowId } from '@proxy/admin/web/router'
import {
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
 * The badges that say where a setting's value comes from and what state it is in: its source, a
 * wait for a reload, the flag or env var that sets it, and a change from the shipped default.
 *
 * @param tags - the setting
 * @param tags.setting - the setting
 * @returns the badges
 */
function Provenance(tags: { readonly setting: Setting }): ReactElement {
  const { setting } = tags
  // A flag or env var holds it: the file's value isn't what runs, so "changed" would mislead.
  const changed =
    isChangedFromDefault(setting) &&
    setting.input.kind !== 'token' &&
    setting.override === undefined
  return (
    <>
      <span className="badge badge-outline badge-sm">{setting.source}</span>
      {isWaitingForReload(setting) ? (
        <span
          className="badge badge-warning badge-sm"
          title={`The proxy runs ${setting.running ?? ''}; the saved value applies on a reload.`}
        >
          waiting for reload
        </span>
      ) : null}
      {setting.override === undefined ? null : (
        <span
          className="badge badge-warning badge-soft badge-sm"
          title="It wins over the config file, so an edit here would change nothing."
        >
          set by {setting.override}
        </span>
      )}
      {setting.source !== 'flag' || setting.env === null ? null : (
        <span
          className="badge badge-ghost badge-sm font-mono"
          title="The other place it can be set: the flag wins over it."
        >
          env {setting.env}
        </span>
      )}
      {changed ? (
        <span
          className="badge badge-ghost badge-sm"
          title={`The default is ${JSON.stringify(setting.defaultValue)}.`}
        >
          changed from default
        </span>
      ) : null}
    </>
  )
}

/**
 * What an editor may do to a setting: its control and, when it is changed from its default, a way
 * back to the default; or, when a flag or env var holds it, the env var that names where to change it.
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
      <span className="text-sm text-base-content/60">
        Locked: {setting.override} sets it, so the admin UI can't change it. Change it there, then
        restart.
      </span>
    )
  }
  if (setting.input.kind === 'token') {
    return (
      <ProxyAuthActions
        on={(setting.running ?? setting.saved) === 'on'}
        beyondLoopback={setting.input.beyondLoopback}
      />
    )
  }
  const resettable = isChangedFromDefault(setting)
  return (
    <div className="flex flex-wrap items-center gap-2">
      {/* Keyed by the saved value: the text, number and list controls keep a draft, which a reset
          from outside them would otherwise leave showing the old value. */}
      <Control key={JSON.stringify(setting.value)} setting={setting} save={save} busy={busy} />
      {resettable ? (
        <button
          type="button"
          className="btn btn-ghost btn-xs"
          disabled={busy}
          onClick={() => {
            save(setting.defaultValue)
          }}
        >
          Reset to default
        </button>
      ) : null}
    </div>
  )
}

/**
 * One setting: its name, value, badges, help and, for an editor, its control.
 *
 * @param row - the setting and the edit
 * @param row.setting - the setting
 * @param row.editor - whether the operator may change it
 * @param row.save - saves a new value
 * @param row.busy - whether a save is under way
 * @param row.error - why the last save of this setting was refused, if it was
 * @param row.named - whether the address names it (`#/settings/{key}`), which marks the row
 * @returns the row
 */
export function SettingRow(row: {
  readonly setting: Setting
  readonly editor: boolean
  readonly save: (value: unknown) => void
  readonly busy: boolean
  readonly error: string | undefined
  readonly named: boolean
}): ReactElement {
  const { setting } = row
  return (
    <div
      id={settingRowId(setting.key)}
      tabIndex={-1}
      aria-current={row.named ? 'location' : undefined}
      className="flex flex-col gap-1 rounded-field border-b border-base-300 py-3 outline-none last:border-b-0 aria-[current]:bg-primary/10 aria-[current]:px-2"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{setting.label}</span>
        <span className="font-mono text-sm">{setting.saved}</span>
        <Provenance setting={setting} />
      </div>
      <p className="text-sm text-base-content/60">{setting.help}</p>
      {row.editor ? <RowEdit setting={setting} save={row.save} busy={row.busy} /> : null}
      {row.error === undefined ? null : (
        <div role="alert" className="alert alert-error alert-soft text-sm">
          {row.error}
        </div>
      )}
    </div>
  )
}
