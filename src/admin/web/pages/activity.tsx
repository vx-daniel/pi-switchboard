/**
 * The Activity page (#444): the record of changes people made (#434), from the admin UI, the
 * console and the pi extension, newest first and read only, in one Audit trail panel drawn after
 * the redesign mock. A refused write shows as refused, with the refusal's code; older entries load
 * a page at a time.
 *
 * @packageDocumentation
 */

import type { ActivityEntry } from '@proxy/admin/web/api'
import { DataTable } from '@proxy/admin/web/data-table'
import { dayTime } from '@proxy/admin/web/format'
import { Hint, Panel, Pill } from '@proxy/admin/web/kit'
import { Failure, Loading } from '@proxy/admin/web/loaded'
import { useActivity } from '@proxy/admin/web/queries'
import type { ReactElement } from 'react'

/** Where a change was made, as the page names it; another is shown as recorded. */
const SURFACES: Readonly<Record<string, string>> = {
  web: 'admin ui',
  console: 'cli',
  extension: 'pi'
}

/** The target recorded for a change to the whole proxy: a reload, or a reset of its settings. */
const EVERY_TARGET = '*'

/**
 * Shows where a change was made: a pill with the surface's name, or a dash when none was
 * recorded.
 *
 * @param surface - the entry's surface
 * @param surface.surface - the surface as recorded
 * @returns the pill
 */
function SurfacePill(surface: { readonly surface: string }): ReactElement {
  const name = SURFACES[surface.surface]
  if (name !== undefined) return <Pill kind="info">{name}</Pill>
  if (surface.surface === '') return <Pill kind="mute">—</Pill>
  return <Pill kind="plain">{surface.surface}</Pill>
}

/**
 * Shows what an entry changed: the value before and after, the one value there is, or that it was
 * refused and why.
 *
 * @param change - the entry
 * @param change.entry - the entry
 * @returns the cell's content
 */
function Change(change: { readonly entry: ActivityEntry }): ReactElement {
  const { before, after, refused } = change.entry
  if (refused !== null) {
    return <span className="font-id text-error">refused · {refused}</span>
  }
  if (before === null) return <span className="font-id">{after ?? '—'}</span>
  return (
    <span className="font-id">
      <span className="text-base-content/60">{before}</span> → {after ?? '—'}
    </span>
  )
}

/**
 * Shows the entries read so far.
 *
 * @param list - the entries
 * @param list.entries - newest first
 * @returns the table
 */
function ActivityTable(list: { readonly entries: readonly ActivityEntry[] }): ReactElement {
  return (
    <DataTable headings={['When', 'Who', 'Surface', 'What', 'Target', 'Change']}>
      {list.entries.map((activityEntry) => (
        <tr key={activityEntry.id}>
          <td className="whitespace-nowrap font-id text-[12.5px]">{dayTime(activityEntry.at)}</td>
          <td>{activityEntry.actor}</td>
          <td>
            <SurfacePill surface={activityEntry.surface} />
          </td>
          <td>{activityEntry.action}</td>
          <td className="font-id text-[12.5px]">
            {activityEntry.target === EVERY_TARGET ? 'all' : activityEntry.target}
          </td>
          <td className="text-[12.5px]">
            <Change entry={activityEntry} />
          </td>
        </tr>
      ))}
    </DataTable>
  )
}

/**
 * The panel's body: the table, or the empty state, then loading older entries when there are any.
 *
 * @param body - the entries read so far and whether older ones remain
 * @param body.entries - newest first
 * @param body.hasOlder - whether older entries remain
 * @param body.loadingOlder - whether the next page is being read
 * @param body.onLoadOlder - reads the next page
 * @returns the body
 */
function ActivityBody(body: {
  readonly entries: readonly ActivityEntry[]
  readonly hasOlder: boolean
  readonly loadingOlder: boolean
  readonly onLoadOlder: () => void
}): ReactElement {
  return (
    <>
      {body.entries.length === 0 ? (
        <p className="py-3 text-sm text-base-content/60">No changes recorded yet.</p>
      ) : (
        <ActivityTable entries={body.entries} />
      )}
      {body.hasOlder ? (
        <button
          type="button"
          className="btn btn-sm mt-3"
          disabled={body.loadingOlder}
          onClick={body.onLoadOlder}
        >
          Older changes
        </button>
      ) : null}
      <Hint>
        Kept 90 days in pi-switchboard-activity.sqlite. Cooldowns that start and end by themselves
        are on Accounts and Requests, not here.
      </Hint>
    </>
  )
}

/**
 * The Activity page.
 *
 * @returns the page
 */
export function ActivityPage(): ReactElement {
  const query = useActivity()
  if (query.isPending) return <Loading />
  if (query.isError) return <Failure error={query.error} />
  const entries = query.data.pages.flatMap((page) => page.entries)
  return (
    <Panel
      icon="history"
      tone="slate"
      title="Audit trail"
      sub="read-only · refused writes are recorded, not applied"
      actions={
        <span className="text-xs text-base-content/60">
          {entries.length} {entries.length === 1 ? 'entry' : 'entries'}
        </span>
      }
    >
      <ActivityBody
        entries={entries}
        hasOlder={query.hasNextPage}
        loadingOlder={query.isFetchingNextPage}
        onLoadOlder={() => {
          void query.fetchNextPage()
        }}
      />
    </Panel>
  )
}
