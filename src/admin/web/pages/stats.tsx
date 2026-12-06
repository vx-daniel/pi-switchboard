/**
 * The Stats page (#367, #443): the stats file's usage over a window, as `GET /v1/switchboard/usage`
 * answers it: totals, the timeline, each model's and each alias's numbers, each project's spend
 * against its budget with its pace, and what failed.
 *
 * @packageDocumentation
 */

import type { StatsWindow, Usage } from '@proxy/admin/web/api'
import { BudgetEditor } from '@proxy/admin/web/budget-editor'
import { dollars, tokens } from '@proxy/admin/web/format'
import { Loaded } from '@proxy/admin/web/loaded'
import { ProjectsTable } from '@proxy/admin/web/pages/stats-projects'
import { AliasesTable, ModelsTable } from '@proxy/admin/web/pages/stats-tables'
import { Timeline } from '@proxy/admin/web/pages/timeline'
import { useUsage } from '@proxy/admin/web/queries'
import type { PageView } from '@proxy/admin/web/router'
import type { ReactElement } from 'react'

/** The windows, as the picker offers them. */
const WINDOWS: readonly { readonly id: StatsWindow; readonly title: string }[] = [
  { id: 'today', title: 'Today' },
  { id: 'week', title: 'Week' },
  { id: 'all', title: '30 days' }
]

/**
 * Picks a stats window.
 *
 * @param picker - the window shown, and what to do on a pick
 * @param picker.window - the window shown
 * @param picker.onPick - called with the window picked
 * @returns the buttons
 */
export function WindowPicker(picker: {
  readonly window: StatsWindow
  readonly onPick: (window: StatsWindow) => void
}): ReactElement {
  return (
    <div className="join">
      {WINDOWS.map((option) => (
        <button
          key={option.id}
          type="button"
          className={`btn btn-sm join-item ${option.id === picker.window ? 'btn-primary' : ''}`}
          aria-pressed={option.id === picker.window}
          onClick={() => {
            picker.onPick(option.id)
          }}
        >
          {option.title}
        </button>
      ))}
    </div>
  )
}

/**
 * Shows the window's totals.
 *
 * @param totals - the usage
 * @param totals.usage - the window's numbers
 * @returns the stats
 */
function Totals(totals: { readonly usage: Usage }): ReactElement {
  const { models } = totals.usage
  const sum = (field: (model: Usage['models'][number]) => number): number =>
    models.reduce((total, model) => total + field(model), 0)
  return (
    <div className="stats stats-vertical bg-base-100 sm:stats-horizontal">
      <div className="stat">
        <div className="stat-title">Requests</div>
        <div className="stat-value">{sum((model) => model.requests)}</div>
        <div className="stat-desc">{sum((model) => model.failed)} failed</div>
      </div>
      <div className="stat">
        <div className="stat-title">Tokens</div>
        <div className="stat-value">
          {tokens(sum((model) => model.input_tokens + model.cache_read_tokens))}
        </div>
        <div className="stat-desc">in, {tokens(sum((model) => model.output_tokens))} out</div>
      </div>
      <div className="stat">
        <div className="stat-title">Cost</div>
        <div className="stat-value">{dollars(sum((model) => model.cost_usd))}</div>
        <div className="stat-desc">at list prices</div>
      </div>
    </div>
  )
}

/**
 * Shows a window's usage.
 *
 * @param view - the usage, and the current time for the pace
 * @param view.usage - the window's numbers
 * @param view.now - the current time, in milliseconds since the epoch
 * @returns the page's content
 */
function UsageView(view: { readonly usage: Usage; readonly now: number }): ReactElement {
  const { usage, now } = view
  const projects = usage.projects.length === 0 ? null : <ProjectsTable usage={usage} now={now} />
  if (usage.models.length === 0 && usage.rejected.length === 0) {
    return (
      <div className="flex flex-col gap-6">
        <p className="p-4 text-base-content/60">No requests in this window.</p>
        {projects}
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-6">
      <Totals usage={usage} />
      <Timeline timeline={usage.timeline} />
      <ModelsTable usage={usage} />
      <AliasesTable usage={usage} />
      {projects}
      {[
        ...usage.failures.map((failure) => `${String(failure.count)} ${failure.class}`),
        ...usage.rejected.map(
          (rejected) => `${String(rejected.count)} rejected with ${String(rejected.status)}`
        )
      ].map((line) => (
        <div key={line} role="alert" className="alert alert-soft text-sm">
          {line}
        </div>
      ))}
      <p className="text-xs text-base-content/60">
        Cost is estimated from the model catalog at list prices. A subscription is billed flat, so
        this is not what you are billed.
      </p>
    </div>
  )
}

/**
 * The Stats page, over the window the shell keeps (`t`, `w`, `a`).
 *
 * @param view - the window, how to pick another, and whether the operator may edit budgets
 * @returns the page
 */
export function StatsPage(view: PageView): ReactElement {
  const query = useUsage(view.statsWindow)
  return (
    <div className="flex flex-col gap-4">
      <WindowPicker window={view.statsWindow} onPick={view.onPickWindow} />
      <Loaded query={query}>{(usage) => <UsageView usage={usage} now={Date.now()} />}</Loaded>
      {view.editor ? <BudgetEditor /> : null}
    </div>
  )
}
