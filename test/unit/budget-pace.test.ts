import { paceOf, paceText } from '@proxy/admin/web/budget-pace'
import { describe, expect, test } from 'vite-plus/test'

/** One hour, in milliseconds. */
const HOUR = 3_600_000
/** One day, in milliseconds. */
const DAY = 86_400_000
/** The current time: 12:00 on the 18th. */
const NOW = Date.parse('2026-11-18T12:00:00.000Z')
/** Today's start, as the usage answer gives it: twelve hours before {@link NOW}. */
const MIDNIGHT = NOW - 12 * HOUR

describe("today's budget pace", () => {
  // Catches a pace that projects the spend so far at the wrong rate, so a project well under its
  // budget reads as on or over it: half the day gone, 10 spent projects to 20.
  test('projects under the budget when the spend so far is well short of it', () => {
    const pace = paceOf({ spent: 10, budget: 50, window: 'today', from: MIDNIGHT, now: NOW })

    expect(pace).toEqual({ projected: 20, projecting: true, status: 'under' })
  })

  // Catches a projection that lands just inside the tolerance band called off pace, or one a few
  // cents past the budget called over it.
  test('calls a projection within 5% of the budget on pace', () => {
    // 25 spent by noon: 50 by midnight, exactly the budget; 26: 52, 4% over: still on pace.
    const onBudget = paceOf({ spent: 25, budget: 50, window: 'today', from: MIDNIGHT, now: NOW })
    const justOver = paceOf({ spent: 26, budget: 50, window: 'today', from: MIDNIGHT, now: NOW })

    expect(onBudget?.status).toBe('on')
    expect(justOver?.status).toBe('on')
  })

  // Catches an over-budget projection that is not flagged over, which would show the project as on
  // pace while it will spend past its budget.
  test('calls a projection past the budget over', () => {
    // 40 spent in six hours: 160 by midnight, far past 50.
    const pace = paceOf({ spent: 40, budget: 50, window: 'today', from: NOW - 6 * HOUR, now: NOW })

    expect(pace?.projected).toBe(160)
    expect(pace?.status).toBe('over')
  })

  // Catches a projection made in the day's first hour from a few minutes' spend, which would
  // promise a huge total from nothing.
  test('projects nothing in the first hour of the day', () => {
    const pace = paceOf({
      spent: 2,
      budget: 10,
      window: 'today',
      from: NOW - 10 * 60_000,
      now: NOW
    })

    expect(pace).toBeUndefined()
  })

  // Catches the pace line naming the wrong period or amounts: the issue's wording, to the cent.
  test('writes the projection for today', () => {
    const pace = paceOf({ spent: 40, budget: 50, window: 'today', from: NOW - 6 * HOUR, now: NOW })

    expect(paceText(pace, 50, 'today')).toBe('on pace for $160.00 of $50.00 today')
    expect(paceText(undefined, 50, 'today')).toBe('too early to project')
  })
})

describe('the budget over a rolling window', () => {
  // Catches a week or 30 days "projected": they end now and always span their whole length, so
  // the line is the spend, judged against the budget, never a projection (#471 review).
  test.each([
    ['week', 7, '$40.00 of $50.00 over the last 7 days'],
    ['all', 30, '$40.00 of $50.00 over the last 30 days']
  ] as const)('reports the %s spend against the budget', (window, days, text) => {
    const pace = paceOf({ spent: 40, budget: 50, window, from: NOW - days * DAY, now: NOW })

    expect(pace).toEqual({ projected: 40, projecting: false, status: 'under' })
    expect(paceText(pace, 50, window)).toBe(text)
  })

  // Catches a rolling window's spend past its budget not flagged over.
  test('calls a spend past the budget over', () => {
    const pace = paceOf({ spent: 62, budget: 50, window: 'week', from: NOW - 7 * DAY, now: NOW })

    expect(pace?.status).toBe('over')
  })
})
