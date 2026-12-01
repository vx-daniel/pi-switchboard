/**
 * Stopping new credential use before the proxy exits (#405, #406 review), end to end: once the
 * proxy stops, a request in flight tries no further model, and a credential resolution that has
 * not started a token refresh is cancelled, so no refresh starts that the exit would cut off.
 *
 * The stop is process-wide and cannot be undone, so the tests run in order: the one that needs
 * the proxy running first, then the stop, then what happens after it.
 */

import type { Api, Model } from '@earendil-works/pi-ai'
import { getRequestAuth, stopNewCredentialUse } from '@proxy/pi/registry'
import { isRecord } from '@proxy/utils/guards'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vite-plus/test'

import { type FixtureAgentDir, loadFixtureAgentDir } from '../fixtures/agent-dir'
import { type MockProvider, silent, startMockProvider } from '../fixtures/mock-provider'
import { testApp, testConfig } from '../helpers'

/**
 * Far longer than the test may take: a request in flight must end because the proxy stopped, not
 * because its upstream call timed out.
 */
const UPSTREAM_TIMEOUT_MS = 60_000
/** How long a request in flight may take to end once the proxy stops. */
const ENDS_WITHIN_MS = 2000

/** An Anthropic OAuth login whose access token has expired: resolving it starts a refresh. */
const EXPIRED_OAUTH = {
  anthropic: {
    type: 'oauth',
    access: 'notarealsecret-expired-access',
    refresh: 'notarealsecret-refresh',
    expires: 0
  }
}

/** A Claude model, for resolving the Anthropic login's auth. */
const CLAUDE: Model<Api> = {
  id: 'claude-test',
  name: 'Claude test',
  api: 'anthropic-messages',
  provider: 'anthropic',
  baseUrl: 'http://127.0.0.1:1',
  reasoning: false,
  input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1000,
  maxTokens: 100
}

let mock: MockProvider
let agentDir: FixtureAgentDir

beforeAll(async () => {
  mock = await startMockProvider({ 'first-silent': silent(), 'second-silent': silent() })
  agentDir = await loadFixtureAgentDir({
    authJson: EXPIRED_OAUTH,
    modelsJson: {
      providers: {
        acme: { ...mock.provider(), models: [{ id: 'first-silent' }, { id: 'second-silent' }] }
      }
    }
  })
})

afterAll(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  agentDir.remove()
  await mock.close()
})

/**
 * Counts the token refreshes pi tries, failing each one without the network.
 *
 * @returns how many refresh calls reached `fetch` so far
 */
function countRefreshes(): () => number {
  const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network in tests'))
  return () => spy.mock.calls.length
}

describe('stopping new credential use', () => {
  // The control: without the stop, resolving the expired login does start a refresh, so the
  // test below that sees none is not passing on a login that never refreshes.
  test('running, an expired login starts a refresh', async () => {
    const refreshes = countRefreshes()
    const result = await getRequestAuth(CLAUDE)
    expect({ ok: result.ok, refreshes: refreshes() }).toEqual({ ok: false, refreshes: 1 })
    vi.restoreAllMocks()
  })

  // Catches a request in flight left running after the stop: its pi call can still be waiting on
  // auth.json's lock, which holds the exit's wait for up to 30 s, or go on to the next target of
  // its chain, whose login it could refresh after the exit started waiting (#406 review).
  test(
    'a request in flight ends at once when the proxy stops, and tries no further target',
    async () => {
      const before = mock.requests.length
      const answer = testApp({
        ...testConfig(),
        upstreamTimeoutMs: UPSTREAM_TIMEOUT_MS,
        aliases: {
          chain: { targets: ['acme/first-silent', 'acme/second-silent'], fallbackOn: ['timeout'] }
        }
      }).request('/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'chain', messages: [{ role: 'user', content: 'Hi' }] })
      })
      await vi.waitFor(() => {
        expect(mock.requests.length).toBe(before + 1)
      })

      const stoppedAt = performance.now()
      stopNewCredentialUse()
      await answer

      const models = mock.requests
        .slice(before)
        .map((request) => (isRecord(request.body) ? request.body['model'] : undefined))
      expect({ models, endedPromptly: performance.now() - stoppedAt < ENDS_WITHIN_MS }).toEqual({
        models: ['first-silent'],
        endedPromptly: true
      })
    },
    UPSTREAM_TIMEOUT_MS
  )

  // Catches a credential check after the stop starting a refresh: the provider would spend the
  // refresh token, and the exit would not wait for a write that began after it started waiting.
  test('stopped, an expired login starts no refresh and is not reported as failing', async () => {
    const refreshes = countRefreshes()
    const result = await getRequestAuth(CLAUDE)
    expect({ result, refreshes: refreshes() }).toEqual({
      result: { ok: false, error: 'the proxy is stopping' },
      refreshes: 0
    })
  })
})
