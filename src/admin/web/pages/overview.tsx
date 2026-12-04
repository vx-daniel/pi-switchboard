/**
 * The Overview page (#439), the landing page: is anything wrong, where traffic went, and will the
 * subscriptions last (#378 Q1). Tiles with their change against the earlier windows, the traffic,
 * where it went, what needs attention, each login's quota windows, the budgets, the latest
 * changes and the proxy's facts; with no login yet, the first steps instead.
 *
 * @remarks
 * Every figure is a field of an API answer: `/overview` for the totals, the comparison, the
 * outcomes and the latency held in memory; `/stats` for the timeline, aliases, models and
 * projects; `/accounts`, `/doctor`, `/activity` and `/status` for the rest. A tile or a row goes
 * to the page that lists it, with its filter.
 *
 * @packageDocumentation
 */

import type { Overview } from '@proxy/admin/web/api'
import { duration } from '@proxy/admin/web/format'
import { Failure, Loading } from '@proxy/admin/web/loaded'
import { comparedWith, tilesOf, type Tile } from '@proxy/admin/web/overview-figures'
import { BreakdownCard } from '@proxy/admin/web/pages/overview-breakdown'
import {
  AttentionCard,
  BudgetsCard,
  FirstRun,
  ProxyCard,
  RecentChangesCard,
  WindowsCard
} from '@proxy/admin/web/pages/overview-cards'
import { WindowPicker } from '@proxy/admin/web/pages/stats'
import { Timeline } from '@proxy/admin/web/pages/timeline'
import { useAccounts, useOverview, useUsage } from '@proxy/admin/web/queries'
import type { PageView } from '@proxy/admin/web/router'
import type { ReactElement } from 'react'

/** Each tone's color. */
const TONES: Readonly<Record<Tile['tone'], string>> = {
  good: 'text-success',
  bad: 'text-error',
  neutral: 'text-base-content/60'
}

/**
 * Shows the tiles.
 *
 * @param strip - the figures
 * @param strip.overview - the window's figures and the earlier average
 * @returns the tiles, and what their changes compare with
 */
function Tiles(strip: { readonly overview: Overview }): ReactElement {
  const tiles = tilesOf(strip.overview)
  return (
    <section className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {tiles.map((tile) => (
          <a
            key={tile.label}
            href={tile.href}
            title={tile.hint}
            className="flex flex-col gap-1 rounded-box bg-base-100 p-3 hover:bg-base-200"
          >
            <span className="text-xs tracking-wider text-base-content/60 uppercase">
              {tile.label} →
            </span>
            <span className="font-mono text-xl">{tile.value}</span>
            <span className={`text-xs ${TONES[tile.tone]}`}>{tile.change ?? '—'}</span>
          </a>
        ))}
      </div>
      <p className="text-xs text-base-content/60">{comparedWith(strip.overview)}</p>
    </section>
  )
}

/**
 * Shows the traffic: the timeline, the counts, and p50 and p95 of the requests in memory.
 *
 * @param card - the overview and the window
 * @param card.overview - the totals and the latency
 * @param card.statsWindow - the window, for its timeline
 * @returns the card
 */
function TrafficCard(card: {
  readonly overview: Overview
  readonly statsWindow: PageView['statsWindow']
}): ReactElement {
  const usage = useUsage(card.statsWindow)
  const { now, latency } = card.overview
  return (
    <section className="flex flex-col gap-2 rounded-box bg-base-100 p-4">
      <h2 className="font-semibold">Traffic</h2>
      <p className="text-sm text-base-content/60">
        {now === null
          ? 'No stats'
          : `${String(now.requests)} requests · ${String(now.failed)} failed`}
        {latency === null
          ? ''
          : ` · request duration p50 ${duration(latency.p50Ms)} · p95 ${duration(latency.p95Ms)} (over the ${String(latency.count)} requests still in memory)`}
      </p>
      {usage.data === undefined ? null : <Timeline timeline={usage.data.timeline} />}
    </section>
  )
}

/**
 * Says why the stats file gave no figures.
 *
 * @param why - the overview
 * @param why.overview - its stats state
 * @returns the note, or nothing when the file was read
 */
function StatsNote(why: { readonly overview: Overview }): ReactElement | null {
  const notes = {
    ok: undefined,
    off: 'Stats are off (--no-stats): there are no totals to show.',
    missing: 'No stats yet: the proxy writes them a few seconds after its first request.',
    unreadable: 'The stats file could not be read; see the proxy log.'
  } as const
  const note = notes[why.overview.stats]
  if (note === undefined) return null
  return (
    <div role="alert" className="alert alert-soft text-sm">
      {note}
    </div>
  )
}

/**
 * The Overview page, over the window the shell keeps (`t`, `w`, `a`).
 *
 * @param view - the window, and how to pick another
 * @returns the page
 */
export function OverviewPage(view: PageView): ReactElement {
  const accounts = useAccounts()
  const overview = useOverview(view.statsWindow)
  if (accounts.data?.length === 0) return <FirstRun />
  if (overview.isPending) return <Loading />
  if (overview.isError) return <Failure error={overview.error} />
  return (
    <div className="flex flex-col gap-4">
      <WindowPicker window={view.statsWindow} onPick={view.onPickWindow} />
      <StatsNote overview={overview.data} />
      <Tiles overview={overview.data} />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[3fr_2fr]">
        <div className="flex flex-col gap-4">
          <TrafficCard overview={overview.data} statsWindow={view.statsWindow} />
          <BreakdownCard overview={overview.data} statsWindow={view.statsWindow} />
          <AttentionCard statsWindow={view.statsWindow} />
        </div>
        <div className="flex flex-col gap-4">
          <WindowsCard />
          <BudgetsCard statsWindow={view.statsWindow} />
          <RecentChangesCard />
          <ProxyCard />
        </div>
      </div>
    </div>
  )
}
