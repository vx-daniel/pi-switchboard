/**
 * An in-memory {@link CredentialBackend} with DynamoDB's conditions (#401): the shared store's
 * offline tests run against it, as constitution principle III asks, never a real table.
 *
 * @remarks
 * Several {@link SharedCredentialStore}s over one instance stand for several proxies over one
 * table. `unreachable` makes every call fail as a lost connection would; `writes` counts the
 * writes that landed, so a test can see that a refresh happened once.
 *
 * @packageDocumentation
 */

import type { Credential } from '@earendil-works/pi-ai'
import type {
  CredentialBackend,
  Lease,
  LeaseAttempt,
  StoredLogin
} from '@proxy/pi/credential-store/backend'

/**
 * A lost connection, as Node reports one: a code, and a message naming the endpoint.
 *
 * @returns the error
 */
function lostConnection(): Error {
  return Object.assign(new Error('connect ETIMEDOUT dynamodb.example'), { code: 'ETIMEDOUT' })
}

/** A shared backend held in memory; see the module comment. */
export class MemoryCredentialBackend implements CredentialBackend {
  /** When set, every call rejects as an unreachable table would. */
  unreachable = false
  /** How many calls reached the backend, failed or not. */
  calls = 0
  /** How many of the next writes fail as a lost connection would, before any lands. */
  failWrites = 0
  /** When set, the next write lands but its answer is lost, as a dropped connection would. */
  loseNextAnswer = false
  /** Writes that landed, in order: each login and the version it became. */
  readonly writes: { login: string; version: number }[] = []
  readonly #logins = new Map<string, StoredLogin>()

  /**
   * Puts a login in the store directly, as another instance's earlier write would have.
   *
   * @param login - the login's provider ID
   * @param credential - its credential
   * @param version - its version
   */
  seed(login: string, credential: Credential, version = 1): void {
    this.#logins.set(login, { login, credential, version, lease: undefined })
  }

  /**
   * Removes a login's record, as deleting its item by hand would: the store no longer knows it.
   *
   * @param login - the login's provider ID
   */
  forget(login: string): void {
    this.#logins.delete(login)
  }

  /**
   * Reads a login as stored, for assertions.
   *
   * @param login - the login's provider ID
   * @returns the stored record
   */
  peek(login: string): StoredLogin | undefined {
    return this.#logins.get(login)
  }

  /**
   * Reads one login, as a fresh copy: DynamoDB decodes each read anew, so the store never gets
   * back the object it wrote.
   *
   * @param login - the login's provider ID
   * @returns the login, or `undefined`
   */
  async get(login: string): Promise<StoredLogin | undefined> {
    await this.#call()
    const stored = this.#logins.get(login)
    return stored === undefined ? undefined : structuredClone(stored)
  }

  /**
   * Reads every login, as fresh copies.
   *
   * @returns the logins
   */
  async list(): Promise<readonly StoredLogin[]> {
    await this.#call()
    return [...this.#logins.values()].map((stored) => structuredClone(stored))
  }

  /**
   * Takes a lease when free, lapsed by `now`, or the caller's.
   *
   * @param login - the login's provider ID
   * @param lease - the lease to take
   * @param now - the caller's time
   * @returns the login under the lease, or the lease that stopped it
   */
  async acquireLease(login: string, lease: Lease, now: number): Promise<LeaseAttempt> {
    await this.#call()
    const current = this.#logins.get(login) ?? {
      login,
      credential: undefined,
      version: 0,
      lease: undefined
    }
    const held = current.lease
    if (held !== undefined && held.expiresAt > now && held.holder !== lease.holder) {
      return { acquired: false, lease: held }
    }
    const leased = { ...current, lease }
    this.#logins.set(login, leased)
    return { acquired: true, login: leased }
  }

  /**
   * Writes a credential if the version is still the expected one.
   *
   * @param login - the login's provider ID
   * @param credential - the credential, or `undefined` for a logout
   * @param expectedVersion - the version the writer read
   * @returns whether it was written
   */
  async write(
    login: string,
    credential: Credential | undefined,
    expectedVersion: number
  ): Promise<boolean> {
    await this.#call()
    if (this.failWrites > 0) {
      this.failWrites -= 1
      throw lostConnection()
    }
    const current = this.#logins.get(login)
    if ((current?.version ?? 0) !== expectedVersion) return false
    const version = expectedVersion + 1
    this.#logins.set(login, { login, credential, version, lease: current?.lease })
    this.writes.push({ login, version })
    if (this.loseNextAnswer) {
      this.loseNextAnswer = false
      throw lostConnection()
    }
    return true
  }

  /**
   * Clears a lease if `holder` holds it.
   *
   * @param login - the login's provider ID
   * @param holder - the holder's ID
   */
  async releaseLease(login: string, holder: string): Promise<void> {
    await this.#call()
    const current = this.#logins.get(login)
    if (current?.lease?.holder === holder) this.#logins.set(login, { ...current, lease: undefined })
  }

  /**
   * Yields once, as a network call would, and fails while unreachable.
   *
   * @throws Error while {@link MemoryCredentialBackend.unreachable} is set
   */
  async #call(): Promise<void> {
    await Promise.resolve()
    this.calls += 1
    if (this.unreachable) throw lostConnection()
  }
}
