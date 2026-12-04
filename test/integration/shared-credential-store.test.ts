/**
 * The proxy with the shared credential store on (#401): pi's credentials are the store's, never the
 * proxy's `auth.json`; a sign-in is written to the store; the store's reachability decides
 * `/healthz/creds`; pi's own directory is refused; and with the section absent, nothing changes and
 * the AWS SDK never loads. The DynamoDB backend is replaced by the in-memory test double.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resetSync } from '@logtape/logtape'
import { configureLogging } from '@proxy/logging'
import { activeCooldowns, clearAllCooldowns } from '@proxy/pi/cooldowns'
import type { CredentialBackend } from '@proxy/pi/credential-store/backend'
import { openFileLogins } from '@proxy/pi/credential-store/file-logins'
import { SharedCredentialStore } from '@proxy/pi/credential-store/shared-store'
import { syncStoreLogins } from '@proxy/pi/credential-store/watch'
import { getAvailableModels, getRuntime, getSharedStore, initRegistry } from '@proxy/pi/registry'
import { createApp } from '@proxy/server/app'
import { fileConfigReader } from '@proxy/server/routes'
import { MOVE, runSeed } from '@proxy/tui/console-seed'
import { runLogin } from '@proxy/tui/login'
import { isRecord } from '@proxy/utils/guards'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

import { writeProxyConfig } from '../fixtures/agent-dir'
import { scriptedScreens } from '../fixtures/login-screens'
import { MemoryCredentialBackend } from '../fixtures/memory-credential-backend'
import { finishChunk, sse, startMockProvider, textChunks } from '../fixtures/mock-provider'
import { jsonBody, testConfig } from '../helpers'

const opened = vi.hoisted((): { backend: CredentialBackend | undefined; count: number } => ({
  backend: undefined,
  count: 0
}))

vi.mock('@proxy/pi/credential-store/dynamodb', () => ({
  openDynamoDbBackend: async () => {
    opened.count += 1
    await Promise.resolve()
    return opened.backend
  }
}))

/** The proxy's directory for the test. */
let directory = ''
/** The table, in memory. */
let backend = new MemoryCredentialBackend()

/** The proxy's own `auth.json`: an API-key login the store must hide while it is on. */
const FILE_LOGIN = JSON.stringify({
  openrouter: { type: 'api_key', key: 'notarealsecret-file-openrouter-key' }
})

/** The `credentialStore` section that turns the store on. */
const STORE_ON = { credentialStore: { backend: 'dynamodb', table: 'pool-logins', label: 'box-a' } }

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'pi-switchboard-store-'))
  vi.stubEnv('PI_SWITCHBOARD_AGENT_DIR', directory)
  writeFileSync(join(directory, 'auth.json'), FILE_LOGIN, { mode: 0o600 })
  backend = new MemoryCredentialBackend()
  backend.seed('groq', { type: 'api_key', key: 'notarealsecret-store-groq-key' })
  opened.backend = backend
  opened.count = 0
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(directory, { recursive: true, force: true })
})

/**
 * Lists the providers whose models are available.
 *
 * @returns their IDs, once each, sorted
 */
function servedProviders(): string[] {
  return [...new Set(getAvailableModels().map((model) => model.provider))].toSorted()
}

/**
 * Asks the proxy for `/healthz/creds`.
 *
 * @returns its status, its body, and the body's `credentialStore`
 */
async function credsHealth(): Promise<{ status: number; body: unknown; store: unknown }> {
  const response = await createApp(testConfig(), fileConfigReader).request('/healthz/creds')
  const body = await jsonBody(response)
  return {
    status: response.status,
    body,
    store: isRecord(body) ? body['credentialStore'] : undefined
  }
}

/**
 * Starts the proxy with an Anthropic login in the store whose token pi must refresh now, then
 * takes the store down.
 *
 * @returns the login's model, as its canonical ID
 */
async function outageOnRefreshingLogin(): Promise<string> {
  clearAllCooldowns()
  backend.seed('anthropic', {
    type: 'oauth',
    refresh: 'notarealsecret-refresh',
    access: 'notarealsecret-access',
    expires: Date.now() + 60_000
  })
  writeProxyConfig(directory, STORE_ON)
  await initRegistry()
  const model = getAvailableModels().find(({ provider }) => provider === 'anthropic')
  backend.unreachable = true
  return `anthropic/${model?.id ?? ''}`
}

/**
 * Sends a chat completion.
 *
 * @param model - the model or alias
 * @returns the status and body
 */
async function chat(model: string): Promise<{ status: number; body: unknown }> {
  const response = await createApp(testConfig(), fileConfigReader).request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Say ok' }] })
  })
  return { status: response.status, body: await jsonBody(response) }
}

describe('with the shared credential store on', () => {
  // Catches the proxy serving its auth.json beside the store (a second spender of a login the
  // store holds), or a sign-in written to the file instead of the store, where no other instance
  // sees it.
  test("serves the store's logins, not auth.json's, and a sign-in goes to the store", async () => {
    writeProxyConfig(directory, STORE_ON)
    await initRegistry()
    const before = servedProviders()
    const { screens } = scriptedScreens({
      choose: 'unused',
      answer: 'notarealsecret-second-groq-key',
      signal: new AbortController().signal
    })

    await runLogin(
      getRuntime(),
      { providerId: 'groq-2', type: 'api_key', deviceId: () => 'device' },
      screens
    )

    expect({
      before,
      stored: backend.peek('groq-2'),
      file: readFileSync(join(directory, 'auth.json'), 'utf-8')
    }).toEqual({
      before: ['groq'],
      stored: {
        login: 'groq-2',
        credential: { type: 'api_key', key: 'notarealsecret-second-groq-key' },
        version: 1,
        lease: undefined
      },
      file: FILE_LOGIN
    })
  })

  // Catches an unreachable store reading as healthy (a pool would keep routing to an instance
  // that can't refresh), or the report naming a credential.
  test('/healthz/creds fails while the store is unreachable, and reports logins by version', async () => {
    writeProxyConfig(directory, STORE_ON)
    await initRegistry()
    const up = await credsHealth()
    backend.unreachable = true
    const down = await credsHealth()

    expect({
      up: { status: up.status, store: up.store },
      down: { status: down.status, reachable: isRecord(down.store) && down.store['reachable'] },
      leaked: JSON.stringify([up.body, down.body]).includes('notarealsecret')
    }).toEqual({
      up: {
        status: 200,
        store: { reachable: true, instance: 'box-a', logins: [{ login: 'groq', version: 1 }] }
      },
      down: { status: 503, reachable: false },
      leaked: false
    })
  })

  // Catches the store used from pi's own directory, where a plain `pi` could refresh a login the
  // store holds (one login, one spender), however the path is written.
  test.each([
    ['as is', ''],
    ['with a trailing slash', '/']
  ])(
    "refuses to start from pi's own directory written %s, before reaching the store",
    async (_case, suffix) => {
      vi.stubEnv('PI_CODING_AGENT_DIR', directory)
      vi.stubEnv('PI_SWITCHBOARD_AGENT_DIR', `${directory}${suffix}`)
      writeProxyConfig(directory, STORE_ON)

      await expect(initRegistry()).rejects.toThrow(
        "the shared credential store is on, but the proxy runs from pi's own directory"
      )
      expect(opened.count).toBe(0)
    }
  )

  // Catches an outage of the store recorded against the login: pi can't refresh through it, and
  // the dispatcher would cool the login and call it failing while only the store is down.
  test('a login that needs refreshing while the store is down answers 503, with nothing recorded', async () => {
    const model = await outageOnRefreshingLogin()

    const { status, body } = await chat(model)

    expect({
      status,
      code: isRecord(body) && isRecord(body['error']) ? body['error']['code'] : undefined,
      cooldowns: activeCooldowns()
    }).toEqual({ status: 503, code: 'credential_store_unreachable', cooldowns: [] })
  })

  // Catches an outage ending an alias chain at its first target, when the next needs no store (a
  // provider keyed in models.json): the chain moves on as for `unavailable`, recording nothing.
  test('during an outage, an alias chain moves past a login that needs refreshing', async () => {
    const mock = await startMockProvider({
      'answer-mock': sse([...textChunks('ok'), finishChunk('stop')])
    })
    try {
      writeFileSync(
        join(directory, 'models.json'),
        JSON.stringify({
          providers: {
            other: {
              baseUrl: `${mock.origin}/v1`,
              api: 'openai-completions',
              apiKey: 'notarealsecret-other-key',
              models: [{ id: 'answer-mock' }]
            }
          }
        })
      )
      const model = await outageOnRefreshingLogin()
      writeProxyConfig(directory, {
        ...STORE_ON,
        aliases: { both: { targets: [model, 'other/answer-mock'], fallbackOn: ['unavailable'] } }
      })

      const { status, body } = await chat('both')

      expect({
        status,
        attempts: isRecord(body) && isRecord(body['x_pi']) ? body['x_pi']['attempts'] : undefined,
        cooldowns: activeCooldowns()
      }).toEqual({
        status: 200,
        attempts: [expect.objectContaining({ model, reason: 'unavailable' })],
        cooldowns: []
      })
    } finally {
      await mock.close()
    }
  })

  // Catches the no-logins hint telling an operator to sign in with pi, which with the store on
  // writes an auth.json the proxy doesn't read.
  test('with no login in the store, the hint names the table and the console', async () => {
    backend = new MemoryCredentialBackend()
    opened.backend = backend
    rmSync(join(directory, 'auth.json'))
    writeProxyConfig(directory, STORE_ON)
    const lines: string[] = []
    configureLogging({ level: 'warning', format: 'json', write: (line) => lines.push(line) })

    await initRegistry()
    resetSync()

    expect(
      lines
        .map((line): unknown => JSON.parse(line))
        .map((record) => (isRecord(record) ? record['properties'] : undefined))
    ).toEqual([{ table: 'pool-logins', pool: 'default' }])
  })

  // Catches a login made on another instance served here only after a restart (a headless
  // instance could never pick one up), or a login logged out elsewhere still served here.
  //
  // Served "soon", not on the sync's return: registering groq-2's provider starts a refresh of its
  // own in pi, beside the one the sync awaits, and pi keeps only the latest refresh's result
  // (`runAvailabilityRefresh` returns early when a newer one started). Which of the two is the
  // latest depends on which reads models.json first, so on a loaded machine the awaited one can
  // be dropped and the other lands a moment later.
  test('serves a login another instance signs in, and stops serving one it logs out', async () => {
    writeProxyConfig(directory, STORE_ON)
    await initRegistry()
    const elsewhere = new SharedCredentialStore({ backend, label: 'box-b' })
    const known = new Set(['groq'])

    await elsewhere.modify('groq-2', async () => ({
      type: 'api_key',
      key: 'notarealsecret-elsewhere-groq-key'
    }))
    expect(await syncStoreLogins(getRuntime(), known)).toBe(true)
    await vi.waitFor(() => {
      expect(servedProviders()).toEqual(['groq', 'groq-2'])
    })
    await elsewhere.delete('groq')
    expect(await syncStoreLogins(getRuntime(), known)).toBe(true)
    await vi.waitFor(() => {
      expect(servedProviders()).toEqual(['groq-2'])
    })
  })
})

describe('with the shared credential store off', () => {
  // Catches the store reaching a proxy that never turned it on: its auth.json would go unserved,
  // or the AWS SDK would load in every proxy.
  test('serves auth.json as before, and never opens the store', async () => {
    writeProxyConfig(directory, {})
    await initRegistry()

    expect({ providers: servedProviders(), opened: opened.count }).toEqual({
      providers: ['openrouter'],
      opened: 0
    })
  })
})

describe('seeding the shared store from the proxy’s auth.json', () => {
  // Catches the file's logins waiting unserved without a word at startup, or a seed through pi's
  // file storage that leaves the login in auth.json or doesn't serve it from the store.
  test('startup says auth.json holds unseeded logins; seeding moves them in and serves them', async () => {
    writeProxyConfig(directory, STORE_ON)
    const lines: string[] = []
    configureLogging({ level: 'warning', format: 'json', write: (line) => lines.push(line) })
    await initRegistry()
    resetSync()
    const warned = lines
      .map((line): unknown => JSON.parse(line))
      .map((record) => (isRecord(record) ? record['properties'] : undefined))
      .find((properties) => isRecord(properties) && 'loginCount' in properties)
    const served = servedProviders()

    const outcomes = await runSeed(
      {
        select: async (_title, labels) => Promise.resolve(labels.includes(MOVE) ? MOVE : labels[0])
      },
      getSharedStore(),
      await openFileLogins()
    )
    await syncStoreLogins(getRuntime(), new Set(['groq']))

    expect({
      warned,
      served,
      outcomes: outcomes.moved.map(({ login, result }) => ({ login, result })),
      file: JSON.parse(readFileSync(join(directory, 'auth.json'), 'utf-8')),
      stored: backend.peek('openrouter')?.credential,
      after: servedProviders()
    }).toEqual({
      warned: { loginCount: 1, logins: ['openrouter'] },
      served: ['groq'],
      outcomes: [{ login: 'openrouter', result: 'moved' }],
      file: {},
      stored: { type: 'api_key', key: 'notarealsecret-file-openrouter-key' },
      after: ['groq', 'openrouter']
    })
  })
})
