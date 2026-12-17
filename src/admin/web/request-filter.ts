/**
 * The Requests page's filters (#440): which request rows the page shows. A filter names a chat's
 * status (its outcome, a fallback, or the failure class it ended on), alias, model, login or
 * project, or a text its model, alias, project or logins contain.
 *
 * @remarks
 * A hash names one filter from another page (`#/requests/outcome=failed`, #439); the page starts
 * with it set and the operator changes the rest from the bar. The failure classes are the proxy's
 * (`FailureClassSchema`); the test next to this file keeps the two lists equal.
 *
 * @packageDocumentation
 */

import type { Chat, ChatAttempt } from '@proxy/admin/web/api'
import type { Row } from '@proxy/admin/web/request-rows'

/** The failure classes a route can move on from, as the proxy names them (`FailureClassSchema`). */
export const FAILURE_CLASSES = [
  'rate_limit',
  'unavailable',
  'timeout',
  'auth',
  'refused',
  'upstream_error',
  'context_overflow'
] as const

/** The chat outcomes, and `fallback`, that a status filter can name. */
const OUTCOMES = ['ok', 'fallback', 'failed', 'left', 'rejected'] as const

/** The statuses a filter can name: an outcome, or the failure class a failed chat ended on. */
const STATUSES: readonly string[] = [...OUTCOMES, ...FAILURE_CLASSES]

/**
 * What a filter names for a request sent with no alias (a model named directly). Also the option
 * the alias selector offers for it.
 */
export const NO_ALIAS = '(no alias)'

/** The filters on the page; an unset one matches every row. */
export interface RequestFilters {
  /** An outcome (`ok`, `failed`, …), `fallback`, or a failure class. */
  readonly status?: string | undefined
  /** A chat's alias, or {@link NO_ALIAS}. */
  readonly alias?: string | undefined
  /** The model the chat named, canonical `provider/model-id`. */
  readonly model?: string | undefined
  /** A login the chat's route went to. */
  readonly login?: string | undefined
  /** The project the request named. */
  readonly project?: string | undefined
  /** Text the model, alias, project or any login contains, in any case. */
  readonly text?: string | undefined
}

/** The name of one filter: a key of {@link RequestFilters}. */
export type FilterKey = keyof RequestFilters

/** Which hash key sets which filter: `#/requests/outcome=failed` sets the status. */
const HASH_KEYS: Readonly<Record<string, FilterKey>> = {
  outcome: 'status',
  alias: 'alias',
  model: 'model',
  login: 'login',
  project: 'project'
}

/**
 * Reads the filter a hash names, for the page to start with. A value the page does not offer
 * (`outcome=bogus`) is left out.
 *
 * @param detail - the part of the address after the page, such as `outcome=failed`
 * @returns the filters it names; empty for none
 */
export function presetOf(detail: string | undefined): RequestFilters {
  const match = /^(?<key>[a-z]+)=(?<value>.*)$/u.exec(detail ?? '')
  const key = match?.groups?.['key']
  const value = match?.groups?.['value'] ?? ''
  const field = key === undefined ? undefined : HASH_KEYS[key]
  if (field === undefined) return {}
  if (field === 'status') return STATUSES.includes(value) ? { status: value } : {}
  if (field === 'alias') return { alias: value === '' ? NO_ALIAS : value }
  if (field === 'model') return { model: value }
  if (field === 'login') return { login: value }
  return { project: value }
}

/**
 * Sets one filter, or clears it when the value is empty.
 *
 * @param filters - the filters now
 * @param key - the filter to set
 * @param value - its value, or `''` to clear it
 * @returns the filters after the change
 */
export function withFilter(
  filters: RequestFilters,
  key: FilterKey,
  value: string | undefined
): RequestFilters {
  return { ...filters, [key]: value === '' ? undefined : value }
}

/**
 * Counts the filters that are set.
 *
 * @param filters - the filters
 * @returns how many narrow the rows
 */
export function filterCount(filters: RequestFilters): number {
  return Object.values(filters).filter((chosen) => chosen !== undefined && chosen !== '').length
}

/**
 * Says whether a chat fell back: it went past its first step and was still answered.
 *
 * @param chat - the chat
 * @returns whether it has more than one step and ended ok
 */
export function isFallback(chat: Chat): boolean {
  return chat.outcome === 'ok' && chat.attempts.length > 1
}

/**
 * The failure class a failed chat ended on: the class of its last step that failed, if it had one.
 *
 * @param chat - the chat
 * @returns the class, or `undefined` for a chat that did not fail or whose failure had none
 */
export function failureOf(chat: Chat): string | undefined {
  if (chat.outcome !== 'failed') return undefined
  const last = chat.attempts.findLast(
    (attempt: ChatAttempt) => attempt.outcome === 'failed' || attempt.outcome === 'refused'
  )
  return last?.failure
}

/**
 * The login that served a chat, or the last login its route tried when none served it.
 *
 * @param chat - the chat
 * @returns the login, or `undefined` when the route tried none
 */
export function servingLogin(chat: Chat): string | undefined {
  const served = chat.attempts.find((attempt) => attempt.outcome === 'served')
  return (served ?? chat.attempts.at(-1))?.login
}

/**
 * Says whether a chat's status is the one a filter names.
 *
 * @param chat - the chat
 * @param status - the status
 * @returns whether it matches
 */
function statusMatches(chat: Chat, status: string): boolean {
  if (status === 'fallback') return isFallback(chat)
  if (status === 'ok' || status === 'failed' || status === 'left' || status === 'rejected') {
    return chat.outcome === status
  }
  return failureOf(chat) === status
}

/**
 * Says whether a chat's text contains a search, in its model, alias, project or any login.
 *
 * @param chat - the chat
 * @param search - the search, in any case
 * @returns whether it matches
 */
function textMatches(chat: Chat, search: string): boolean {
  const text = search.toLowerCase()
  const haystack = [
    chat.model,
    chat.alias ?? '',
    chat.project ?? '',
    ...chat.attempts.map((attempt) => attempt.login)
  ]
  return haystack.some((field) => field.toLowerCase().includes(text))
}

/** How each filter is checked against a chat; a set filter must hold for the chat. */
const CHECKS: Readonly<Record<FilterKey, (chat: Chat, value: string) => boolean>> = {
  status: statusMatches,
  alias: (chat, alias) => (alias === NO_ALIAS ? chat.alias === null : chat.alias === alias),
  model: (chat, model) => chat.model === model,
  login: (chat, login) => chat.attempts.some((attempt) => attempt.login === login),
  project: (chat, project) => chat.project === project,
  text: textMatches
}

/** Every filter, in the order they are checked. */
const CHECKED: readonly FilterKey[] = ['status', 'alias', 'model', 'login', 'project', 'text']

/**
 * Says whether a row is one the filters keep: a request whose chat meets every filter that is set.
 * With no filter set every row is kept; with one, a lifecycle event or a request with no chat is
 * not.
 *
 * @param row - the row
 * @param filters - the filters
 * @returns whether the row is shown
 */
export function rowMatches(row: Row, filters: RequestFilters): boolean {
  if (filterCount(filters) === 0) return true
  if (row.kind !== 'request' || row.chat === undefined) return false
  const { chat } = row
  return CHECKED.every((key) => {
    const value = filters[key]
    return value === undefined || value === '' || CHECKS[key](chat, value)
  })
}

/** What the bar's selectors offer: each filter's values on the rows in memory. */
export interface FilterOptions {
  readonly statuses: readonly string[]
  readonly aliases: readonly string[]
  readonly models: readonly string[]
  readonly logins: readonly string[]
  readonly projects: readonly string[]
}

/**
 * The distinct values a filter can take on the rows in memory, sorted, with the one already set
 * included so the selector can still show it.
 *
 * @param values - each row's value for the field
 * @param selected - the value the filter is set to, if any
 * @returns the options
 */
function optionsOf(values: readonly string[], selected: string | undefined): string[] {
  const distinct = new Set(values)
  if (selected !== undefined && selected !== '') distinct.add(selected)
  return [...distinct].toSorted((left, right) => left.localeCompare(right))
}

/**
 * Lists what the bar's selectors offer, from every row in memory (not only the shown ones, so a
 * selector does not empty as the filters narrow).
 *
 * @param rows - every row in memory
 * @param filters - the filters now, so the value set is still listed
 * @returns the options
 */
export function filterOptions(rows: readonly Row[], filters: RequestFilters): FilterOptions {
  const chats = rows.flatMap((row) => (row.kind === 'request' && row.chat ? [row.chat] : []))
  return {
    statuses: STATUSES,
    aliases: optionsOf(
      chats.map((chat) => chat.alias ?? NO_ALIAS),
      filters.alias
    ),
    models: optionsOf(
      chats.map((chat) => chat.model),
      filters.model
    ),
    logins: optionsOf(
      chats.flatMap((chat) => chat.attempts.map((attempt) => attempt.login)),
      filters.login
    ),
    projects: optionsOf(
      chats.flatMap((chat) => (chat.project === null ? [] : [chat.project])),
      filters.project
    )
  }
}
