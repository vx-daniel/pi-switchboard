/**
 * The shared credential store's rules (#401, constitution principle III), with two or more stores
 * over one in-memory backend standing for proxies over one table: a refresh token is spent once,
 * a lapsed lease passes to the next instance, a write that finds a newer version is dropped, and an
 * unreachable store serves what it last read and writes nothing.
 */

import type { Credential, OAuthCredential } from '@earendil-works/pi-ai'
import {
  LEASE_MS,
  LEASE_WAIT_MS,
  SharedCredentialStore,
  UNREACHABLE_RETRY_MS,
  WRITE_ATTEMPTS
} from '@proxy/pi/credential-store/shared-store'
import { describe, expect, test } from 'vite-plus/test'

import { MemoryCredentialBackend } from '../fixtures/memory-credential-backend'

/** A clock the tests move by hand, and pauses that move it instead of waiting. */
interface FakeClock {
  now: () => number
  sleep: (milliseconds: number) => Promise<void>
  advance: (milliseconds: number) => void
}

/**
 * Makes a fake clock.
 *
 * @returns the clock
 */
function fakeClock(): FakeClock {
  let time = 1_000_000
  return {
    now: () => time,
    sleep: async (milliseconds) => {
      time += Math.max(1, milliseconds)
      await Promise.resolve()
    },
    advance: (milliseconds) => {
      time += milliseconds
    }
  }
}

/**
 * Makes an OAuth credential.
 *
 * @param refresh - its refresh token
 * @param expires - when its access token expires
 * @returns the credential
 */
function oauth(refresh: string, expires: number): OAuthCredential {
  return { type: 'oauth', refresh, access: `access-for-${refresh}`, expires }
}

/**
 * A refresh as pi runs one under `modify`: refresh only if the credential still needs it, and
 * count each refresh token spent.
 *
 * @param spent - collects each refresh token spent
 * @param now - the time
 * @returns pi's update function
 */
function piRefresh(
  spent: string[],
  now: () => number
): (current: Credential | undefined) => Promise<Credential | undefined> {
  return async (current) => {
    if (current?.type !== 'oauth' || current.expires > now()) return undefined
    spent.push(current.refresh)
    await Promise.resolve()
    return oauth(`${current.refresh}+1`, now() + LEASE_MS * 60)
  }
}

describe('SharedCredentialStore', () => {
  // Catches two proxies both refreshing an expired login, which spends a single-use refresh token
  // twice and kills the login for one of them (#400's measured failure).
  test('two instances refreshing at once spend the refresh token once, and both use the result', async () => {
    const clock = fakeClock()
    const backend = new MemoryCredentialBackend()
    backend.seed('anthropic', oauth('r0', clock.now() - 1))
    const stores = [1, 2].map(
      () => new SharedCredentialStore({ backend, now: clock.now, sleep: clock.sleep })
    )
    const spent: string[] = []

    const results = await Promise.all(
      stores.map((store) => store.modify('anthropic', piRefresh(spent, clock.now)))
    )

    expect({
      spent,
      refreshes: results.map((credential) =>
        credential?.type === 'oauth' ? credential.refresh : ''
      ),
      writes: backend.writes
    }).toEqual({
      spent: ['r0'],
      refreshes: ['r0+1', 'r0+1'],
      writes: [{ login: 'anthropic', version: 2 }]
    })
  })

  // Catches a proxy killed mid-refresh leaving its lease forever, so no instance refreshes the
  // login again and it dies when its token expires.
  test("a lapsed holder's lease passes to the next instance, which refreshes", async () => {
    const clock = fakeClock()
    const backend = new MemoryCredentialBackend()
    backend.seed('anthropic', oauth('r0', clock.now() - 1))
    await backend.acquireLease(
      'anthropic',
      { holder: 'killed', label: 'box-a', expiresAt: clock.now() + LEASE_MS / 4 },
      clock.now()
    )
    const store = new SharedCredentialStore({ backend, now: clock.now, sleep: clock.sleep })
    const spent: string[] = []

    const result = await store.modify('anthropic', piRefresh(spent, clock.now))

    expect({ spent, result: result?.type === 'oauth' ? result.refresh : '' }).toEqual({
      spent: ['r0'],
      result: 'r0+1'
    })
  })

  // Catches a lapsed holder's late write overwriting the newer credential another instance wrote
  // meanwhile, putting back a refresh token that was already spent.
  test('a write that finds a newer version is dropped, and the newer credential is returned', async () => {
    const clock = fakeClock()
    const backend = new MemoryCredentialBackend()
    backend.seed('anthropic', oauth('r0', clock.now() - 1))
    const slow = new SharedCredentialStore({ backend, now: clock.now, sleep: clock.sleep })
    const fast = new SharedCredentialStore({ backend, now: clock.now, sleep: clock.sleep })

    const late = await slow.modify('anthropic', async () => {
      // A stall past the lease: the other instance takes over and writes first.
      clock.advance(LEASE_MS + 1)
      await fast.modify('anthropic', async () => oauth('winner', clock.now() + LEASE_MS))
      return oauth('loser', clock.now() + LEASE_MS)
    })

    expect({
      returned: late?.type === 'oauth' ? late.refresh : '',
      stored: backend.peek('anthropic')?.credential,
      version: backend.peek('anthropic')?.version
    }).toEqual({
      returned: 'winner',
      stored: oauth('winner', clock.now() + LEASE_MS),
      version: 2
    })
  })

  // Catches a store that lost its backend refusing reads (every request fails at once) or still
  // refreshing (spending a token it can't save): it serves what it read and writes nothing, and
  // health names the failure by code, never by a message that can name the endpoint or account.
  test('unreachable, it serves the last version read, refuses writes, and says so until reached', async () => {
    const clock = fakeClock()
    const backend = new MemoryCredentialBackend()
    backend.seed('anthropic', oauth('r0', clock.now() + LEASE_MS * 60))
    const store = new SharedCredentialStore({ backend, now: clock.now, sleep: clock.sleep })
    await store.read('anthropic')
    backend.unreachable = true
    const spent: string[] = []

    const served = await store.read('anthropic')
    await expect(store.modify('anthropic', piRefresh(spent, clock.now))).rejects.toThrow(
      'ETIMEDOUT'
    )
    const down = store.status()
    backend.unreachable = false
    clock.advance(UNREACHABLE_RETRY_MS)
    await store.list()

    expect({
      served: served?.type === 'oauth' ? served.refresh : '',
      spent,
      down: { reachable: down.reachable, error: down.error },
      up: store.status().reachable
    }).toEqual({
      served: 'r0',
      spent: [],
      down: { reachable: false, error: 'ETIMEDOUT' },
      up: true
    })
  })

  // Catches a read served from memory while another instance has written a newer version
  // (principle III: reads return the latest version).
  test("a read returns another instance's newer version at once", async () => {
    const clock = fakeClock()
    const backend = new MemoryCredentialBackend()
    backend.seed('anthropic', oauth('r0', clock.now() + LEASE_MS))
    const store = new SharedCredentialStore({ backend, now: clock.now, sleep: clock.sleep })
    await store.read('anthropic')
    backend.seed('anthropic', oauth('r1', clock.now() + LEASE_MS), 2)

    const latest = await store.read('anthropic')

    expect(latest?.type === 'oauth' ? latest.refresh : '').toBe('r1')
  })

  // Catches two requests in one process both refreshing: the lease names the process, so only
  // the store's own per-login queue keeps them apart.
  test('two refreshes at once in one process spend the refresh token once', async () => {
    const clock = fakeClock()
    const backend = new MemoryCredentialBackend()
    backend.seed('anthropic', oauth('r0', clock.now() - 1))
    const store = new SharedCredentialStore({ backend, now: clock.now, sleep: clock.sleep })
    const spent: string[] = []

    await Promise.all([
      store.modify('anthropic', piRefresh(spent, clock.now)),
      store.modify('anthropic', piRefresh(spent, clock.now))
    ])

    expect({ spent, writes: backend.writes.length }).toEqual({ spent: ['r0'], writes: 1 })
  })

  // Catches a refreshed credential lost when its write fails once: pi has spent the old refresh
  // token, so the login would be dead everywhere.
  test('a write that fails a few times is retried until it lands', async () => {
    const clock = fakeClock()
    const backend = new MemoryCredentialBackend()
    backend.seed('anthropic', oauth('r0', clock.now() - 1))
    backend.failWrites = WRITE_ATTEMPTS - 1
    const store = new SharedCredentialStore({ backend, now: clock.now, sleep: clock.sleep })

    await store.modify('anthropic', piRefresh([], clock.now))

    const stored = backend.peek('anthropic')
    expect({
      refresh: stored?.credential?.type === 'oauth' ? stored.credential.refresh : '',
      version: stored?.version
    }).toEqual({ refresh: 'r0+1', version: 2 })
  })

  // Catches a refreshed credential discarded when the store stays down past every retry: it is
  // served from memory, and written once the store is back, so the login survives.
  test('a refresh that never lands is served from memory, then written when the store is back', async () => {
    const clock = fakeClock()
    const backend = new MemoryCredentialBackend()
    backend.seed('anthropic', oauth('r0', clock.now() - 1))
    backend.failWrites = WRITE_ATTEMPTS
    const store = new SharedCredentialStore({ backend, now: clock.now, sleep: clock.sleep })

    await store.modify('anthropic', piRefresh([], clock.now))
    const served = await store.read('anthropic')
    const unwritten = backend.peek('anthropic')?.version
    clock.advance(UNREACHABLE_RETRY_MS)
    await store.read('anthropic')

    const stored = backend.peek('anthropic')
    expect({
      served: served?.type === 'oauth' ? served.refresh : '',
      unwritten,
      written: stored?.credential?.type === 'oauth' ? stored.credential.refresh : '',
      version: stored?.version
    }).toEqual({ served: 'r0+1', unwritten: 1, written: 'r0+1', version: 2 })
  })

  // Catches every request waiting out the AWS timeouts for the whole outage before the last
  // version read is served: after a failure the backend is left alone for a while, then probed.
  test('while unreachable, reads are served without calling the backend, then it is probed again', async () => {
    const clock = fakeClock()
    const backend = new MemoryCredentialBackend()
    backend.seed('anthropic', oauth('r0', clock.now() + LEASE_MS * 60))
    const store = new SharedCredentialStore({ backend, now: clock.now, sleep: clock.sleep })
    await store.read('anthropic')
    backend.unreachable = true
    const before = backend.calls

    const served: (Credential | undefined)[] = []
    for (const _request of [1, 2, 3, 4, 5]) served.push(await store.read('anthropic'))
    const duringOutage = backend.calls - before
    clock.advance(UNREACHABLE_RETRY_MS)
    backend.unreachable = false
    await store.read('anthropic')

    expect({
      served: served.map((credential) => (credential?.type === 'oauth' ? credential.refresh : '')),
      duringOutage,
      probed: backend.calls - before - duringOutage,
      reachable: store.status().reachable
    }).toEqual({
      served: ['r0', 'r0', 'r0', 'r0', 'r0'],
      duringOutage: 1,
      probed: 1,
      reachable: true
    })
  })

  // Catches a logout that deletes the login's record, so a stale instance's write at the old
  // version would bring the logged-out credential back.
  test('a logout keeps counting versions, and the login is no longer listed', async () => {
    const clock = fakeClock()
    const backend = new MemoryCredentialBackend()
    backend.seed('anthropic', oauth('r0', clock.now() + LEASE_MS), 3)
    const store = new SharedCredentialStore({ backend, now: clock.now, sleep: clock.sleep })

    await store.delete('anthropic')

    expect({
      listed: await store.list(),
      stored: backend.peek('anthropic')?.credential,
      version: backend.peek('anthropic')?.version,
      stale: await backend.write('anthropic', oauth('r0', 0), 3)
    }).toEqual({ listed: [], stored: undefined, version: 4, stale: false })
  })

  // Catches a logout of a login the store never held leaving an item behind (taking its lease
  // creates one), whose missing version the first write's condition depends on.
  test('a logout of a login the store never held writes nothing', async () => {
    const clock = fakeClock()
    const backend = new MemoryCredentialBackend()
    const store = new SharedCredentialStore({ backend, now: clock.now, sleep: clock.sleep })

    await store.delete('anthropic')

    expect(backend.peek('anthropic')).toBeUndefined()
  })

  // Catches the lease released while a refreshed credential is still unwritten: another instance
  // would take it, read the old version and refresh with the token pi already spent.
  test('a refresh that never lands keeps its lease until it is written, then releases it', async () => {
    const clock = fakeClock()
    const backend = new MemoryCredentialBackend()
    backend.seed('anthropic', oauth('r0', clock.now() - 1))
    backend.failWrites = WRITE_ATTEMPTS
    const store = new SharedCredentialStore({ backend, now: clock.now, sleep: clock.sleep })
    const other = new SharedCredentialStore({ backend, now: clock.now, sleep: clock.sleep })
    const spent: string[] = []

    await store.modify('anthropic', piRefresh(spent, clock.now))
    const heldBy = backend.peek('anthropic')?.lease?.holder
    await expect(other.modify('anthropic', piRefresh(spent, clock.now))).rejects.toThrow(
      'is held by'
    )
    clock.advance(UNREACHABLE_RETRY_MS)
    await store.list()

    expect({
      heldBy: heldBy === store.holder,
      spent,
      after: backend.peek('anthropic')?.lease,
      version: backend.peek('anthropic')?.version,
      unsaved: store.unsavedLogins()
    }).toEqual({ heldBy: true, spent: ['r0'], after: undefined, version: 2, unsaved: [] })
  })

  // Catches `modify` waiting forever behind a holder that keeps its lease, which would hang a
  // request instead of failing it with who holds the login.
  test('a lease held past the wait fails, naming its holder by label', async () => {
    const clock = fakeClock()
    const backend = new MemoryCredentialBackend()
    backend.seed('anthropic', oauth('r0', clock.now() - 1))
    await backend.acquireLease(
      'anthropic',
      { holder: 'other', label: 'box-a', expiresAt: clock.now() + LEASE_WAIT_MS * 10 },
      clock.now()
    )
    const store = new SharedCredentialStore({ backend, now: clock.now, sleep: clock.sleep })

    await expect(store.modify('anthropic', piRefresh([], clock.now))).rejects.toThrow(
      "The shared credential store's lease for anthropic is held by box-a"
    )
  })

  // Catches the status showing a credential, or a host instead of the label or random ID.
  test('status names logins, versions and lease holders, never a credential', async () => {
    const clock = fakeClock()
    const backend = new MemoryCredentialBackend()
    backend.seed('anthropic', oauth('r0', clock.now() + LEASE_MS), 2)
    backend.seed('openai-codex', oauth('c0', clock.now() + LEASE_MS), 5)
    await backend.acquireLease(
      'openai-codex',
      { holder: 'other', label: undefined, expiresAt: clock.now() + LEASE_MS },
      clock.now()
    )
    const store = new SharedCredentialStore({
      backend,
      label: 'box-b',
      now: clock.now,
      sleep: clock.sleep
    })

    await store.list()

    expect(store.status()).toEqual({
      reachable: true,
      instance: 'box-b',
      logins: [
        { login: 'anthropic', version: 2 },
        { login: 'openai-codex', version: 5, leaseHolder: 'other' }
      ]
    })
  })
})
