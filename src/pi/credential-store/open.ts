/**
 * Opens the shared credential store (#401) for a proxy, or the pi extension, that has it on.
 *
 * @remarks
 * Refuses pi's own agent directory first (constitution principle III, one login one spender): with
 * the store on, a plain `pi` must never refresh a login the store holds, so the proxy runs only
 * from a directory set by its own setting or default (#408). The backend's AWS SDK loads only here,
 * so a proxy with the store off never loads it.
 *
 * @packageDocumentation
 */

import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'

import { piAgentDir, switchboardAgentDir } from '@proxy/config/agent-dir'
import type { DynamoDbStoreConfig } from '@proxy/config/credential-store-schema'
import { proxyLogger } from '@proxy/logging'
import { SharedCredentialStore } from '@proxy/pi/credential-store/shared-store'

/** Logger for opening the store. */
const storeLogger = proxyLogger('pi', 'credential-store')

/**
 * Says whether two paths name one directory: the same once resolved (a trailing slash, a relative
 * path), or, when both exist, the same real path (a symlink, another letter case on a filesystem
 * that ignores it).
 *
 * @param first - a path
 * @param second - another
 * @returns whether they are one directory
 */
function sameDirectory(first: string, second: string): boolean {
  if (resolve(first) === resolve(second)) return true
  try {
    return realpathSync.native(first) === realpathSync.native(second)
  } catch {
    // One doesn't exist yet, so they aren't one directory now.
    return false
  }
}

/** Why a proxy with the shared store on must not start; the message says what to change. */
export class CredentialStoreRefusal extends Error {
  /**
   * Builds the refusal.
   *
   * @param message - why, and what to change
   * @param options - the AWS error behind it, when there is one
   */
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'CredentialStoreRefusal'
  }
}

/**
 * Opens the shared store after checking the directory and the table.
 *
 * @param config - the `credentialStore` section
 * @returns the store, for `ModelRuntime.create({ credentials })`
 * @throws CredentialStoreRefusal when the proxy runs from pi's directory, the table won't do, or
 *   AWS can't be reached
 */
export async function openCredentialStore(
  config: DynamoDbStoreConfig
): Promise<SharedCredentialStore> {
  const directory = switchboardAgentDir()
  if (sameDirectory(directory, piAgentDir())) {
    // In the Docker image both variables name the volume: there, pi's is the one to move.
    const fix =
      process.env.PI_CODING_AGENT_DIR === undefined
        ? 'Point PI_SWITCHBOARD_AGENT_DIR elsewhere, or unset it for ~/.pi-switchboard'
        : 'Set PI_CODING_AGENT_DIR to another directory (in the Docker image, override it), or point PI_SWITCHBOARD_AGENT_DIR elsewhere'
    throw new CredentialStoreRefusal(
      `the shared credential store is on, but the proxy runs from pi's own directory ${directory}, where a plain pi could spend a refresh token the store holds. ${fix}`
    )
  }
  try {
    // Dynamic on purpose: the AWS SDK it pulls in is several megabytes, loaded by every proxy and
    // by the extension inside pi, and only a proxy with the store on uses it.
    const { openDynamoDbBackend } = await import('@proxy/pi/credential-store/dynamodb')
    const backend = await openDynamoDbBackend(config)
    const store = new SharedCredentialStore({ backend, label: config.label })
    storeLogger.info(
      'Using the shared credential store: table {table}, pool {pool}, as {instance}',
      {
        table: config.table,
        pool: config.pool,
        instance: store.status().instance
      }
    )
    return store
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new CredentialStoreRefusal(
      `the shared credential store (table ${config.table}) can't be used: ${reason}`,
      { cause: error }
    )
  }
}
