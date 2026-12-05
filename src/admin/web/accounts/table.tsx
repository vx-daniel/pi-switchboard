/**
 * The Accounts table (#442): one row per login, with its status as routing sees it, its place in
 * its provider's order, its quota windows, its traffic, its last error and its last test. A
 * column header sorts by that column; a login's name opens its drawer.
 *
 * @packageDocumentation
 */

import { QuotaCell } from '@proxy/admin/web/accounts/quota'
import {
  type LoginStatus,
  orderText,
  type SortKey,
  type SortState,
  type StatusKind,
  statusOf
} from '@proxy/admin/web/accounts/rows'
import type { Account, LoginTest } from '@proxy/admin/web/api'
import { dayTime } from '@proxy/admin/web/format'
import type { ReactElement } from 'react'

/** How each status is colored. */
const STATUS_BADGE: Readonly<Record<StatusKind, string>> = {
  ok: 'badge-success',
  cooling: 'badge-warning',
  paused: 'badge-info',
  disabled: 'badge-ghost'
}

/** A column heading: its label, and the sort key it sorts by (none for the quota windows). */
interface Column {
  readonly label: string
  readonly key: SortKey | undefined
}

/** The columns, in the table's order. */
const COLUMNS: readonly Column[] = [
  { label: 'Account', key: 'account' },
  { label: 'Status', key: 'status' },
  { label: 'Order', key: 'order' },
  { label: 'Quota windows', key: undefined },
  { label: 'Served / tried', key: 'served' },
  { label: 'Last error', key: 'lastError' },
  { label: 'Last tested', key: 'tested' }
]

/**
 * Says how a login's last test went, and when.
 *
 * @param test - the test
 * @returns `pass · 4 Dec, 14:03`, or the failure
 */
export function testedText(test: LoginTest): string {
  const outcome = test.ok ? 'pass' : `fail: ${test.failure ?? test.code ?? 'unknown'}`
  return `${outcome} · ${dayTime(test.testedAt)}`
}

/**
 * Says which way a column is sorted, for its `aria-sort`.
 *
 * @param sort - the sort, when this column is the one sorted
 * @returns the value `aria-sort` takes
 */
function ariaSort(sort: SortState | undefined): 'ascending' | 'descending' | 'none' {
  if (sort === undefined) return 'none'
  return sort.direction === 'asc' ? 'ascending' : 'descending'
}

/**
 * Shows a column's heading: a button that sorts by it, with the arrow of the sort, or plain text
 * for a column that does not sort.
 *
 * @param heading - the column, the sort now, and how to sort
 * @param heading.column - the column
 * @param heading.sort - the sort now
 * @param heading.onSort - sorts by a column
 * @returns the heading cell
 */
function Heading(heading: {
  readonly column: Column
  readonly sort: SortState | undefined
  readonly onSort: (key: SortKey) => void
}): ReactElement {
  const { column, sort, onSort } = heading
  if (column.key === undefined) return <th>{column.label}</th>
  const key = column.key
  const sorted = sort?.key === key ? sort : undefined
  const arrows = { asc: ' ▲', desc: ' ▼' }
  const arrow = sorted === undefined ? '' : arrows[sorted.direction]
  return (
    <th aria-sort={ariaSort(sorted)}>
      <button
        type="button"
        className="font-semibold whitespace-nowrap"
        onClick={() => {
          onSort(key)
        }}
      >
        {column.label}
        {arrow}
      </button>
    </th>
  )
}

/**
 * Shows a login's status: its text, and a badge when it is below its reserve.
 *
 * @param status - the status
 * @param status.status - the login's status
 * @param status.below - whether it is below its reserve
 * @returns the status cell's content
 */
function StatusBadge(status: {
  readonly status: LoginStatus
  readonly below: boolean
}): ReactElement {
  const { status: shown, below } = status
  return (
    <div className="flex flex-col items-start gap-1">
      <span className={`badge badge-sm h-auto whitespace-nowrap ${STATUS_BADGE[shown.kind]}`}>
        {shown.text}
      </span>
      {below ? (
        <span className="badge badge-warning badge-soft badge-sm">below reserve</span>
      ) : null}
    </div>
  )
}

/**
 * Shows one login's row.
 *
 * @param row - the login, the time now, whether it is open, and how to open it
 * @param row.account - the login
 * @param row.now - the time now
 * @param row.open - whether its drawer is open
 * @param row.onOpen - opens its drawer
 * @returns the row
 */
function AccountRow(row: {
  readonly account: Account
  readonly now: number
  readonly open: boolean
  readonly onOpen: (provider: string) => void
}): ReactElement {
  const { account, now, open, onOpen } = row
  const traffic = account.traffic
  const failure = traffic?.lastFailure
  return (
    <tr className={open ? 'active' : undefined}>
      <td>
        <button
          type="button"
          className="btn btn-ghost btn-sm justify-start font-mono"
          aria-expanded={open}
          onClick={() => {
            onOpen(account.provider)
          }}
        >
          {account.provider}
        </button>
        <div className="flex flex-wrap gap-1 pl-3 text-xs text-base-content/60">
          {account.label === null ? null : (
            <span className="badge badge-outline">{account.label}</span>
          )}
          <span>{account.type === 'oauth' ? 'subscription' : 'API key'}</span>
        </div>
      </td>
      <td>
        <StatusBadge status={statusOf(account)} below={account.belowReserve !== null} />
      </td>
      <td className="font-mono text-xs">{orderText(account)}</td>
      <td>
        <QuotaCell account={account} now={now} />
      </td>
      <td className="font-mono text-xs">
        {traffic === null || traffic === undefined
          ? '—'
          : `${String(traffic.served)} / ${String(traffic.tried)}`}
      </td>
      <td className="text-xs">
        {failure === null || failure === undefined
          ? 'none'
          : `${failure.failure ?? 'failed'} · ${dayTime(failure.at)}`}
      </td>
      <td className="text-xs">
        {account.lastTest === null || account.lastTest === undefined
          ? 'never'
          : testedText(account.lastTest)}
      </td>
    </tr>
  )
}

/**
 * The table.
 *
 * @param table - the rows, the sort, the time now, the open login, and how to sort and open
 * @param table.rows - the logins to show, in order
 * @param table.sort - the sort now
 * @param table.onSort - sorts by a column
 * @param table.now - the time now
 * @param table.open - the login whose drawer is open
 * @param table.onOpen - opens a login's drawer
 * @returns the table, or a note when no login is left
 */
export function AccountsTable(table: {
  readonly rows: readonly Account[]
  readonly sort: SortState | undefined
  readonly onSort: (key: SortKey) => void
  readonly now: number
  readonly open: string | undefined
  readonly onOpen: (provider: string) => void
}): ReactElement {
  const { rows, sort, onSort, now, open, onOpen } = table
  if (rows.length === 0) {
    return <p className="p-4 text-base-content/60">No login matches this filter.</p>
  }
  return (
    <div className="overflow-x-auto">
      <table className="table table-sm">
        <thead>
          <tr>
            {COLUMNS.map((column) => (
              <Heading key={column.label} column={column} sort={sort} onSort={onSort} />
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((account) => (
            <AccountRow
              key={account.provider}
              account={account}
              now={now}
              open={open === account.provider}
              onOpen={onOpen}
            />
          ))}
        </tbody>
      </table>
    </div>
  )
}
