/**
 * How routing orders a model's logins (`src/server/route-plan.ts`, #227, #511): as configured, or
 * by the share of quota each has left (`routing.logins.strategy: "most-left"`).
 */

import { resetSync } from '@logtape/logtape'
import { loginPlaces } from '@proxy/config/login-routing'
import { configureLogging } from '@proxy/logging'
import type { ExposedModel } from '@proxy/openai/model-exposure'
import { clearAllQuotas, recordQuota } from '@proxy/pi/quota'
import { planLogins, planRoute } from '@proxy/server/route-plan'
import { isRecord } from '@proxy/utils/guards'
import { afterAll, beforeEach, describe, expect, test } from 'vite-plus/test'

import { exposed, parseChatBody } from '../helpers'

const NOW = 1_800_000_000_000
const MS_PER_SECOND = 1000
const HOUR_SECONDS = 3600

/**
 * Records a login's quota report with a 5-hour and a 7-day window, both resetting an hour after
 * `now`.
 *
 * @param login - the login
 * @param used - the share used of each window, from 0 to 1
 * @param used.fiveHour - the 5-hour window's
 * @param used.sevenDay - the 7-day window's
 * @param now - when the report arrived
 */
function reported(
  login: string,
  used: { fiveHour: number; sevenDay: number },
  now: number = NOW
): void {
  const reset = String(Math.floor(now / MS_PER_SECOND) + HOUR_SECONDS)
  recordQuota(
    login,
    new Headers({
      'anthropic-ratelimit-unified-5h-utilization': String(used.fiveHour),
      'anthropic-ratelimit-unified-5h-reset': reset,
      'anthropic-ratelimit-unified-7d-utilization': String(used.sevenDay),
      'anthropic-ratelimit-unified-7d-reset': reset
    }),
    now
  )
}

/**
 * Builds a model served by the `anthropic` and `anthropic-3` logins, in that configured order.
 *
 * @param id - the model ID
 * @returns the exposed model, carrying both logins
 */
function twoLogins(id: string): ExposedModel {
  const base = exposed('anthropic', id)
  const third = {
    ...base,
    login: 'anthropic-3',
    model: { ...base.model, provider: 'anthropic-3' }
  }
  return { ...base, logins: [base, third] }
}

/**
 * Plans a text request for the model and names the logins in the order routing tries them.
 *
 * @param model - the model
 * @param strategy - `routing.logins.strategy`, or none
 * @returns the logins, first first
 */
function loginOrder(model: ExposedModel, strategy?: 'order' | 'most-left'): string[] {
  return planLogins(model, false, { loginStrategy: strategy }, NOW).candidates.map(
    (candidate) => candidate.login
  )
}

beforeEach(() => {
  clearAllQuotas()
})

describe('routing.logins.strategy', () => {
  // Catches most-left reading the wrong window or the wrong direction: the login with more of its
  // tightest window left goes first, whichever login that is.
  test('most-left puts the login with more of its tightest window left first, either way', () => {
    reported('anthropic', { fiveHour: 0.1, sevenDay: 0.56 })
    reported('anthropic-3', { fiveHour: 0.1, sevenDay: 0.2 })
    expect(loginOrder(twoLogins('opus'), 'most-left')).toEqual(['anthropic-3', 'anthropic'])

    reported('anthropic', { fiveHour: 0.05, sevenDay: 0.1 })
    reported('anthropic-3', { fiveHour: 0.7, sevenDay: 0.2 })
    expect(loginOrder(twoLogins('opus'), 'most-left')).toEqual(['anthropic', 'anthropic-3'])
  })

  // Catches a login with no figure (an API key, or every window reset) put last: it counts as
  // having all of its quota left, so it is tried and reports a fresh figure.
  test('most-left counts a login with no quota figure as full', () => {
    reported('anthropic', { fiveHour: 0.1, sevenDay: 0.4 })

    expect(loginOrder(twoLogins('opus'), 'most-left')).toEqual(['anthropic-3', 'anthropic'])
  })

  // Catches a login whose windows have all reset since its last answer read by its stale, high
  // figure: a reset window is no longer counted, so the login counts as full and goes first.
  test('most-left counts a login whose windows have all reset as full', () => {
    const earlier = NOW - 2 * HOUR_SECONDS * MS_PER_SECOND
    reported('anthropic', { fiveHour: 0.95, sevenDay: 0.95 }, earlier)
    reported('anthropic-3', { fiveHour: 0.2, sevenDay: 0.2 })

    expect(loginOrder(twoLogins('opus'), 'most-left')).toEqual(['anthropic', 'anthropic-3'])
  })

  // Catches the Accounts views marking the configured first login as the one called first under
  // most-left: the marker names the login a request calls (#512 review).
  test("the Accounts views' first marker follows the strategy", () => {
    reported('anthropic', { fiveHour: 0.1, sevenDay: 0.6 }, Date.now())
    reported('anthropic-3', { fiveHour: 0.1, sevenDay: 0.2 }, Date.now())
    const first = (strategy: 'order' | 'most-left'): string[] =>
      [...loginPlaces(['anthropic', 'anthropic-3'], { order: {}, disabled: [], strategy })]
        .filter(([, place]) => place.first)
        .map(([login]) => login)

    expect(first('order')).toEqual(['anthropic'])
    expect(first('most-left')).toEqual(['anthropic-3'])
  })

  // Catches a tie reordered: equal shares keep the configured order.
  test('most-left keeps the configured order on a tie', () => {
    reported('anthropic', { fiveHour: 0.3, sevenDay: 0.3 })
    reported('anthropic-3', { fiveHour: 0.3, sevenDay: 0.1 })

    expect(loginOrder(twoLogins('opus'), 'most-left')).toEqual(['anthropic', 'anthropic-3'])
  })

  // Catches the default changing routing: with `order`, or no strategy set, the configured order
  // stands whatever the shares.
  test.each([['order' as const], [undefined]])('%s keeps the configured order', (strategy) => {
    reported('anthropic', { fiveHour: 0.9, sevenDay: 0.9 })
    reported('anthropic-3', { fiveHour: 0, sevenDay: 0 })

    expect(loginOrder(twoLogins('opus'), strategy)).toEqual(['anthropic', 'anthropic-3'])
  })
})

describe('the change log line', () => {
  let lines: { message: string; properties: unknown }[] = []

  beforeEach(() => {
    lines = []
    configureLogging({
      level: 'info',
      format: 'json',
      write: (line) => {
        const parsed: unknown = JSON.parse(line)
        if (isRecord(parsed) && typeof parsed['message'] === 'string') {
          lines.push({ message: parsed['message'], properties: parsed['properties'] })
        }
      }
    })
  })

  afterAll(() => {
    resetSync()
  })

  // Catches the change logged on every request (thousands a day, as the reserve trick did), or
  // never: one line when the first login changes, none while it stays.
  test('is logged once when the first login changes, not on every request', () => {
    const model = twoLogins('sonnet-change-log')
    const request = parseChatBody({
      model: 'sonnet-change-log',
      messages: [{ role: 'user', content: 'hi' }]
    })
    const rules = { loginStrategy: 'most-left' as const }
    const now = Date.now()
    const changes = (): unknown[] =>
      lines.filter((line) => line.message.includes('goes to')).map((line) => line.properties)

    reported('anthropic', { fiveHour: 0.1, sevenDay: 0.1 }, now)
    reported('anthropic-3', { fiveHour: 0.1, sevenDay: 0.5 }, now)
    planRoute(model, request, undefined, rules)
    planRoute(model, request, undefined, rules)
    expect(changes()).toEqual([])

    reported('anthropic', { fiveHour: 0.1, sevenDay: 0.8 }, now)
    planRoute(model, request, undefined, rules)
    planRoute(model, request, undefined, rules)

    expect(changes()).toEqual([
      expect.objectContaining({
        model: 'anthropic/sonnet-change-log',
        login: 'anthropic-3',
        previous: 'anthropic'
      })
    ])
  })
})
