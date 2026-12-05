/**
 * The Requests page (#367): the proxy's requests and lifecycle events, newest first, kept current
 * by the shell's `/admin/api/requests/stream` (`useFollowedRequests`). It filters them (#440) by
 * status, alias, model, login, project and text; another page starts it with one filter, as
 * `#/requests/alias=main` (#439) does. Its export and its request detail show metadata only.
 *
 * @packageDocumentation
 */

import type { Requests } from '@proxy/admin/web/api'
import { DataTable } from '@proxy/admin/web/data-table'
import { clock, duration } from '@proxy/admin/web/format'
import { Loaded } from '@proxy/admin/web/loaded'
import { useRequests } from '@proxy/admin/web/queries'
import { OUTCOME_BADGE, RequestDetail } from '@proxy/admin/web/request-detail'
import {
  filterCount,
  filterOptions,
  presetOf,
  type RequestFilters,
  rowMatches,
  withFilter
} from '@proxy/admin/web/request-filter'
import { FilterBar } from '@proxy/admin/web/request-filter-bar'
import {
  type EventRow,
  type RequestRow,
  type Row,
  requestRows
} from '@proxy/admin/web/request-rows'
import { requestsCsv, downloadCsv } from '@proxy/admin/web/requests-csv'
import { useHashDetail } from '@proxy/admin/web/router'
import { type ReactElement, useState } from 'react'

/** The first status that is not a success. */
const FIRST_FAILURE_STATUS = 400
/** How each event level is colored; written out whole, so Tailwind finds each class. */
const EVENT_TONE = {
  info: 'text-base-content/60',
  warning: 'text-warning',
  error: 'text-error'
} as const

/**
 * Shows one HTTP request, and opens its detail when its route is clicked.
 *
 * @param line - the row and what opens the detail
 * @param line.row - the request and the chat behind it
 * @param line.onOpen - called with the row's key
 * @returns the table row
 */
function RequestLine(line: {
  readonly row: RequestRow
  readonly onOpen: (key: string) => void
}): ReactElement {
  const { request, chat, elapsedMs } = line.row
  const failed = request.status !== undefined && request.status >= FIRST_FAILURE_STATUS
  return (
    <tr>
      <td className="font-mono text-xs">{clock(line.row.at)}</td>
      <td className="font-mono text-xs">
        <button
          type="button"
          className="link link-hover text-left"
          aria-haspopup="dialog"
          onClick={() => {
            line.onOpen(line.row.key)
          }}
        >
          {request.method} {request.path}
        </button>
      </td>
      <td>
        {request.status === undefined ? (
          <span className="loading loading-dots loading-xs" aria-label="In flight" />
        ) : (
          <span className={`badge badge-sm ${failed ? 'badge-error' : 'badge-ghost'}`}>
            {request.status}
          </span>
        )}
      </td>
      <td className="text-xs">{duration(elapsedMs)}</td>
      <td className="text-xs">
        {chat === undefined ? null : (
          <span className="flex flex-wrap items-center gap-1">
            {chat.alias === null ? null : (
              <span className="badge badge-sm badge-outline">{chat.alias}</span>
            )}
            <span className="font-mono">{chat.model}</span>
            {chat.attempt > 1 ? (
              <span className="text-base-content/60">attempt {chat.attempt}</span>
            ) : null}
            {chat.outcome === undefined ? null : (
              <span className={`badge badge-sm ${OUTCOME_BADGE[chat.outcome]}`}>
                {chat.outcome}
              </span>
            )}
          </span>
        )}
      </td>
    </tr>
  )
}

/**
 * Shows one lifecycle event.
 *
 * @param line - the row
 * @param line.row - the event
 * @returns the table row
 */
function EventLine(line: { readonly row: EventRow }): ReactElement {
  const { event } = line.row
  const tone = EVENT_TONE[event.level]
  return (
    <tr>
      <td className="font-mono text-xs">{clock(event.at)}</td>
      <td colSpan={4} className={`text-xs italic ${tone}`}>
        {event.text}
      </td>
    </tr>
  )
}

/**
 * Shows the table's rows.
 *
 * @param table - the rows and what opens a request's detail
 * @param table.rows - newest first
 * @param table.onOpen - called with a request row's key
 * @returns the table
 */
function RequestRows(table: {
  readonly rows: readonly Row[]
  readonly onOpen: (key: string) => void
}): ReactElement {
  const { rows, onOpen } = table
  return (
    <DataTable headings={['Time', 'Request', 'Status', 'Took', 'Model']}>
      {rows.map((row) =>
        row.kind === 'request' ? (
          <RequestLine key={row.key} row={row} onOpen={onOpen} />
        ) : (
          <EventLine key={row.key} row={row} />
        )
      )}
    </DataTable>
  )
}

/**
 * The export's file name: when it was made, so two exports do not overwrite each other.
 *
 * @param now - the time now, in milliseconds since the epoch
 * @returns the name, such as `requests-2026-12-04T15-20-01-123Z.csv`
 */
function exportName(now: number): string {
  return `requests-${new Date(now).toISOString().replaceAll(/[:.]/gu, '-')}.csv`
}

/**
 * Shows the filters, the export and the requests they leave, with the one open in its detail.
 *
 * @remarks
 * The page remounts this when the hash changes (the page's key), so a filter another page links
 * to starts it set, and the operator's changes start again from there.
 *
 * @param table - the snapshot and the filter the hash named
 * @param table.requests - the requests, chats and events
 * @param table.preset - the filters the hash named
 * @returns the page's body
 */
function RequestsTable(table: {
  readonly requests: Requests
  readonly preset: RequestFilters
}): ReactElement {
  const [filters, setFilters] = useState<RequestFilters>(table.preset)
  const [openKey, setOpenKey] = useState<string | undefined>(undefined)
  const now = Date.now()
  const all = requestRows(table.requests, now)
  const rows = all.filter((row) => rowMatches(row, filters))
  const shownRequests = rows.filter((row): row is RequestRow => row.kind === 'request')
  const opened = shownRequests.find((row) => row.key === openKey)
  const activeCount = filterCount(filters)
  return (
    <div className="flex flex-col">
      <FilterBar
        filters={filters}
        options={filterOptions(all, filters)}
        shown={rows.length}
        total={all.length}
        activeCount={activeCount}
        onChange={(name, value) => {
          setFilters(withFilter(filters, name, value))
        }}
        onClear={() => {
          setFilters({})
        }}
      />
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-2 text-xs text-base-content/60">
        <span>Held in memory: nothing is persisted. Metadata only, never message content.</span>
        <button
          type="button"
          className="btn btn-ghost btn-xs"
          disabled={shownRequests.length === 0}
          onClick={() => {
            downloadCsv(exportName(Date.now()), requestsCsv(shownRequests))
          }}
        >
          Export CSV
        </button>
      </div>
      {rows.length === 0 ? (
        <p className="p-4 text-base-content/60">
          {activeCount === 0 && all.length === 0
            ? 'No requests yet.'
            : 'No request in memory matches.'}
        </p>
      ) : (
        <RequestRows rows={rows} onOpen={setOpenKey} />
      )}
      {opened === undefined ? null : (
        <RequestDetail
          row={opened}
          onClose={() => {
            setOpenKey(undefined)
          }}
        />
      )}
    </div>
  )
}

/**
 * The Requests page.
 *
 * @returns the page
 */
export function RequestsPage(): ReactElement {
  const query = useRequests()
  const detail = useHashDetail()
  return (
    <Loaded query={query}>
      {(requests) => (
        <RequestsTable key={detail ?? ''} requests={requests} preset={presetOf(detail)} />
      )}
    </Loaded>
  )
}
