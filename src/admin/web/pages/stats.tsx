/**
 * The Stats page (#367, #443): the stats file's usage over a window, as `GET /v1/switchboard/usage`
 * answers it: the traffic timeline, each model's and each alias's numbers, each project's spend
 * against its budget with its pace, and what failed.
 *
 * @packageDocumentation
 */

import type { StatsWindow, Usage } from '@proxy/admin/web/api'
import { BudgetEditor } from '@proxy/admin/web/budget-editor'
import { dollars } from '@proxy/admin/web/format'
import { Hint, Panel, Segmented } from '@proxy/admin/web/kit'
import { Loaded } from '@proxy/admin/web/loaded'
import { ProjectsPanel } from '@proxy/admin/web/pages/stats-projects'
import { AliasesPanel, ModelsPanel } from '@proxy/admin/web/pages/stats-tables'
import { Timeline } from '@proxy/admin/web/pages/timeline'
import { useUsage } from '@proxy/admin/web/queries'
import type { PageView } from '@proxy/admin/web/router'
import type { UseQueryResult } from '@tanstack/react-query'
import type { ReactElement } from 'react'

/** The windows, as the picker offers them. */
const WINDOWS: readonly { readonly value: StatsWindow; readonly label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'Week' },
  { value: 'all', label: '30 days' }
]

/** How each window reads on the page. */
const WINDOW_LABELS: Readonly<Record<StatsWindow, string>> = {
  today: 'Today',
  week: 'This week',
  all: 'Last 30 days'
}

/**
 * Picks a stats window: the Today, Week and 30 days switch, shared with the Doctor page.
 *
 * @param picker - the window shown, and what to do on a pick
 * @param picker.window - the window shown
 * @param picker.onPick - called with the window picked
 * @returns the switch
 */
export function WindowPicker(picker: {
  readonly window: StatsWindow
  readonly onPick: (window: StatsWindow) => void
}): ReactElement {
  return <Segmented label="Window" options={WINDOWS} value={picker.window} onPick={picker.onPick} />
}

/**
 * The line under the Traffic title: the window, its requests, failures and estimated cost.
 *
 * @param line - the window and its usage
 * @param line.window - the window shown
 * @param line.usage - the window's numbers
 * @returns the line
 */
function trafficLine(line: { readonly window: StatsWindow; readonly usage: Usage }): string {
  const { models } = line.usage
  const sum = (field: (model: Usage['models'][number]) => number): number =>
    models.reduce((total, model) => total + field(model), 0)
  const requests = sum((model) => model.requests)
  const failed = sum((model) => model.failed)
  const cost = sum((model) => model.cost_usd)
  return `${WINDOW_LABELS[line.window]} · ${String(requests)} requests · ${String(failed)} failed · ${dollars(cost)} est.`
}

/**
 * Shows the window's failures and rejections, one alert each.
 *
 * @param alerts - the usage
 * @param alerts.usage - the window's numbers
 * @returns the alerts, or nothing when nothing failed
 */
function FailureAlerts(alerts: { readonly usage: Usage }): ReactElement {
  const lines = [
    ...alerts.usage.failures.map((failure) => `${String(failure.count)} ${failure.class}`),
    ...alerts.usage.rejected.map(
      (rejected) => `${String(rejected.count)} rejected with ${String(rejected.status)}`
    )
  ]
  return (
    <>
      {lines.map((line) => (
        <div key={line} role="alert" className="alert alert-soft mt-3 text-sm">
          {line}
        </div>
      ))}
    </>
  )
}

/**
 * The Traffic panel: the window switch on its head, the timeline, and what failed.
 *
 * @param traffic - the query for the window, and the window's switch
 * @param traffic.query - the window's usage
 * @param traffic.window - the window shown
 * @param traffic.onPick - picks another window
 * @returns the panel
 */
function TrafficPanel(traffic: {
  readonly query: UseQueryResult<Usage>
  readonly window: StatsWindow
  readonly onPick: (window: StatsWindow) => void
}): ReactElement {
  const { query, window } = traffic
  const sub =
    query.data === undefined ? WINDOW_LABELS[window] : trafficLine({ window, usage: query.data })
  return (
    <Panel
      icon="chart"
      tone="teal"
      title="Traffic"
      sub={sub}
      actions={<WindowPicker window={window} onPick={traffic.onPick} />}
    >
      <Loaded query={query}>
        {(usage) =>
          usage.models.length === 0 && usage.rejected.length === 0 ? (
            <p className="py-6 text-center text-base-content/60">No requests in this window.</p>
          ) : (
            <>
              <Timeline timeline={usage.timeline} />
              <FailureAlerts usage={usage} />
            </>
          )
        }
      </Loaded>
    </Panel>
  )
}

/**
 * The panels under the Traffic panel: the models, the aliases and the projects, with the cost
 * estimate's note. A window with no requests shows only its projects.
 *
 * @param view - the usage, and the current time for the pace
 * @param view.usage - the window's numbers
 * @param view.now - the current time, in milliseconds since the epoch
 * @returns the panels
 */
function UsageSections(view: { readonly usage: Usage; readonly now: number }): ReactElement {
  const { usage, now } = view
  const projects = usage.projects.length === 0 ? null : <ProjectsPanel usage={usage} now={now} />
  if (usage.models.length === 0 && usage.rejected.length === 0) return <>{projects}</>
  return (
    <>
      <ModelsPanel usage={usage} />
      <AliasesPanel usage={usage} />
      {projects}
      <Hint>
        Cost is estimated from the model catalog at list prices. A subscription is billed flat, so
        this is not what you are billed.
      </Hint>
    </>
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
    <>
      <TrafficPanel query={query} window={view.statsWindow} onPick={view.onPickWindow} />
      {query.data === undefined ? null : <UsageSections usage={query.data} now={Date.now()} />}
      {view.editor ? <BudgetEditor /> : null}
    </>
  )
}
