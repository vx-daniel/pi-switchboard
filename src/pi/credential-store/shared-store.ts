/**
 * The shared credential store (#401): pi's `CredentialStore` over a backend several proxies share,
 * so they serve the same logins and a refresh token is spent at most once among them.
 *
 * @remarks
 * Constitution principle III's rules, as implemented here:
 * - pi decides when to refresh and runs the refresh; the store only reads and writes.
 * - `modify`, pi's one write path, holds the login's lease, reads its latest version under it, and
 *   writes only if that version is still the stored one. A write that finds a newer version is
 *   dropped, and the winner's credential is returned instead, which is what pi then uses.
 * - `modify` calls pi's function only with at least {@link MIN_LEASE_LEFT_MS} of the lease left:
 *   pi bounds a refresh at 15 s (pi 1.5), so a lease lapses mid-refresh only through a stall or
 *   clock skew, and then the version condition still decides.
 * - A store that can't be reached serves the last version read, and refuses every write, so no
 *   refresh starts until it is reached again.
 * - Reads are cached briefly ({@link READ_CACHE_MS}): an access token stays good after another
 *   instance refreshes it, and a refresh always re-reads under the lease.
 *
 * @packageDocumentation
 */

import { randomUUID } from 'node:crypto'
import { setTimeout as sleepFor } from 'node:timers/promises'

import type {
  AuthOperationOptions,
  Credential,
  CredentialInfo,
  CredentialStore
} from '@earendil-works/pi-ai'
import { proxyLogger } from '@proxy/logging'
import type { CredentialBackend, Lease, StoredLogin } from '@proxy/pi/credential-store/backend'
import { errorMessage } from '@proxy/utils/guards'

/** Logger for the shared store: login names, versions and holder IDs, never a credential. */
const storeLogger = proxyLogger('pi', 'credential-store')

/** How long a lease lasts once taken. */
export const LEASE_MS = 60_000
/** pi's bound on an OAuth refresh (pi-ai 1.5's `DEFAULT_OAUTH_REFRESH_TIMEOUT_MS`). */
const PI_REFRESH_BOUND_MS = 15_000
/** What a lease must have left before pi's function runs under it: pi's bound, plus as much. */
const MIN_LEASE_LEFT_MS = PI_REFRESH_BOUND_MS + PI_REFRESH_BOUND_MS
/** How long `modify` waits for another holder's lease, as pi waits for `auth.json`'s lock. */
export const LEASE_WAIT_MS = 30_000
/** The first pause between attempts to take a held lease; it grows by {@link RETRY_GROWTH} up to {@link MAX_RETRY_MS}. */
const FIRST_RETRY_MS = 100
/** The longest pause between attempts to take a held lease. */
const MAX_RETRY_MS = 1000
/** How much each pause grows over the last. */
const RETRY_GROWTH = 2
/** How long a read is served from memory before the backend is asked again. */
export const READ_CACHE_MS = 10_000

/** A login as last read, and when. */
interface CachedLogin {
  readonly login: StoredLogin
  readonly readAt: number
}

/** One login's place in the store, for health and the console: never its credential. */
export interface StoredLoginStatus {
  /** pi's provider ID for the login. */
  readonly login: string
  /** How many writes the login has had. */
  readonly version: number
  /** Who holds its lease, by label or opaque ID, while one is held. */
  readonly leaseHolder?: string
}

/** The store as this process last saw it. */
export interface SharedStoreStatus {
  /** Whether the last call to the backend succeeded. */
  readonly reachable: boolean
  /** Why the last call failed, while unreachable: the error's first line. */
  readonly error?: string
  /** This process, as its leases name it: its label, or its opaque ID. */
  readonly instance: string
  /** The logins the store holds, as last read. */
  readonly logins: readonly StoredLoginStatus[]
}

/** How to build a {@link SharedCredentialStore}; the clock and pauses are for tests. */
export interface SharedStoreOptions {
  /** The backend the logins live in. */
  readonly backend: CredentialBackend
  /** The operator's label for this instance (`credentialStore.label`). */
  readonly label?: string | undefined
  /** The time, in epoch milliseconds. */
  readonly now?: () => number
  /** Pauses between attempts to take a held lease. */
  readonly sleep?: (milliseconds: number, signal: AbortSignal | undefined) => Promise<void>
}

/**
 * Pauses, ending early with the signal's reason when it aborts.
 *
 * @param milliseconds - how long
 * @param signal - ends the pause early
 */
async function pause(milliseconds: number, signal: AbortSignal | undefined): Promise<void> {
  await sleepFor(milliseconds, undefined, signal === undefined ? {} : { signal })
}

/**
 * Names a lease's holder for display: its label, or its opaque ID.
 *
 * @param lease - the lease
 * @returns the name
 */
function holderName(lease: Lease): string {
  return lease.label ?? lease.holder
}

/** pi's credential store over a shared backend; see the module comment for its rules. */
export class SharedCredentialStore implements CredentialStore {
  /** This process's lease holder ID: random, so two processes on one directory never share one. */
  readonly holder: string = randomUUID()
  readonly #backend: CredentialBackend
  readonly #label: string | undefined
  readonly #now: () => number
  readonly #sleep: (milliseconds: number, signal: AbortSignal | undefined) => Promise<void>
  readonly #cache = new Map<string, CachedLogin>()
  #listed = false
  #failure: string | undefined

  /**
   * Builds the store.
   *
   * @param options - the backend, the instance's label, and for tests a clock and pauses
   */
  constructor(options: SharedStoreOptions) {
    this.#backend = options.backend
    this.#label = options.label
    this.#now = options.now ?? Date.now
    this.#sleep = options.sleep ?? pause
  }

  /**
   * Reads a login's credential: from memory when read lately, else from the backend, else (when
   * the backend can't be reached) the last version read.
   *
   * @param providerId - the login's provider ID
   * @param options - cancels the read
   * @returns the credential, possibly expired; `undefined` when the store holds none
   * @throws Error when the backend can't be reached and the login was never read
   */
  async read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
    options?.signal?.throwIfAborted()
    const cached = this.#cache.get(providerId)
    if (cached !== undefined && this.#now() - cached.readAt < READ_CACHE_MS) {
      return cached.login.credential
    }
    try {
      const login = await this.#reach(() => this.#backend.get(providerId))
      this.#remember(login ?? this.#absent(providerId))
      return login?.credential
    } catch (error) {
      if (cached !== undefined) return cached.login.credential
      throw error
    }
  }

  /**
   * Lists the logins the store holds, or (when the backend can't be reached) those last listed.
   *
   * @param options - cancels the listing
   * @returns each login's provider ID and credential type, never the credential
   * @throws Error when the backend can't be reached and was never listed
   */
  async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
    options?.signal?.throwIfAborted()
    try {
      const logins = await this.#reach(() => this.#backend.list())
      for (const login of logins) this.#remember(login)
      this.#listed = true
    } catch (error) {
      if (!this.#listed) throw error
    }
    const infos: CredentialInfo[] = []
    for (const { login } of this.#cache.values()) {
      if (login.credential !== undefined) {
        infos.push({ providerId: login.login, type: login.credential.type })
      }
    }
    return infos
  }

  /**
   * pi's one write path: under the login's lease, reads its latest version, gives it to `fn`, and
   * writes what `fn` returns only if that version is still the stored one.
   *
   * @param providerId - the login's provider ID
   * @param fn - pi's update: a refresh, a sign-in; `undefined` leaves the login as it is
   * @param options - cancels the wait for the lease, not `fn` once it runs
   * @returns the credential after the write: `fn`'s, or the newer one that dropped it
   * @throws Error when the lease can't be taken in time or the backend can't be reached, or what
   *   `fn` throws
   */
  async modify(
    providerId: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
    options?: AuthOperationOptions
  ): Promise<Credential | undefined> {
    const login = await this.#lease(providerId, options?.signal)
    try {
      const next = await fn(login.credential)
      if (next === undefined) return login.credential
      return await this.#write(login, next)
    } finally {
      await this.#release(providerId)
    }
  }

  /**
   * Removes a login (a logout), under its lease, keeping its version.
   *
   * @param providerId - the login's provider ID
   * @param options - cancels the wait for the lease
   * @throws Error when the lease can't be taken in time or the backend can't be reached
   */
  async delete(providerId: string, options?: AuthOperationOptions): Promise<void> {
    const login = await this.#lease(providerId, options?.signal)
    try {
      if (login.credential !== undefined) await this.#write(login, undefined)
    } finally {
      await this.#release(providerId)
    }
  }

  /**
   * Reports the store as this process last saw it, without calling the backend.
   *
   * @returns whether it was reachable, and each login's version and lease holder
   */
  status(): SharedStoreStatus {
    const logins: StoredLoginStatus[] = []
    for (const { login } of this.#cache.values()) {
      if (login.credential === undefined) continue
      const { lease } = login
      const held = lease !== undefined && lease.expiresAt > this.#now()
      logins.push({
        login: login.login,
        version: login.version,
        ...(held ? { leaseHolder: holderName(lease) } : {})
      })
    }
    logins.sort((left, right) => left.login.localeCompare(right.login))
    return {
      reachable: this.#failure === undefined,
      ...(this.#failure === undefined ? {} : { error: this.#failure }),
      instance: this.#label ?? this.holder,
      logins
    }
  }

  /**
   * Takes a login's lease, waiting up to {@link LEASE_WAIT_MS} for another holder's, and returns
   * the login as it stands under it, with at least {@link MIN_LEASE_LEFT_MS} of lease left.
   *
   * @param providerId - the login's provider ID
   * @param signal - cancels the wait
   * @returns the login under the lease
   * @throws Error when the wait runs out, the signal aborts, or the backend can't be reached
   */
  async #lease(providerId: string, signal: AbortSignal | undefined): Promise<StoredLogin> {
    const deadline = this.#now() + LEASE_WAIT_MS
    let retry = FIRST_RETRY_MS
    let holder: Lease | undefined
    while (this.#now() < deadline) {
      signal?.throwIfAborted()
      const takenAt = this.#now()
      const lease: Lease = {
        holder: this.holder,
        label: this.#label,
        expiresAt: takenAt + LEASE_MS
      }
      const attempt = await this.#reach(() =>
        this.#backend.acquireLease(providerId, lease, takenAt)
      )
      if (attempt.acquired) {
        this.#remember(attempt.login)
        // Taking it took long enough to eat into the lease: take it again, which renews it.
        if (lease.expiresAt - this.#now() >= MIN_LEASE_LEFT_MS) return attempt.login
        continue
      }
      holder = attempt.lease
      const untilLapse = Math.max(0, holder.expiresAt - this.#now())
      await this.#sleep(Math.min(retry, untilLapse, deadline - this.#now()), signal)
      retry = Math.min(retry * RETRY_GROWTH, MAX_RETRY_MS)
    }
    throw new Error(
      `The shared credential store's lease for ${providerId} is held by ${holder === undefined ? 'another instance' : holderName(holder)}`
    )
  }

  /**
   * Writes a credential conditional on the version read under the lease; when a newer version
   * dropped it, reads and returns that one.
   *
   * @param login - the login as read under the lease
   * @param credential - the new credential, or `undefined` for a logout
   * @returns the stored credential after the write
   */
  async #write(
    login: StoredLogin,
    credential: Credential | undefined
  ): Promise<Credential | undefined> {
    const written = await this.#reach(() =>
      this.#backend.write(login.login, credential, login.version)
    )
    if (written) {
      this.#remember({ ...login, credential, version: login.version + 1 })
      storeLogger.debug('Wrote {login} as version {version}', {
        login: login.login,
        version: login.version + 1
      })
      return credential
    }
    const latest = await this.#reach(() => this.#backend.get(login.login))
    this.#remember(latest ?? this.#absent(login.login))
    storeLogger.warn(
      'Dropped a write to {login}: the store has a newer version ({version}) than the {readVersion} read under the lease',
      { login: login.login, version: latest?.version ?? 0, readVersion: login.version }
    )
    return latest?.credential
  }

  /**
   * Clears this process's lease on a login; a failure is logged, as the lease lapses anyway.
   *
   * @param providerId - the login's provider ID
   */
  async #release(providerId: string): Promise<void> {
    try {
      await this.#reach(() => this.#backend.releaseLease(providerId, this.holder))
      const cached = this.#cache.get(providerId)
      if (cached?.login.lease?.holder === this.holder) {
        this.#remember({ ...cached.login, lease: undefined })
      }
    } catch (error) {
      storeLogger.warn('Could not release the lease on {login}; it lapses on its own: {error}', {
        login: providerId,
        error: errorMessage(error)
      })
    }
  }

  /**
   * Calls the backend, recording whether it could be reached.
   *
   * @typeParam Result - what the call returns
   * @param call - the backend call
   * @returns the call's result
   * @throws what the call throws, after recording it
   */
  async #reach<Result>(call: () => Promise<Result>): Promise<Result> {
    try {
      const result = await call()
      if (this.#failure !== undefined) {
        storeLogger.info('The shared credential store is reachable again')
      }
      this.#failure = undefined
      return result
    } catch (error) {
      const reason = errorMessage(error).split('\n', 1)[0] ?? ''
      if (this.#failure === undefined) {
        storeLogger.error('The shared credential store cannot be reached: {error}', {
          error: reason
        })
      }
      this.#failure = reason
      throw error
    }
  }

  /**
   * Keeps a login as read now.
   *
   * @param login - the login
   */
  #remember(login: StoredLogin): void {
    this.#cache.set(login.login, { login, readAt: this.#now() })
  }

  /**
   * A login the store has never held, as a record.
   *
   * @param providerId - the login's provider ID
   * @returns the record: no credential, version 0, no lease
   */
  #absent(providerId: string): StoredLogin {
    return { login: providerId, credential: undefined, version: 0, lease: undefined }
  }
}
