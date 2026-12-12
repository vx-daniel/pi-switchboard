/**
 * The Logins table (#442): one row per login, with its status as routing sees it, its place in its
 * provider's order, its quota windows, its traffic, its last error with when it was last verified,
 * and its actions menu. A column heading sorts by that column; a login's name opens its drawer.
 *
 * @packageDocumentation
 */

import { type RowActions, RowMenu } from '@proxy/admin/web/account-actions'
import { QuotaCell } from '@proxy/admin/web/accounts/quota'
import {
  displayName,
  identityLine,
  orderText,
  type SortKey,
  type SortState,
  type StatusKind,
  statusOf
} from '@proxy/admin/web/accounts/rows'
import type { Account, LoginTest } from '@proxy/admin/web/api'
import { DataTable } from '@proxy/admin/web/data-table'
import { compactDuration, dayTime } from '@proxy/admin/web/format'
import { Pill, type PillKind } from '@proxy/admin/web/kit'
import type { ReactElement, ReactNode } from 'react'

/** How each status's pill is colored. */
const PILL_KIND: Readonly<Record<StatusKind, PillKind>> = {
  failing: 'bad',
  ok: 'ok',
  below: 'warn',
  cooling: 'bad',
  paused: 'info',
  disabled: 'mute'
}

/** A column: its label, the sort key it sorts by (none for a column that does not sort), and whether it holds figures. */
interface Column {
  readonly label: string
  readonly key: SortKey | undefined
  readonly numeric?: boolean
}

/** The columns, in the table's order. */
const COLUMNS: readonly Column[] = [
  { label: 'Account', key: 'account' },
  { label: 'Status', key: 'status' },
  { label: 'Order', key: 'order', numeric: true },
  { label: 'Quota windows', key: undefined },
  { label: 'Served / tried', key: 'served', numeric: true },
  { label: 'Last error', key: 'lastError' },
  { label: 'Actions', key: undefined }
]

/** The columns that hold figures, right-aligned by index. */
const NUMERIC_COLUMNS = COLUMNS.flatMap((column, index) => (column.numeric === true ? [index] : []))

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
 * A login's status pill: its word, with a dot when it is healthy.
 *
 * @param pill - the login
 * @param pill.account - the login
 * @returns the pill
 */
export function StatusPill(pill: { readonly account: Account }): ReactElement {
  const status = statusOf(pill.account)
  return (
    <Pill kind={PILL_KIND[status.kind]} dot={status.kind === 'ok'} title={status.detail ?? ''}>
      {status.text}
    </Pill>
  )
}

/**
 * Shows a login's status: its pill, and under it the cooldown's time, or the reserve it is below.
 *
 * @param cell - the login
 * @param cell.account - the login
 * @returns the status cell's content
 */
function StatusCell(cell: { readonly account: Account }): ReactElement {
  const status = statusOf(cell.account)
  return (
    <div className="flex max-w-[190px] flex-col items-start gap-1">
      <StatusPill account={cell.account} />
      {status.detail === undefined ? null : (
        <span className="max-w-full truncate text-xs text-base-content/60" title={status.detail}>
          {status.detail}
        </span>
      )}
    </div>
  )
}

/**
 * Shows a login's last error, with when it was last verified under it.
 *
 * @param cell - the login and the time now
 * @param cell.account - the login
 * @param cell.now - the time now
 * @returns the last error cell's content
 */
function LastErrorCell(cell: { readonly account: Account; readonly now: number }): ReactElement {
  const { account, now } = cell
  const failure = account.traffic?.lastFailure
  const test = account.lastTest
  const verified =
    test === null || test === undefined
      ? 'not tested'
      : `${test.ok ? 'verified' : 'test failed'} ${compactDuration(now - test.testedAt)} ago`
  return (
    <div className="flex max-w-[220px] flex-col gap-0.5">
      {failure === null || failure === undefined ? (
        <span className="text-xs text-base-content/60">none</span>
      ) : (
        <span className="truncate font-id text-xs text-error">
          {`${failure.failure ?? 'failed'} · ${compactDuration(now - failure.at)} ago`}
        </span>
      )}
      <span
        className="truncate text-[11.5px] text-base-content/60"
        title={test === null || test === undefined ? undefined : testedText(test)}
      >
        {verified}
      </span>
    </div>
  )
}

/**
 * Shows one login's row.
 *
 * @param row - the login, the time now, whether it is open, how to open it, and its actions
 * @param row.account - the login
 * @param row.now - the time now
 * @param row.open - whether its drawer is open
 * @param row.onOpen - opens its drawer
 * @param row.actions - what its actions menu can do
 * @returns the row
 */
function AccountRow(row: {
  readonly account: Account
  readonly now: number
  readonly open: boolean
  readonly onOpen: (provider: string) => void
  readonly actions: RowActions
}): ReactElement {
  const { account, now, open, onOpen, actions } = row
  const traffic = account.traffic
  const name = displayName(account)
  const openDrawer = (): void => {
    onOpen(account.provider)
  }
  return (
    <tr
      className={`hover:bg-hover ${open ? 'bg-primary/10 outline-1 -outline-offset-1 outline-primary/60' : ''}`}
    >
      <td className="max-w-[230px]">
        <button
          type="button"
          className="block max-w-full truncate text-left text-[13.5px] font-semibold hover:text-primary"
          title={name}
          aria-expanded={open}
          onClick={openDrawer}
        >
          {name}
        </button>
        <div className="mt-0.5 truncate font-id text-[11.5px] text-base-content/60">
          {identityLine(account)}
        </div>
      </td>
      <td>
        <StatusCell account={account} />
      </td>
      <td className="text-right font-id whitespace-nowrap">
        {orderText(account)}
        <div className="text-xs text-base-content/60">{account.base}</div>
      </td>
      <td>
        <QuotaCell account={account} now={now} />
      </td>
      <td className="text-right font-id whitespace-nowrap">
        {traffic === null || traffic === undefined
          ? '—'
          : `${String(traffic.served)} / ${String(traffic.tried)}`}
        <div className="text-xs text-base-content/60">
          {traffic?.lastUsedAt === null || traffic?.lastUsedAt === undefined
            ? ''
            : `${compactDuration(now - traffic.lastUsedAt)} ago`}
        </div>
      </td>
      <td>
        <LastErrorCell account={account} now={now} />
      </td>
      <td className="text-right">
        <RowMenu account={account} onOpen={openDrawer} actions={actions} />
      </td>
    </tr>
  )
}

/**
 * A column's heading: a button that sorts by it, showing the arrow of the sort, or the plain label
 * for a column that does not sort. The button takes the heading's own type, so it reads as one.
 *
 * @param heading - the column, the sort now, and how to sort
 * @param heading.column - the column
 * @param heading.sort - the sort now
 * @param heading.onSort - sorts by a column
 * @returns the heading's content
 */
function headingOf(heading: {
  readonly column: Column
  readonly sort: SortState | undefined
  readonly onSort: (key: SortKey) => void
}): ReactNode {
  const { column, sort, onSort } = heading
  if (column.key === undefined) return column.label
  const key = column.key
  const sorted = sort?.key === key ? sort : undefined
  const arrows = { asc: ' ▲', desc: ' ▼' }
  const arrow = sorted === undefined ? '' : arrows[sorted.direction]
  return (
    <button
      type="button"
      className="font-[inherit] text-[inherit] tracking-[inherit] uppercase whitespace-nowrap hover:text-base-content"
      onClick={() => {
        onSort(key)
      }}
    >
      {column.label}
      {arrow}
    </button>
  )
}

/**
 * The table.
 *
 * @param table - the rows, the sort, the time now, the open login, and how to sort, open and act
 * @param table.rows - the logins to show, in order
 * @param table.sort - the sort now
 * @param table.onSort - sorts by a column
 * @param table.now - the time now
 * @param table.open - the login whose drawer is open
 * @param table.onOpen - opens a login's drawer
 * @param table.actions - what each row's actions menu can do
 * @returns the table, or a note when no login is left
 */
export function AccountsTable(table: {
  readonly rows: readonly Account[]
  readonly sort: SortState | undefined
  readonly onSort: (key: SortKey) => void
  readonly now: number
  readonly open: string | undefined
  readonly onOpen: (provider: string) => void
  readonly actions: RowActions
}): ReactElement {
  const { rows, sort, onSort, now, open, onOpen, actions } = table
  if (rows.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-base-content/60">No login matches this filter.</p>
    )
  }
  const headings = COLUMNS.map((column) => headingOf({ column, sort, onSort }))
  const direction: 'ascending' | 'descending' =
    sort?.direction === 'desc' ? 'descending' : 'ascending'
  const sorted =
    sort === undefined
      ? undefined
      : { column: COLUMNS.findIndex((column) => column.key === sort.key), direction }
  return (
    <DataTable
      headings={headings}
      numeric={NUMERIC_COLUMNS}
      {...(sorted === undefined ? {} : { sort: sorted })}
    >
      {rows.map((account) => (
        <AccountRow
          key={account.provider}
          account={account}
          now={now}
          open={open === account.provider}
          onOpen={onOpen}
          actions={actions}
        />
      ))}
    </DataTable>
  )
}
