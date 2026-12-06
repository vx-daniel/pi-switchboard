/**
 * A project's budget pace on the Stats page (#443): today, what it would spend by midnight at the
 * rate it has spent so far; over a week or 30 days, what it spent. Reported beside the budget,
 * never enforced.
 *
 * @remarks
 * Today starts at local midnight (the usage answer's `from`), so its pace projects the rest of the
 * day. The week and the 30 days are rolling: they end now and always span their whole length, so
 * there is nothing left to project, and the line says what was spent over them rather than
 * claiming a projection (#471 review).
 *
 * @packageDocumentation
 */

import type { StatsWindow } from '@proxy/admin/web/api'
import { dollars } from '@proxy/admin/web/format'

/** Milliseconds in an hour. */
const MS_PER_HOUR = 3_600_000
/** Milliseconds in a day. */
const MS_PER_DAY = 86_400_000

/** How each window reads in the pace text. */
const PERIOD_TEXT: Readonly<Record<StatsWindow, string>> = {
  today: 'today',
  week: 'over the last 7 days',
  all: 'over the last 30 days'
}

/** The first hour of a period is too early to project from: a few minutes' spend says little. */
const MIN_ELAPSED_MS = MS_PER_HOUR

/** How far from its budget a projection may be and still count as on budget, as a share. */
const ON_PACE_TOLERANCE = 0.05

/** Where a project's projected spend lands against its budget. */
export type PaceStatus = 'under' | 'on' | 'over'

/** A project's projected spend for its budget's period. */
export interface Pace {
  /** Today, what it would spend by midnight at its rate so far; else what it spent, in US dollars. */
  readonly projected: number
  /** Whether {@link projected} is a projection (today) rather than the spend (a rolling window). */
  readonly projecting: boolean
  /** The projection against the budget: over it, within {@link ON_PACE_TOLERANCE} of it, or under. */
  readonly status: PaceStatus
}

/** What a pace is worked out from. */
export interface PaceInput {
  /** Spent so far in the window, in US dollars (`projects[].cost_usd`). */
  readonly spent: number
  /** The budget for the window, in US dollars (`projects[].budget_usd`). */
  readonly budget: number
  /** The window (`window`). */
  readonly window: StatsWindow
  /** The window's first minute (`from`), in milliseconds since the epoch. */
  readonly from: number
  /** The current time, in milliseconds since the epoch. */
  readonly now: number
}

/**
 * Places a projection against its budget.
 *
 * @param projected - the projected spend
 * @param budget - the budget
 * @returns over, on (within {@link ON_PACE_TOLERANCE} of the budget) or under
 */
function statusOf(projected: number, budget: number): PaceStatus {
  if (projected > budget * (1 + ON_PACE_TOLERANCE)) return 'over'
  return projected < budget * (1 - ON_PACE_TOLERANCE) ? 'under' : 'on'
}

/**
 * Works out a project's pace: today, its spend so far scaled up to the whole day; over a rolling
 * window, its spend.
 *
 * @param input - the spend, the budget, the window and the times
 * @returns the pace, or `undefined` in today's first hour, too early to project
 */
export function paceOf(input: PaceInput): Pace | undefined {
  if (input.window !== 'today') {
    return {
      projected: input.spent,
      projecting: false,
      status: statusOf(input.spent, input.budget)
    }
  }
  const elapsed = Math.min(MS_PER_DAY, input.now - input.from)
  if (elapsed < MIN_ELAPSED_MS) return undefined
  const projected = (input.spent * MS_PER_DAY) / elapsed
  return { projected, projecting: true, status: statusOf(projected, input.budget) }
}

/**
 * Writes a pace as the page shows it.
 *
 * @param pace - the pace, or `undefined` early in the day
 * @param budget - the budget, in US dollars
 * @param window - the window the budget is for
 * @returns `on pace for $62.00 of $50.00 today`, `$62.00 of $50.00 over the last 7 days`, or why
 *   there is none yet
 */
export function paceText(pace: Pace | undefined, budget: number, window: StatsWindow): string {
  if (pace === undefined) return 'too early to project'
  // The pace says whether it projects, so the text and the maths can't disagree (#471 review).
  const amounts = `${dollars(pace.projected)} of ${dollars(budget)} ${PERIOD_TEXT[window]}`
  return pace.projecting ? `on pace for ${amounts}` : amounts
}
