/**
 * Seeding the shared credential store from the proxy's `auth.json` (#401, constitution principle
 * III): what moves and what stays, the operator's confirmations, a name the store comes to hold
 * meanwhile, a pool logout, another write winning, a store that can't be written, and removing the
 * logins left in both places from `auth.json` alone.
 */

import { InMemoryCredentialStore, type OAuthCredential } from '@earendil-works/pi-ai'
import { SharedCredentialStore, WRITE_ATTEMPTS } from '@proxy/pi/credential-store/shared-store'
import { MOVE, REMOVE, runSeed, type SeedScreens } from '@proxy/tui/console-seed'
import { describe, expect, test } from 'vite-plus/test'

import { MemoryCredentialBackend } from '../fixtures/memory-credential-backend'

/**
 * Makes an OAuth credential.
 *
 * @param refresh - its refresh token
 * @returns the credential
 */
function oauth(refresh: string): OAuthCredential {
  return { type: 'oauth', refresh, access: `access-${refresh}`, expires: Date.now() + 3_600_000 }
}

/**
 * Makes the file and the store: the file with the given logins, the store with its own.
 *
 * @param inFile - the file's logins
 * @param inStore - the store's logins
 * @returns the file, the backend, and the store over it
 */
async function setUp(
  inFile: readonly string[],
  inStore: readonly string[]
): Promise<{
  file: InMemoryCredentialStore
  backend: MemoryCredentialBackend
  store: SharedCredentialStore
}> {
  const file = new InMemoryCredentialStore()
  for (const login of inFile) await file.modify(login, async () => oauth(`file-${login}`))
  const backend = new MemoryCredentialBackend()
  for (const login of inStore) backend.seed(login, oauth(`store-${login}`))
  const sleep = async (): Promise<void> => {
    await Promise.resolve()
  }
  return { file, backend, store: new SharedCredentialStore({ backend, sleep }) }
}

/** What to answer each question with: the move's, and the removal's. */
interface Answers {
  readonly move?: string | undefined
  readonly remove?: string | undefined
  /** Runs when the move is confirmed, before it runs. */
  readonly onMove?: () => void
  /** Runs when the removal is asked, before it runs. */
  readonly onRemove?: () => void
}

/**
 * Answers the console's questions as scripted, and records each one asked.
 *
 * @param answers - what to answer each question with
 * @returns the screens, and the questions they were asked
 */
function scripted(answers: Answers): { screens: SeedScreens; asked: string[] } {
  const asked: string[] = []
  return {
    asked,
    screens: {
      select: async (title, labels) => {
        await Promise.resolve()
        asked.push(title)
        if (labels.includes(MOVE)) {
          answers.onMove?.()
          return answers.move
        }
        if (labels.includes(REMOVE)) {
          answers.onRemove?.()
          return answers.remove
        }
        return labels[0]
      }
    }
  }
}

/**
 * Reads a stored credential's refresh token.
 *
 * @param credential - the credential, if any
 * @returns its refresh token, or `undefined`
 */
function refreshOf(credential: unknown): string | undefined {
  return typeof credential === 'object' && credential !== null && 'refresh' in credential
    ? String(credential.refresh)
    : undefined
}

/**
 * Lists a file's logins.
 *
 * @param file - the file
 * @returns their provider IDs
 */
async function loginsIn(file: InMemoryCredentialStore): Promise<string[]> {
  return (await file.list()).map(({ providerId }) => providerId)
}

/** Where the tests' store is said to be. */
const PLACE = { table: 't', pool: 'p' }

describe('seeding the shared store from auth.json', () => {
  // Catches a seed that leaves a moved login in auth.json (two spenders of one refresh token), or
  // one that overwrites or removes a login whose name the store already holds, which may be
  // another account.
  test('moves the logins the store lacks and removes them from the file; leaves a held name in both', async () => {
    const { file, backend, store } = await setUp(['anthropic', 'groq'], ['openai-codex', 'groq'])

    const report = await runSeed(scripted({ move: MOVE }).screens, { store, ...PLACE }, file)

    expect({
      moved: report.moved.map(({ login, result }) => ({ login, result })),
      removed: report.removed,
      file: await loginsIn(file),
      anthropic: refreshOf(backend.peek('anthropic')?.credential),
      groq: refreshOf(backend.peek('groq')?.credential)
    }).toEqual({
      moved: [{ login: 'anthropic', result: 'moved' }],
      removed: [],
      file: ['groq'],
      anthropic: 'file-anthropic',
      groq: 'store-groq'
    })
  })

  // Catches a move without the operator's confirmation (principle III: never without it), or a
  // question that doesn't say what moves and what stays.
  test('asks first, listing what moves and what stays, and moves nothing when cancelled', async () => {
    const { file, backend, store } = await setUp(['anthropic', 'groq'], ['groq'])
    const { screens, asked } = scripted({})

    const report = await runSeed(screens, { store, table: 'logins', pool: 'j5' }, file)

    expect({
      report,
      question: asked[0],
      inFile: (await loginsIn(file)).length,
      inStore: backend.peek('anthropic')
    }).toEqual({
      report: { moved: [], removed: [] },
      question: expect.stringMatching(
        /^Move 1 logins from auth.json into the shared credential store \(table logins, pool j5\): anthropic\?.*Left, as the store already holds the name.*: groq\.$/su
      ),
      inFile: 2,
      inStore: undefined
    })
  })

  // Catches a sign-in on another proxy between the listing and the move being overwritten by the
  // file's copy: the name is checked again under the login's lease.
  test('a name the store comes to hold after the listing is left in both', async () => {
    const { file, backend, store } = await setUp(['anthropic'], [])
    const onMove = (): void => {
      backend.seed('anthropic', oauth('elsewhere'))
    }

    const report = await runSeed(
      scripted({ move: MOVE, onMove }).screens,
      { store, ...PLACE },
      file
    )

    expect({
      result: report.moved[0]?.result,
      stored: refreshOf(backend.peek('anthropic')?.credential),
      file: refreshOf(await file.read('anthropic'))
    }).toEqual({ result: 'held', stored: 'elsewhere', file: 'file-anthropic' })
  })

  // Catches seeding quietly undoing a logout across the pool (a credential thought compromised,
  // say): the name's record has a version and no credential, and is left alone.
  test('a name the pool logged out is not moved back in', async () => {
    const { file, backend, store } = await setUp(['anthropic'], ['anthropic'])
    await store.delete('anthropic')
    const { screens, asked } = scripted({ move: MOVE })

    const report = await runSeed(screens, { store, ...PLACE }, file)

    expect({
      moved: report.moved,
      stored: backend.peek('anthropic')?.credential,
      file: await loginsIn(file),
      asked: asked[0]
    }).toEqual({
      moved: [],
      stored: undefined,
      file: ['anthropic'],
      asked: expect.stringMatching(
        /^Remove 1 logins from auth\.json.*With the store on, these copies are never served\. Logged out across the pool: anthropic\. To use one again, sign in again\.$/u
      )
    })
  })

  // Catches a move another write beat (a lease that lapsed in a stall) still removing the file's
  // copy: the store holds the other writer's credential, perhaps another account, so seeding must
  // not take the file's away.
  test('a move another write beat leaves the file’s login in place', async () => {
    const { file, backend, store } = await setUp(['anthropic'], [])
    const racing = {
      list: async () => file.list(),
      delete: async (login: string) => file.delete(login),
      read: async (login: string) => {
        // Another instance writes the name while this one reads the file under its lease.
        backend.seed('anthropic', oauth('winner'))
        return file.read(login)
      }
    }

    const report = await runSeed(scripted({ move: MOVE }).screens, { store, ...PLACE }, racing)

    expect({
      result: report.moved[0]?.result,
      stored: refreshOf(backend.peek('anthropic')?.credential),
      file: refreshOf(await file.read('anthropic'))
    }).toEqual({ result: 'held', stored: 'winner', file: 'file-anthropic' })
  })

  // Catches a move the store never took removing the file's copy (the login lost), or keeping it
  // in memory to write later (two spenders once it lands): the file keeps it, the store nothing.
  test('a store that cannot be written leaves the login in the file alone, and its lease free', async () => {
    const { file, backend, store } = await setUp(['anthropic'], [])
    backend.failWrites = WRITE_ATTEMPTS

    const report = await runSeed(scripted({ move: MOVE }).screens, { store, ...PLACE }, file)

    expect({
      result: report.moved[0]?.result,
      file: refreshOf(await file.read('anthropic')),
      stored: backend.peek('anthropic')?.credential,
      lease: backend.peek('anthropic')?.lease,
      unsaved: store.unsavedLogins()
    }).toEqual({
      result: 'failed',
      file: 'file-anthropic',
      stored: undefined,
      lease: undefined,
      unsaved: []
    })
  })

  // Catches logins left in both places with no way out but editing auth.json by hand: with the
  // store on, the console's other keys reach only the store. The store's copy must stay, and the
  // question tells a copy that is the store's credential from one that isn't.
  test('offers to remove the logins left in both places from auth.json only, once confirmed', async () => {
    const { file, backend, store } = await setUp(['anthropic', 'groq', 'mistral'], ['groq'])
    backend.seed('mistral', oauth('file-mistral'))
    const { screens, asked } = scripted({ move: MOVE, remove: REMOVE })

    const report = await runSeed(screens, { store, ...PLACE }, file)

    expect({
      removed: report.removed,
      file: await loginsIn(file),
      groq: refreshOf(backend.peek('groq')?.credential),
      question: asked.find((title) => title.startsWith('Remove'))
    }).toEqual({
      removed: [
        { login: 'groq', result: 'removed' },
        { login: 'mistral', result: 'removed' }
      ],
      file: [],
      groq: 'store-groq',
      question: expect.stringMatching(
        /^Remove 2 logins from auth\.json.*The same credential as the store's, so nothing is lost: mistral\. Not the store's credential .*: groq\./u
      )
    })
  })

  // Catches a move whose write landed but whose answer was lost reported as held: the retry finds
  // its own credential in the store, which is this move's.
  test('a move whose write landed but lost its answer is reported moved', async () => {
    const { file, backend, store } = await setUp(['anthropic'], [])
    backend.loseNextAnswer = true

    const report = await runSeed(scripted({ move: MOVE }).screens, { store, ...PLACE }, file)

    expect({
      result: report.moved[0]?.result,
      file: await loginsIn(file),
      stored: refreshOf(backend.peek('anthropic')?.credential)
    }).toEqual({ result: 'moved', file: [], stored: 'file-anthropic' })
  })

  // Catches a removal taking a copy the store no longer knows: it may be that login's only one.
  test('keeps a copy whose name the store forgot before the removal ran', async () => {
    const { file, backend, store } = await setUp(['groq'], ['groq'])
    const onRemove = (): void => {
      backend.forget('groq')
    }

    const report = await runSeed(
      scripted({ remove: REMOVE, onRemove }).screens,
      { store, ...PLACE },
      file
    )

    expect({ removed: report.removed, file: await loginsIn(file) }).toEqual({
      removed: [{ login: 'groq', result: 'kept' }],
      file: ['groq']
    })
  })

  // Catches the removal question sorting from this process's remembered copies when the store
  // can't be reached: the logins were just read, so a cached read would quietly succeed.
  test('when the store becomes unreachable before the removal question, says so and asks nothing', async () => {
    const { file, backend, store } = await setUp(['groq'], ['groq'])
    const { screens, asked } = scripted({ remove: REMOVE })
    await store.read('groq')
    const listing = backend.list.bind(backend)
    backend.list = async () => {
      const logins = await listing()
      backend.unreachable = true
      return logins
    }

    const report = await runSeed(screens, { store, ...PLACE }, file)

    expect({ report, asked, file: await loginsIn(file) }).toEqual({
      report: { moved: [], removed: [] },
      asked: [expect.stringMatching(/^Couldn't compare auth\.json with the store: /u)],
      file: ['groq']
    })
  })

  // Catches a removal the operator declined going ahead anyway.
  test('keeps the logins left in both places when the removal is declined', async () => {
    const { file, store } = await setUp(['groq'], ['groq'])

    const report = await runSeed(scripted({ remove: undefined }).screens, { store, ...PLACE }, file)

    expect({ removed: report.removed, file: await loginsIn(file) }).toEqual({
      removed: [],
      file: ['groq']
    })
  })

  // Catches seeding offered with the store off, where it would have nowhere to go.
  test('with the store off, says so and moves nothing', async () => {
    const { file } = await setUp(['anthropic'], [])
    const { screens, asked } = scripted({ move: MOVE })

    expect({ report: await runSeed(screens, undefined, file), asked }).toEqual({
      report: { moved: [], removed: [] },
      asked: [expect.stringContaining('The shared credential store is off')]
    })
  })
})
