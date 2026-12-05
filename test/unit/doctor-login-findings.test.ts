import { readDoctorStats } from '@proxy/doctor/collect'
import {
  aliasNoLoginFinding,
  darkProviders,
  noPathFindings,
  untestedLoginFindings
} from '@proxy/doctor/login-findings'
import { loginDiagnostics } from '@proxy/openai/model-logins'
import { openStatsStore, type RequestMinute, type StatsStore } from '@proxy/stats/store'
import { MS_PER_DAY, MS_PER_MINUTE } from '@proxy/utils/time'
import { afterEach, describe, expect, test } from 'vite-plus/test'

import { makeModel } from '../helpers'

/** A fixed clock, a whole minute in milliseconds. */
const NOW = 1_800_000_000_000

const opened: StatsStore[] = []

afterEach(() => {
  for (const store of opened.splice(0)) store.close()
})

/**
 * Builds one minute's finished requests, zero except for the given fields.
 *
 * @param fields - the minute, model and outcome
 * @returns the row
 */
function requestRow(
  fields: Pick<RequestMinute, 'minute' | 'model' | 'outcome'> &
    Partial<Pick<RequestMinute, 'status'>>
): RequestMinute {
  return {
    alias: 'fast',
    status: 502,
    requests: 1,
    durationMsTotal: 0,
    durationMsMax: 0,
    firstEventMsTotal: 0,
    firstEventCount: 0,
    promptCacheKeyRequests: 0,
    ...fields
  }
}

describe('the alias-no-login check', () => {
  /** A target the exposure left out, as the alias diagnostics give it. */
  const leftOut = {
    code: 'target-not-exposed' as const,
    alias: 'fast',
    target: 'anthropic/opus',
    message: 'anthropic/opus is not exposed'
  }

  // Catches a target left out because every login of its provider is disabled explained only as
  // "not exposed", or counted twice: this finding takes the place of the alias check's warning.
  test('explains a target whose provider has no enabled login', () => {
    const dark = darkProviders(
      loginDiagnostics([makeModel('anthropic', 'opus')], { order: {}, disabled: ['anthropic'] })
    )

    expect(aliasNoLoginFinding(leftOut, dark)).toMatchObject({
      check: 'alias-no-login',
      severity: 'warning',
      subject: 'fast',
      message: expect.stringContaining('Every login of anthropic is disabled')
    })
  })

  // Catches a target judged as cut off while its provider still has an enabled second login, or
  // when nothing is disabled: the plain "not exposed" warning stays.
  test.each([
    ['a second enabled login', ['anthropic-2'], ['anthropic']],
    ['nothing disabled', [], []]
  ])('says nothing with %s', (_case, extra, disabled) => {
    const models = [
      makeModel('anthropic', 'opus'),
      ...extra.map((login) => makeModel(login, 'opus'))
    ]
    const dark = darkProviders(loginDiagnostics(models, { order: {}, disabled }))

    expect(aliasNoLoginFinding(leftOut, dark)).toBeUndefined()
  })
})

describe('the no-path-failures check', () => {
  // Catches a failed request in the last hour going unreported, or none counted as a finding.
  test('warns with the count when requests failed in the last hour', () => {
    const [finding] = noPathFindings(3)
    expect(finding).toMatchObject({ check: 'no-path-failures', severity: 'warning' })
    expect(finding?.message).toContain('3 requests')
  })

  // Catches a clean hour reported as a failure, a stats file not read reported as one, or a single
  // failed request missed.
  test('fires from one failed request, and says nothing with none or no stats', () => {
    expect(noPathFindings(0)).toEqual([])
    expect(noPathFindings(1)).toHaveLength(1)
    expect(noPathFindings(undefined)).toEqual([])
  })

  // Catches a failure from two hours ago counted as one of the last hour, or a client's own 400
  // (a context too long) or a stream that failed after its 200 counted as no path through: only a
  // 429 or 5xx answer is (#462 review).
  test('counts only the last hour’s requests answered 429 or 5xx from the stats file', () => {
    const store = openStatsStore(':memory:')
    opened.push(store)
    const minute = Math.floor(NOW / MS_PER_MINUTE)
    store.add({
      requests: [
        requestRow({ minute: minute - 120, model: 'a/m', outcome: 'failed' }),
        requestRow({ minute: minute - 10, model: 'a/m', outcome: 'failed' }),
        requestRow({ minute: minute - 9, model: 'b/m', outcome: 'failed', status: 429 }),
        requestRow({ minute: minute - 8, model: 'c/m', outcome: 'failed', status: 400 }),
        requestRow({ minute: minute - 7, model: 'd/m', outcome: 'failed', status: 200 }),
        requestRow({ minute: minute - 5, model: 'a/m', outcome: 'ok', status: 200 })
      ],
      attempts: [],
      failures: [],
      projects: [],
      jobs: []
    })
    expect(readDoctorStats(store, 'today', NOW).failedLastHour).toBe(2)
  })
})

describe('the login-untested check', () => {
  const tests = (lastTested: Record<string, number>, disabled: string[] = []) => ({
    now: NOW,
    lastTested: new Map(Object.entries(lastTested)),
    disabled
  })

  // Catches a disabled login advised: no request reaches it, so testing it tells nothing.
  test('does not advise on a disabled login', () => {
    expect(untestedLoginFindings(['alpha', 'beta'], tests({}, ['alpha']))).toMatchObject([
      { subject: 'beta' }
    ])
  })

  // Catches a pool's untested logins listed one advice line each, which buries the rest of the
  // Doctor page: two or more share one line naming each and how long ago (#462 review).
  test('groups two or more untested logins into one line', () => {
    const findings = untestedLoginFindings(
      ['alpha', 'beta', 'gamma'],
      tests({ beta: NOW - 9 * MS_PER_DAY, gamma: NOW - MS_PER_DAY })
    )

    expect(findings).toEqual([
      expect.objectContaining({
        check: 'login-untested',
        severity: 'advice',
        message: '2 logins not tested in 7 days: alpha (never), beta (9 days ago).'
      })
    ])
    expect(findings[0]?.subject).toBeUndefined()
  })

  // Catches a login tested two days ago reported as untested: the window is a week.
  test('does not advise on a login tested 2 days ago', () => {
    expect(untestedLoginFindings(['alpha'], tests({ alpha: NOW - 2 * MS_PER_DAY }))).toEqual([])
  })

  // Catches a login tested exactly the window ago reported as untested: it is not past the window.
  test('does not advise on a login tested exactly 7 days ago', () => {
    expect(untestedLoginFindings(['alpha'], tests({ alpha: NOW - 7 * MS_PER_DAY }))).toEqual([])
  })

  // Catches the window counted in whole days: 7 days and an hour is past it.
  test('advises on a login tested 7 days and an hour ago', () => {
    const hourMs = 60 * MS_PER_MINUTE
    expect(
      untestedLoginFindings(['alpha'], tests({ alpha: NOW - 7 * MS_PER_DAY - hourMs }))
    ).toMatchObject([{ check: 'login-untested', message: 'alpha was last tested 7 days ago.' }])
  })

  // Catches a login last tested 8 days ago not advised: past the window, it says how long.
  test('advises on a login last tested 8 days ago', () => {
    expect(untestedLoginFindings(['alpha'], tests({ alpha: NOW - 8 * MS_PER_DAY }))).toEqual([
      expect.objectContaining({
        check: 'login-untested',
        severity: 'advice',
        subject: 'alpha',
        message: 'alpha was last tested 8 days ago.'
      })
    ])
  })

  // Catches a login never tested going unreported, the "never" the operator needs to see.
  test('advises on a login never tested', () => {
    expect(untestedLoginFindings(['alpha'], tests({}))).toEqual([
      expect.objectContaining({
        check: 'login-untested',
        subject: 'alpha',
        message: 'alpha was never tested.'
      })
    ])
  })

  // Catches a login judged untested when the activity file could not be read, which would report
  // every login never tested.
  test('says nothing when the login tests could not be read', () => {
    expect(untestedLoginFindings(['alpha'], undefined)).toEqual([])
  })
})
