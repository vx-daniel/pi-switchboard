import type { Chat } from '@proxy/admin/web/api'
import {
  FAILURE_CLASSES,
  filterOptions,
  NO_ALIAS,
  presetOf,
  rowMatches,
  withFilter
} from '@proxy/admin/web/request-filter'
import type { Row } from '@proxy/admin/web/request-rows'
import { FailureClassSchema } from '@proxy/config/schema'
import { describe, expect, test } from 'vite-plus/test'

const STARTED = Date.UTC(2026, 11, 4, 9, 30)

/** A chat that fell back from a rate-limited login to a second one, which answered. */
const FALLBACK: Chat = {
  requestId: 'req-fallback',
  alias: 'main',
  model: 'anthropic/claude-haiku-5-5',
  attempt: 2,
  stream: false,
  project: 'billing',
  startedAt: STARTED,
  attempts: [
    {
      model: 'anthropic/claude-haiku-5-5',
      login: 'anthropic',
      outcome: 'failed',
      failure: 'rate_limit',
      at: STARTED
    },
    {
      model: 'anthropic/claude-haiku-5-5',
      login: 'anthropic-2',
      outcome: 'served',
      at: STARTED + 1
    }
  ],
  outcome: 'ok',
  endedAt: STARTED + 2
}

/** A chat with no alias that failed on a timeout, the only step it had. */
const TIMED_OUT: Chat = {
  requestId: 'req-timeout',
  alias: null,
  model: 'openai/gpt-5',
  attempt: 1,
  stream: true,
  project: null,
  startedAt: STARTED,
  attempts: [
    { model: 'openai/gpt-5', login: 'openai', outcome: 'failed', failure: 'timeout', at: STARTED }
  ],
  outcome: 'failed',
  endedAt: STARTED + 3
}

/**
 * A request row for a chat.
 *
 * @param key - the row's key
 * @param chat - the chat behind it
 * @returns the row
 */
function requestRow(key: string, chat: Chat): Row {
  return {
    kind: 'request',
    key,
    at: STARTED,
    request: {
      sequence: 1,
      requestId: chat.requestId,
      method: 'POST',
      path: '/v1/chat/completions',
      startedAt: STARTED
    },
    chat,
    elapsedMs: 5
  }
}

/** The rows in memory: a fallback, a time-out and a lifecycle event. */
const ROWS: readonly Row[] = [
  requestRow('fallback', FALLBACK),
  requestRow('timeout', TIMED_OUT),
  {
    kind: 'event',
    key: 'event',
    at: STARTED,
    event: { sequence: 9, at: STARTED, level: 'info', text: 'Listening' }
  }
]

/**
 * The keys of the rows a filter keeps.
 *
 * @param filters - the filters
 * @returns the kept rows' keys
 */
function kept(filters: Parameters<typeof rowMatches>[1]): string[] {
  return ROWS.filter((row) => rowMatches(row, filters)).map((row) => row.key)
}

describe('the Requests filters', () => {
  // Catches the failure-class list drifting from the proxy's: a class the proxy can report would
  // then be missing from the status filter.
  test('offers the failure classes the proxy names', () => {
    expect([...FAILURE_CLASSES]).toEqual(FailureClassSchema.options)
  })

  // Catches a hash from another page not setting its filter, so `#/requests/outcome=failed` opens
  // the unfiltered page.
  test('starts with the filter a hash names, and drops a value the page does not offer', () => {
    expect(presetOf('outcome=failed')).toEqual({ status: 'failed' })
    expect(presetOf('alias=main')).toEqual({ alias: 'main' })
    expect(presetOf('alias=')).toEqual({ alias: NO_ALIAS })
    expect(presetOf('model=openai/gpt-5')).toEqual({ model: 'openai/gpt-5' })
    expect(presetOf('outcome=bogus')).toEqual({})
    expect(presetOf(undefined)).toEqual({})
  })

  // Catches a fallback filter that keeps every success, or one that keeps a request that did not
  // move on from its first step.
  test('keeps only the requests that fell back for the fallback status', () => {
    expect(kept({ status: 'fallback' })).toEqual(['fallback'])
  })

  // Catches a failure-class status that matches by outcome alone, so every failure shows for a
  // class, or the class of an earlier step shows.
  test('keeps only the failed requests that ended on the named failure class', () => {
    expect(kept({ status: 'timeout' })).toEqual(['timeout'])
    expect(kept({ status: 'rate_limit' })).toEqual([])
    expect(kept({ status: 'failed' })).toEqual(['timeout'])
  })

  // Catches the alias filter confusing a request sent with no alias with one named `main`.
  test('keeps the requests with the alias, or with no alias for a model named directly', () => {
    expect(kept({ alias: 'main' })).toEqual(['fallback'])
    expect(kept({ alias: NO_ALIAS })).toEqual(['timeout'])
  })

  // Catches the login filter matching only the login that served a chat, which hides the one that
  // failed before it.
  test('keeps a request whose route went to the login, served or not', () => {
    expect(kept({ login: 'anthropic' })).toEqual(['fallback'])
    expect(kept({ login: 'openai' })).toEqual(['timeout'])
  })

  // Catches the model, project and text filters checking the wrong field, or case-sensitively.
  test('matches the model, the project, and text in any case', () => {
    expect(kept({ model: 'openai/gpt-5' })).toEqual(['timeout'])
    expect(kept({ project: 'billing' })).toEqual(['fallback'])
    expect(kept({ text: 'ANTHROPIC-2' })).toEqual(['fallback'])
  })

  // Catches a set filter that still shows lifecycle events, or one that hides everything when no
  // filter is set.
  test('keeps every row with no filter, and only chat requests with one', () => {
    expect(kept({})).toEqual(['fallback', 'timeout', 'event'])
    expect(kept({ text: '' })).toEqual(['fallback', 'timeout', 'event'])
    expect(kept({ status: 'ok' })).toEqual(['fallback'])
  })

  // Catches a cleared filter staying set, which would keep the page narrowed with nothing shown.
  test('clears a filter when set to empty', () => {
    expect(withFilter({ status: 'failed', alias: 'main' }, 'status', '')).toEqual({
      status: undefined,
      alias: 'main'
    })
  })

  // Catches a status of `fallback` matching every success: a chat answered at its first step did
  // not fall back.
  test('does not call a chat that was answered at its first step a fallback', () => {
    const firstStep = requestRow('first', {
      ...FALLBACK,
      attempts: [
        { model: 'anthropic/claude-haiku-5-5', login: 'anthropic', outcome: 'served', at: STARTED }
      ]
    })
    expect(rowMatches(firstStep, { status: 'fallback' })).toBe(false)
    expect(rowMatches(firstStep, { status: 'ok' })).toBe(true)
  })

  // Catches a failed chat taking the class of its first failed step, when the one it ended on
  // is the class the operator is looking for.
  test('a failed chat takes the class of the step it last failed on', () => {
    const twice = requestRow('twice', {
      ...TIMED_OUT,
      attempts: [
        {
          model: 'openai/gpt-5',
          login: 'openai',
          outcome: 'failed',
          failure: 'rate_limit',
          at: STARTED
        },
        {
          model: 'openai/gpt-5',
          login: 'openai-2',
          outcome: 'failed',
          failure: 'upstream_error',
          at: STARTED + 1
        }
      ]
    })
    expect(rowMatches(twice, { status: 'upstream_error' })).toBe(true)
    expect(rowMatches(twice, { status: 'rate_limit' })).toBe(false)
  })

  // Catches the text search comparing a field in its own case: a project named `Billing` must be
  // found by `billing`.
  test('finds a text in a field whatever its case', () => {
    const capitalised = requestRow('capitalised', { ...FALLBACK, project: 'Billing' })
    expect(rowMatches(capitalised, { text: 'billing' })).toBe(true)
  })

  // Catches the selector losing the value the hash set when no row carries it.
  test('lists the values in memory, with the one already set', () => {
    const options = filterOptions(ROWS, { login: 'gemini' })
    expect(options.logins).toEqual(['anthropic', 'anthropic-2', 'gemini', 'openai'])
    expect(options.aliases).toEqual([NO_ALIAS, 'main'])
    expect(options.projects).toEqual(['billing'])
  })
})
