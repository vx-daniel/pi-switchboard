/**
 * The Activity page (#444): the record of changes people made (#434), from the admin UI, the
 * console and the pi extension, newest first and read only. A refused write shows as refused,
 * with the refusal's code; older entries load a page at a time.
 *
 * @packageDocumentation
 */

import type { ActivityEntry } from '@proxy/admin/web/api'
import { DataTable } from '@proxy/admin/web/data-table'
import { dayTime } from '@proxy/admin/web/format'
import { Failure, Loading } from '@proxy/admin/web/loaded'
import { useActivity } from '@proxy/admin/web/queries'
import type { ReactElement } from 'react'

/** Where a change was made, as the page names it; another is shown as recorded. */
const SURFACES: Readonly<Record<string, string>> = {
  web: 'web',
  console: 'console',
  extension: 'pi'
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
    return <span className="badge badge-error badge-soft">refused · {refused}</span>
  }
  if (before === null) return <span className="font-mono">{after ?? '—'}</span>
  return (
    <span className="font-mono">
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
    <DataTable headings={['When', 'Who', 'From', 'What', 'On', 'Change']}>
      {list.entries.map((activityEntry) => (
        <tr key={activityEntry.id}>
          <td className="whitespace-nowrap font-mono text-sm">{dayTime(activityEntry.at)}</td>
          <td>{activityEntry.actor}</td>
          <td>
            <span className="badge badge-ghost badge-sm">
              {SURFACES[activityEntry.surface] ?? activityEntry.surface}
            </span>
          </td>
          <td>{activityEntry.action}</td>
          <td className="font-mono text-sm">{activityEntry.target}</td>
          <td>
            <Change entry={activityEntry} />
          </td>
        </tr>
      ))}
    </DataTable>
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
    <section className="flex flex-col gap-3 rounded-box bg-base-100 p-4">
      {entries.length === 0 ? (
        <p className="text-base-content/60">No changes recorded yet.</p>
      ) : (
        <ActivityTable entries={entries} />
      )}
      {query.hasNextPage ? (
        <button
          type="button"
          className="btn btn-sm self-start"
          disabled={query.isFetchingNextPage}
          onClick={() => {
            void query.fetchNextPage()
          }}
        >
          Older changes
        </button>
      ) : null}
      <p className="text-sm text-base-content/60">
        Kept 90 days in pi-switchboard-activity.sqlite. Cooldowns that start and end by themselves
        are on Accounts and Requests, not here.
      </p>
    </section>
  )
}
