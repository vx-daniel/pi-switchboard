/**
 * The Settings page's filter bar (#445): a box that matches a setting's label or key, an "off
 * default only" toggle, and how many settings the filter keeps.
 *
 * @packageDocumentation
 */

import type { ReactElement } from 'react'

/**
 * The filter bar.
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
    <div className="flex flex-wrap items-center gap-3">
      <label className="input input-sm min-w-0 flex-1 basis-56">
        <span className="sr-only">Filter settings by label or key</span>
        <input
          type="search"
          autoComplete="off"
          spellCheck={false}
          placeholder="Filter by label or key"
          value={query}
          onChange={(event) => {
            onQuery(event.target.value)
          }}
        />
      </label>
      <label className="label cursor-pointer gap-2 text-sm">
        <input
          type="checkbox"
          className="toggle toggle-sm"
          checked={offOnly}
          onChange={(event) => {
            onOffOnly(event.target.checked)
          }}
        />
        Off default only
      </label>
      <span className="text-sm text-base-content/60" aria-live="polite">
        {shown} of {total} settings
      </span>
    </div>
  )
}
