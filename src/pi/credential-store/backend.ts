/**
 * The shared credential store's backend (#401): the few conditional operations a table must offer
 * so several proxies can share pi's logins, and the record each login is kept as.
 *
 * @remarks
 * The store's rules live in {@link SharedCredentialStore} (`shared-store.ts`); a backend only
 * stores. DynamoDB is the one backend (`dynamodb.ts`); offline tests use an in-memory one with the
 * same conditions (constitution principle III: a test double of the backend).
 *
 * @packageDocumentation
 */

import type { Credential } from '@earendil-works/pi-ai'
import * as z from 'zod'

/** Who holds a login's write lease, and until when. */
export interface Lease {
  /** The holding process's random ID ({@link SharedCredentialStore}): opaque, never a host. */
  readonly holder: string
  /** The holder's operator-set label (`credentialStore.label`), when it has one. */
  readonly label: string | undefined
  /** When the lease lapses, in epoch milliseconds on the holder's clock. */
  readonly expiresAt: number
}

/** One login as the store keeps it. */
export interface StoredLogin {
  /** pi's provider ID for the login (`anthropic`, `anthropic-2`). */
  readonly login: string
  /** The credential; `undefined` once logged out, so the version keeps counting. */
  readonly credential: Credential | undefined
  /** How many writes the login has had; 0 before the first. */
  readonly version: number
  /** The write lease, while one is held or until it is cleared. */
  readonly lease: Lease | undefined
}

/** Taking a lease: the login as it stands under it, or who holds it instead. */
export type LeaseAttempt =
  | { readonly acquired: true; readonly login: StoredLogin }
  | { readonly acquired: false; readonly lease: Lease }

/** What a table must do for the shared store; every read is strongly consistent. */
export interface CredentialBackend {
  /**
   * Reads one login.
   *
   * @param login - the login's provider ID
   * @returns the login, or `undefined` when the store has never held it
   */
  get(login: string): Promise<StoredLogin | undefined>
  /**
   * Reads every login in the pool, logged-out ones included.
   *
   * @returns the logins
   */
  list(): Promise<readonly StoredLogin[]>
  /**
   * Takes a login's lease when no one holds it, its holder's lease has lapsed by `now`, or the
   * caller holds it already.
   *
   * @param login - the login's provider ID
   * @param lease - the lease to take
   * @param now - the caller's time, in epoch milliseconds
   * @returns the login as it stands under the lease, or the lease that stopped it
   */
  acquireLease(login: string, lease: Lease, now: number): Promise<LeaseAttempt>
  /**
   * Writes a login's credential as version `expectedVersion + 1`, only if its stored version is
   * still `expectedVersion`.
   *
   * @param login - the login's provider ID
   * @param credential - the new credential, or `undefined` for a logout
   * @param expectedVersion - the version the writer read
   * @param signal - abandons the call when it fires; the write may still have landed
   * @returns `false` when the stored version had moved on, and nothing was written
   */
  write(
    login: string,
    credential: Credential | undefined,
    expectedVersion: number,
    signal?: AbortSignal
  ): Promise<boolean>
  /**
   * Clears a login's lease if `holder` still holds it.
   *
   * @param login - the login's provider ID
   * @param holder - the holder's ID
   */
  releaseLease(login: string, holder: string): Promise<void>
}

/** An API-key credential as pi stores it; fields pi may add are kept. */
const ApiKeyCredentialSchema = z.looseObject({
  type: z.literal('api_key'),
  key: z.string().trim().optional(),
  env: z.record(z.string(), z.string().trim()).optional()
})

/** An OAuth credential as pi stores it; provider-specific fields are kept. */
const OAuthCredentialSchema = z.looseObject({
  type: z.literal('oauth'),
  refresh: z.string().trim(),
  access: z.string().trim(),
  expires: z.number()
})

/** A stored credential, either kind. */
const CredentialSchema = z.discriminatedUnion('type', [
  ApiKeyCredentialSchema,
  OAuthCredentialSchema
])

/**
 * Turns a credential into the text a backend stores.
 *
 * @param credential - the credential
 * @returns its JSON
 */
export function encodeCredential(credential: Credential): string {
  return JSON.stringify(credential)
}

/**
 * Reads a credential back from the text a backend stored.
 *
 * @param text - the stored JSON
 * @returns the credential, or `undefined` when the text is not one; the caller says which login
 */
export function decodeCredential(text: string): Credential | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }
  const result = CredentialSchema.safeParse(parsed)
  if (!result.success) return undefined
  const credential = result.data
  if (credential.type === 'oauth') return credential
  // pi's API-key credential has these two fields only.
  const { key, env } = credential
  return {
    type: 'api_key',
    ...(key === undefined ? {} : { key }),
    ...(env === undefined ? {} : { env })
  }
}
