/**
 * The Accounts page (#367): each login pi has a credential for, with its quota, reserve,
 * cooldowns and place in its provider's routing order. It never shows a credential, and logging
 * in stays in a terminal (the Logins page). An editor tests a login with one 1-token completion
 * (#431), and each quota bar shows when its report was read.
 *
 * @packageDocumentation
 */

import {
  AccountActions,
  type LoginWrite,
  refusalFor,
  useLoginWrites
} from '@proxy/admin/web/account-actions'
import type { Account } from '@proxy/admin/web/api'
import { dayTime, duration, hourMinute, percent, until } from '@proxy/admin/web/format'
import { Loaded } from '@proxy/admin/web/loaded'
import { testRefusalFor, useLoginTest } from '@proxy/admin/web/login-test'
import { useAccounts } from '@proxy/admin/web/queries'
import type { PageView } from '@proxy/admin/web/router'
import type { ReactElement } from 'react'

/** A quota share used past this is a warning. */
const HIGH_USE = 0.8
/** The progress bars' scale. */
const PROGRESS_MAX = 100

/**
 * Says where a login stands in its provider's routing order.
 *
 * @param account - the login
 * @returns `1st of 3`, `disabled`, or `undefined` for a provider's only login
 */
function placeText(account: Account): string | undefined {
  const { place } = account
  if (place === null || place.count <= 1) return place?.disabled === true ? 'disabled' : undefined
  if (place.disabled) return `disabled · ${String(place.position)} of ${String(place.count)}`
  return place.first
    ? `first of ${String(place.count)}`
    : `${String(place.position)} of ${String(place.count)}`
}

/**
 * Shows a login's quota windows, each with when its report was read (#431).
 *
 * @param quota - the login
 * @param quota.account - its latest quota report
 * @returns one bar per window, or nothing when it reported none
 */
function QuotaBars(quota: { readonly account: Account }): ReactElement | null {
  const report = quota.account.quota
  const windows = report?.windows ?? []
  if (report === null || windows.length === 0) return null
  const now = Date.now()
  const readAt = dayTime(report.observedAt)
  return (
    <div className="flex flex-col gap-2">
      {windows.map((window) => (
        <div key={window.name} className="text-sm">
          <div className="flex justify-between">
            <span>{window.name}</span>
            <span className="text-base-content/60">
              {percent(window.used)} used
              {window.resetsAt === undefined ? '' : ` · resets ${until(window.resetsAt, now)}`}
              {` · updated ${readAt}`}
            </span>
          </div>
          <progress
            className={`progress w-full ${window.used > HIGH_USE ? 'progress-warning' : 'progress-success'}`}
            value={Math.round(window.used * PROGRESS_MAX)}
            max={PROGRESS_MAX}
          />
        </div>
      ))}
    </div>
  )
}

/** What a login's test row is given. */
interface TestRowView {
  readonly account: Account
  /** Tests the login; absent for a viewer. */
  readonly onTest: ((login: string) => void) | undefined
  /** Whether this login's test is running. */
  readonly testing: boolean
  /** Why the last test of it was refused, if it was. */
  readonly refusal: string | undefined
}

/**
 * Shows when a login was last tested and how it went, and for an editor the Test button (#431).
 *
 * @param row - the login, and how to test it
 * @returns the row
 */
function TestRow(row: TestRowView): ReactElement {
  const { account, onTest, testing, refusal } = row
  const last = account.lastTest
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {last === null || last === undefined ? (
          <span className="text-base-content/60">not tested since the proxy started</span>
        ) : (
          <>
            <span className={`badge badge-sm ${last.ok ? 'badge-success' : 'badge-error'}`}>
              {last.ok ? 'pass' : `fail: ${last.failure ?? last.code ?? 'unknown'}`}
            </span>
            <span className="text-base-content/60">
              {duration(last.durationMs)} · tested {dayTime(last.testedAt)}
            </span>
          </>
        )}
        {onTest === undefined ? null : (
          <button
            type="button"
            className="btn btn-xs"
            disabled={testing}
            onClick={() => {
              onTest(account.provider)
            }}
          >
            Test
          </button>
        )}
      </div>
      {refusal === undefined ? null : (
        <div role="alert" className="alert alert-soft text-sm">
          {refusal}
        </div>
      )}
    </div>
  )
}

/** What a login's card is given. */
interface AccountCardView {
  readonly account: Account
  /** Its provider's logins, first called first. */
  readonly order: readonly string[]
  /** How an editor changes it; absent for a viewer. */
  readonly write: ((write: LoginWrite) => void) | undefined
  readonly busy: boolean
  /** Why the last change to it was refused, if it was. */
  readonly refusal: string | undefined
  /** Tests the login; absent for a viewer (#431). */
  readonly onTest: ((login: string) => void) | undefined
  /** Whether this login's test is running. */
  readonly testing: boolean
  /** Why the last test of it was refused, if it was. */
  readonly testRefusal: string | undefined
}

/**
 * Shows one login, and for an editor what can be changed about it.
 *
 * @param card - the login, and how to change it
 * @returns the card
 */
function AccountCard(card: AccountCardView): ReactElement {
  const { account } = card
  const place = placeText(account)
  const now = Date.now()
  return (
    <div className="card card-border bg-base-100">
      <div className="card-body gap-3">
        <h3 className="card-title flex-wrap">
          <span className="font-mono">{account.provider}</span>
          {account.label === null ? null : (
            <span className="badge badge-outline">{account.label}</span>
          )}
          <span className="badge badge-ghost badge-sm">
            {account.type === 'oauth' ? 'subscription' : 'API key'}
          </span>
          {place === undefined ? null : <span className="badge badge-ghost badge-sm">{place}</span>}
        </h3>
        <p className="text-sm text-base-content/60">
          {account.availableModelCount} models
          {account.source === undefined ? '' : ` · ${account.source}`}
        </p>
        <QuotaBars account={account} />
        <TestRow
          account={account}
          onTest={card.onTest}
          testing={card.testing}
          refusal={card.testRefusal}
        />
        {account.belowReserve === null ? null : (
          <div role="alert" className="alert alert-warning alert-soft text-sm">
            {percent(account.belowReserve.left)} of {account.belowReserve.window} left, below its
            reserve of {percent(account.belowReserve.reserve)}: routing calls it last
          </div>
        )}
        {account.cooldowns.map((cooldown) => (
          <div
            key={`${cooldown.model ?? ''}-${String(cooldown.until)}`}
            role="alert"
            className="alert alert-soft text-sm"
          >
            {cooldown.reason === 'paused' ? (
              <>
                Paused by {cooldown.by ?? 'an operator'} until {hourMinute(cooldown.until)}
              </>
            ) : (
              <>
                Cooling {cooldown.model ?? 'every model'} after {cooldown.reason},{' '}
                {until(cooldown.until, now)}
              </>
            )}
          </div>
        ))}
        {card.write === undefined ? null : (
          <AccountActions
            account={account}
            order={card.order}
            write={card.write}
            busy={card.busy}
          />
        )}
        {card.refusal === undefined ? null : (
          <div role="alert" className="alert alert-error alert-soft text-sm">
            {card.refusal}
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * Groups the logins by the provider they log in to, in the order the providers first appear,
 * each provider's logins in routing order.
 *
 * @param accounts - the logins, in pi's order
 * @returns one group per provider
 */
function providerGroups(
  accounts: readonly Account[]
): { readonly base: string; readonly logins: readonly Account[] }[] {
  const groups = new Map<string, Account[]>()
  for (const account of accounts) {
    groups.set(account.base, [...(groups.get(account.base) ?? []), account])
  }
  return [...groups].map(([base, logins]) => ({
    base,
    logins: logins.toSorted(
      (left, right) => (left.place?.position ?? 0) - (right.place?.position ?? 0)
    )
  }))
}

/**
 * The Accounts page.
 *
 * @param page - who is signed in, as every page is given it
 * @returns the page
 */
export function AccountsPage(page: PageView): ReactElement {
  const query = useAccounts()
  const writes = useLoginWrites()
  const tests = useLoginTest()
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
  return (
    <Loaded query={query}>
      {(accounts) =>
        accounts.length === 0 ? (
          <p className="p-4 text-base-content/60">No logins yet: see the Logins page.</p>
        ) : (
          <div className="flex flex-col gap-6">
            {write !== undefined && accounts.some((account) => account.cooldowns.length > 0) ? (
              <div>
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
              </div>
            ) : null}
            {providerGroups(accounts).map((group) => (
              <section key={group.base} className="flex flex-col gap-2">
                <h2 className="text-lg font-semibold">
                  {group.base}{' '}
                  <span className="text-sm text-base-content/60">
                    {group.logins.length} {group.logins.length === 1 ? 'login' : 'logins'}
                  </span>
                </h2>
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {group.logins.map((account) => (
                    <AccountCard
                      key={account.provider}
                      account={account}
                      order={group.logins.map((each) => each.provider)}
                      write={write}
                      busy={writes.isPending}
                      refusal={refusalFor(writes, account.provider)}
                      onTest={onTest}
                      testing={tests.isPending && tests.variables === account.provider}
                      testRefusal={testRefusalFor(tests, account.provider)}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )
      }
    </Loaded>
  )
}
