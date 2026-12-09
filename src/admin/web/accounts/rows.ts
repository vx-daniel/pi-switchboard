/**
 * The Accounts table's rows (#442): each login's status as routing sees it, where it stands in its
 * provider's order, and how the table sorts, filters and counts the logins. Pure: the page passes
 * in the logins and the sort and filter it shows.
 *
 * @packageDocumentation
 */

import type { Account } from '@proxy/admin/web/api'
import { hourMinute, percent } from '@proxy/admin/web/format'

/**
 * What a login's status is: a failing credential, disabled, paused by an operator, cooling after a
 * failure, below its quota reserve, or healthy.
 */
export type StatusKind = 'failing' | 'disabled' | 'paused' | 'cooling' | 'below' | 'ok'

/** A login's status, as the table names it: the pill's word, and the line under it, if any. */
interface LoginStatus {
  readonly kind: StatusKind
  readonly text: string
  readonly detail: string | undefined
}

/** The columns the table sorts by; the quota windows column is not one of them. */
const SORT_KEYS = ['account', 'status', 'order', 'served', 'lastError'] as const
/** One column the table sorts by. */
export type SortKey = (typeof SORT_KEYS)[number]
/** How the table is sorted: by a column, ascending or descending. */
export interface SortState {
  readonly key: SortKey
  readonly direction: 'asc' | 'desc'
}

/** The filter chips: every login, or those of one status (a pause counts as a cooldown). */
export const STATUS_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'failing', label: 'Credential failing' },
  { id: 'below', label: 'Below reserve' },
  { id: 'cooling', label: 'In cooldown' },
  { id: 'disabled', label: 'Disabled' },
  { id: 'ok', label: 'Healthy' }
] as const
/** One filter chip's ID. */
export type StatusFilter = (typeof STATUS_FILTERS)[number]['id']

/** What the table filters by: a status, a provider, a text, and whether disabled logins hide. */
export interface RowFilter {
  readonly status: StatusFilter
  /** The base provider, or `all`. */
  readonly provider: string
  readonly text: string
  readonly hideDisabled: boolean
}

/** The filter the page opens with: every login. */
export const NO_FILTER: RowFilter = {
  status: 'all',
  provider: 'all',
  text: '',
  hideDisabled: false
}

/** How much a status ranks when sorting: a disabled login sorts last. */
const STATUS_RANK: Readonly<Record<StatusKind, number>> = {
  failing: 0,
  ok: 1,
  below: 2,
  cooling: 3,
  paused: 4,
  disabled: 5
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
 * Says what a healthy login's status is: healthy, or below its reserve, with a model of it that
 * cools down named under it. A cooldown of one model (a 503/529, under every login) is not the
 * login cooling, and the login's end-now does not clear it (#469 review).
 *
 * @param account - the login
 * @param model - the cooldown of one model that lasts longest, if any
 * @returns its status
 */
function liveStatus(
  account: Account,
  model: Account['cooldowns'][number] | undefined
): LoginStatus {
  const cooling =
    model === undefined
      ? undefined
      : `${model.model ?? 'a model'} cooling until ${hourMinute(model.until)}, ${model.reason}`
  const below = account.belowReserve
  if (below === null) return { kind: 'ok', text: 'healthy', detail: cooling }
  return {
    kind: 'below',
    text: 'below reserve',
    detail: cooling ?? `${percent(below.left)} of ${below.window} left`
  }
}

/**
 * Says what a login with a failing credential shows under its status: when it started failing and
 * why, and that routing passes it over too when it is disabled.
 *
 * @param account - the login, whose credential fails
 * @returns the line under its status
 */
function failingDetail(account: Account): string {
  const { credential } = account
  const reason = credential.lastFailure?.reason ?? 'unknown reason'
  const since =
    credential.failingSince === null ? '' : `since ${hourMinute(credential.failingSince)} · `
  const disabled = isDisabled(account) ? 'disabled · ' : ''
  return `${disabled}${since}${reason}`
}

/**
 * Says where a login stands for routing: disabled first, then a pause by an operator, then the
 * login's own cooldown that lasts longest, then below its reserve, else healthy.
 *
 * @param account - the login
 * @returns its routing status
 */
function routingStatus(account: Account): LoginStatus {
  if (isDisabled(account)) return { kind: 'disabled', text: 'disabled', detail: undefined }
  const cooldowns = account.cooldowns.toSorted((left, right) => right.until - left.until)
  const paused = cooldowns.find((cooldown) => cooldown.reason === 'paused')
  if (paused !== undefined) {
    const by = paused.by === undefined ? '' : ` · by ${paused.by}`
    return { kind: 'paused', text: 'paused', detail: `until ${hourMinute(paused.until)}${by}` }
  }
  const cooling = cooldowns.find((cooldown) => cooldown.model === undefined)
  if (cooling !== undefined) {
    return {
      kind: 'cooling',
      text: 'in cooldown',
      detail: `until ${hourMinute(cooling.until)} · ${cooling.reason}`
    }
  }
  return liveStatus(account, cooldowns[0])
}

/**
 * Says what a login's status is: a failing credential first, since routing still calls it and its
 * requests fail (#484), then where it stands for routing.
 *
 * @param account - the login
 * @returns its status
 */
export function statusOf(account: Account): LoginStatus {
  if (account.credential.status === 'failing') {
    return { kind: 'failing', text: 'credential failing', detail: failingDetail(account) }
  }
  return routingStatus(account)
}

/**
 * Says which filter chip a login's status falls under: a pause is a cooldown.
 *
 * @param account - the login
 * @returns the chip
 */
function chipOf(account: Account): Exclude<StatusFilter, 'all'> {
  const kind = statusOf(account).kind
  return kind === 'paused' ? 'cooling' : kind
}

/**
 * Counts the logins under each filter chip.
 *
 * @param accounts - every login
 * @returns each chip's count
 */
export function chipCounts(accounts: readonly Account[]): Record<StatusFilter, number> {
  const counts: Record<StatusFilter, number> = {
    all: accounts.length,
    failing: 0,
    below: 0,
    cooling: 0,
    disabled: 0,
    ok: 0
  }
  for (const account of accounts) counts[chipOf(account)] += 1
  return counts
}

/**
 * Says whether routing may call a login now: not disabled, paused or cooling. A failing credential
 * does not stop routing from calling it.
 *
 * @param account - the login
 * @returns whether it is eligible
 */
export function isEligible(account: Account): boolean {
  const kind = routingStatus(account).kind
  return kind === 'ok' || kind === 'below'
}

/**
 * Says where a login stands in its provider's routing order.
 *
 * @param account - the login
 * @returns `2 of 3`, or `—` for a login with no place
 */
export function orderText(account: Account): string {
  const { place } = account
  if (place === null) return '—'
  return `${String(place.position)} of ${String(place.count)}`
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
  return account.traffic?.lastFailure?.at ?? 0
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
 * Says whether a login's name, provider, label or status contains a text.
 *
 * @param account - the login
 * @param needle - the text, lower case and trimmed
 * @returns whether it does
 */
function matchesText(account: Account, needle: string): boolean {
  if (needle === '') return true
  const status = statusOf(account)
  return [
    account.provider,
    account.base,
    account.label ?? '',
    status.text,
    status.detail ?? ''
  ].some((field) => field.toLowerCase().includes(needle))
}

/**
 * Keeps the logins the filter lets through: those of the chip's status and the provider picked,
 * not the disabled ones when hidden, and those whose name, provider, label or status contains the
 * text.
 *
 * @param accounts - the logins
 * @param filter - the chip, provider, text and hide-disabled switch
 * @returns the logins that pass
 */
export function filterRows(accounts: readonly Account[], filter: RowFilter): Account[] {
  const needle = filter.text.trim().toLowerCase()
  return accounts.filter(
    (account) =>
      (filter.status === 'all' || chipOf(account) === filter.status) &&
      (filter.provider === 'all' || account.base === filter.provider) &&
      !(filter.hideDisabled && isDisabled(account)) &&
      matchesText(account, needle)
  )
}

/**
 * Lists the providers the logins belong to, once each, in the logins' order.
 *
 * @param accounts - every login
 * @returns the base providers
 */
export function providersOf(accounts: readonly Account[]): string[] {
  return [...new Set(accounts.map((account) => account.base))]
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

/**
 * Names a login as the page shows it: its label when it has one, else its ID.
 *
 * @param account - the login
 * @returns the name
 */
export function displayName(account: Account): string {
  return account.label ?? account.provider
}

/**
 * Says what a login is under its name, in mono: its ID when a label names it, its provider when it
 * is one of another's logins, and its kind.
 *
 * @param account - the login
 * @returns `anthropic-2 · OAuth`, or `groq · API key`
 */
export function identityLine(account: Account): string {
  const kind = account.type === 'oauth' ? 'OAuth' : 'API key'
  return `${account.provider} · ${kind}`
}
