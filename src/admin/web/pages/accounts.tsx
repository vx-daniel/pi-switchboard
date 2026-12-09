/**
 * The Accounts page (#367, #442): each login pi has a credential for, in one Logins panel with its
 * status as routing sees it, its order, its quota windows, its traffic, its last error and its
 * actions menu. A row opens the login's drawer (kept in the hash), where its usage, reserve, health
 * and routing are. It never shows a credential, and a login is never added over the web.
 *
 * @packageDocumentation
 */

import {
  type LoginWrite,
  type RowActions,
  refusalFor,
  useLoginWrites
} from '@proxy/admin/web/account-actions'
import { AccountDrawer } from '@proxy/admin/web/accounts/drawer'
import {
  chipCounts,
  filterRows,
  isEligible,
  NO_FILTER,
  nextSort,
  orderOf,
  providersOf,
  type RowFilter,
  type SortKey,
  type SortState,
  sortRows
} from '@proxy/admin/web/accounts/rows'
import { AccountsTable } from '@proxy/admin/web/accounts/table'
import { LoginsToolbar } from '@proxy/admin/web/accounts/toolbar'
import type { Account } from '@proxy/admin/web/api'
import { Hint, Panel } from '@proxy/admin/web/kit'
import { Loaded } from '@proxy/admin/web/loaded'
import { useLoginAgain } from '@proxy/admin/web/login-again'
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
 * The Logins panel and the drawer of the login the hash names.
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
  const again = useLoginAgain(page.editor)
  const [sort, setSort] = useState<SortState | undefined>(undefined)
  const [filter, setFilter] = useState<RowFilter>(NO_FILTER)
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
  const actions: RowActions = {
    write,
    busy: writes.isPending,
    onTest,
    orderOf: (base) => orderOf(accounts, base)
  }
  const anyCooldown = accounts.some((account) => account.cooldowns.length > 0)
  const eligible = accounts.filter(isEligible).length
  const openRow = (provider: string): void => {
    window.location.hash = pageHash('accounts', provider)
  }
  return (
    <>
      <Panel
        icon="users"
        tone="green"
        title="Logins"
        sub={`${String(accounts.length)} provider credentials · ${String(eligible)} routing-eligible · every change here is audited and takes effect on the next request`}
        actions={
          write !== undefined && anyCooldown ? (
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
          ) : undefined
        }
      >
        <LoginsToolbar
          filter={filter}
          counts={chipCounts(accounts)}
          providers={providersOf(accounts)}
          onFilter={setFilter}
        />
        <AccountsTable
          rows={rows}
          sort={sort}
          onSort={(key: SortKey) => {
            setSort(nextSort(sort, key))
          }}
          now={now}
          open={opened?.provider}
          onOpen={openRow}
          actions={actions}
        />
      </Panel>
      <Hint>
        Select a row to see its usage, limits, health and routing. Tokens, keys and OAuth payloads
        are never shown or sent to this page.
      </Hint>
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
          loginAgain={again.controls}
          onClose={() => {
            window.location.hash = pageHash('accounts')
          }}
        />
      )}
      {again.dialog}
    </>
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
          <p className="p-4 text-base-content/60">
            No logins yet. A login is added in a terminal, never over the web.
          </p>
        ) : (
          <AccountsView accounts={accounts} page={page} />
        )
      }
    </Loaded>
  )
}
