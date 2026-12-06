/**
 * The admin pages' router (#367): the page is the URL's hash (`#/accounts`), so `/admin/` is the
 * only address the server answers and a page can be bookmarked or reloaded. A hash may name a
 * part of its page after it (`#/settings/port`, #438), which the page brings into view.
 *
 * @packageDocumentation
 */

import type { StatsWindow } from '@proxy/admin/web/api'
import { useSyncExternalStore } from 'react'

/** The rail's groups (#438), in order: what an operator does on the pages in each. */
export const GROUPS = ['Operate', 'Route', 'Understand', 'Setup'] as const

/**
 * The pages: Overview, the landing page (#439), then the console's in its order (its `1`–`6`),
 * then Logins and Activity (#444), which the console has no tab for. Each has the key that opens
 * it, the rail group it sits in and the line under its title; the console's keys stay its own.
 */
export const PAGES = [
  {
    id: 'overview',
    key: '0',
    title: 'Overview',
    group: 'Operate',
    subtitle: 'Is anything wrong, where traffic went, and will the subscriptions last'
  },
  {
    id: 'requests',
    key: '1',
    title: 'Requests',
    group: 'Operate',
    subtitle: 'Live requests and the proxy log · metadata only, in memory'
  },
  {
    id: 'accounts',
    key: '2',
    title: 'Accounts',
    group: 'Route',
    subtitle: 'Logins, quota windows, reserves and cooldowns'
  },
  {
    id: 'stats',
    key: '3',
    title: 'Stats',
    group: 'Understand',
    subtitle: 'Traffic, models and budgets'
  },
  {
    id: 'router',
    key: '4',
    title: 'Router',
    group: 'Route',
    subtitle: 'Aliases, what a request would do now, cooldowns and the models'
  },
  {
    id: 'settings',
    key: '5',
    title: 'Settings',
    group: 'Setup',
    subtitle: 'proxy-config.json · where each value comes from and when it applies'
  },
  {
    id: 'doctor',
    key: '6',
    title: 'Doctor',
    group: 'Understand',
    subtitle: 'What needs attention, and how to fix it'
  },
  {
    id: 'logins',
    key: '7',
    title: 'Logins',
    group: 'Setup',
    subtitle: 'How a login reaches this proxy · never over the web'
  },
  {
    id: 'activity',
    key: '8',
    title: 'Activity',
    group: 'Setup',
    subtitle: 'Who changed what, from the web, the console or pi · 90 days'
  },
  {
    id: 'connect',
    key: '9',
    title: 'Connect',
    group: 'Setup',
    subtitle: 'Base URL, model and alias IDs, and client configs'
  }
] as const satisfies readonly {
  readonly id: string
  readonly key: string
  readonly title: string
  readonly group: (typeof GROUPS)[number]
  readonly subtitle: string
}[]

/** A page's ID. */
export type PageId = (typeof PAGES)[number]['id']

/** What every page is given: the window Stats and Doctor share, and whether the operator edits. */
export interface PageView {
  readonly statsWindow: StatsWindow
  readonly onPickWindow: (statsWindow: StatsWindow) => void
  /** Whether the operator may change settings (the editor role). */
  readonly editor: boolean
}

/** A hash's page and the part of it named after the page, `#/{page}/{detail}`. */
const HASH = /^#\/(?<page>[^/]*)(?:\/(?<detail>.*))?$/u

/** The pages renamed since a bookmark was made: the Models page is the Router page now (#441). */
const RENAMED_PAGES: ReadonlyMap<string, PageId> = new Map([['models', 'router']])

/**
 * Reads the page a hash names: the first page for any other hash, and the page a renamed one
 * became.
 *
 * @param hash - `location.hash`, such as `#/accounts`
 * @returns the page
 */
function pageOf(hash: string): PageId {
  const named = HASH.exec(hash)?.groups?.['page'] ?? ''
  return PAGES.find((page) => page.id === named)?.id ?? RENAMED_PAGES.get(named) ?? 'overview'
}

/**
 * Reads the part of its page a hash names after it: `port` for `#/settings/port`.
 *
 * @param hash - `location.hash`
 * @returns the part, decoded, or `undefined` for none
 */
function detailOf(hash: string): string | undefined {
  const detail = HASH.exec(hash)?.groups?.['detail']
  if (detail === undefined || detail === '') return undefined
  try {
    return decodeURIComponent(detail)
  } catch {
    // A bad escape (`#/settings/%`, a truncated link) names nothing; the page opens at its top
    // rather than the whole UI failing to render (#450 review).
    return undefined
  }
}

/**
 * The element ID of a setting's row on the Settings page, which `#/settings/{key}` brings into
 * view (#438).
 *
 * @param key - the setting's key
 * @returns the ID
 */
export function settingRowId(key: string): string {
  return `setting-${key}`
}

/**
 * Names the hash that opens a page, at a part of it when one is given.
 *
 * @param page - the page
 * @param detail - the part of it, such as a setting's key
 * @returns the hash, such as `#/settings/port`
 */
export function pageHash(page: PageId, detail?: string): string {
  return detail === undefined ? `#/${page}` : `#/${page}/${encodeURIComponent(detail)}`
}

/**
 * Subscribes to the hash changing.
 *
 * @param onChange - called when it does
 * @returns a function that unsubscribes
 */
function subscribe(onChange: () => void): () => void {
  window.addEventListener('hashchange', onChange)
  return () => {
    window.removeEventListener('hashchange', onChange)
  }
}

/**
 * Reads the current hash.
 *
 * @returns `location.hash`
 */
function currentHash(): string {
  return window.location.hash
}

/**
 * Follows the page the URL names.
 *
 * @returns the current page, again whenever the hash changes
 */
export function useCurrentPage(): PageId {
  return pageOf(useSyncExternalStore(subscribe, currentHash))
}

/**
 * Follows the part of its page the URL names (#438).
 *
 * @returns the part, again whenever the hash changes, or `undefined` for none
 */
export function useHashDetail(): string | undefined {
  return detailOf(useSyncExternalStore(subscribe, currentHash))
}
