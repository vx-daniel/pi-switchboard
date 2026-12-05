import { paceOf, paceText } from '@proxy/admin/web/budget-pace'
import { describe, expect, test } from 'vite-plus/test'

/** One hour, in milliseconds. */
const HOUR = 3_600_000
/** One day, in milliseconds. */
const DAY = 86_400_000
/** The current time: 12:00 on the 18th. */
const NOW = Date.parse('2026-11-18T12:00:00.000Z')

describe('the budget pace', () => {
  // Catches a pace that projects the spend so far at the wrong rate, so a project well under its
  // budget reads as on or over it.
  test('projects under the budget when the spend so far is well short of it', () => {
    // 10 spent in 3.5 of the week's 7 days: 20 over the week, under a 50 budget.
    const pace = paceOf({
      spent: 10,
      budget: 50,
      window: 'week',
      from: NOW - 3.5 * DAY,
      now: NOW
    })

    expect(pace?.projected).toBe(20)
    expect(pace?.status).toBe('under')
  })

  // Catches a projection that lands just inside the tolerance band called on pace, or one a few
  // cents past the budget called over it.
  test('calls a projection within 5% of the budget on pace', () => {
    // 25 spent in 3.5 days: 50 over the week, exactly the budget.
    const onBudget = paceOf({
      spent: 25,
      budget: 50,
      window: 'week',
      from: NOW - 3.5 * DAY,
      now: NOW
    })
    // 26 spent: 52, 4% over: still on pace.
    const justOver = paceOf({
      spent: 26,
      budget: 50,
      window: 'week',
      from: NOW - 3.5 * DAY,
      now: NOW
    })

    expect(onBudget?.status).toBe('on')
    expect(justOver?.status).toBe('on')
  })

  // Catches an over-budget projection that is not flagged over, which would show the project as on
  // pace while it will spend past its budget.
  test('calls a projection past the budget over', () => {
    // 40 spent in 2 days: 140 over the week, far past 50.
    const pace = paceOf({ spent: 40, budget: 50, window: 'week', from: NOW - 2 * DAY, now: NOW })

    expect(pace?.projected).toBe(140)
    expect(pace?.status).toBe('over')
    // 20 spent in 2 days: 70 over the week, 40% past a 50 budget: over, not a 2x overrun.
    const near = paceOf({ spent: 20, budget: 50, window: 'week', from: NOW - 2 * DAY, now: NOW })
    expect(near?.status).toBe('over')
  })

  // Catches a projection made in a period's first hour from a few minutes' spend, which would
  // promise a huge total from nothing.
  test('projects nothing in the first hour of a period', () => {
    const pace = paceOf({
      spent: 2,
      budget: 10,
      window: 'today',
      from: NOW - 10 * 60_000,
      now: NOW
    })

    expect(pace).toBeUndefined()
  })

  // Catches a rolling window scaled past its own length: a week or 30 days that started before the
  // answer's first minute counts its whole span, so its pace is its spend.
  test('does not scale a rolling window past its length', () => {
    const pace = paceOf({
      spent: 30,
      budget: 50,
      window: 'week',
      from: NOW - 10 * DAY,
      now: NOW
    })

    expect(pace?.projected).toBe(30)
  })

  // Catches today's pace scaled over the wrong period: today starts at midnight, so six hours in
  // projects a quarter of a day of spend to the whole day.
  test("scales today's spend to the whole day", () => {
    const pace = paceOf({
      spent: 2,
      budget: 10,
      window: 'today',
      from: NOW - 6 * HOUR,
      now: NOW
    })

    expect(pace?.projected).toBe(8)
    expect(pace?.status).toBe('under')
  })

  // Catches the pace line naming the wrong period or amounts: the issue's wording, to the cent.
  test('writes the pace in the period its window names', () => {
    const pace = paceOf({ spent: 40, budget: 50, window: 'week', from: NOW - 2 * DAY, now: NOW })

    expect(paceText(pace, 50, 'week')).toBe('on pace for $140.00 of $50.00 this week')
    expect(paceText(pace, 50, 'today')).toBe('on pace for $140.00 of $50.00 today')
    expect(paceText(pace, 50, 'all')).toBe('on pace for $140.00 of $50.00 over 30 days')
  })

  // Catches the pace text showing a projection where there is none yet.
  test('says why there is no pace yet', () => {
    expect(paceText(undefined, 50, 'week')).toBe('too early to project')
  })
})
