/**
 * The Overview page (#439), the landing page: is anything wrong, where traffic went, and will the
 * subscriptions last (#378 Q1). Eight figures with their change against the earlier windows, the
 * traffic, where it went, what needs attention, each login's quota windows, the budgets, the
 * latest changes and the proxy's facts; with no login yet, the first steps instead.
 *
 * @remarks
 * Every figure is a field of an API answer: `/overview` for the totals, the comparison, the
 * outcomes and the latency held in memory; `/stats` for the timeline, aliases, models and
 * projects; `/accounts`, `/doctor`, `/activity` and `/status` for the rest. A figure or a row goes
 * to the page that lists it, with its filter.
 *
 * @packageDocumentation
 */

import type { Overview, StatsWindow } from '@proxy/admin/web/api'
import { duration } from '@proxy/admin/web/format'
import { Hint, Panel, Segmented, StatTile } from '@proxy/admin/web/kit'
import { Failure, Loading } from '@proxy/admin/web/loaded'
import { type Change, comparedWith, tilesOf, type Tile } from '@proxy/admin/web/overview-figures'
import { BreakdownCard } from '@proxy/admin/web/pages/overview-breakdown'
import {
  AttentionCard,
  BudgetsCard,
  FirstRun,
  ProxyCard,
  RecentChangesCard,
  WindowsCard
} from '@proxy/admin/web/pages/overview-cards'
import { Timeline } from '@proxy/admin/web/pages/timeline'
import { useAccounts, useOverview, useUsage } from '@proxy/admin/web/queries'
import type { PageView } from '@proxy/admin/web/router'
import type { ReactElement } from 'react'

/** Each change's color: good news, bad news, or neither. */
const VERDICT_CLASSES: Readonly<Record<Change['verdict'], string>> = {
  good: 'text-success',
  bad: 'text-error',
  neutral: 'text-base-content/60'
}

/** The window switch's options, in the order the mock gives them. */
const WINDOW_OPTIONS: readonly { readonly value: StatsWindow; readonly label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'Week' },
  { value: 'all', label: '30 days' }
]

/**
 * Shows one figure as a tile, with its change against the earlier windows in its foot.
 *
 * @param figure - the tile
 * @param figure.tile - the figure, its look and its change
 * @returns the tile
 */
function FigureTile(figure: { readonly tile: Tile }): ReactElement {
  const { tile } = figure
  return (
    <StatTile
      label={tile.label}
      icon={tile.icon}
      tone={tile.tone}
      value={tile.value}
      unit={tile.unit}
      look={tile.look}
      href={tile.href}
      title={tile.hint}
      foot={
        tile.change === undefined ? (
          <span className="text-base-content/60">no earlier window</span>
        ) : (
          <span className={VERDICT_CLASSES[tile.change.verdict]}>{tile.change.text}</span>
        )
      }
    />
  )
}

/**
 * Shows the eight figures in one panel.
 *
 * @param strip - the figures
 * @param strip.overview - the window's figures and the earlier average
 * @returns the figures, in a grid of four to a row
 */
function FiguresStrip(strip: { readonly overview: Overview }): ReactElement {
  const tiles = tilesOf(strip.overview)
  return (
    <div className="grid grid-cols-2 gap-2.5 rounded-box border border-line bg-base-300 p-3 md:grid-cols-4">
      {tiles.map((tile) => (
        <FigureTile key={tile.label} tile={tile} />
      ))}
    </div>
  )
}

/**
 * The traffic's line under its title: the counts, and p50 and p95 of the requests in memory.
 *
 * @param overview - the totals and the latency
 * @returns the line
 */
function trafficLine(overview: Overview): string {
  const { now, latency } = overview
  const counts =
    now === null ? 'No stats' : `${String(now.requests)} requests · ${String(now.failed)} failed`
  return latency === null
    ? counts
    : `${counts} · request duration p50 ${duration(latency.p50Ms)} · p95 ${duration(latency.p95Ms)} (over the ${String(latency.count)} requests still in memory)`
}

/**
 * Shows the traffic: the timeline with the window switch, the counts, and what the changes compare
 * with.
 *
 * @param card - the overview and the page's window
 * @param card.overview - the totals and the latency
 * @param card.view - the window, and how to pick another
 * @returns the panel
 */
function TrafficCard(card: { readonly overview: Overview; readonly view: PageView }): ReactElement {
  const usage = useUsage(card.view.statsWindow)
  return (
    <Panel
      icon="activity"
      tone="cyan"
      title="Traffic"
      sub={trafficLine(card.overview)}
      actions={
        <Segmented
          label="Overview window"
          options={WINDOW_OPTIONS}
          value={card.view.statsWindow}
          onPick={card.view.onPickWindow}
        />
      }
    >
      {usage.data === undefined ? null : <Timeline timeline={usage.data.timeline} />}
      <Hint>{comparedWith(card.overview)}</Hint>
    </Panel>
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
    <>
      <StatsNote overview={overview.data} />
      <FiguresStrip overview={overview.data} />
      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,2.05fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          <TrafficCard overview={overview.data} view={view} />
          <BreakdownCard overview={overview.data} statsWindow={view.statsWindow} />
          <AttentionCard statsWindow={view.statsWindow} />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <WindowsCard />
          <BudgetsCard statsWindow={view.statsWindow} />
          <RecentChangesCard />
          <ProxyCard />
        </div>
      </div>
    </>
  )
}
