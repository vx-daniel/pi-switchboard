/**
 * The Settings page (#367, phase 2): `proxy-config.json`'s settings, grouped as the console's
 * Settings view groups them. An editor changes them here; a viewer only reads them. Proxy auth
 * shows whether it is on; an editor makes a new token or turns it off in its row (#430).
 * Each setting says where its value comes from (#436): a flag or env var locks it, and one changed
 * from its default can be put back; the file itself shows at the foot, the token masked.
 *
 * @packageDocumentation
 */

import {
  ApiError,
  putSetting,
  type Reloaded,
  reloadProxy,
  type Setting,
  type Settings
} from '@proxy/admin/web/api'
import { Loaded } from '@proxy/admin/web/loaded'
import { ProxyAuthActions } from '@proxy/admin/web/proxy-auth-actions'
import { SETTINGS_KEY, useSettings } from '@proxy/admin/web/queries'
import { type PageView, settingRowId, useHashDetail } from '@proxy/admin/web/router'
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
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type ReactElement, useEffect } from 'react'

/** The sections, in the console's order, with their headings. */
const SECTIONS = [
  { id: 'server', title: 'Server' },
  { id: 'features', title: 'Features' },
  { id: 'auth', title: 'Proxy auth' },
  { id: 'models', title: 'Models' },
  { id: 'routing', title: 'Routing' },
  { id: 'admin', title: 'Admin UI' }
] as const

/** When a section's settings apply, as the page says it. */
const APPLIES = {
  live: 'applies to the next request',
  restart: 'applies on a reload'
} as const

/** Asked before the proxy reloads: what it does to requests in flight. */
const RELOAD_QUESTION =
  'Reload the proxy now? It applies every saved setting. Requests in flight finish on the old config first.'

/** A change to send: the setting, the value, and whether the operator confirmed it. */
interface Change {
  readonly key: string
  readonly value: unknown
  readonly confirm: boolean
}

/**
 * The control an editor changes a setting with.
 *
 * @param edit - the setting, and how to save it
 * @param edit.setting - the setting
 * @param edit.save - saves a new value
 * @param edit.busy - whether a save is under way
 * @returns the control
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
      // A token's actions are the row's own, given by RowEdit: no control here.
      return null
  }
}

/**
 * Says where a setting's value comes from: the flag or env var that holds it, the running value a
 * restart would change, and whether the file changed it from its default.
 *
 * @param tags - the setting
 * @param tags.setting - the setting
 * @returns the tags
 */
function Provenance(tags: { readonly setting: Setting }): ReactElement {
  const { setting } = tags
  // A flag or env var holds it: the file's value isn't what runs, so "edited" would mislead.
  const edited =
    !setting.atDefault && setting.input.kind !== 'token' && setting.override === undefined
  return (
    <>
      {setting.running === undefined ? null : (
        <span className="badge badge-warning badge-sm">running {setting.running}</span>
      )}
      {setting.override === undefined ? null : (
        <span
          className="badge badge-warning badge-soft badge-sm"
          title="It wins over the config file, so an edit here would change nothing."
        >
          set by {setting.override}
        </span>
      )}
      {edited ? (
        <span
          className="badge badge-ghost badge-sm"
          title={`The default is ${JSON.stringify(setting.defaultValue)}.`}
        >
          edited
        </span>
      ) : null}
      {setting.source === 'default' ? (
        <span className="text-xs text-base-content/50">default</span>
      ) : null}
    </>
  )
}

/**
 * What an editor may do to a setting: its control and, when it was changed, a way back to the
 * default; or, when a flag or env var holds it, where to change it instead.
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
  const resettable = !setting.atDefault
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
 * One setting: its name, value, where it comes from, its help and, for an editor, its control.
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
function SettingRow(row: {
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

/** What the reload bar's reload and its result show. */
interface ReloadState {
  readonly busy: boolean
  /** Why the last reload was refused, if it was. */
  readonly failed: string | undefined
  /** What the last reload applied, once it has. */
  readonly done: Reloaded | undefined
  readonly onReload: () => void
}

/**
 * The reload bar (#429): while saved settings wait for a reload, says how many and, for an editor,
 * reloads with a confirm; then says what the last reload applied, or why it refused.
 *
 * @param bar - the count, whether an editor may reload, and the reload's state
 * @param bar.pending - the saved settings not running yet
 * @param bar.editor - whether the operator may reload
 * @param bar.reload - the reload's state
 * @returns the bar
 */
function ReloadBar(bar: {
  readonly pending: number
  readonly editor: boolean
  readonly reload: ReloadState
}): ReactElement | null {
  const { pending, editor, reload } = bar
  const adminMoved =
    reload.done !== undefined && reload.done.adminAddress !== window.location.origin
  return (
    <div className="flex flex-col gap-2">
      {pending === 0 ? null : (
        <div role="alert" className="alert alert-warning alert-soft flex-wrap">
          <span>
            {pending} saved {pending === 1 ? 'setting waits' : 'settings wait'} for a reload.
          </span>
          {editor ? (
            <button
              type="button"
              className="btn btn-sm"
              disabled={reload.busy}
              onClick={reload.onReload}
            >
              Reload now
            </button>
          ) : (
            <span className="text-sm">Only an editor may reload.</span>
          )}
        </div>
      )}
      {reload.failed === undefined ? null : (
        <div role="alert" className="alert alert-error alert-soft text-sm">
          {reload.failed}
        </div>
      )}
      {reload.done === undefined || reload.failed !== undefined ? null : (
        <div role="status" className="alert alert-success alert-soft text-sm">
          <span>
            Reloaded. Applied:{' '}
            <span className="font-mono">
              {reload.done.applied.length === 0 ? 'nothing new' : reload.done.applied.join(', ')}
            </span>
            .
          </span>
          {adminMoved ? (
            <span>
              The admin UI moved: open{' '}
              <a className="link" href={reload.done.adminAddress}>
                {reload.done.adminAddress}
              </a>
              .
            </span>
          ) : null}
        </div>
      )}
    </div>
  )
}

/**
 * What the Admin UI section says beside its rows: the owners, fixed here because only the
 * environment sets them (#428), and the address the admin UI is at after a restart.
 *
 * @param note - the owners and the address
 * @param note.owners - the owners' logins
 * @param note.address - the address after a restart
 * @returns the note
 */
function AdminNote(note: {
  readonly owners: readonly string[]
  readonly address: string
}): ReactElement {
  return (
    <div className="flex flex-col gap-1 py-3 text-sm text-base-content/60">
      <p>
        Owners, from PI_SWITCHBOARD_ADMIN_OWNERS:{' '}
        <span className="font-mono">
          {note.owners.length === 0 ? 'none' : note.owners.join(', ')}
        </span>
        . They are always editors, and only the environment changes them.
      </p>
      <p>
        After a reload the admin UI is at <span className="font-mono">{note.address}</span>.
      </p>
    </div>
  )
}

/** The config file view's indent: two spaces, narrower on the page than the file's tabs. */
const FILE_INDENT = 2

/**
 * Shows the config file as the proxy reads it, the token masked.
 *
 * @param view - the file
 * @param view.file - its fields; `null` without a usable file
 * @returns the section
 */
function ConfigFile(view: { readonly file: Record<string, unknown> | null }): ReactElement {
  return (
    <section aria-labelledby="config-file" className="rounded-box bg-base-100 px-4 py-2">
      <h2
        id="config-file"
        className="pt-2 text-xs font-semibold tracking-wider text-base-content/60"
      >
        CONFIG FILE · AS THE PROXY READS IT, THE TOKEN MASKED
      </h2>
      {view.file === null ? (
        <p className="py-2 text-sm text-base-content/60">
          There is no usable config file: pi-switchboard runs on its defaults.
        </p>
      ) : (
        <pre className="overflow-x-auto py-2 font-mono text-xs">
          {JSON.stringify(view.file, null, FILE_INDENT)}
        </pre>
      )}
    </section>
  )
}

/**
 * Shows the settings.
 *
 * @param view - the settings and what the operator may do
 * @param view.settings - the page's data
 * @param view.editor - whether the operator may change them
 * @param view.save - sends a change
 * @param view.saving - the setting being saved, if one is
 * @param view.failed - the setting whose last save was refused, and why
 * @returns the page's content
 */
function SettingsView(view: {
  readonly settings: Settings
  readonly editor: boolean
  readonly save: (change: Change) => void
  readonly saving: string | undefined
  readonly failed: { readonly key: string; readonly message: string } | undefined
  readonly reload: ReloadState
}): ReactElement {
  const { settings } = view
  const named = useHashDetail()
  // A jump to a setting (#438) brings its row into view once it is on the page; focus scrolls to
  // it and leaves the keyboard there.
  useEffect(() => {
    if (named !== undefined) document.getElementById(settingRowId(named))?.focus()
  }, [named])
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-base-content/60">
        Saved to <span className="font-mono">{settings.path}</span>
        {view.editor ? '' : ' · read only: only an editor may change them'}
      </p>
      {settings.fileProblem === null ? null : (
        <div role="alert" className="alert alert-error">
          proxy-config.json {settings.fileProblem}: fix or remove it first; nothing is saved over
          it.
        </div>
      )}
      <ReloadBar pending={settings.pendingRestart} editor={view.editor} reload={view.reload} />
      {SECTIONS.map((section) => {
        const rows = settings.settings.filter((setting) => setting.section === section.id)
        if (rows.length === 0) return null
        return (
          <section key={section.id} className="rounded-box bg-base-100 px-4 py-2">
            <h2 className="pt-2 text-xs font-semibold tracking-wider text-base-content/60">
              {section.title.toUpperCase()} · {APPLIES[rows[0]?.applies ?? 'live']}
            </h2>
            {rows.map((setting) => (
              <SettingRow
                key={setting.key}
                setting={setting}
                editor={view.editor}
                busy={view.saving === setting.key}
                error={view.failed?.key === setting.key ? view.failed.message : undefined}
                named={named === setting.key}
                save={(value) => {
                  view.save({ key: setting.key, value, confirm: false })
                }}
              />
            ))}
            {section.id === 'admin' ? (
              <AdminNote owners={settings.owners} address={settings.adminAddress} />
            ) : null}
          </section>
        )
      })}
      {settings.fileProblem === null ? <ConfigFile file={settings.configFile} /> : null}
    </div>
  )
}

/**
 * Says whether a refusal asks the operator to confirm the change: only an unconfirmed one does.
 *
 * @param error - why the change failed
 * @param change - the change
 * @returns whether to ask them
 */
function asksToConfirm(error: Error, change: Change): boolean {
  return error instanceof ApiError && error.code === 'confirm_required' && !change.confirm
}

/**
 * The Settings page.
 *
 * @param page - who is signed in, as every page is given it
 * @returns the page
 */
export function SettingsPage(page: PageView): ReactElement {
  const queryClient = useQueryClient()
  const query = useSettings()
  // A reload (#429) answers with what it applied; the page then reads the settings again, so the
  // bar goes once nothing waits.
  const reloadMutation = useMutation({
    mutationFn: reloadProxy,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: SETTINGS_KEY })
  })
  const reload: ReloadState = {
    busy: reloadMutation.isPending,
    failed: reloadMutation.error instanceof ApiError ? reloadMutation.error.message : undefined,
    done: reloadMutation.data,
    onReload: () => {
      if (window.confirm(RELOAD_QUESTION)) reloadMutation.mutate()
    }
  }
  const mutation = useMutation({
    mutationFn: (change: Change) => putSetting(change.key, change.value, change.confirm),
    onSuccess: (settings) => {
      queryClient.setQueryData(SETTINGS_KEY, settings)
    },
    onError: (error, change) => {
      // The proxy asks before listening beyond this machine with auth off, as the console does.
      // Asked once: a confirmed change it still refuses shows its refusal instead.
      if (asksToConfirm(error, change) && window.confirm(error.message)) {
        mutation.mutate({ ...change, confirm: true })
      }
    }
  })
  const { error, variables } = mutation
  const failed =
    error instanceof ApiError && variables !== undefined && !asksToConfirm(error, variables)
      ? { key: variables.key, message: error.message }
      : undefined
  return (
    <Loaded query={query}>
      {(settings) => (
        <SettingsView
          settings={settings}
          editor={page.editor}
          save={(change) => {
            mutation.mutate(change)
          }}
          saving={mutation.isPending ? mutation.variables.key : undefined}
          failed={failed}
          reload={reload}
        />
      )}
    </Loaded>
  )
}
