/**
 * The admin UI's login test (#431) against the mock provider: an editor tests a login with one
 * 1-token completion of its cheapest model, as the chat route serves a request. It passes, a 401
 * is `auth`, a 429 is `rate_limit`, a repeat within a minute is refused, a viewer is refused, and
 * neither the reply nor the credential reaches the answer, the log or the activity record. The
 * login's quota is read from the test's response headers, and the Accounts read shows the result.
 */

import { resetSync } from '@logtape/logtape'
import { configureLogging } from '@proxy/logging'
import { clearLoginHealth, loginHealth } from '@proxy/pi/login-health'
import { clearLoginTests } from '@proxy/pi/login-tests'
import { isRecord } from '@proxy/utils/guards'
import type { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vite-plus/test'

import { adminApp, type AdminCall, adminRequest } from '../fixtures/admin-app'
import { type FixtureAgentDir, loadFixtureAgentDir, writeProxyConfig } from '../fixtures/agent-dir'
import {
  finishChunk,
  httpError,
  type MockProvider,
  sse,
  startMockProvider,
  textChunks
} from '../fixtures/mock-provider'

/** The reply a passing model gives: it must reach neither the answer nor the log. */
const REPLY_TEXT = 'notarealreply-the-model-said-this'
/** The keys each login is given: none may reach the answer or the log. */
const PASS_KEY = 'notarealsecret-pass-login-key'
const DEAD_KEY = 'notarealsecret-dead-login-key'
const BUSY_KEY = 'notarealsecret-busy-login-key'
/** The quota a passing model's response reports: a 5-hour window, a quarter used. */
const QUOTA_HEADERS = {
  'anthropic-ratelimit-unified-5h-utilization': '0.25',
  'anthropic-ratelimit-unified-5h-reset': String(Math.floor(Date.now() / 1000) + 3600),
  'anthropic-ratelimit-unified-5h-status': 'allowed'
}
/** A passing model's answer, with the quota headers. */
const ANSWER = sse([...textChunks(REPLY_TEXT), finishChunk('stop')], { headers: QUOTA_HEADERS })
/** The provider's refusal of a dead key, and of a busy one. */
const UNAUTHORIZED = httpError(401, {
  error: { message: 'Invalid API key', type: 'invalid_request_error' }
})
const RATE_LIMITED = httpError(429, {
  error: { message: 'Rate limit reached for requests', type: 'rate_limit_error' }
})
/** The 1-token test's answer, from the admin route's JSON. */
interface TestAnswer {
  readonly model: string
  readonly ok: boolean
  readonly failure: string | null
  readonly code: string | null
  readonly durationMs: number
  readonly testedAt: number
}

let mock: MockProvider
let agentDir: FixtureAgentDir
let app: Hono
let lines: string[]

beforeAll(async () => {
  mock = await startMockProvider({
    'cheap-mock': ANSWER,
    'dear-mock': ANSWER,
    'dead-mock': UNAUTHORIZED,
    'busy-mock': RATE_LIMITED
  })
  agentDir = await loadFixtureAgentDir({
    modelsJson: {
      providers: {
        // Two models: the test must call the cheaper one, `cheap-mock`.
        pass: {
          baseUrl: `${mock.origin}/v1`,
          api: 'openai-completions',
          apiKey: PASS_KEY,
          models: [
            { id: 'dear-mock', cost: { input: 5, output: 5, cacheRead: 0, cacheWrite: 0 } },
            { id: 'cheap-mock', cost: { input: 0.1, output: 0.1, cacheRead: 0, cacheWrite: 0 } }
          ]
        },
        dead: {
          baseUrl: `${mock.origin}/v1`,
          api: 'openai-completions',
          apiKey: DEAD_KEY,
          models: [{ id: 'dead-mock' }]
        },
        busy: {
          baseUrl: `${mock.origin}/v1`,
          api: 'openai-completions',
          apiKey: BUSY_KEY,
          models: [{ id: 'busy-mock' }]
        }
      }
    }
  })
  app = adminApp()
})

afterAll(async () => {
  await mock.close()
  agentDir.remove()
})

beforeEach(() => {
  clearLoginTests()
  clearLoginHealth()
  writeProxyConfig(agentDir.path, {})
  lines = []
  configureLogging({ level: 'info', format: 'json', write: (line) => lines.push(line) })
})

afterEach(() => {
  resetSync()
})

/**
 * Sends a request as the admin page does, as an editor unless another role is named.
 *
 * @param call - the method, path and body, and the role when not an editor
 * @returns the response
 */
function send(
  call: Omit<AdminCall, 'role'> & { readonly role?: AdminCall['role'] }
): Promise<Response> {
  return adminRequest(app, { role: 'editor', ...call })
}

/**
 * Tests a login as an editor.
 *
 * @param login - the login
 * @returns the response
 */
function test1(login: string): Promise<Response> {
  return send({ method: 'POST', path: `/logins/${login}/test` })
}

/**
 * Reads the body the mock received for its n-th request: the test's own request.
 *
 * @param index - which request, from the first
 * @returns the body, as parsed
 */
function requestBody(index: number): Record<string, unknown> {
  const body: unknown = mock.requests[index]?.body
  return isRecord(body) ? body : {}
}

describe('the admin UI tests a login', () => {
  // Catches a test that calls a login's dearer model, or that asks for more than one token.
  test('passes on the cheapest model with one token', async () => {
    const response = await test1('pass')
    const answer = (await response.json()) as TestAnswer

    expect(response.status).toBe(200)
    expect(answer).toMatchObject({
      model: 'pass/cheap-mock',
      ok: true,
      failure: null,
      code: null
    })
    const last = mock.requests.length - 1
    expect(requestBody(last)).toMatchObject({ model: 'cheap-mock' })
    expect(requestBody(last)).toMatchObject({ max_completion_tokens: 1 })
  })

  // Catches a 401 classed as anything but `auth`, which routing's fallback would not move past.
  test('classes a refused key as auth', async () => {
    const answer = (await (await test1('dead')).json()) as TestAnswer

    expect(answer).toMatchObject({ ok: false, failure: 'auth', model: 'dead/dead-mock' })
  })

  // Catches a 429 classed as anything but `rate_limit`, which routing's fallback names.
  test('classes a rate limit as rate_limit', async () => {
    const answer = (await (await test1('busy')).json()) as TestAnswer

    expect(answer).toMatchObject({ ok: false, failure: 'rate_limit', model: 'busy/busy-mock' })
  })

  // Catches a second test inside a minute being run: it would spend a call and reset the result.
  test('refuses a repeat within a minute, and says when it may run again', async () => {
    await test1('pass')
    const calls = mock.requests.length
    const response = await test1('pass')
    const body: unknown = await response.json()

    expect(response.status).toBe(429)
    expect(body).toMatchObject({ error: { code: 'test_too_soon' } })
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(mock.requests.length).toBe(calls)
  })

  // Catches the reply or the key reaching the answer or the log: the answer is pass/fail and time.
  test('keeps the reply and the credential out of the answer and the log', async () => {
    const answer = await (await test1('pass')).text()
    const logged = lines.join('\n')

    expect(answer).not.toContain(REPLY_TEXT)
    expect(answer).not.toContain(PASS_KEY)
    expect(logged).not.toContain(REPLY_TEXT)
    expect(logged).not.toContain(PASS_KEY)
    expect(logged).toContain('pass/cheap-mock')
  })

  // Catches a viewer able to make the provider call: every write is an editor's.
  test('refuses a viewer without calling the provider', async () => {
    const calls = mock.requests.length
    const response = await send({ method: 'POST', path: '/logins/busy/test', role: 'viewer' })

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ error: { code: 'editor_only' } })
    expect(mock.requests.length).toBe(calls)
  })

  // Catches a test of a name that is no login reaching the provider or answering as a test.
  test('answers an unknown login with 404', async () => {
    const response = await test1('nobody')

    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ error: { code: 'unknown_login' } })
  })

  // Catches a test that records nothing, or that records the reply, in the activity record.
  test('records the test and its result in the activity store', async () => {
    await test1('pass')
    const page = (await (
      await adminRequest(app, { method: 'GET', path: '/activity', role: 'viewer' })
    ).json()) as {
      entries: { action: string; target: string; actor: string; surface: string; after: string }[]
    }
    const entry = page.entries.find((each) => each.action === 'login.test')

    expect(entry).toMatchObject({ actor: 'alice', surface: 'web', target: 'pass' })
    expect(entry?.after).toMatch(/^pass in \d+ ms$/u)
    expect(JSON.stringify(page)).not.toContain(REPLY_TEXT)
  })

  // Catches a login's test not shown on the Accounts read, or kept past a restart.
  test('shows the last test and its quota on the Accounts read, and forgets the test on a restart', async () => {
    await test1('pass')
    const accountsOf = async (): Promise<Record<string, unknown>[]> => {
      const response = await adminRequest(app, { method: 'GET', path: '/accounts', role: 'viewer' })
      return (await response.json()) as Record<string, unknown>[]
    }
    const pass = (await accountsOf()).find((account) => account['provider'] === 'pass')

    expect(pass?.['lastTest']).toMatchObject({ ok: true, model: 'pass/cheap-mock' })
    expect(pass?.['quota']).toMatchObject({
      observedAt: expect.any(Number),
      windows: [expect.objectContaining({ name: '5h', used: 0.25 })]
    })

    clearLoginTests()
    const after = (await accountsOf()).find((account) => account['provider'] === 'pass')
    expect(after?.['lastTest']).toBeNull()
  })

  // Catches a test that calls a model the operator hid: with the cheap model left out of the
  // exposure, the test runs on the dearer exposed one, and says it is exposed (#461 review).
  test('runs on the cheapest exposed model, not a hidden cheaper one', async () => {
    writeProxyConfig(agentDir.path, {
      modelExposureMode: 'custom',
      customModels: ['pass/dear-mock', 'dead/dead-mock']
    })

    const answer = (await (await test1('pass')).json()) as TestAnswer & { exposed: boolean }

    expect(answer).toMatchObject({ ok: true, model: 'pass/dear-mock', exposed: true })
  })

  // Catches a login whose models are all hidden refused or reported as exposed: it runs on its
  // cheapest available model, and the result says that model is not exposed.
  test('falls back to an available model when the login exposes none, and says so', async () => {
    writeProxyConfig(agentDir.path, {
      modelExposureMode: 'custom',
      customModels: ['dead/dead-mock']
    })

    const answer = (await (await test1('pass')).json()) as TestAnswer & { exposed: boolean }

    expect(answer).toMatchObject({ model: 'pass/cheap-mock', exposed: false })
  })

  // Catches a test that proves a credential refused while the login still reads as working: an
  // `auth` failure marks the credential failing, as a request's does (#461 review).
  test('marks the credential failing after an auth failure', async () => {
    await test1('dead')

    expect(loginHealth('dead').status).toBe('failing')
  })
})
