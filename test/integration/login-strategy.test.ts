/**
 * `routing.logins.strategy` (#511), end to end: with `most-left`, a model served by two logins
 * goes first to the one with more of its quota left, whatever the configured order, and the
 * switchboard list's preview says the same. The proxy runs as deployed (its config file read per
 * request) against the mock provider, which tells the logins apart by their keys.
 */

import { clearAllQuotas, recordQuota } from '@proxy/pi/quota'
import { createApp } from '@proxy/server/app'
import { fileConfigReader } from '@proxy/server/routes'
import { isRecord } from '@proxy/utils/guards'
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vite-plus/test'

import { type FixtureAgentDir, loadFixtureAgentDir, writeProxyConfig } from '../fixtures/agent-dir'
import {
  finishChunk,
  type MockProvider,
  sse,
  startMockProvider,
  textChunks
} from '../fixtures/mock-provider'
import { jsonBody, testConfig } from '../helpers'

/** The first login's key, set in models.json as pi's own `groq` provider allows. */
const FIRST_KEY = 'notarealsecret-first-login-key'
/** The second login's key, stored in pi's auth.json under the copy's ID. */
const SECOND_KEY = 'notarealsecret-second-login-key'
/** One of pi's built-in Groq models: both logins serve it. */
const MODEL = 'qwen/qwen3.8-27b'
/** An hour from now, in Unix seconds, as a quota window's reset header carries it. */
const AN_HOUR_FROM_NOW = String(Math.ceil(Date.now() / 1000) + 3600)

let mock: MockProvider
let agentDir: FixtureAgentDir

beforeAll(async () => {
  mock = await startMockProvider({ [MODEL]: sse([...textChunks('ok'), finishChunk('stop')]) })
  agentDir = await loadFixtureAgentDir({
    modelsJson: {
      providers: {
        'groq': { baseUrl: `${mock.origin}/v1`, apiKey: FIRST_KEY },
        'groq-2': { baseUrl: `${mock.origin}/v1` }
      }
    },
    authJson: { 'groq-2': { type: 'api_key', key: SECOND_KEY } }
  })
})

afterEach(() => {
  clearAllQuotas()
})

afterAll(async () => {
  vi.unstubAllEnvs()
  await mock.close()
  agentDir.remove()
})

/**
 * Records a login's 5-hour quota window, as its last response's headers would carry it.
 *
 * @param login - the login
 * @param used - the share used
 */
function quotaOf(login: string, used: number): void {
  recordQuota(
    login,
    new Headers({
      'anthropic-ratelimit-unified-5h-utilization': String(used),
      'anthropic-ratelimit-unified-5h-reset': AN_HOUR_FROM_NOW
    })
  )
}

/**
 * Sends one chat request for the model, and reads which login it reached and which one the
 * switchboard list would call next.
 *
 * @returns the key the provider got, `x_pi.login`, and the list's `routing.next.login`
 */
async function route(): Promise<{ key: unknown; login: unknown; next: unknown }> {
  const app = createApp(testConfig(), fileConfigReader)
  const before = mock.requests.length
  const answer = await jsonBody(
    await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: MODEL, messages: [{ role: 'user', content: 'Say ok' }] })
    })
  )
  const listed = await jsonBody(await app.request('/v1/switchboard/models'))
  const data: unknown[] = isRecord(listed) && Array.isArray(listed['data']) ? listed['data'] : []
  const entry = data.find((model) => isRecord(model) && model['id'] === MODEL)
  const routing = isRecord(entry) && isRecord(entry['routing']) ? entry['routing'] : {}
  return {
    key: mock.requests[before]?.headers.authorization?.replace('Bearer ', ''),
    login: isRecord(answer) && isRecord(answer['x_pi']) ? answer['x_pi']['login'] : undefined,
    next: isRecord(routing['next']) ? routing['next']['login'] : undefined
  }
}

describe('routing.logins.strategy', () => {
  // Catches `most-left` ignored end to end: the second login, with more left, is called first
  // though the configured order puts it second, the response names it, and the preview agrees.
  test('most-left calls the login with more quota left first', async () => {
    writeProxyConfig(agentDir.path, { routing: { logins: { strategy: 'most-left' } } })
    quotaOf('groq', 0.9)
    quotaOf('groq-2', 0.1)

    expect(await route()).toEqual({ key: SECOND_KEY, login: 'groq-2', next: 'groq-2' })
  })

  // Catches the default changing: with the strategy left out, the configured order stands.
  test('the default keeps the configured order', async () => {
    writeProxyConfig(agentDir.path, {})
    quotaOf('groq', 0.9)
    quotaOf('groq-2', 0.1)

    expect(await route()).toEqual({ key: FIRST_KEY, login: 'groq', next: 'groq' })
  })
})
