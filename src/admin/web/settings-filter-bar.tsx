/**
 * The Settings page's summary chips and filter bar (#445): the chips say how the settings are set
 * (how many there are, how many differ from their default, how many need a restart, how many an
 * environment sets); the filter bar matches a setting's label or key and keeps only the settings
 * off their default when asked.
 *
 * @packageDocumentation
 */

import { Icon } from '@proxy/admin/web/icons'
import { Pill, type PillKind } from '@proxy/admin/web/kit'
import type { ReactElement } from 'react'

/** The counts the summary chips show. */
interface SettingsSummaryCounts {
  /** How many settings the page has. */
  readonly total: number
  /** How many differ from their default. */
  readonly off: number
  /** How many saved settings wait for a reload. */
  readonly restart: number
  /** How many a flag or env var holds. */
  readonly env: number
}

/**
 * The summary chips above the content.
 *
 * @param summary - the counts
 * @param summary.total - how many settings the page has
 * @param summary.off - how many differ from their default
 * @param summary.restart - how many saved settings wait for a reload
 * @param summary.env - how many a flag or env var holds
 * @returns the chips
 */
export function SettingsSummary(summary: SettingsSummaryCounts): ReactElement {
  const chips: readonly {
    readonly count: number
    readonly text: string
    readonly kind: PillKind
  }[] = [
    { count: summary.total, text: 'settings', kind: 'plain' },
    { count: summary.off, text: 'off their default', kind: 'info' },
    { count: summary.restart, text: 'need a restart', kind: 'warn' },
    { count: summary.env, text: 'set by environment', kind: 'plain' }
  ]
  return (
    <div className="flex flex-wrap gap-2">
      {chips.map((chip) => (
        // A count of none reads quiet rather than faded, so it keeps its contrast.
        <Pill key={chip.text} kind={chip.count === 0 ? 'mute' : chip.kind}>
          <span className="font-id font-semibold">{chip.count}</span> {chip.text}
        </Pill>
      ))}
    </div>
  )
}

/**
 * The filter bar: a search box, the "off default only" toggle, and how many settings the filter
 * keeps.
 *
 * @param bar - the filter's text and toggle, how many settings it keeps, and what changes them
 * @param bar.query - the filter box's text
 * @param bar.offOnly - whether only off-default settings are kept
 * @param bar.shown - how many settings the filter keeps
 * @param bar.total - how many settings there are
 * @param bar.onQuery - called with the new text
 * @param bar.onOffOnly - called with the new toggle
 * @returns the bar
 */
export function SettingsFilterBar(bar: {
  readonly query: string
  readonly offOnly: boolean
  readonly shown: number
  readonly total: number
  readonly onQuery: (query: string) => void
  readonly onOffOnly: (offOnly: boolean) => void
}): ReactElement {
  const { query, offOnly, shown, total, onQuery, onOffOnly } = bar
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-box border border-line bg-base-100 px-3 py-2.5">
      <label className="input input-sm min-w-0 flex-1 basis-60 border-line-strong bg-base-100">
        <Icon name="search" className="size-3.5 text-base-content/60" />
        <span className="sr-only">Filter settings by label or key</span>
        <input
          type="search"
          autoComplete="off"
          spellCheck={false}
          placeholder="Filter settings…"
          value={query}
          onChange={(event) => {
            onQuery(event.target.value)
          }}
        />
      </label>
      <label className="flex cursor-pointer items-center gap-2 text-[13px]">
        <input
          type="checkbox"
          className="toggle toggle-sm toggle-primary"
          checked={offOnly}
          onChange={(event) => {
            onOffOnly(event.target.checked)
          }}
        />
        Off default only
      </label>
      <span className="ml-auto text-[12.5px] text-base-content/60" aria-live="polite">
        {shown} of {total} settings
      </span>
    </div>
  )
}
