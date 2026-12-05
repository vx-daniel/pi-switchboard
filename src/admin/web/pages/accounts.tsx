/**
 * The Accounts page (#367, #442): each login pi has a credential for, in a table with its status as
 * routing sees it, its order, its quota windows, its traffic, its last error and its last test. A
 * row opens the login's drawer (kept in the hash), where its usage, reserve, health and routing
 * are. It never shows a credential, and logging in stays in a terminal (the Logins page).
 *
 * @packageDocumentation
 */

import { type LoginWrite, refusalFor, useLoginWrites } from '@proxy/admin/web/account-actions'
import { AccountDrawer } from '@proxy/admin/web/accounts/drawer'
import {
  filterRows,
  nextSort,
  orderOf,
  type RowFilter,
  type SortKey,
  type SortState,
  sortRows
} from '@proxy/admin/web/accounts/rows'
import { AccountsTable } from '@proxy/admin/web/accounts/table'
import type { Account } from '@proxy/admin/web/api'
import { Loaded } from '@proxy/admin/web/loaded'
import { testRefusalFor, useLoginTest } from '@proxy/admin/web/login-test'
import { useAccounts, useModels, useNow } from '@proxy/admin/web/queries'
import { type PageView, pageHash, useHashDetail } from '@proxy/admin/web/router'
import { type ReactElement, useState } from 'react'

/** What the accounts view is given: the logins, and who is signed in. */
interface AccountsViewProps {
  readonly accounts: readonly Account[]
  readonly page: PageView
}

/**
 * The table, its filters and the drawer of the login the hash names.
 *
 * @param props - the logins, and who is signed in
 * @param props.accounts - the logins, in pi's order
 * @param props.page - who is signed in
 * @returns the view
 */
function AccountsView(props: AccountsViewProps): ReactElement {
  const { accounts, page } = props
  const models = useModels()
  const now = useNow()
  const detail = useHashDetail()
  const writes = useLoginWrites()
  const tests = useLoginTest()
  const [sort, setSort] = useState<SortState | undefined>(undefined)
  const [filter, setFilter] = useState<RowFilter>({ text: '', hideDisabled: false })
  const rows = sortRows(filterRows(accounts, filter), sort)
  const opened = accounts.find((account) => account.provider === detail)
  const write = page.editor
    ? (change: LoginWrite): void => {
        writes.mutate(change)
      }
    : undefined
  const onTest = page.editor
    ? (login: string): void => {
        tests.mutate(login)
      }
    : undefined
  const anyCooldown = accounts.some((account) => account.cooldowns.length > 0)
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="search"
          className="input input-sm w-64"
          aria-label="Filter logins"
          placeholder="Filter by name, label or status"
          value={filter.text}
          onChange={(event) => {
            setFilter({ ...filter, text: event.target.value })
          }}
        />
        <label className="label cursor-pointer gap-2">
          <input
            type="checkbox"
            className="checkbox checkbox-sm"
            checked={filter.hideDisabled}
            onChange={(event) => {
              setFilter({ ...filter, hideDisabled: event.target.checked })
            }}
          />
          <span className="text-sm">Hide disabled</span>
        </label>
        <div className="flex-1" />
        {write !== undefined && anyCooldown ? (
          <button
            type="button"
            className="btn btn-sm"
            disabled={writes.isPending}
            onClick={() => {
              write({ kind: 'cooldowns', login: undefined })
            }}
          >
            End all cooldowns
          </button>
        ) : null}
      </div>
      <AccountsTable
        rows={rows}
        sort={sort}
        onSort={(key: SortKey) => {
          setSort(nextSort(sort, key))
        }}
        now={now}
        open={opened?.provider}
        onOpen={(provider) => {
          window.location.hash = pageHash('accounts', provider)
        }}
      />
      {opened === undefined ? null : (
        <AccountDrawer
          key={opened.provider}
          account={opened}
          order={orderOf(accounts, opened.base)}
          models={models.data}
          now={now}
          write={write}
          busy={writes.isPending}
          refusal={refusalFor(writes, opened.provider)}
          onTest={onTest}
          testing={tests.isPending && tests.variables === opened.provider}
          testRefusal={testRefusalFor(tests, opened.provider)}
          onClose={() => {
            window.location.hash = pageHash('accounts')
          }}
        />
      )}
    </div>
  )
}

/**
 * The Accounts page.
 *
 * @param page - who is signed in, as every page is given it
 * @returns the page
 */
export function AccountsPage(page: PageView): ReactElement {
  const query = useAccounts()
  return (
    <Loaded query={query}>
      {(accounts) =>
        accounts.length === 0 ? (
          <p className="p-4 text-base-content/60">No logins yet: see the Logins page.</p>
        ) : (
          <AccountsView accounts={accounts} page={page} />
        )
      }
    </Loaded>
  )
}
