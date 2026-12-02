/**
 * The proxy's instance ID (Viaanix/number-5#612): made once in its directory, kept across restarts,
 * replaced only when the file holds no ID, one ID however many processes start at once. A client
 * counts a proxy reached by two addresses once by this ID.
 */

import type * as fs from 'node:fs'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { readInstanceId } from '@proxy/config/instance-id'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

/**
 * What the next link does instead: another process keeps this ID just before, or the filesystem
 * refuses hard links.
 */
const linkPlan = vi.hoisted((): { rival: string | undefined; noHardLinks: boolean } => ({
  rival: undefined,
  noHardLinks: false
}))

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof fs>()
  return {
    ...real,
    linkSync: (existingPath: fs.PathLike, newPath: fs.PathLike): void => {
      if (linkPlan.rival !== undefined) {
        real.writeFileSync(newPath, `${linkPlan.rival}\n`)
        linkPlan.rival = undefined
      }
      if (linkPlan.noHardLinks) {
        throw Object.assign(new Error('operation not permitted, link'), { code: 'EPERM' })
      }
      real.linkSync(existingPath, newPath)
    }
  }
})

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
    expect(readFileSync(path, 'utf-8').trim()).toBe(made)
  })

  // Catches two proxies starting together on one directory each keeping their own ID: the one on
  // disk would differ from the one an earlier process serves for its whole life.
  test('a proxy that finds the file kept by another meanwhile serves that ID, and leaves no temp file', () => {
    const path = join(directory, 'pi-switchboard-instance-id')
    const theirs = '6f1d3c2a-9b8e-4c7d-a6f5-0e1d2c3b4a59'
    // The other process keeps its ID after this one found no file, before this one links its own.
    linkPlan.rival = theirs

    expect({ served: readInstanceId(path), files: readdirSync(directory) }).toEqual({
      served: theirs,
      files: ['pi-switchboard-instance-id']
    })
  })

  // Catches a filesystem without hard links (a VirtualBox share, exFAT) keeping no ID: the proxy
  // would report a new instance at every start, which the field exists to prevent.
  test('keeps the ID on a filesystem without hard links', () => {
    const path = join(directory, 'pi-switchboard-instance-id')
    linkPlan.noHardLinks = true
    try {
      const made = readInstanceId(path)

      expect({ kept: readFileSync(path, 'utf-8').trim(), files: readdirSync(directory) }).toEqual({
        kept: made,
        files: ['pi-switchboard-instance-id']
      })
    } finally {
      linkPlan.noHardLinks = false
    }
  })

  // Catches the rename fallback overwriting an ID another process kept meanwhile, on a filesystem
  // without hard links: the file would change under the process that kept it.
  test('on a filesystem without hard links, an ID kept by another meanwhile is served', () => {
    const path = join(directory, 'pi-switchboard-instance-id')
    const theirs = '6f1d3c2a-9b8e-4c7d-a6f5-0e1d2c3b4a59'
    linkPlan.rival = theirs
    linkPlan.noHardLinks = true
    try {
      expect({
        served: readInstanceId(path),
        kept: readFileSync(path, 'utf-8').trim(),
        files: readdirSync(directory)
      }).toEqual({ served: theirs, kept: theirs, files: ['pi-switchboard-instance-id'] })
    } finally {
      linkPlan.noHardLinks = false
    }
  })
})
