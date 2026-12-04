/**
 * The Overview's figures (#439): each tile's value and its change against the earlier windows'
 * average, and the rows of "where traffic went". Every number is a field of an API answer; these
 * pick and word them.
 *
 * @packageDocumentation
 */

import type { Account, Overview, OverviewFigures, Usage } from '@proxy/admin/web/api'
import { dollars, duration, percent, tokens } from '@proxy/admin/web/format'
import { pageHash, type PageId } from '@proxy/admin/web/router'

/** Whether more of a figure is better, worse, or neither. */
type Better = 'up' | 'down' | 'neither'

/** One tile. */
export interface Tile {
  readonly label: string
  readonly value: string
  /** Its change against the earlier windows: `▲ 12%`, `▼ 0.4 pp`; `undefined` with none. */
  readonly change: string | undefined
  /** Whether the change is good news, bad news, or neither. */
  readonly tone: 'good' | 'bad' | 'neutral'
  readonly hint: string
  /** Where the tile goes. */
  readonly href: string
}

/** A figure the tiles read, how it is shown, and how it changes. */
interface TileSpec {
  readonly label: string
  readonly read: (figures: OverviewFigures) => number | null
  readonly show: (value: number) => string
  /** `share` changes are in percentage points, `count` ones relative. */
  readonly kind: 'count' | 'share'
  readonly better: Better
  readonly hint: string
  readonly page: PageId
  readonly detail?: string
}

/** The tiles, in the mock's order. */
const TILES: readonly TileSpec[] = [
  {
    label: 'requests',
    read: (figures) => figures.requests,
    show: (value) => tokens(Math.round(value)),
    kind: 'count',
    better: 'neither',
    hint: 'Finished requests that reached a model',
    page: 'requests'
  },
  {
    label: 'success',
    read: (figures) => figures.successRate,
    show: percent,
    kind: 'share',
    better: 'up',
    hint: 'Requests that did not fail, after any fallback',
    page: 'requests',
    detail: 'outcome=failed'
  },
  {
    label: 'fallbacks',
    read: (figures) => figures.fallbacks,
    show: (value) => tokens(Math.round(value)),
    kind: 'count',
    better: 'down',
    hint: 'Times a request moved on to the next login or target',
    page: 'stats'
  },
  {
    label: 'estimated cost',
    read: (figures) => figures.costUsd,
    show: dollars,
    kind: 'count',
    better: 'neither',
    hint: 'Catalog list prices, est: a subscription is billed flat',
    page: 'stats'
  },
  {
    label: 'cache hit',
    read: (figures) => figures.cacheHitRate,
    show: percent,
    kind: 'share',
    better: 'up',
    hint: 'Prompt tokens read from the provider’s cache',
    page: 'stats'
  },
  {
    label: 'first event',
    read: (figures) => figures.averageFirstEventMs,
    show: duration,
    kind: 'count',
    better: 'down',
    hint: 'Average time to a stream’s first event',
    page: 'stats'
  },
  {
    label: 'duration',
    read: (figures) => figures.averageMs,
    show: duration,
    kind: 'count',
    better: 'down',
    hint: 'Average time a request took, a stream to its last token',
    page: 'stats'
  },
  {
    label: 'tokens',
    read: (figures) => figures.inputTokens + figures.cacheReadTokens + figures.outputTokens,
    show: (value) => tokens(Math.round(value)),
    kind: 'count',
    better: 'neither',
    hint: 'Prompt and completion tokens',
    page: 'stats'
  }
]

/** Percent in a whole, for relative changes and percentage points. */
const PERCENT = 100

/**
 * Words a change and judges it.
 *
 * @param spec - the figure
 * @param now - its value now
 * @param earlier - its earlier average, or `null`
 * @returns the change and its tone
 */
function changeOf(
  spec: TileSpec,
  now: number,
  earlier: number | null
): { readonly change: string | undefined; readonly tone: Tile['tone'] } {
  if (earlier === null || (spec.kind === 'count' && earlier === 0)) {
    return { change: undefined, tone: 'neutral' }
  }
  const delta =
    spec.kind === 'share' ? (now - earlier) * PERCENT : ((now - earlier) / earlier) * PERCENT
  const arrow = delta >= 0 ? '▲' : '▼'
  const change = `${arrow} ${Math.abs(delta).toFixed(1)}${spec.kind === 'share' ? ' pp' : '%'}`
  if (spec.better === 'neither' || delta === 0) return { change, tone: 'neutral' }
  return { change, tone: delta > 0 === (spec.better === 'up') ? 'good' : 'bad' }
}

/**
 * Builds the tiles.
 *
 * @param overview - the window's figures and the earlier average
 * @returns one tile per figure the window has
 */
export function tilesOf(overview: Overview): Tile[] {
  const { now, earlier } = overview
  if (now === null) return []
  return TILES.map((spec) => {
    const value = spec.read(now)
    const before = earlier === null ? null : spec.read(earlier)
    const { change, tone } =
      value === null
        ? { change: undefined, tone: 'neutral' as const }
        : changeOf(spec, value, before)
    return {
      label: spec.label,
      value: value === null ? '—' : spec.show(value),
      change,
      tone,
      hint: spec.hint,
      href: pageHash(spec.page, spec.detail)
    }
  })
}

/**
 * Says what the changes compare with.
 *
 * @param overview - the figures
 * @returns `against the average of 6 earlier days`, or why there is none
 */
export function comparedWith(overview: Overview): string {
  if (overview.earlier === null) return 'No earlier window in the stats file to compare with.'
  const unit = overview.window === 'today' ? 'day' : 'week'
  const count = overview.earlierWindows
  return `Changes compare with the average of ${String(count)} earlier ${unit}${count === 1 ? '' : 's'}.`
}

/** What the breakdown can be by. */
export const DIMENSIONS = ['outcome', 'alias', 'model', 'login', 'project'] as const
/** One of {@link DIMENSIONS}. */
export type Dimension = (typeof DIMENSIONS)[number]

/** One row of the breakdown. */
export interface ShareRow {
  readonly label: string
  readonly count: number
  /** Its estimated cost, where the stats file has one. */
  readonly costUsd: number | undefined
  /** Where the row goes, with its filter. */
  readonly href: string
}

/** What the breakdown reads. */
export interface BreakdownSources {
  readonly overview: Overview
  readonly usage: Usage | undefined
  readonly accounts: readonly Account[] | undefined
}

/**
 * Builds the breakdown's rows by one dimension, most first.
 *
 * @param by - the dimension
 * @param sources - the overview, the window's stats and the logins
 * @returns the rows
 */
export function breakdownOf(by: Dimension, sources: BreakdownSources): ShareRow[] {
  const { usage } = sources
  const requests = (detail: string): string => pageHash('requests', detail)
  switch (by) {
    case 'outcome':
      return sources.overview.outcomes.map((row) => ({
        label: row.outcome,
        count: row.requests,
        costUsd: undefined,
        href: requests(`outcome=${row.outcome}`)
      }))
    case 'alias':
      return (usage?.aliases ?? []).map((row) => ({
        label: row.alias ?? '(a model named directly)',
        count: row.requests,
        costUsd: row.cost_usd,
        href: requests(row.alias === null ? 'alias=' : `alias=${row.alias}`)
      }))
    case 'model':
      return (usage?.models ?? []).map((row) => ({
        label: row.model,
        count: row.requests,
        costUsd: row.cost_usd,
        href: requests(`model=${row.model}`)
      }))
    case 'login':
      return (sources.accounts ?? [])
        .map((account) => ({
          label: account.provider,
          count: account.traffic?.tried ?? 0,
          costUsd: undefined,
          href: pageHash('accounts')
        }))
        .filter((row) => row.count > 0)
        .toSorted((left, right) => right.count - left.count)
    case 'project':
    default:
      return (usage?.projects ?? []).map((row) => ({
        label: row.project,
        count: row.requests,
        costUsd: row.cost_usd,
        href: pageHash('stats')
      }))
  }
}

/** What each dimension's counts are, for the line under the card's title. */
export const DIMENSION_NOTES: Readonly<Record<Dimension, string>> = {
  outcome: 'requests by how they ended, rejected ones included · from the stats file',
  alias: 'requests by the alias they named · cost est',
  model: 'requests by the model that served them · cost est',
  login:
    'calls to each login among the requests still in memory: the stats file counts a login’s calls under its provider',
  project: 'requests by X-Switchboard-Project · cost est'
}
