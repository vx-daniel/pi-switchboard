/**
 * The Settings page (#367, phase 2, drawn after the mock #445): `proxy-config.json`'s settings,
 * grouped as the console's Settings view groups them. A sticky index of the sections sits beside
 * them, above them the summary chips and the filter, then one panel per section, the fields edited
 * elsewhere, and the config file. An editor changes the settings here; a viewer only reads them.
 * Each row is in `settings-rows.tsx`, the index in `settings-index.tsx`, the reload bar in
 * `settings-reload-bar.tsx`, and the Admin console facts in `settings-admin.tsx`.
 *
 * @packageDocumentation
 */

import {
  ApiError,
  putSetting,
  reloadProxy,
  type Setting,
  type Settings
} from '@proxy/admin/web/api'
import { CopyButton, Panel } from '@proxy/admin/web/kit'
import { Loaded } from '@proxy/admin/web/loaded'
import { SETTINGS_KEY, useSettings } from '@proxy/admin/web/queries'
import { type PageView, settingRowId, useHashDetail } from '@proxy/admin/web/router'
import { AdminFacts, AdminNote } from '@proxy/admin/web/settings-admin'
import { ELSEWHERE_FIELDS, ElsewhereSection } from '@proxy/admin/web/settings-elsewhere'
import {
  isChangedFromDefault,
  isWaitingForReload,
  matchesQuery,
  type SettingFilter,
  visibleSettings
} from '@proxy/admin/web/settings-filter'
import { SettingsFilterBar, SettingsSummary } from '@proxy/admin/web/settings-filter-bar'
import {
  type IndexEntry,
  jumpTo,
  SECTIONS,
  type SectionLook,
  SettingsIndex
} from '@proxy/admin/web/settings-index'
import { type ReloadState, ReloadBar } from '@proxy/admin/web/settings-reload-bar'
import { isEditedRow, SettingRow } from '@proxy/admin/web/settings-rows'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type ReactElement, useEffect, useState } from 'react'

/** Asked before the proxy reloads: what it does to requests in flight. */
const RELOAD_QUESTION =
  'Reload the proxy now? It applies every saved setting. Requests in flight finish on the old config first.'

/** The config file view's indent: two spaces, narrower on the page than the file's tabs. */
const FILE_INDENT = 2

/** The sections that hold settings: every section but the one that lists fields edited elsewhere. */
const SETTING_SECTIONS = SECTIONS.filter((look) => look.id !== 'elsewhere')

/** A change to send: the setting, the value, and whether the operator confirmed it. */
interface Change {
  readonly key: string
  readonly value: unknown
  readonly confirm: boolean
}

/** What every settings section needs to draw its rows. */
interface RowsView {
  /** Whether the operator may change them. */
  readonly editor: boolean
  /** The setting being saved, if one is. */
  readonly saving: string | undefined
  /** The setting whose last save was refused, and why. */
  readonly failed: { readonly key: string; readonly message: string } | undefined
  /** The setting the address names, if one is. */
  readonly named: string | undefined
  /** Sends a change. */
  readonly save: (change: Change) => void
}

/**
 * Shows the config file as the proxy reads it, the token masked, with a copy button.
 *
 * @param view - the file
 * @param view.file - its fields; `null` without a usable file
 * @returns the panel
 */
function ConfigFile(view: { readonly file: Record<string, unknown> | null }): ReactElement {
  const text = view.file === null ? null : JSON.stringify(view.file, null, FILE_INDENT)
  return (
    <div role="region" aria-label="Config file" id="settings-file" className="scroll-mt-4">
      <Panel
        icon="file"
        tone="slate"
        title="Config file"
        sub="what these settings write to proxy-config.json · every field, the token masked"
        actions={text === null ? undefined : <CopyButton text={text} label="config file" />}
      >
        {text === null ? (
          <p className="text-sm text-base-content/60">
            There is no usable config file: pi-switchboard runs on its defaults.
          </p>
        ) : (
          <pre className="max-h-[420px] overflow-auto rounded-box border border-line bg-base-300 p-3 font-mono text-xs">
            {text}
          </pre>
        )}
      </Panel>
    </div>
  )
}

/**
 * The section's tags in its panel's head: when its settings apply, and how many it shows.
 *
 * @param tags - the section's application and its row count
 * @param tags.applies - whether its settings apply on a reload or on the next request
 * @param tags.count - how many settings the page shows in it
 * @returns the tags
 */
function SectionTags(tags: {
  readonly applies: 'restart' | 'live'
  readonly count: number
}): ReactElement {
  return (
    <>
      <span className="badge badge-sm border-line bg-raise font-id">
        {tags.applies === 'restart' ? 'restart' : 'next request'}
      </span>
      <span className="badge badge-sm font-id">{tags.count}</span>
    </>
  )
}

/**
 * One section: its panel, with a row per setting the filter keeps, and for the Admin console its
 * facts and note.
 *
 * @param section - the section, its rows, the settings and what the rows do
 * @param section.look - the section
 * @param section.rows - the settings the filter keeps in it
 * @param section.settings - the page's data
 * @param section.view - what the rows need
 * @returns the section
 */
function SettingsSection(section: {
  readonly look: SectionLook
  readonly rows: readonly Setting[]
  readonly settings: Settings
  readonly view: RowsView
}): ReactElement {
  const { look, rows, settings, view } = section
  return (
    <div id={`settings-${look.id}`} className="scroll-mt-4">
      <Panel
        icon={look.icon}
        tone={look.tone}
        title={look.title}
        sub={look.sub}
        actions={<SectionTags applies={look.applies} count={rows.length} />}
      >
        {rows.map((setting) => (
          <SettingRow
            key={setting.key}
            setting={setting}
            tone={look.tone}
            icon={look.icon}
            editor={view.editor}
            busy={view.saving === setting.key}
            error={view.failed?.key === setting.key ? view.failed.message : undefined}
            named={view.named === setting.key}
            save={(value) => {
              view.save({ key: setting.key, value, confirm: false })
            }}
          />
        ))}
        {look.id === 'admin' ? (
          <>
            <AdminFacts
              enabled={settings.adminEnabled}
              githubUrl={settings.githubUrl}
              allowLogin={settings.allowLogin}
            />
            <AdminNote owners={settings.owners} address={settings.adminAddress} />
          </>
        ) : null}
      </Panel>
    </div>
  )
}

/**
 * The index's entries: each section's count, its waiting and edited settings, and whether the
 * filter keeps any of it.
 *
 * @param settings - the page's data
 * @param visible - the settings the filter keeps
 * @param elsewhere - how many fields edited elsewhere the filter keeps
 * @returns one entry per section, in order
 */
function indexEntries(
  settings: Settings,
  visible: readonly Setting[],
  elsewhere: number
): IndexEntry[] {
  return SECTIONS.map((look) => {
    if (look.id === 'elsewhere') {
      return {
        look,
        count: ELSEWHERE_FIELDS.length,
        waiting: 0,
        edited: 0,
        shown: elsewhere > 0
      }
    }
    const all = settings.settings.filter((setting) => setting.section === look.id)
    return {
      look,
      count: all.length,
      waiting: all.filter(isWaitingForReload).length,
      edited: all.filter(isEditedRow).length,
      shown: visible.some((setting) => setting.section === look.id)
    }
  })
}

/**
 * Shows the settings: the summary, the filter, the sections with their index, the block that links
 * elsewhere, and the file.
 *
 * @param view - the settings and what the operator may do
 * @param view.settings - the page's data
 * @param view.editor - whether the operator may change them
 * @param view.save - sends a change
 * @param view.saving - the setting being saved, if one is
 * @param view.failed - the setting whose last save was refused, and why
 * @param view.reload - the reload bar's state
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
  const [filter, setFilter] = useState<SettingFilter>({ query: '', offOnly: false })
  // A jump to a setting (#438) brings its row into view once it is on the page; focus scrolls to
  // it and leaves the keyboard there.
  useEffect(() => {
    if (named !== undefined) document.getElementById(settingRowId(named))?.focus()
  }, [named])
  const visible = visibleSettings(settings.settings, filter)
  // The fields edited elsewhere are not off their default, so "off default only" hides them.
  const elsewhere = filter.offOnly
    ? []
    : ELSEWHERE_FIELDS.filter((field) => matchesQuery(field, filter.query))
  const filtering = filter.query.trim() !== '' || filter.offOnly
  const rows: RowsView = {
    editor: view.editor,
    saving: view.saving,
    failed: view.failed,
    named,
    save: view.save
  }
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-base-content/60">
        Saved to <span className="font-mono">{settings.path}</span>
        {view.editor ? '' : ' · read only: only an editor may change them'}
      </p>
      {settings.fileProblem === null ? null : (
        <div role="alert" className="alert alert-error alert-soft">
          proxy-config.json {settings.fileProblem}: fix or remove it first; nothing is saved over
          it.
        </div>
      )}
      <ReloadBar pending={settings.pendingRestart} editor={view.editor} reload={view.reload} />
      <SettingsSummary
        total={settings.settings.length + ELSEWHERE_FIELDS.length}
        off={settings.settings.filter(isChangedFromDefault).length}
        restart={settings.pendingRestart}
        env={settings.settings.filter((setting) => setting.override !== undefined).length}
      />
      <SettingsFilterBar
        query={filter.query}
        offOnly={filter.offOnly}
        shown={visible.length + elsewhere.length}
        total={settings.settings.length + ELSEWHERE_FIELDS.length}
        onQuery={(query) => {
          setFilter({ ...filter, query })
        }}
        onOffOnly={(offOnly) => {
          setFilter({ ...filter, offOnly })
        }}
      />
      <div className="grid items-start gap-4 md:grid-cols-[184px_minmax(0,1fr)]">
        <SettingsIndex
          entries={indexEntries(settings, visible, elsewhere.length)}
          onJump={jumpTo}
        />
        <div className="flex min-w-0 flex-col gap-7">
          {SETTING_SECTIONS.map((look) => {
            const sectionRows = visible.filter((setting) => setting.section === look.id)
            return sectionRows.length === 0 ? null : (
              <SettingsSection
                key={look.id}
                look={look}
                rows={sectionRows}
                settings={settings}
                view={rows}
              />
            )
          })}
          <ElsewhereSection fields={elsewhere} />
          {filtering && visible.length === 0 && elsewhere.length === 0 ? (
            <p className="text-sm text-base-content/60">Nothing matches the filter.</p>
          ) : null}
          {settings.fileProblem === null ? <ConfigFile file={settings.configFile} /> : null}
        </div>
      </div>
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
