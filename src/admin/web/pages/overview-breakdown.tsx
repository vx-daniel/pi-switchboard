/**
 * The Overview's "where traffic went" (#439): the window's requests by outcome, alias, model,
 * login or project, each row a link to the page that lists it, with its filter.
 *
 * @packageDocumentation
 */

import type { Overview, StatsWindow } from '@proxy/admin/web/api'
import { dollars, tokens } from '@proxy/admin/web/format'
import { Hint, Panel, Segmented } from '@proxy/admin/web/kit'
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

/** The breakdown's switch: each dimension, as its name. */
const DIMENSION_OPTIONS = DIMENSIONS.map((dimension) => ({ value: dimension, label: dimension }))

/**
 * Shows where the window's traffic went.
 *
 * @param card - the overview and the window
 * @param card.overview - the outcomes
 * @param card.statsWindow - the window, for its aliases, models and projects
 * @returns the panel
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
    <Panel
      icon="chart"
      tone="cyan"
      title="Where traffic went"
      sub={DIMENSION_NOTES[by]}
      actions={
        <Segmented label="Break down by" options={DIMENSION_OPTIONS} value={by} onPick={setBy} />
      }
    >
      {rows.length === 0 ? (
        <p className="text-sm text-base-content/60">Nothing in this window.</p>
      ) : (
        <ul aria-label="Where traffic went" className="flex flex-col gap-2.5">
          {rows.map((row) => (
            <li
              key={row.label}
              className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] items-center gap-3 text-[12.5px]"
            >
              <a className="truncate font-mono hover:text-primary hover:underline" href={row.href}>
                {row.label}
              </a>
              <progress
                className="progress progress-info h-2"
                value={(row.count / most) * FULL}
                max={FULL}
              />
              <span className="text-right font-mono text-xs whitespace-nowrap">
                {tokens(row.count)}
                {row.costUsd === undefined ? '' : ` · ${dollars(row.costUsd)} est`}
              </span>
            </li>
          ))}
        </ul>
      )}
      <Hint>
        Cost is estimated from the model catalog at list prices ·{' '}
        <span className="font-mono">est</span> everywhere it appears.
      </Hint>
    </Panel>
  )
}
