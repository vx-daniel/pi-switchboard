/**
 * A project's budget pace on the Stats page (#443): what it would spend over its budget's whole
 * period at the rate it has spent so far. Reported beside the budget, never enforced.
 *
 * @remarks
 * A window's period starts at the usage answer's `from` and lasts 1 day (today), 7 days (week) or
 * 30 days (all). Today starts at local midnight, so its pace projects the rest of the day. Week
 * and 30 days are rolling and end now, so their elapsed time is the whole period.
 *
 * @packageDocumentation
 */

import type { StatsWindow } from '@proxy/admin/web/api'
import { dollars } from '@proxy/admin/web/format'

/** Milliseconds in an hour. */
const MS_PER_HOUR = 3_600_000
/** Milliseconds in a day. */
const MS_PER_DAY = 86_400_000

/** Days in each window's period. */
const PERIOD_DAYS: Readonly<Record<StatsWindow, number>> = { today: 1, week: 7, all: 30 }

/** How each window's period reads in the pace text. */
const PERIOD_TEXT: Readonly<Record<StatsWindow, string>> = {
  today: 'today',
  week: 'this week',
  all: 'over 30 days'
}

/** The first hour of a period is too early to project from: a few minutes' spend says little. */
const MIN_ELAPSED_MS = MS_PER_HOUR

/** How far from its budget a projection may be and still count as on budget, as a share. */
const ON_PACE_TOLERANCE = 0.05

/** Where a project's projected spend lands against its budget. */
export type PaceStatus = 'under' | 'on' | 'over'

/** A project's projected spend for its budget's period. */
export interface Pace {
  /** What it would spend over the whole period at its rate so far, in US dollars. */
  readonly projected: number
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
 * Works out a project's pace: its spend so far scaled up to the whole period.
 *
 * @param input - the spend, the budget, the window and the times
 * @returns the projection, or `undefined` in the period's first hour, too early to project
 */
export function paceOf(input: PaceInput): Pace | undefined {
  const length = PERIOD_DAYS[input.window] * MS_PER_DAY
  const elapsed = Math.min(length, input.now - input.from)
  if (elapsed < MIN_ELAPSED_MS) return undefined
  const projected = (input.spent * length) / elapsed
  return { projected, status: statusOf(projected, input.budget) }
}

/**
 * Writes a pace as the page shows it.
 *
 * @param pace - the projection, or `undefined` early in the period
 * @param budget - the budget, in US dollars
 * @param window - the window the budget is for
 * @returns `on pace for $62.00 of $50.00 this week`, or why there is none yet
 */
export function paceText(pace: Pace | undefined, budget: number, window: StatsWindow): string {
  if (pace === undefined) return 'too early to project'
  return `on pace for ${dollars(pace.projected)} of ${dollars(budget)} ${PERIOD_TEXT[window]}`
}
