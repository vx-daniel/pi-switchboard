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
 * - Every read asks the backend for the latest version (principle III: "Reads MUST return the
 *   latest version"); only when it can't be reached is the last version read served.
 * - In one process, `modify` and `delete` run one at a time per login: the lease names the
 *   process, so it can't keep two of the process's own calls apart.
 * - Once pi's function returns a refreshed credential, pi has spent the old refresh token, so its
 *   write is retried ({@link WRITE_ATTEMPTS}); if it still fails, the credential is kept in memory,
 *   served, and written at the next read or write (conditional on the version read, as any). Its
 *   lease is kept, and renewed at each try, so no other instance refreshes with the spent token.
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
import { errorMessage, isRecord } from '@proxy/utils/guards'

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
/** How many times a write is tried before its credential is kept in memory to write later. */
export const WRITE_ATTEMPTS = 4
/**
 * How long a write may take in all, its retries included: inside the 30 s a stop allows (#405),
 * since settling credential writes waits for it.
 */
const WRITE_BUDGET_MS = 20_000
/** The pause before a write's second attempt; it grows by {@link RETRY_GROWTH}. */
const FIRST_WRITE_RETRY_MS = 250
/** How long an unreachable backend is not called again, its last version read served instead. */
export const UNREACHABLE_RETRY_MS = 5000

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

/**
 * Names a backend failure for health: its code (`ECONNREFUSED`) or name
 * (`AccessDeniedException`), never its message.
 *
 * @param error - the failure
 * @returns the code or name
 */
function failureCode(error: unknown): string {
  if (isRecord(error) && typeof error['code'] === 'string') return error['code']
  return error instanceof Error ? error.name : 'Error'
}

/** pi's credential store over a shared backend; see the module comment for its rules. */
export class SharedCredentialStore implements CredentialStore {
  /** This process's lease holder ID: random, so two processes on one directory never share one. */
  readonly holder: string = randomUUID()
  readonly #backend: CredentialBackend
  readonly #label: string | undefined
  readonly #now: () => number
  readonly #sleep: (milliseconds: number, signal: AbortSignal | undefined) => Promise<void>
  readonly #cache = new Map<string, StoredLogin>()
  /** Credentials pi returned whose write failed: each as the version read under the lease. */
  readonly #unsaved = new Map<string, StoredLogin>()
  /** Each login's last `modify` or `delete` in this process, which the next one waits for. */
  readonly #queues = new Map<string, Promise<void>>()
  #listed = false
  #failure: string | undefined
  /** While the backend is unreachable: when it may be tried again. */
  #retryAt = 0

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
   * Reads a login's latest credential from the backend; when it can't be reached, the last version
   * read. A credential whose write failed is written first, and served until it is.
   *
   * @param providerId - the login's provider ID
   * @param options - cancels the read
   * @returns the credential, possibly expired; `undefined` when the store holds none
   * @throws Error when the backend can't be reached and the login was never read
   */
  async read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
    options?.signal?.throwIfAborted()
    if (this.#unsaved.has(providerId)) {
      await this.#serialized(providerId, () => this.#flush(providerId))
    }
    const unsaved = this.#unsaved.get(providerId)
    if (unsaved !== undefined) return unsaved.credential
    const cached = this.#cache.get(providerId)
    try {
      const login = await this.#reach(() => this.#backend.get(providerId))
      this.#remember(login ?? this.#absent(providerId))
      return login?.credential
    } catch (error) {
      if (cached !== undefined) return cached.credential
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
      // The proxy lists every 30 s: unsaved credentials are retried, renewing their leases.
      for (const login of this.#unsaved.keys()) {
        await this.#serialized(login, () => this.#flush(login))
      }
    } catch (error) {
      if (!this.#listed) throw error
    }
    const infos: CredentialInfo[] = []
    for (const login of this.#cache.values()) {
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
    return this.#serialized(providerId, async () => {
      const leased = await this.#lease(providerId, options?.signal)
      try {
        // A credential pi returned earlier but couldn't be written goes first: pi sees it.
        const login = await this.#settleUnsaved(leased)
        const next = await fn(login.credential)
        if (next === undefined) return login.credential
        return await this.#write(login, next)
      } finally {
        // An unsaved credential keeps its lease: another instance would refresh with the token
        // pi already spent. The lease is renewed at each try to write it (#411 review).
        if (!this.#unsaved.has(providerId)) await this.#release(providerId)
      }
    })
  }

  /**
   * Removes a login (a logout), under its lease, keeping its version.
   *
   * @param providerId - the login's provider ID
   * @param options - cancels the wait for the lease
   * @throws Error when the lease can't be taken in time or the backend can't be reached
   */
  async delete(providerId: string, options?: AuthOperationOptions): Promise<void> {
    await this.#serialized(providerId, async () => {
      this.#unsaved.delete(providerId)
      // A login the store never held has nothing to remove; taking its lease would make an item.
      const current = await this.#reach(() => this.#backend.get(providerId))
      if (current?.credential === undefined) return
      const login = await this.#lease(providerId, options?.signal)
      try {
        if (login.credential !== undefined) await this.#write(login, undefined)
      } finally {
        await this.#release(providerId)
      }
    })
  }

  /**
   * Runs `run` after this process's earlier `modify` or `delete` of the same login has settled.
   *
   * @typeParam Result - what `run` returns
   * @param providerId - the login's provider ID
   * @param run - the operation
   * @returns what `run` returns
   */
  async #serialized<Result>(providerId: string, run: () => Promise<Result>): Promise<Result> {
    const previous = this.#queues.get(providerId) ?? Promise.resolve()
    const result = previous.then(run)
    const settled = result.then(
      () => undefined,
      () => undefined
    )
    this.#queues.set(providerId, settled)
    try {
      return await result
    } finally {
      if (this.#queues.get(providerId) === settled) this.#queues.delete(providerId)
    }
  }

  /**
   * Reports the store as this process last saw it, without calling the backend.
   *
   * @returns whether it was reachable, and each login's version and lease holder
   */
  status(): SharedStoreStatus {
    const logins: StoredLoginStatus[] = []
    for (const login of this.#cache.values()) {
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
   * Writes a credential conditional on the version read under the lease, retrying a write that
   * fails; when a newer version dropped it, reads and returns that one.
   *
   * @remarks
   * A retry is safe past the lease: it is conditional on the same version, and one whose first try
   * landed unseen finds its own version and returns it. A sign-in or refresh still unwritten after
   * {@link WRITE_ATTEMPTS} is kept in memory, served, and written by the next read or write, since
   * pi has spent the token it replaces; a logout that can't be written fails.
   *
   * @param login - the login as read under the lease
   * @param credential - the new credential, or `undefined` for a logout
   * @returns the stored credential after the write, or the unsaved one
   * @throws Error when a logout can't be written
   */
  async #write(
    login: StoredLogin,
    credential: Credential | undefined
  ): Promise<Credential | undefined> {
    let pauseMs = FIRST_WRITE_RETRY_MS
    let failure: unknown
    // Within the stop's grace (#405): settling credential writes waits for this.
    const deadline = this.#now() + WRITE_BUDGET_MS
    for (let attempt = 1; attempt <= WRITE_ATTEMPTS && this.#now() < deadline; attempt += 1) {
      try {
        // Always tried, unreachable or not: pi has spent the token this credential replaces.
        const signal = AbortSignal.timeout(Math.max(1, deadline - this.#now()))
        const written = await this.#reach(
          () => this.#backend.write(login.login, credential, login.version, signal),
          { always: true }
        )
        return written ? this.#wrote(login, credential) : await this.#dropped(login)
      } catch (error) {
        failure = error
        const left = deadline - this.#now()
        if (attempt < WRITE_ATTEMPTS && left > 0) {
          await this.#sleep(Math.min(pauseMs, left), undefined)
        }
        pauseMs *= RETRY_GROWTH
      }
    }
    if (credential === undefined) throw failure
    this.#unsaved.set(login.login, { ...login, credential })
    storeLogger.error(
      'Could not write {login} to the shared credential store; serving it from memory until it can be written',
      { login: login.login, version: login.version }
    )
    return credential
  }

  /**
   * Records a write that landed.
   *
   * @param login - the login as read under the lease
   * @param credential - what was written
   * @returns the credential
   */
  #wrote(login: StoredLogin, credential: Credential | undefined): Credential | undefined {
    this.#remember({ ...login, credential, version: login.version + 1 })
    storeLogger.debug('Wrote {login} as version {version}', {
      login: login.login,
      version: login.version + 1
    })
    return credential
  }

  /**
   * Reads back the newer version that dropped a write.
   *
   * @param login - the login as read under the lease
   * @returns the stored credential
   */
  async #dropped(login: StoredLogin): Promise<Credential | undefined> {
    const latest = await this.#reach(() => this.#backend.get(login.login))
    this.#remember(latest ?? this.#absent(login.login))
    storeLogger.warn(
      'Dropped a write to {login}: the store has a newer version ({version}) than the {readVersion} read under the lease',
      { login: login.login, version: latest?.version ?? 0, readVersion: login.version }
    )
    return latest?.credential
  }

  /**
   * Writes a login's unsaved credential under the lease, if it is still the version read when pi
   * returned it; a newer version drops it.
   *
   * @param login - the login as read under the lease
   * @returns the login after the write
   * @throws Error when the backend can't be reached; the credential stays unsaved
   */
  async #settleUnsaved(login: StoredLogin): Promise<StoredLogin> {
    const unsaved = this.#unsaved.get(login.login)
    if (unsaved === undefined) return login
    if (unsaved.version === login.version) {
      const written = await this.#reach(() =>
        this.#backend.write(login.login, unsaved.credential, login.version)
      )
      if (written) {
        this.#unsaved.delete(login.login)
        this.#wrote(login, unsaved.credential)
        return { ...login, credential: unsaved.credential, version: login.version + 1 }
      }
    }
    this.#unsaved.delete(login.login)
    await this.#dropped(unsaved)
    return (await this.#reach(() => this.#backend.get(login.login))) ?? this.#absent(login.login)
  }

  /**
   * Writes a login's unsaved credential, under its lease; still unreachable, it stays unsaved.
   *
   * @param providerId - the login's provider ID
   */
  async #flush(providerId: string): Promise<void> {
    if (!this.#unsaved.has(providerId)) return
    try {
      // Takes the lease this process kept, or again if it lapsed: either way, renewed.
      const login = await this.#lease(providerId, undefined)
      await this.#settleUnsaved(login)
      await this.#release(providerId)
    } catch {
      // Unreachable or leased elsewhere still: the credential stays unsaved, served, and leased.
    }
  }

  /**
   * Reads a login's record from the backend, never from what this process remembers: its version
   * (0 for a name the store never held, more for one it holds or one logged out across the pool,
   * whose record keeps its version) and its credential, if any.
   *
   * @param login - the login's provider ID
   * @returns the version and the credential
   * @throws Error when the backend can't be reached
   */
  async storedRecord(
    login: string
  ): Promise<{ readonly version: number; readonly credential: Credential | undefined }> {
    const stored = await this.#reach(() => this.#backend.get(login))
    return { version: stored?.version ?? 0, credential: stored?.credential }
  }

  /**
   * Lists the logins whose refreshed credential the backend hasn't taken yet.
   *
   * @returns their provider IDs
   */
  unsavedLogins(): readonly string[] {
    return [...this.#unsaved.keys()]
  }

  /**
   * Drops a login's unsaved credential and releases its lease: for a credential that is still
   * kept elsewhere (seeding's, still in `auth.json`), so a later write of it would only add a
   * second spender.
   *
   * @param login - the login's provider ID
   */
  async discardUnsaved(login: string): Promise<void> {
    await this.#serialized(login, async () => {
      if (this.#unsaved.delete(login)) await this.#release(login)
    })
  }

  /**
   * Clears this process's lease on a login; a failure is logged, as the lease lapses anyway.
   *
   * @param providerId - the login's provider ID
   */
  async #release(providerId: string): Promise<void> {
    try {
      // Always tried, unreachable or not: a lease left behind holds every other instance off.
      await this.#reach(() => this.#backend.releaseLease(providerId, this.holder), {
        always: true
      })
      const cached = this.#cache.get(providerId)
      if (cached?.lease?.holder === this.holder) {
        this.#remember({ ...cached, lease: undefined })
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
   * @remarks
   * Once a call fails, the next ones fail at once for {@link UNREACHABLE_RETRY_MS}, without
   * calling: each would otherwise wait out the SDK's timeouts, on every request for the whole
   * outage, before the last version read is served. Then one call probes again. A write whose
   * credential pi already refreshed passes `always`, and is tried regardless.
   *
   * @typeParam Result - what the call returns
   * @param call - the backend call
   * @param options - `always` calls the backend even while it is unreachable
   * @returns the call's result
   * @throws what the call throws, after recording it; while unreachable, an error saying so
   */
  async #reach<Result>(
    call: () => Promise<Result>,
    options: { readonly always?: boolean } = {}
  ): Promise<Result> {
    if (options.always !== true && this.#failure !== undefined && this.#now() < this.#retryAt) {
      throw new Error(`The shared credential store is unreachable (${this.#failure})`)
    }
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
      // Health shows the code or name only: AWS messages can name the account, role and endpoint.
      this.#failure = failureCode(error)
      this.#retryAt = this.#now() + UNREACHABLE_RETRY_MS
      throw error
    }
  }

  /**
   * Keeps a login as read now.
   *
   * @param login - the login
   */
  #remember(login: StoredLogin): void {
    this.#cache.set(login.login, login)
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
