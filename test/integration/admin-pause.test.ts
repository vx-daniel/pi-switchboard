/**
 * An editor pauses a login for 15 minutes, an hour or four hours (#432): the pause starts a
 * cooldown routing honours, ends by itself at its time or at the operator's word, and is recorded
 * in the activity store. A viewer, another length, or an unknown login is refused. The clock is
 * faked, so the pause's end and routing's reading of it move together.
 */

import { activeCooldowns, clearAllCooldowns } from '@proxy/pi/cooldowns'
import { clearLoginHealth } from '@proxy/pi/login-health'
import { createApp } from '@proxy/server/app'
import { fileConfigReader } from '@proxy/server/routes'
import { isRecord } from '@proxy/utils/guards'
import type { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

import { adminApp, adminRequest, type TestRole } from '../fixtures/admin-app'
import { type FixtureAgentDir, loadFixtureAgentDir, writeProxyConfig } from '../fixtures/agent-dir'
import {
  finishChunk,
  type MockProvider,
  sse,
  startMockProvider,
  textChunks
} from '../fixtures/mock-provider'
import { jsonBody, testConfig } from '../helpers'

/** The paused login's key, and the other login's, which a pause sends requests to. */
const PAUSED_KEY = 'notarealsecret-paused-login-key'
const OTHER_KEY = 'notarealsecret-other-login-key'
/** One of pi's built-in Groq models: both logins serve it. */
const MODEL = 'qwen/qwen3.8-27b'
/** A minute, in milliseconds. */
const MINUTE_MS = 60_000
/**
 * The moment the fake clock starts at: now, since the session cookie is checked against the real
 * clock, so the faked one must not sit far from it.
 */
const START = Date.now()
/** A short answer both logins give. */
const ANSWER = sse([...textChunks('ok'), finishChunk('stop')])

let mock: MockProvider
let agentDir: FixtureAgentDir
let app: Hono

beforeAll(async () => {
  mock = await startMockProvider({ [MODEL]: ANSWER })
  agentDir = await loadFixtureAgentDir({
    modelsJson: {
      providers: {
        'groq': { baseUrl: `${mock.origin}/v1`, apiKey: PAUSED_KEY },
        'groq-2': { baseUrl: `${mock.origin}/v1` }
      }
    },
    authJson: { 'groq-2': { type: 'api_key', key: OTHER_KEY } }
  })
  // The app reads the clock on each request: `Date.now` captured here would be the real one.
  app = adminApp({}, () => Date.now())
})

afterAll(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  await mock.close()
  agentDir.remove()
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START)
  clearAllCooldowns()
  clearLoginHealth()
  writeProxyConfig(agentDir.path, {})
})

/**
 * Sends an editor's request, unless another role is named.
 *
 * @param role - the operator's role
 * @param method - the HTTP method
 * @param path - the path under `/admin/api`
 * @param body - what is sent, if anything
 * @returns the response
 */
function send(
  role: TestRole,
  method: 'DELETE' | 'GET' | 'POST',
  path: string,
  body?: unknown
): Promise<Response> {
  return adminRequest(app, { method, path, role, body })
}

/**
 * Sends one chat request for the model and reads which login served it.
 *
 * @returns the status and the login that answered, when the body names one
 */
async function askLogin(): Promise<{ status: number; login: unknown }> {
  const response = await createApp(testConfig(), fileConfigReader).request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, messages: [{ role: 'user', content: 'Say ok' }] })
  })
  const body = await jsonBody(response)
  const xPi = isRecord(body) ? body['x_pi'] : undefined
  return { status: response.status, login: isRecord(xPi) ? xPi['login'] : undefined }
}

/**
 * Reads the activity record's newest entry.
 *
 * @returns the entry, or `undefined` when there is none
 */
async function newestActivity(): Promise<unknown> {
  const body = await jsonBody(await send('viewer', 'GET', '/activity?limit=1'))
  const entries = isRecord(body) ? body['entries'] : undefined
  return Array.isArray(entries) ? entries[0] : undefined
}

describe('pausing a login', () => {
  // Catches a pause of the wrong length, one not ending at its time, or one that is not the
  // operator's: each of the three lengths starts a pause that says who paused it.
  test.each([15, 60, 240])('starts a %i-minute pause, by the editor', async (minutes) => {
    const response = await send('editor', 'POST', '/logins/groq/pause', { minutes })

    expect(response.status).toBe(200)
    expect(activeCooldowns()).toEqual([
      expect.objectContaining({
        provider: 'groq',
        reason: 'paused',
        source: 'operator',
        by: 'alice',
        since: START,
        until: START + minutes * MINUTE_MS
      })
    ])
  })

  // Catches a pause refused for a length the console doesn't offer, or refused with a code that
  // doesn't name it, or a refused one still starting a cooldown.
  test.each([30, 0, 1440, -15, 15.5])('refuses a %s-minute pause', async (minutes) => {
    const response = await send('editor', 'POST', '/logins/groq/pause', { minutes })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: { code: 'invalid_duration' } })
    expect(activeCooldowns()).toEqual([])
  })

  // Catches a pause given as text, or with no length, started on a guess.
  test.each([{ minutes: '15' }, {}])('refuses a body of %j with invalid_body', async (body) => {
    const response = await send('editor', 'POST', '/logins/groq/pause', body)

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: { code: 'invalid_body' } })
    expect(activeCooldowns()).toEqual([])
  })

  // Catches a viewer able to pause a login: the editor-only rule is the middleware's, and a pause
  // must go through it like every other write.
  test("refuses a viewer's pause", async () => {
    const response = await send('viewer', 'POST', '/logins/groq/pause', { minutes: 15 })

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ error: { code: 'editor_only' } })
    expect(activeCooldowns()).toEqual([])
  })

  // Catches a pause started for a login pi has no credential for, so a typo starts a cooldown
  // nothing routes by.
  test('refuses a login pi does not have', async () => {
    const response = await send('editor', 'POST', '/logins/groq-9/pause', { minutes: 15 })

    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ error: { code: 'unknown_login' } })
    expect(activeCooldowns()).toEqual([])
  })

  // Catches a pause that is recorded with the wrong actor, target, or end time, or not recorded at
  // all: the record says who paused which login, and until when.
  test('is recorded in the activity record with its end time', async () => {
    await send('editor', 'POST', '/logins/groq/pause', { minutes: 60 })

    expect(await newestActivity()).toMatchObject({
      actor: 'alice',
      surface: 'web',
      action: 'login.pause',
      target: 'groq',
      after: new Date(START + 60 * MINUTE_MS).toISOString()
    })
  })

  // Catches a pause the routing skips not honoured: the request goes to the paused login's next
  // login, and the skip is named in `x_pi.attempts` with the reason paused.
  test('routes requests to the next login until it ends', async () => {
    await send('editor', 'POST', '/logins/groq/pause', { minutes: 15 })

    expect(await askLogin()).toEqual({ status: 200, login: 'groq-2' })
    vi.setSystemTime(START + 14 * MINUTE_MS)
    expect(await askLogin()).toEqual({ status: 200, login: 'groq-2' })
  })

  // Catches a pause that never ends by itself: at its time the login is routed to again, with
  // nobody ending it.
  test('ends by itself at its time', async () => {
    await send('editor', 'POST', '/logins/groq/pause', { minutes: 15 })

    vi.setSystemTime(START + 15 * MINUTE_MS)

    expect(activeCooldowns()).toEqual([])
    expect(await askLogin()).toEqual({ status: 200, login: 'groq' })
  })

  // Catches "end now" not ending a pause: the operator's end-now clears it, and routing calls the
  // login again at once.
  test('is ended at once by end now', async () => {
    await send('editor', 'POST', '/logins/groq/pause', { minutes: 240 })

    const ended = await send('editor', 'DELETE', '/cooldowns?provider=groq')

    expect(await ended.json()).toMatchObject({
      ended: [expect.objectContaining({ provider: 'groq', reason: 'paused' })]
    })
    expect(await askLogin()).toEqual({ status: 200, login: 'groq' })
  })

  // Catches the API listener's end-now ending an editor's pause, which no activity record would
  // see: that route leaves pauses in place, while the 429 cooldowns it names still end (#464
  // review).
  test("is left in place by the API listener's end-now", async () => {
    await send('editor', 'POST', '/logins/groq/pause', { minutes: 240 })

    const response = await createApp(testConfig(), fileConfigReader).request(
      '/v1/switchboard/cooldowns?provider=groq',
      { method: 'DELETE' }
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ data: [] })
    expect(activeCooldowns()).toEqual([expect.objectContaining({ reason: 'paused' })])
  })
})
