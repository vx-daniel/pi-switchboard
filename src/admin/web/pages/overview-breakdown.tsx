/**
 * The Overview's "where traffic went" (#439): the window's requests by outcome, alias, model,
 * login or project, each row a link to the page that lists it, with its filter.
 *
 * @packageDocumentation
 */

import type { Overview, StatsWindow } from '@proxy/admin/web/api'
import { dollars, tokens } from '@proxy/admin/web/format'
import {
  breakdownOf,
  DIMENSION_NOTES,
  DIMENSIONS,
  type Dimension
} from '@proxy/admin/web/overview-figures'
import { useAccounts, useUsage } from '@proxy/admin/web/queries'
import { type ReactElement, useState } from 'react'

/** The bar's width scale. */
const FULL = 100

/**
 * Shows where the window's traffic went.
 *
 * @param card - the overview and the window
 * @param card.overview - the outcomes
 * @param card.statsWindow - the window, for its aliases, models and projects
 * @returns the card
 */
export function BreakdownCard(card: {
  readonly overview: Overview
  readonly statsWindow: StatsWindow
}): ReactElement {
  const [by, setBy] = useState<Dimension>('outcome')
  const usage = useUsage(card.statsWindow)
  const accounts = useAccounts()
  const rows = breakdownOf(by, {
    overview: card.overview,
    usage: usage.data,
    accounts: accounts.data
  })
  const most = Math.max(1, ...rows.map((row) => row.count))
  return (
    <section className="flex flex-col gap-3 rounded-box bg-base-100 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Where traffic went</h2>
        <div className="join" role="group" aria-label="Break down by">
          {DIMENSIONS.map((dimension) => (
            <button
              key={dimension}
              type="button"
              className={`btn join-item btn-xs ${dimension === by ? 'btn-active' : ''}`}
              aria-pressed={dimension === by}
              onClick={() => {
                setBy(dimension)
              }}
            >
              {dimension}
            </button>
          ))}
        </div>
      </div>
      <p className="text-xs text-base-content/60">{DIMENSION_NOTES[by]}</p>
      {rows.length === 0 ? (
        <p className="text-sm text-base-content/60">Nothing in this window.</p>
      ) : (
        <ul aria-label="Where traffic went">
          {rows.map((row) => (
            <li
              key={row.label}
              className="grid grid-cols-[minmax(0,2fr)_3fr_auto] items-center gap-2 py-1"
            >
              <a className="link truncate font-mono text-sm link-hover" href={row.href}>
                {row.label}
              </a>
              <progress
                className="progress progress-info"
                value={(row.count / most) * FULL}
                max={FULL}
              />
              <span className="text-right font-mono text-sm">
                {tokens(row.count)}
                {row.costUsd === undefined ? '' : ` · ${dollars(row.costUsd)} est`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
