/**
 * Seeding the shared credential store from the proxy's `auth.json` (#401, constitution principle
 * III): what moves and what stays, the operator's confirmation, a name the store comes to hold
 * meanwhile, a store that can't be written, and the file's copy removed only once the store has it.
 */

import { InMemoryCredentialStore, type OAuthCredential } from '@earendil-works/pi-ai'
import { SharedCredentialStore, WRITE_ATTEMPTS } from '@proxy/pi/credential-store/shared-store'
import { MOVE, runSeed, type SeedScreens } from '@proxy/tui/console-seed'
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

/**
 * Answers the console's questions as scripted, and records each one asked.
 *
 * @param answer - what to answer the confirmation with
 * @returns the screens, and the questions they were asked
 */
function scripted(answer: string | undefined): { screens: SeedScreens; asked: string[] } {
  const asked: string[] = []
  return {
    asked,
    screens: {
      select: async (title, labels) => {
        await Promise.resolve()
        asked.push(title)
        return labels.includes(MOVE) ? answer : labels[0]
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

describe('seeding the shared store from auth.json', () => {
  // Catches a seed that leaves a moved login in auth.json (two spenders of one refresh token), or
  // one that overwrites or removes a login whose name the store already holds, which may be
  // another account.
  test('moves the logins the store lacks and removes them from the file; leaves a held name in both', async () => {
    const { file, backend, store } = await setUp(['anthropic', 'groq'], ['openai-codex', 'groq'])

    const outcomes = await runSeed(scripted(MOVE).screens, { store, table: 't', pool: 'p' }, file)

    expect({
      outcomes: outcomes.map(({ login, result }) => ({ login, result })),
      file: (await file.list()).map(({ providerId }) => providerId),
      anthropic: refreshOf(backend.peek('anthropic')?.credential),
      groq: refreshOf(backend.peek('groq')?.credential)
    }).toEqual({
      outcomes: [{ login: 'anthropic', result: 'moved' }],
      file: ['groq'],
      anthropic: 'file-anthropic',
      groq: 'store-groq'
    })
  })

  // Catches a move without the operator's confirmation (principle III: never without it), or a
  // question that doesn't say what moves and what stays.
  test('asks first, listing what moves and what stays, and moves nothing when cancelled', async () => {
    const { file, backend, store } = await setUp(['anthropic', 'groq'], ['groq'])
    const { screens, asked } = scripted(undefined)

    const outcomes = await runSeed(screens, { store, table: 'logins', pool: 'j5' }, file)

    expect({
      outcomes,
      question: asked[0],
      inFile: (await file.list()).length,
      inStore: backend.peek('anthropic')
    }).toEqual({
      outcomes: [],
      question: expect.stringMatching(
        /^Move 1 logins from auth.json into the shared credential store \(table logins, pool j5\): anthropic\?.*Left in auth.json.*: groq\.$/su
      ),
      inFile: 2,
      inStore: undefined
    })
  })

  // Catches a sign-in on another proxy between the listing and the move being overwritten by the
  // file's copy: the name is checked again under the login's lease.
  test('a name the store comes to hold after the listing is left in both', async () => {
    const { file, backend, store } = await setUp(['anthropic'], [])
    const screens: SeedScreens = {
      select: async (_title, labels) => {
        await Promise.resolve()
        if (labels.includes(MOVE)) backend.seed('anthropic', oauth('elsewhere'))
        return labels.includes(MOVE) ? MOVE : labels[0]
      }
    }

    const outcomes = await runSeed(screens, { store, table: 't', pool: 'p' }, file)

    expect({
      result: outcomes[0]?.result,
      stored: refreshOf(backend.peek('anthropic')?.credential),
      file: refreshOf(await file.read('anthropic'))
    }).toEqual({ result: 'held', stored: 'elsewhere', file: 'file-anthropic' })
  })

  // Catches a move the store never took removing the file's copy (the login lost), or keeping it
  // in memory to write later (two spenders once it lands): the file keeps it, the store nothing.
  test('a store that cannot be written leaves the login in the file alone, and its lease free', async () => {
    const { file, backend, store } = await setUp(['anthropic'], [])
    backend.failWrites = WRITE_ATTEMPTS

    const outcomes = await runSeed(scripted(MOVE).screens, { store, table: 't', pool: 'p' }, file)

    expect({
      result: outcomes[0]?.result,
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

  // Catches seeding offered with the store off, where it would have nowhere to go.
  test('with the store off, says so and moves nothing', async () => {
    const { file } = await setUp(['anthropic'], [])
    const { screens, asked } = scripted(MOVE)

    expect({ outcomes: await runSeed(screens, undefined, file), asked }).toEqual({
      outcomes: [],
      asked: [expect.stringContaining('The shared credential store is off')]
    })
  })
})
