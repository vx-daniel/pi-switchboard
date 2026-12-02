/**
 * The proxy's instance ID: a random ID made on the proxy's first start and kept in its directory,
 * so a client that reaches one proxy by two addresses (a LAN address and `host.docker.internal`,
 * say) can tell it is one proxy. `GET /v1/switchboard/models` reports it as `instance`.
 *
 * @remarks
 * The ID names the proxy's directory, not the process: a restart, an upgrade or a new container on
 * the same volume keeps it, and a second proxy on another directory gets its own. It is not a
 * secret and opens nothing. When the file can't be read or written, the proxy makes an ID for this
 * process alone and logs a warning: it still tells proxies apart, but changes at the next start.
 *
 * @packageDocumentation
 */

import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { ensureSwitchboardAgentDir } from '@proxy/config/agent-dir'
import { proxyLogger } from '@proxy/logging'
import { errorMessage } from '@proxy/utils/guards'

/** Logger for the proxy's own files. */
const configLogger = proxyLogger('config')

/** The file the instance ID is kept in, in the proxy's directory. */
const INSTANCE_FILE = 'pi-switchboard-instance-id'
/** Only the owner reads and writes the file, as every file in the proxy's directory. */
const OWNER_ONLY = 0o600
/** What `randomUUID` makes: a lower-case version 4 UUID. Anything else in the file is replaced. */
const INSTANCE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u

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
 * Writes a new ID to the file, atomically and for the owner only.
 *
 * @param path - the file
 * @param made - the new ID
 * @returns the ID the file holds afterwards: the new one, or the one another process wrote first
 */
function keepNewId(path: string, made: string): string {
  const tempPath = `${path}.${process.pid}.tmp`
  try {
    writeFileSync(tempPath, `${made}\n`, { encoding: 'utf-8', mode: OWNER_ONLY })
    // Another proxy on the same directory may have written its ID since the read: keep theirs.
    const raced = readKeptId(path)
    if (raced !== undefined) return raced
    renameSync(tempPath, path)
    return made
  } catch (error) {
    configLogger.warn(
      "Couldn't keep the instance ID in {path} ({reason}): it lasts until the proxy stops",
      { path, reason: errorMessage(error) }
    )
    return made
  }
}

/**
 * The proxy's instance ID, made and kept in its directory on the first call there.
 *
 * @param path - the file it is kept in; the proxy's directory's by default
 * @returns the ID: a lower-case UUID
 */
export function readInstanceId(
  path: string = join(ensureSwitchboardAgentDir(), INSTANCE_FILE)
): string {
  return readKeptId(path) ?? keepNewId(path, randomUUID())
}
