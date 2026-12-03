/**
 * The proxy's own `auth.json`, through pi's own storage, for seeding the shared credential store
 * (#401): its logins listed, read and removed, never served.
 *
 * @remarks
 * With the store on, the proxy's runtime reads the store alone, so the file's logins wait,
 * unserved, until seeded (constitution principle III). This reaches them through a second pi
 * runtime over the file, with no models and no network: pi's file storage, its lock included,
 * lists and removes them, and pi's own reader reads one.
 *
 * @packageDocumentation
 */

import { join } from 'node:path'

import type { CredentialStore } from '@earendil-works/pi-ai'
import { ModelRuntime, readStoredCredential } from '@earendil-works/pi-coding-agent'
import { switchboardAgentDir } from '@proxy/config/agent-dir'

/** What seeding needs of the file: list, read and remove its logins. */
export type SeedFile = Pick<CredentialStore, 'list' | 'read' | 'delete'>

/**
 * Opens the proxy's `auth.json` for seeding.
 *
 * @returns its logins: listed, read and removed through pi's storage
 */
export async function openFileLogins(): Promise<SeedFile> {
  const authPath = join(switchboardAgentDir(), 'auth.json')
  const runtime = await ModelRuntime.create({ authPath, modelsPath: null, refreshOnCreate: false })
  return {
    list: async (options) => runtime.listCredentials(options),
    read: async (providerId) => {
      await Promise.resolve()
      return readStoredCredential(providerId, authPath)
    },
    delete: async (providerId, options) => runtime.logout(providerId, options)
  }
}
