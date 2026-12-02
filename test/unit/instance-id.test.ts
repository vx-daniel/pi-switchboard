/**
 * The proxy's instance ID (#612): made once in its directory, kept across restarts, replaced only
 * when the file holds no ID. A client counts a proxy reached by two addresses once by this ID.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { readInstanceId } from '@proxy/config/instance-id'
import { afterEach, beforeEach, describe, expect, test } from 'vite-plus/test'

/** A lower-case version 4 UUID, as the instance ID is. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u

/** The directory each case works in, removed after it. */
let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'instance-id-'))
})

afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
})

describe('readInstanceId', () => {
  // Catches the ID changing on each start: a proxy that makes a new one per process would count as
  // a second proxy at every restart, and the worker's count would never settle.
  test('keeps the same ID when the proxy starts again on its directory', () => {
    const path = join(directory, 'pi-switchboard-instance-id')

    const first = readInstanceId(path)
    const afterRestart = readInstanceId(path)

    expect(afterRestart).toBe(first)
    expect(readFileSync(path, 'utf-8').trim()).toBe(first)
  })

  // Catches two proxies sharing an ID: each proxy's directory must get its own, or two different
  // proxies would be counted as one and a warning about one of them would be hidden.
  test('gives a proxy on another directory its own ID', () => {
    const other = mkdtempSync(join(tmpdir(), 'instance-id-other-'))
    try {
      expect(readInstanceId(join(directory, 'pi-switchboard-instance-id'))).not.toBe(
        readInstanceId(join(other, 'pi-switchboard-instance-id'))
      )
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
  })

  // Catches a made ID that is not a UUID, or one that a client would take for something else: the
  // answer's field is a plain string the worker carries, and the file is one line.
  test('makes a lower-case version 4 UUID on the first start', () => {
    expect(readInstanceId(join(directory, 'pi-switchboard-instance-id'))).toMatch(UUID_PATTERN)
  })

  // Catches a corrupted or foreign file being served as the ID: whatever is not an ID is replaced,
  // so the answer never carries the file's text.
  test('replaces a file that holds no ID', () => {
    const path = join(directory, 'pi-switchboard-instance-id')
    writeFileSync(path, 'not an id\n')

    const made = readInstanceId(path)

    expect(made).toMatch(UUID_PATTERN)
    expect(readInstanceId(path)).toBe(made)
  })
})
