/**
 * The Requests page (#367): the proxy's requests, newest first, kept current by the page's own
 * follow of `/admin/api/requests/stream` (`useFollowedRequests`), and the proxy's lifecycle events in their
 * own log below them. The requests panel filters them (#440) by status, alias, model, login,
 * project and text; another page starts it with one filter, as `#/requests/alias=main` (#439)
 * does. Its export and its request detail show metadata only.
 *
 * @packageDocumentation
 */

import type { Requests } from '@proxy/admin/web/api'
import { DataTable } from '@proxy/admin/web/data-table'
import { clock, dollars, duration } from '@proxy/admin/web/format'
import { Icon } from '@proxy/admin/web/icons'
import { Chip, Panel, Pill } from '@proxy/admin/web/kit'
import { Loaded } from '@proxy/admin/web/loaded'
import { useFollowedRequests } from '@proxy/admin/web/queries'
import { RequestDetail } from '@proxy/admin/web/request-detail'
import {
  filterCount,
  filterOptions,
  isFallback,
  presetOf,
  type RequestFilters,
  rowMatches,
  servingLogin,
  withFilter
} from '@proxy/admin/web/request-filter'
import { FilterBar } from '@proxy/admin/web/request-filter-bar'
import { type EventRow, logRows, type RequestRow, requestRows } from '@proxy/admin/web/request-rows'
import { requestsCsv, downloadCsv } from '@proxy/admin/web/requests-csv'
import { useHashDetail } from '@proxy/admin/web/router'
import { type ReactElement, useState } from 'react'

/** The first status that is not a success. */
const FIRST_FAILURE_STATUS = 400
/** The duration column, right-aligned with the cost column. */
const DURATION_COLUMN = 6
/** The cost column, the table's last figure column. */
const COST_COLUMN = 7
/** How each event level is colored; written out whole, so Tailwind finds each class. */
const EVENT_TONE = {
  info: 'text-base-content/60',
  warning: 'text-warning',
  error: 'text-error'
} as const

/**
 * Shows a request's status as the mock's pill: its code, `fb` when a fallback answered it, or
 * the loading dots while it is in flight.
 *
 * @param status - the request
 * @param status.request - the HTTP request
 * @param status.fallback - whether the chat fell back before it was answered
 * @returns the pill
 */
function StatusPill(status: {
  readonly request: RequestRow['request']
  readonly fallback: boolean
}): ReactElement {
  const { request, fallback } = status
  if (request.status === undefined) {
    return <span className="loading loading-dots loading-xs" aria-label="In flight" />
  }
  if (request.status >= FIRST_FAILURE_STATUS) {
    return (
      <Pill kind="bad" dot>
        {request.status}
      </Pill>
    )
  }
  if (fallback) {
    return (
      <Pill kind="info" dot>
        {request.status} fb
      </Pill>
    )
  }
  return (
    <Pill kind="ok" dot>
      {request.status}
    </Pill>
  )
}

/**
 * Shows one HTTP request as a row of the requests table: its time, status, alias, model and the
 * path it was sent to, login, project, duration and estimated cost. The time opens its detail.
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
  const login = chat === undefined ? undefined : servingLogin(chat)
  const alias = chat?.alias ?? ''
  return (
    <tr className="hover:bg-raise">
      <td className="font-mono text-[12.5px] whitespace-nowrap">
        <button
          type="button"
          className="link link-hover"
          aria-haspopup="dialog"
          aria-label={`${request.method} ${request.path}`}
          onClick={() => {
            line.onOpen(line.row.key)
          }}
        >
          {clock(line.row.at)}
        </button>
      </td>
      <td>
        <StatusPill request={request} fallback={chat !== undefined && isFallback(chat)} />
      </td>
      <td>{alias === '' ? null : <Chip text={alias} copy={false} />}</td>
      <td className="max-w-[320px]">
        <div className="truncate font-mono text-[12.5px]">{chat?.model ?? '—'}</div>
        <div className="truncate font-mono text-[11.5px] text-base-content/50">
          {request.method} {request.path}
          {chat !== undefined && chat.attempt > 1 ? ` · attempt ${String(chat.attempt)}` : ''}
        </div>
      </td>
      <td className="font-mono text-[12.5px]">{login ?? '—'}</td>
      <td className="font-mono text-[12.5px]">{chat?.project ?? '—'}</td>
      <td className="text-right font-mono text-[12.5px] whitespace-nowrap">
        {duration(elapsedMs)}
      </td>
      <td className="text-right font-mono text-[12.5px] whitespace-nowrap">
        {chat?.usage === undefined ? '—' : dollars(chat.usage.costUsd)}
      </td>
    </tr>
  )
}

/**
 * Shows the requests table's rows.
 *
 * @param table - the rows and what opens a request's detail
 * @param table.rows - the request rows, newest first
 * @param table.onOpen - called with a row's key
 * @returns the table
 */
function RequestRows(table: {
  readonly rows: readonly RequestRow[]
  readonly onOpen: (key: string) => void
}): ReactElement {
  const { rows, onOpen } = table
  return (
    <DataTable
      headings={['Time', 'Status', 'Alias', 'Model', 'Login', 'Project', 'Duration', 'Cost (est)']}
      numeric={[DURATION_COLUMN, COST_COLUMN]}
    >
      {rows.map((row) => (
        <RequestLine key={row.key} row={row} onOpen={onOpen} />
      ))}
    </DataTable>
  )
}

/**
 * Shows one line of the proxy log.
 *
 * @param line - the row
 * @param line.row - the event
 * @returns the table row
 */
function EventLine(line: { readonly row: EventRow }): ReactElement {
  const { event } = line.row
  return (
    <tr>
      <td className="font-mono text-xs whitespace-nowrap">{clock(event.at)}</td>
      <td className={`text-xs ${EVENT_TONE[event.level]}`}>{event.text}</td>
    </tr>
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
 * Shows the requests panel with its filters and export, the proxy log under it, and the request
 * open in its detail.
 *
 * @remarks
 * The page remounts this when the hash changes (the page's key), so a filter another page links
 * to starts it set, and the operator's changes start again from there. The proxy log is shown
 * while no filter is set: a filter names requests, and an event is not one.
 *
 * @param table - the snapshot and the filter the hash named
 * @param table.requests - the requests, chats and events
 * @param table.preset - the filters the hash named
 * @returns the page's panels
 */
function RequestsTable(table: {
  readonly requests: Requests
  readonly preset: RequestFilters
}): ReactElement {
  const [filters, setFilters] = useState<RequestFilters>(table.preset)
  const [openKey, setOpenKey] = useState<string | undefined>(undefined)
  const now = Date.now()
  const all = requestRows(table.requests, now)
  const shown = all.filter((row) => rowMatches(row, filters))
  const opened = shown.find((row) => row.key === openKey)
  const activeCount = filterCount(filters)
  const events = activeCount === 0 ? logRows(table.requests) : []
  return (
    <>
      <Panel
        icon="clock"
        tone="cyan"
        title="Recent requests"
        sub="Finished requests, held in memory · metadata only, nothing is persisted"
        actions={
          <button
            type="button"
            className="btn btn-sm"
            disabled={shown.length === 0}
            onClick={() => {
              downloadCsv(exportName(Date.now()), requestsCsv(shown))
            }}
          >
            <Icon name="download" className="size-3.5" />
            Export CSV
          </button>
        }
      >
        <FilterBar
          filters={filters}
          options={filterOptions(all, filters)}
          shown={shown.length}
          total={all.length}
          activeCount={activeCount}
          onChange={(name, value) => {
            setFilters(withFilter(filters, name, value))
          }}
          onClear={() => {
            setFilters({})
          }}
        />
        {shown.length === 0 ? (
          <p className="py-6 text-center text-sm text-base-content/60">
            {activeCount === 0 && all.length === 0
              ? 'No requests yet.'
              : 'No request in memory matches.'}
          </p>
        ) : (
          <RequestRows rows={shown} onOpen={setOpenKey} />
        )}
      </Panel>
      <Panel
        icon="terminal"
        tone="slate"
        title="Proxy log"
        sub="Lifecycle events, newest first, held in memory; shown while no filter is set"
      >
        {events.length === 0 ? (
          <p className="py-4 text-center text-sm text-base-content/60">
            {activeCount === 0 ? 'No proxy events yet.' : 'Clear the filters to see the log.'}
          </p>
        ) : (
          <DataTable headings={['Time', 'Event']}>
            {events.map((row) => (
              <EventLine key={row.key} row={row} />
            ))}
          </DataTable>
        )}
      </Panel>
      {opened === undefined ? null : (
        <RequestDetail
          row={opened}
          onClose={() => {
            setOpenKey(undefined)
          }}
        />
      )}
    </>
  )
}

/**
 * The Requests page.
 *
 * @returns the page
 */
export function RequestsPage(): ReactElement {
  const query = useFollowedRequests()
  const detail = useHashDetail()
  return (
    <Loaded query={query}>
      {(requests) => (
        <RequestsTable key={detail ?? ''} requests={requests} preset={presetOf(detail)} />
      )}
    </Loaded>
  )
}
