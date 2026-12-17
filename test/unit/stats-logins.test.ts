/**
 * The stats store's logins (#459): attempts kept per login, so two logins of one provider serving
 * one model in one minute have a row each, and the migration that keys an older file that way.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { type AttemptMinute, openStatsStore, type StatsStore } from '@proxy/stats/store'
import { afterEach, describe, expect, test } from 'vite-plus/test'

/** Stores opened by a test, closed after it. */
const opened: StatsStore[] = []
/** Directories made by a test, removed after it. */
const directories: string[] = []

afterEach(() => {
  for (const store of opened.splice(0)) store.close()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/**
 * Builds one minute of `groq/qwen` calls on a login: one attempt and no other counts, for a test
 * to change.
 *
 * @param fields - the row's login, and any count to change
 * @returns the row
 */
function callsOn(fields: Partial<AttemptMinute> & Pick<AttemptMinute, 'provider'>): AttemptMinute {
  return {
    minute: 5,
    alias: 'coding',
    model: 'groq/qwen',
    attempts: 1,
    failures: 0,
    fallbacks: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    ...fields
  }
}

/**
 * Wraps attempt rows as a batch with nothing else in it.
 *
 * @param attempts - the rows
 * @returns the batch
 */
function attemptsBatch(...attempts: AttemptMinute[]): Parameters<StatsStore['add']>[0] {
  return { requests: [], attempts, failures: [], projects: [], jobs: [] }
}

describe('the stats logins (#459)', () => {
  // Catches two logins of one provider serving one model in one minute merged into one row: the
  // second login's counts added to the first's, under whichever login wrote first.
  test('keeps a row per login in a minute, and adds the logins up per model', () => {
    const store = openStatsStore(':memory:')
    opened.push(store)
    const range = { fromMinute: 0, toMinute: 60 }
    store.add(
      attemptsBatch(
        callsOn({ provider: 'groq', attempts: 3, costUsd: 0.25 }),
        callsOn({
          provider: 'groq-2',
          attempts: 2,
          failures: 1,
          fallbacks: 1,
          inputTokens: 50,
          costUsd: 0.125
        })
      )
    )
    // A second batch adds to each login's own row.
    store.add(attemptsBatch(callsOn({ provider: 'groq-2', costUsd: 0.125 })))

    expect(store.logins(range)).toEqual([
      {
        login: 'groq',
        attempts: 3,
        failures: 0,
        fallbacks: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0.25
      },
      {
        login: 'groq-2',
        attempts: 3,
        failures: 1,
        fallbacks: 1,
        inputTokens: 50,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0.25
      }
    ])
    expect(store.models(range)).toEqual([
      expect.objectContaining({ model: 'groq/qwen', attempts: 6, fallbacks: 1, inputTokens: 50 })
    ])
    expect(store.logins({ fromMinute: 6, toMinute: 60 })).toEqual([])
  })

  // Catches the 4 → 5 migration losing a version 4 file's attempt rows, or leaving the old key in
  // place, so a second login's row in the same minute would still merge into the first (or, with
  // the new upsert's conflict target, fail every write).
  test('migrates a version 4 file, keeping its attempts and keying them by login', () => {
    const directory = mkdtempSync(join(tmpdir(), 'pi-switchboard-stats-'))
    directories.push(directory)
    const path = join(directory, 'stats.sqlite')
    openStatsStore(path).close()
    // A version 4 file: the same table, keyed without the login, holding one row.
    const v4 = new DatabaseSync(path)
    const table = v4
      .prepare("SELECT sql FROM sqlite_master WHERE name = 'attempt_minutes'")
      .get()?.['sql']
    expect(table).toContain('PRIMARY KEY (minute, alias, provider, model)')
    v4.exec('DROP TABLE attempt_minutes')
    v4.exec(String(table).replace('(minute, alias, provider, model)', '(minute, alias, model)'))
    v4.exec(
      `INSERT INTO attempt_minutes VALUES (5, 'coding', 'groq', 'groq/qwen', 4, 1, 0, 10, 20, 0, 0, 0.5)`
    )
    v4.exec('PRAGMA user_version = 4')
    v4.close()

    const store = openStatsStore(path)
    opened.push(store)
    store.add(attemptsBatch(callsOn({ provider: 'groq-2' })))

    expect(store.logins({ fromMinute: 0, toMinute: 10 })).toEqual([
      expect.objectContaining({ login: 'groq', attempts: 4, failures: 1, costUsd: 0.5 }),
      expect.objectContaining({ login: 'groq-2', attempts: 1 })
    ])
    expect(store.aliases({ fromMinute: 0, toMinute: 10 })).toEqual([
      expect.objectContaining({ alias: 'coding', attempts: 5, inputTokens: 10, outputTokens: 20 })
    ])
    const check = new DatabaseSync(path, { readOnly: true })
    expect(check.prepare('PRAGMA user_version').get()).toEqual({ user_version: 5 })
    check.close()
  })
})
