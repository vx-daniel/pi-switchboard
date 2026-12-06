/**
 * The Accounts table's rows (#442): each login's status as routing sees it, where it stands in its
 * provider's order, and how the table sorts and filters the logins. Pure: the page passes in the
 * logins and the sort and filter it shows.
 *
 * @packageDocumentation
 */

import type { Account } from '@proxy/admin/web/api'
import { hourMinute } from '@proxy/admin/web/format'

/** What a login's status is: disabled, paused by an operator, cooling after a failure, or ok. */
export type StatusKind = 'disabled' | 'paused' | 'cooling' | 'ok'

/** A login's status, as the table names it. */
export interface LoginStatus {
  readonly kind: StatusKind
  readonly text: string
}

/** The columns the table sorts by; the quota windows column is not one of them. */
const SORT_KEYS = ['account', 'status', 'order', 'served', 'lastError', 'tested'] as const
/** One column the table sorts by. */
export type SortKey = (typeof SORT_KEYS)[number]
/** How the table is sorted: by a column, ascending or descending. */
export interface SortState {
  readonly key: SortKey
  readonly direction: 'asc' | 'desc'
}

/** What the table filters by: a text the login's name, label or status contains, and the disabled logins. */
export interface RowFilter {
  readonly text: string
  readonly hideDisabled: boolean
}

/** How much a status ranks when sorting: a disabled login sorts last. */
const STATUS_RANK: Readonly<Record<StatusKind, number>> = {
  ok: 0,
  cooling: 1,
  paused: 2,
  disabled: 3
}

/**
 * Says whether a login is disabled for routing (`routing.logins.disabled`).
 *
 * @param account - the login
 * @returns whether routing never calls it
 */
export function isDisabled(account: Account): boolean {
  return account.place?.disabled === true
}

/**
 * Says where a login's status stands: disabled first, then a pause by an operator, then the
 * login's own cooldown that lasts longest, else ok. A cooldown of one model (a 503/529, under
 * every login) is not the login cooling: the login stays ok, and the text names the model, which
 * the login's end-now does not clear (#469 review).
 *
 * @param account - the login
 * @returns its status
 */
export function statusOf(account: Account): LoginStatus {
  if (isDisabled(account)) return { kind: 'disabled', text: 'disabled' }
  const cooldowns = account.cooldowns.toSorted((left, right) => right.until - left.until)
  const paused = cooldowns.find((cooldown) => cooldown.reason === 'paused')
  if (paused !== undefined) {
    return { kind: 'paused', text: `paused until ${hourMinute(paused.until)}` }
  }
  const cooling = cooldowns.find((cooldown) => cooldown.model === undefined)
  if (cooling !== undefined) {
    return {
      kind: 'cooling',
      text: `cooling until ${hourMinute(cooling.until)}, ${cooling.reason}`
    }
  }
  const model = cooldowns[0]
  if (model === undefined) return { kind: 'ok', text: 'ok' }
  return {
    kind: 'ok',
    text: `ok · ${model.model ?? 'a model'} cooling until ${hourMinute(model.until)}, ${model.reason}`
  }
}

/**
 * Says where a login stands in its provider's routing order.
 *
 * @param account - the login
 * @returns `first of 3`, `2 of 3`, `disabled · 2 of 2`, `disabled`, or `—` for a login with no place
 */
export function orderText(account: Account): string {
  const { place } = account
  if (place === null) return '—'
  if (place.count <= 1) return place.disabled ? 'disabled' : '—'
  const of = `${String(place.position)} of ${String(place.count)}`
  if (place.disabled) return `disabled · ${of}`
  return place.first ? `first of ${String(place.count)}` : of
}

/**
 * Reads one sort key from a login.
 *
 * @param account - the login
 * @param key - the column
 * @returns the value the column sorts by
 */
function sortValue(account: Account, key: SortKey): string | number {
  if (key === 'account') return account.provider
  if (key === 'status') return STATUS_RANK[statusOf(account).kind]
  if (key === 'order') return account.place?.position ?? 0
  if (key === 'served') return account.traffic?.served ?? 0
  if (key === 'lastError') return account.traffic?.lastFailure?.at ?? 0
  return account.lastTest?.testedAt ?? 0
}

/**
 * Sorts the logins by a column. Without a sort, they keep pi's order.
 *
 * @param accounts - the logins
 * @param sort - the column and direction, or `undefined` for none
 * @returns a new list in that order
 */
export function sortRows(accounts: readonly Account[], sort: SortState | undefined): Account[] {
  if (sort === undefined) return [...accounts]
  const sign = sort.direction === 'asc' ? 1 : -1
  return accounts.toSorted((left, right) => {
    const leftValue = sortValue(left, sort.key)
    const rightValue = sortValue(right, sort.key)
    if (typeof leftValue === 'number' && typeof rightValue === 'number') {
      return sign * (leftValue - rightValue)
    }
    return sign * String(leftValue).localeCompare(String(rightValue))
  })
}

/**
 * Turns a click on a column header into the sort it asks for: a new column sorts ascending, the
 * same column flips.
 *
 * @param current - the sort now, or `undefined` for none
 * @param key - the column clicked
 * @returns the sort after the click
 */
export function nextSort(current: SortState | undefined, key: SortKey): SortState {
  if (current?.key !== key) return { key, direction: 'asc' }
  return { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
}

/**
 * Keeps the logins the filter lets through: not the disabled ones when hidden, and those whose
 * name, provider, label or status contains the text.
 *
 * @param accounts - the logins
 * @param filter - the text and the hide-disabled switch
 * @returns the logins that pass
 */
export function filterRows(accounts: readonly Account[], filter: RowFilter): Account[] {
  const needle = filter.text.trim().toLowerCase()
  return accounts.filter((account) => {
    if (filter.hideDisabled && isDisabled(account)) return false
    if (needle === '') return true
    return [account.provider, account.base, account.label ?? '', statusOf(account).text].some(
      (field) => field.toLowerCase().includes(needle)
    )
  })
}

/**
 * Lists a provider's logins in the order routing calls them, first first.
 *
 * @param accounts - every login
 * @param base - the provider
 * @returns the logins' names, in that order
 */
export function orderOf(accounts: readonly Account[], base: string): string[] {
  return accounts
    .filter((account) => account.base === base)
    .toSorted((left, right) => (left.place?.position ?? 0) - (right.place?.position ?? 0))
    .map((account) => account.provider)
}
