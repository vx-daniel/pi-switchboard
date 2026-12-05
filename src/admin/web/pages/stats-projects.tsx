/**
 * The Stats page's projects and budgets (#366, #443): each project's spend against its budget for
 * the window, and its pace, reported and never enforced.
 *
 * @packageDocumentation
 */

import type { Usage } from '@proxy/admin/web/api'
import { paceOf, paceText, type PaceStatus } from '@proxy/admin/web/budget-pace'
import { DataTable } from '@proxy/admin/web/data-table'
import { dollars, percent } from '@proxy/admin/web/format'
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
 * Shows one project's pace line: its projection against its budget, or why there is none.
 *
 * @param row - the project's row
 * @param row.project - the project, with its budget
 * @param row.usage - the window's usage, for its start and window
 * @param row.now - the current time, in milliseconds since the epoch
 * @returns the pace line, or an empty cell with no budget
 */
function PaceCell(row: {
  readonly project: ProjectUsage
  readonly usage: Usage
  readonly now: number
}): ReactElement | null {
  const { project, usage, now } = row
  if (project.budget_usd === null) return null
  const pace = paceOf({
    spent: project.cost_usd,
    budget: project.budget_usd,
    window: usage.window,
    from: Date.parse(usage.from),
    now
  })
  return (
    <span className={`text-xs ${pace === undefined ? '' : paceClass(pace.status)}`}>
      {paceText(pace, project.budget_usd, usage.window)}
    </span>
  )
}

/**
 * Shows each project's spend against its budget for the window: `X-Switchboard-Project`'s label,
 * counted only with proxy auth on, and `budgets` in proxy-config.json. Reported, never enforced.
 *
 * @remarks
 * Each column's source, from the usage route's `projects`: requests, failed, cost (`cost_usd`),
 * the budget (`budget_usd`), the spent bar (`cost_usd` over `budget_usd`), and the pace, which is
 * worked out from `cost_usd`, the window and its `from`.
 *
 * @param table - the usage
 * @param table.usage - the window's numbers
 * @param table.now - the current time, in milliseconds since the epoch
 * @returns the table
 */
export function ProjectsTable(table: {
  readonly usage: Usage
  readonly now: number
}): ReactElement {
  const { usage, now } = table
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">Projects and budgets</h2>
      <p className="text-xs text-base-content/60">
        Budgets are report-only: the proxy never blocks a request.
      </p>
      <DataTable headings={['Project', 'Requests', 'Failed', 'Cost', 'Budget', 'Spent', 'Pace']}>
        {usage.projects.map((project) => {
          const share =
            project.budget_usd === null ? undefined : project.cost_usd / project.budget_usd
          return (
            <tr key={project.project}>
              <td className="font-mono text-xs">{project.project}</td>
              <td>{project.requests}</td>
              <td>{project.failed}</td>
              <td>{dollars(project.cost_usd)}</td>
              <td>{project.budget_usd === null ? '' : dollars(project.budget_usd)}</td>
              <td>
                {share === undefined ? null : (
                  <div className="flex items-center gap-2">
                    <progress
                      className={`progress w-24 ${barColor(share)}`}
                      aria-label={`${project.project} spent`}
                      value={Math.min(PROGRESS_MAX, Math.round(share * PROGRESS_MAX))}
                      max={PROGRESS_MAX}
                    />
                    <span className="text-xs">{percent(share)}</span>
                  </div>
                )}
              </td>
              <td>
                <PaceCell project={project} usage={usage} now={now} />
              </td>
            </tr>
          )
        })}
      </DataTable>
    </section>
  )
}
