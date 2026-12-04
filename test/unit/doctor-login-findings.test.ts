import { aliasProvidersOf, readDoctorStats } from '@proxy/doctor/collect'
import {
  aliasLoginFindings,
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
function requestRow(fields: Pick<RequestMinute, 'minute' | 'model' | 'outcome'>): RequestMinute {
  return {
    alias: 'fast',
    status: 0,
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
  // Catches an alias whose target's every login is disabled going unreported, the fallback chain
  // cut short without a word.
  test('warns about an alias whose target provider has no enabled login', () => {
    const diagnostics = loginDiagnostics([makeModel('anthropic', 'opus')], {
      order: {},
      disabled: ['anthropic']
    })
    const findings = aliasLoginFindings([{ alias: 'fast', providers: ['anthropic'] }], diagnostics)
    expect(findings).toEqual([
      expect.objectContaining({ check: 'alias-no-login', severity: 'warning', subject: 'fast' })
    ])
  })

  // Catches an alias judged as cut off while its provider still has an enabled second login, the
  // one a request falls back to.
  test('does not warn when the provider has a second enabled login', () => {
    const diagnostics = loginDiagnostics(
      [makeModel('anthropic', 'opus'), makeModel('anthropic-2', 'opus')],
      { order: {}, disabled: ['anthropic'] }
    )
    expect(aliasLoginFindings([{ alias: 'fast', providers: ['anthropic'] }], diagnostics)).toEqual(
      []
    )
  })

  // Catches an alias on a provider whose logins are all enabled reported as cut off.
  test('does not warn about a provider with nothing disabled', () => {
    const diagnostics = loginDiagnostics([makeModel('anthropic', 'opus')], {
      order: {},
      disabled: []
    })
    expect(aliasLoginFindings([{ alias: 'fast', providers: ['anthropic'] }], diagnostics)).toEqual(
      []
    )
  })
})

describe('the providers an alias names', () => {
  // Catches an alias's targets read as the wrong providers, so the check looks at logins the alias
  // never calls: a model's provider is the part before its first `/`, a family's its keyword's.
  test('reads each target’s provider from its model ID or family', () => {
    expect(
      aliasProvidersOf({
        fast: 'anthropic/claude-haiku',
        chain: {
          targets: ['openai/gpt-5', { family: 'anthropic/claude-opus' }, { family: 'latest' }],
          fallbackOn: ['rate_limit']
        }
      })
    ).toEqual([
      { alias: 'fast', providers: ['anthropic'] },
      { alias: 'chain', providers: ['openai', 'anthropic'] }
    ])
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

  // Catches a failure from two hours ago counted as one of the last hour, the window read from the
  // stats file's rows.
  test('counts only the failed requests of the last hour from the stats file', () => {
    const store = openStatsStore(':memory:')
    opened.push(store)
    const minute = Math.floor(NOW / MS_PER_MINUTE)
    store.add({
      requests: [
        requestRow({ minute: minute - 120, model: 'a/m', outcome: 'failed' }),
        requestRow({ minute: minute - 10, model: 'a/m', outcome: 'failed' }),
        requestRow({ minute: minute - 5, model: 'a/m', outcome: 'ok' })
      ],
      attempts: [],
      failures: [],
      projects: [],
      jobs: []
    })
    expect(readDoctorStats(store, 'today', NOW).failedLastHour).toBe(1)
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
