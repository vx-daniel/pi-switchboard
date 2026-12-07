import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import {
  ACTIVITY_DAYS,
  type ActivityChange,
  MAX_REFUSALS_PER_MINUTE,
  openActivityStore
} from '@proxy/activity/store'
import { MS_PER_DAY, MS_PER_MINUTE } from '@proxy/utils/time'
import { afterEach, describe, expect, test } from 'vite-plus/test'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/**
 * Makes a change to record.
 *
 * @param target - what it changed
 * @returns the change
 */
function change(target: string): ActivityChange {
  return { actor: 'alice', surface: 'web', action: 'setting', target, before: 'a', after: 'b' }
}

describe('the activity store', () => {
  // Catches entries kept past their 90 days, or one pruned a day early.
  test('prunes entries older than 90 days when it records one', () => {
    const store = openActivityStore(':memory:')
    const now = 1000 * MS_PER_DAY
    store.record(change('old'), now - ACTIVITY_DAYS * MS_PER_DAY - 1)
    store.record(change('kept'), now - (ACTIVITY_DAYS - 1) * MS_PER_DAY)

    store.record(change('new'), now)

    expect(store.page({ limit: 10 }).entries.map((activityEntry) => activityEntry.target)).toEqual([
      'new',
      'kept'
    ])
    store.close()
  })

  // Catches pages out of order, overlapping, or a last page that says there is another (the last
  // page here is exactly full).
  test('pages newest first, each page ending where the next starts', () => {
    const store = openActivityStore(':memory:')
    for (const target of ['1', '2', '3', '4']) store.record(change(target), 1)

    const first = store.page({ limit: 2 })
    const last = store.page({ before: first.next ?? 0, limit: 2 })

    expect(
      [first, last].map((page) => page.entries.map((activityEntry) => activityEntry.target))
    ).toEqual([
      ['4', '3'],
      ['2', '1']
    ])
    expect(last.next).toBeNull()
    store.close()
  })

  // Catches a client retrying a refused write filling the file: past the cap a minute, one actor's
  // refusals are dropped, while their changes and another actor's refusals are still recorded.
  test('keeps one actor’s refusals to the cap a minute', () => {
    const store = openActivityStore(':memory:')
    const refusal = { ...change('PUT /x'), action: 'refused', refused: 'editor_only' }
    for (let attempt = 0; attempt < MAX_REFUSALS_PER_MINUTE; attempt += 1) store.record(refusal, 1)

    const recorded = {
      overCap: store.record(refusal, 2),
      change: store.record(change('y'), 2),
      otherActor: store.record({ ...refusal, actor: 'bob' }, 2),
      nextMinute: store.record(refusal, 2 + MS_PER_MINUTE)
    }

    expect(recorded).toEqual({ overCap: false, change: true, otherActor: true, nextMinute: true })
    store.close()
  })

  // Catches the console's entries lost when a proxy beside it holds the file: both open one file.
  test('two processes’ stores share one file', () => {
    const directory = mkdtempSync(join(tmpdir(), 'pi-switchboard-activity-'))
    directories.push(directory)
    const path = join(directory, 'activity.sqlite')
    const proxy = openActivityStore(path)
    const console = openActivityStore(path)

    proxy.record(change('from-web'), 1)
    console.record({ ...change('from-console'), actor: 'console', surface: 'console' }, 2)

    expect(proxy.page({ limit: 10 }).entries.map((activityEntry) => activityEntry.surface)).toEqual(
      ['console', 'web']
    )
    proxy.close()
    console.close()
  })

  // Catches a change a newer proxy recorded from a surface this one doesn't know shown as a web
  // change (#457 review): it is kept as recorded.
  test('keeps a surface it does not know as recorded', () => {
    const directory = mkdtempSync(join(tmpdir(), 'pi-switchboard-activity-'))
    directories.push(directory)
    const path = join(directory, 'activity.sqlite')
    openActivityStore(path).close()
    const newer = new DatabaseSync(path)
    newer.exec(
      "INSERT INTO activity (at, actor, surface, action, target) VALUES (1, 'bot', 'mcp', 'setting', 'port')"
    )
    newer.close()
    const store = openActivityStore(path)

    expect(store.page({ limit: 1 }).entries).toMatchObject([{ actor: 'bot', surface: 'mcp' }])
    store.close()
  })
})

describe('the activity store’s last recorded changes (#437)', () => {
  // Catches a login's latest test read from an earlier one, a refused test counted as a test that
  // ran, or another action's entries counted for the login.
  test('lists each target’s latest completed change of one action', () => {
    const directory = mkdtempSync(join(tmpdir(), 'pi-switchboard-activity-'))
    directories.push(directory)
    const store = openActivityStore(join(directory, 'activity.sqlite'))
    const login = (target: string, refused?: string): ActivityChange => ({
      actor: 'alice',
      surface: 'web',
      action: 'login.test',
      target,
      ...(refused === undefined ? {} : { refused })
    })
    store.record(login('anthropic'), 100)
    store.record(login('anthropic'), 300)
    store.record(login('openai'), 200)
    store.record(login('openai', 'rate_limited'), 400)
    store.record(change('anthropic-2'), 500)

    expect(store.lastRecorded('login.test')).toEqual(
      new Map([
        ['anthropic', 300],
        ['openai', 200]
      ])
    )
    store.close()
  })

  // Catches the doctor's read writing to the file, or a read-only file opened as if it were a
  // proxy's, so the doctor would change what it judges.
  test('opens read-only: reads what was recorded and writes nothing', () => {
    const directory = mkdtempSync(join(tmpdir(), 'pi-switchboard-activity-'))
    directories.push(directory)
    const path = join(directory, 'activity.sqlite')
    const writer = openActivityStore(path)
    writer.record({ ...change('anthropic'), action: 'login.test' }, 100)
    writer.close()

    const reader = openActivityStore(path, { readOnly: true })
    expect(reader.lastRecorded('login.test').get('anthropic')).toBe(100)
    expect(() => reader.record(change('late'), 200)).toThrow()
    reader.close()
  })
})
