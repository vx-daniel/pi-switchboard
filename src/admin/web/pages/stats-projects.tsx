/**
 * The Stats page's projects and budgets (#366, #443): each project's spend against its budget for
 * the window, and its pace, reported and never enforced.
 *
 * @packageDocumentation
 */

import type { Usage } from '@proxy/admin/web/api'
import { paceOf, paceText, type PaceStatus } from '@proxy/admin/web/budget-pace'
import { dollars, percent } from '@proxy/admin/web/format'
import { Panel, Pill, type PillKind } from '@proxy/admin/web/kit'
import type { ReactElement } from 'react'

/** From this share of its budget a project's bar is a warning, as the doctor's advice starts. */
const NEAR_BUDGET = 0.8
/** The progress bars' scale. */
const PROGRESS_MAX = 100

/**
 * Picks a project's bar colour, as the doctor judges its spend: past the budget an error, from
 * {@link NEAR_BUDGET} of it a warning.
 *
 * @param share - the share of its budget spent
 * @returns the progress class
 */
export function barColor(share: number): string {
  if (share > 1) return 'progress-error'
  return share >= NEAR_BUDGET ? 'progress-warning' : 'progress-success'
}

/**
 * Picks a pace's text colour: a projection over its budget is a warning, as the budget bars are.
 *
 * @param status - where the projection lands against the budget
 * @returns the text class
 */
function paceClass(status: PaceStatus): string {
  return status === 'over' ? 'text-warning' : 'text-base-content/70'
}

/** One project row of the usage route. */
type ProjectUsage = Usage['projects'][number]

/**
 * Shows one project's pace: its projection against its budget, or why there is none.
 *
 * @param row - the project's row
 * @param row.project - the project, with its budget
 * @param row.usage - the window's usage, for its start and window
 * @param row.now - the current time, in milliseconds since the epoch
 * @returns the pace, or "no projection" with no budget
 */
function PaceCell(row: {
  readonly project: ProjectUsage
  readonly usage: Usage
  readonly now: number
}): ReactElement {
  const { project, usage, now } = row
  if (project.budget_usd === null) {
    return <span className="text-base-content/60">no projection</span>
  }
  const pace = paceOf({
    spent: project.cost_usd,
    budget: project.budget_usd,
    window: usage.window,
    from: Date.parse(usage.from),
    now
  })
  return (
    <span className={pace === undefined ? '' : paceClass(pace.status)}>
      {paceText(pace, project.budget_usd, usage.window)}
    </span>
  )
}

/**
 * The budget state a project's share reads as: over, near, on budget, or no budget.
 *
 * @param share - the share of its budget spent, or `undefined` with no budget
 * @returns the pill's kind and words
 */
function budgetState(share: number | undefined): {
  readonly kind: PillKind
  readonly words: string
} {
  if (share === undefined) return { kind: 'mute', words: 'no budget' }
  if (share > 1) return { kind: 'bad', words: 'over budget' }
  if (share >= NEAR_BUDGET) return { kind: 'warn', words: 'near budget' }
  return { kind: 'ok', words: 'on budget' }
}

/**
 * One project: its name, its spent bar against its budget, and its figures and pace.
 *
 * @param row - the project, the window's usage and the current time
 * @param row.project - the project's row
 * @param row.usage - the window's usage
 * @param row.now - the current time, in milliseconds since the epoch
 * @returns the project's row
 */
function ProjectRow(row: {
  readonly project: ProjectUsage
  readonly usage: Usage
  readonly now: number
}): ReactElement {
  const { project, usage, now } = row
  const share = project.budget_usd === null ? undefined : project.cost_usd / project.budget_usd
  const state = budgetState(share)
  return (
    <li className="flex flex-col gap-2 border-b border-line/55 py-3 last:border-b-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-[12.5px]">{project.project}</span>
        <Pill kind={state.kind} dot={state.kind !== 'mute'}>
          {state.words}
        </Pill>
      </div>
      {share === undefined ? null : (
        <progress
          className={`progress h-2 ${barColor(share)}`}
          aria-label={`${project.project} spent`}
          value={Math.min(PROGRESS_MAX, Math.round(share * PROGRESS_MAX))}
          max={PROGRESS_MAX}
        />
      )}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-base-content/70">
        <span>
          {dollars(project.cost_usd)}
          {project.budget_usd === null ? '' : ` / ${dollars(project.budget_usd)}`}
        </span>
        {share === undefined ? null : <span>{percent(share)}</span>}
        <span>·</span>
        <PaceCell project={project} usage={usage} now={now} />
        <span>·</span>
        <span>
          {project.requests} requests, {project.failed} failed
        </span>
      </div>
    </li>
  )
}

/**
 * The projects panel: each project's spend against its budget for the window, from the usage
 * route's `projects`: requests, failed, cost (`cost_usd`), the budget (`budget_usd`), the spent bar
 * (`cost_usd` over `budget_usd`), and the pace, which is worked out from `cost_usd`, the window and
 * its `from`. Budgets are reported, never enforced.
 *
 * @param panel - the usage
 * @param panel.usage - the window's numbers
 * @param panel.now - the current time, in milliseconds since the epoch
 * @returns the panel
 */
export function ProjectsPanel(panel: {
  readonly usage: Usage
  readonly now: number
}): ReactElement {
  const { usage, now } = panel
  return (
    <Panel
      icon="wallet"
      tone="slate"
      title="Projects & budgets"
      sub="budgets are report-only — the proxy never blocks a request"
    >
      <ul className="flex flex-col">
        {usage.projects.map((project) => (
          <ProjectRow key={project.project} project={project} usage={usage} now={now} />
        ))}
      </ul>
    </Panel>
  )
}
