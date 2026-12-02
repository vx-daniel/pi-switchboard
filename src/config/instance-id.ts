/**
 * Which proxy answered (Viaanix/number-5#612): the instance ID, a random ID kept in the proxy's
 * directory, and the process ID, a random ID for this process alone. `GET /v1/switchboard/models`
 * reports them as `instance` and `process`.
 *
 * @remarks
 * The instance ID names the directory, not the process: a restart, an upgrade or a new container on
 * the same volume keeps it, and a proxy on another directory gets its own. Proxies sharing one
 * directory (the console opened beside a running proxy, two containers on one volume) report the
 * same instance ID, since they serve the same logins, but each its own process ID; one proxy
 * reached by two addresses reports the same of both. Neither is a secret or opens anything. When
 * the file can't be read or written, the proxy makes an instance ID for this process alone and logs
 * a warning: it still tells directories apart, but changes at the next start.
 *
 * @packageDocumentation
 */

import { randomUUID } from 'node:crypto'
import { linkSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { ensureSwitchboardAgentDir, switchboardAgentDir } from '@proxy/config/agent-dir'
import { proxyLogger } from '@proxy/logging'
import { errorMessage, isRecord } from '@proxy/utils/guards'

/** Logger for the proxy's own files. */
const configLogger = proxyLogger('config')

/** The file the instance ID is kept in, in the proxy's directory. */
const INSTANCE_FILE = 'pi-switchboard-instance-id'
/** Only the owner reads and writes the file, as every file in the proxy's directory. */
const OWNER_ONLY = 0o600
/** What `randomUUID` makes: a lower-case version 4 UUID. Anything else in the file is replaced. */
const INSTANCE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u

/** This process's ID: made once, never kept. */
const PROCESS_ID = randomUUID()

/** Each directory's instance ID, as this process read or made it: read once per directory. */
const readIds = new Map<string, string>()

/**
 * Reads the ID kept in the file.
 *
 * @param path - the file
 * @returns the ID, or `undefined` when the file is missing, unreadable or holds no ID
 */
function readKeptId(path: string): string | undefined {
  try {
    const kept = readFileSync(path, 'utf-8').trim()
    return INSTANCE_ID_PATTERN.test(kept) ? kept : undefined
  } catch {
    return undefined
  }
}

/**
 * Says whether an error is a file that already exists.
 *
 * @param error - the error
 * @returns whether its code is `EEXIST`
 */
function alreadyExists(error: unknown): boolean {
  return isRecord(error) && error['code'] === 'EEXIST'
}

/**
 * Keeps a new ID in the file, owner-only, unless another process kept one first.
 *
 * @remarks
 * The ID is written to a temp file, which is then linked to the file's name: a link fails when the
 * name exists, so of two processes starting together exactly one ID is kept, and the other process
 * reads it back. A file that is there but holds no ID has no ID to protect, so it is replaced by a
 * rename. A filesystem without hard links (vboxsf, exFAT, some SMB and FUSE mounts) refuses the
 * link with another error: there the ID is kept by a rename unless the file holds one by then,
 * which leaves the start race open on those filesystems alone. The temp file is removed either way.
 *
 * @param path - the file
 * @param made - the new ID
 * @returns the ID the file holds afterwards: the new one, or the one another process kept first
 */
function keepNewId(path: string, made: string): string {
  const tempPath = `${path}.${String(process.pid)}.tmp`
  try {
    writeFileSync(tempPath, `${made}\n`, { encoding: 'utf-8', mode: OWNER_ONLY })
    try {
      linkSync(tempPath, path)
      return made
    } catch (error) {
      if (!alreadyExists(error)) {
        // No hard links here: the read-then-rename this replaced, so the ID is still kept. The
        // start race is open again on this filesystem; the line says why, should it show.
        configLogger.debug('No hard links on {path} ({code}); keeping the instance ID by rename', {
          path,
          code: isRecord(error) ? error['code'] : undefined
        })
        return readKeptId(path) ?? renamed(tempPath, path, made)
      }
      const kept = readKeptId(path)
      if (kept !== undefined) return kept
      return renamed(tempPath, path, made)
    }
  } catch (error) {
    configLogger.warn(
      "Couldn't keep the instance ID in {path} ({reason}): it lasts until the proxy stops",
      { path, reason: errorMessage(error) }
    )
    return made
  } finally {
    try {
      unlinkSync(tempPath)
    } catch {
      // Renamed away, or never written.
    }
  }
}

/**
 * Moves the temp file onto the file's name.
 *
 * @param tempPath - the temp file, holding `made`
 * @param path - the file
 * @param made - the ID the temp file holds
 * @returns `made`
 */
function renamed(tempPath: string, path: string, made: string): string {
  renameSync(tempPath, path)
  return made
}

/**
 * The proxy's instance ID, made and kept in its directory on the first call there, and read once
 * per directory by this process.
 *
 * @remarks
 * Once read, the ID is served from memory: building an app again (each test does, the console on
 * a restart) touches no file.
 *
 * @param path - the file it is kept in; the proxy's directory's by default
 * @returns the ID: a lower-case UUID
 */
export function readInstanceId(path?: string): string {
  const file = path ?? join(switchboardAgentDir(), INSTANCE_FILE)
  const known = readIds.get(file)
  if (known !== undefined) return known
  // A first start may come before the directory exists.
  if (path === undefined) ensureSwitchboardAgentDir()
  const id = readKeptId(file) ?? keepNewId(file, randomUUID())
  readIds.set(file, id)
  return id
}

/**
 * This process's ID: random, made once, never kept, so two proxies on one directory differ by it.
 *
 * @returns the ID: a lower-case UUID
 */
export function processId(): string {
  return PROCESS_ID
}
