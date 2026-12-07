/**
 * The admin pages' router (#367): the page is the URL's hash (`#/accounts`), so `/admin/` is the
 * only address the server answers and a page can be bookmarked or reloaded. A hash may name a
 * part of its page after it (`#/settings/port`, #438), which the page brings into view.
 *
 * @packageDocumentation
 */

import type { StatsWindow } from '@proxy/admin/web/api'
import type { IconName } from '@proxy/admin/web/icons'
import type { Tone } from '@proxy/admin/web/kit'
import { useSyncExternalStore } from 'react'

/** The rail's groups (#438), in order: what an operator does on the pages in each. */
export const GROUPS = ['Operate', 'Route', 'Understand', 'Setup'] as const

/**
 * The pages, in the redesign mock's rail order (`docs/design/admin-ui-mock.html`). Each has the
 * key that opens it, its rail group, the line under its title, and its look: one icon and one tone
 * the rail, the title and the palette share, so a page looks like itself wherever it is met.
 */
export const PAGES = [
  {
    id: 'overview',
    key: '1',
    title: 'Overview',
    group: 'Operate',
    subtitle: 'Today at a glance',
    icon: 'overview',
    tone: 'blue'
  },
  {
    id: 'requests',
    key: '2',
    title: 'Requests',
    group: 'Operate',
    subtitle: 'Live request log · metadata only, in memory',
    icon: 'list',
    tone: 'cyan'
  },
  {
    id: 'router',
    key: '3',
    title: 'Router',
    group: 'Route',
    subtitle: 'Aliases, targets, fallback classes, cooldowns and a dry run',
    icon: 'route',
    tone: 'violet'
  },
  {
    id: 'accounts',
    key: '4',
    title: 'Accounts',
    group: 'Route',
    subtitle: 'Logins, quota windows, spend and health',
    icon: 'users',
    tone: 'green'
  },
  {
    id: 'stats',
    key: '5',
    title: 'Stats',
    group: 'Understand',
    subtitle: 'Traffic, model performance and budgets',
    icon: 'chart',
    tone: 'teal'
  },
  {
    id: 'doctor',
    key: '6',
    title: 'Doctor',
    group: 'Understand',
    subtitle: 'What needs attention, and the page that fixes it',
    icon: 'shield',
    tone: 'orange'
  },
  {
    id: 'connect',
    key: '7',
    title: 'Connect',
    group: 'Setup',
    subtitle: 'Base URL, model IDs, client configs and logins',
    icon: 'plug',
    tone: 'blue'
  },
  {
    id: 'activity',
    key: '8',
    title: 'Activity',
    group: 'Setup',
    subtitle: 'Read-only audit trail',
    icon: 'history',
    tone: 'slate'
  },
  {
    id: 'settings',
    key: '9',
    title: 'Settings',
    group: 'Setup',
    subtitle: 'Every config field · where it comes from and when it applies',
    icon: 'settings',
    tone: 'slate'
  }
] as const satisfies readonly {
  readonly id: string
  readonly key: string
  readonly title: string
  readonly group: (typeof GROUPS)[number]
  readonly subtitle: string
  readonly icon: IconName
  readonly tone: Tone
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

/**
 * The pages renamed or folded since a bookmark was made: the Models page is the Router page now
 * (#441), and how a login reaches the proxy is on Connect, as in the redesign mock.
 */
const RENAMED_PAGES: ReadonlyMap<string, PageId> = new Map([
  ['models', 'router'],
  ['logins', 'connect']
])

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
