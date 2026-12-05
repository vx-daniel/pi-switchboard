/**
 * The Settings page (#367, phase 2): `proxy-config.json`'s settings, grouped as the console's
 * Settings view groups them (#445): the sections, an "Edited elsewhere" block that links to the
 * pages that edit the rest, a filter by label or key, and "off default only". An editor changes
 * them here; a viewer only reads them. Each row is split out in `settings-rows.tsx`, the reload bar
 * in `settings-reload-bar.tsx`, and the Admin console section in `settings-admin.tsx`.
 *
 * @packageDocumentation
 */

import { ApiError, putSetting, reloadProxy, type Settings } from '@proxy/admin/web/api'
import { Loaded } from '@proxy/admin/web/loaded'
import { SETTINGS_KEY, useSettings } from '@proxy/admin/web/queries'
import { type PageView, settingRowId, useHashDetail } from '@proxy/admin/web/router'
import { AdminFacts, AdminNote } from '@proxy/admin/web/settings-admin'
import { ELSEWHERE_FIELDS, ElsewhereSection } from '@proxy/admin/web/settings-elsewhere'
import { matchesQuery, type SettingFilter, visibleSettings } from '@proxy/admin/web/settings-filter'
import { SettingsFilterBar } from '@proxy/admin/web/settings-filter-bar'
import { type ReloadState, ReloadBar } from '@proxy/admin/web/settings-reload-bar'
import { SettingRow } from '@proxy/admin/web/settings-rows'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type ReactElement, useEffect, useState } from 'react'

/** The sections, in the console's order, with their headings. */
const SECTIONS = [
  { id: 'server', title: 'Server' },
  { id: 'features', title: 'Features' },
  { id: 'auth', title: 'Proxy auth' },
  { id: 'models', title: 'Models' },
  { id: 'routing', title: 'Routing' },
  { id: 'admin', title: 'Admin console' }
] as const

/** When a section's settings apply, as the page says it. */
const APPLIES = {
  live: 'applies to the next request',
  restart: 'applies on a reload'
} as const

/** Asked before the proxy reloads: what it does to requests in flight. */
const RELOAD_QUESTION =
  'Reload the proxy now? It applies every saved setting. Requests in flight finish on the old config first.'

/** The config file view's indent: two spaces, narrower on the page than the file's tabs. */
const FILE_INDENT = 2

/** A change to send: the setting, the value, and whether the operator confirmed it. */
interface Change {
  readonly key: string
  readonly value: unknown
  readonly confirm: boolean
}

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
 * Shows the settings: the filter, the sections, the block that links elsewhere, and the file.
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
      {SECTIONS.map((section) => {
        const rows = visible.filter((setting) => setting.section === section.id)
        if (rows.length === 0) return null
        return (
          <section
            key={section.id}
            aria-labelledby={`section-${section.id}`}
            className="rounded-box bg-base-100 px-4 py-2"
          >
            <h2
              id={`section-${section.id}`}
              className="pt-2 text-xs font-semibold tracking-wider text-base-content/60"
            >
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
              <>
                <AdminFacts enabled={settings.adminEnabled} githubUrl={settings.githubUrl} />
                <AdminNote owners={settings.owners} address={settings.adminAddress} />
              </>
            ) : null}
          </section>
        )
      })}
      <ElsewhereSection fields={elsewhere} />
      {filtering && visible.length === 0 && elsewhere.length === 0 ? (
        <p className="text-sm text-base-content/60">Nothing matches the filter.</p>
      ) : null}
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
