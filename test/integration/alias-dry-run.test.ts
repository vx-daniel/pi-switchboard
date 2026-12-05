/**
 * The Router page's dry run (#441) against what a request does: with a login paused and another
 * held below its reserve, the dry run's order and skips are the ones a real request makes, read
 * from the request's `x_pi.attempts` and from the upstream calls the mock received.
 */

import { clearAllCooldowns } from '@proxy/pi/cooldowns'
import { clearAllQuotas, recordQuota } from '@proxy/pi/quota'
import { createApp } from '@proxy/server/app'
import { fileConfigReader } from '@proxy/server/routes'
import { isRecord } from '@proxy/utils/guards'
import type { Hono } from 'hono'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi
} from 'vite-plus/test'

import { adminApp, adminRequest } from '../fixtures/admin-app'
import { type FixtureAgentDir, loadFixtureAgentDir, writeProxyConfig } from '../fixtures/agent-dir'
import {
  finishChunk,
  type MockProvider,
  sse,
  startMockProvider,
  textChunks
} from '../fixtures/mock-provider'
import { jsonBody, testConfig } from '../helpers'

/** One of pi's built-in Groq models: all three logins serve it. */
const MODEL = 'qwen/qwen3.8-27b'
/** The alias a client names. */
const ALIAS = 'pair'
/** The keys of the three logins: the one answering the request is the third. */
const KEYS = {
  'groq': 'notarealsecret-dry-run-first-key',
  'groq-2': 'notarealsecret-dry-run-second-key',
  'groq-3': 'notarealsecret-dry-run-third-key'
} as const
/** A short answer the mock gives. */
const ANSWER = sse([...textChunks('ok'), finishChunk('stop')])
/** Seconds in a minute, for the pause's length. */
const PAUSE_MINUTES = 15

let mock: MockProvider
let agentDir: FixtureAgentDir
let app: Hono

beforeAll(async () => {
  mock = await startMockProvider({ [MODEL]: ANSWER })
  agentDir = await loadFixtureAgentDir({
    modelsJson: {
      providers: {
        'groq': { baseUrl: `${mock.origin}/v1`, apiKey: KEYS.groq },
        'groq-2': { baseUrl: `${mock.origin}/v1` },
        'groq-3': { baseUrl: `${mock.origin}/v1` }
      }
    },
    authJson: {
      'groq-2': { type: 'api_key', key: KEYS['groq-2'] },
      'groq-3': { type: 'api_key', key: KEYS['groq-3'] }
    }
  })
  app = adminApp()
})

afterAll(async () => {
  vi.unstubAllEnvs()
  await mock.close()
  agentDir.remove()
})

beforeEach(() => {
  writeProxyConfig(agentDir.path, {
    aliases: { [ALIAS]: { targets: [`groq/${MODEL}`], fallbackOn: [] } },
    routing: { reserve: { 'groq-2': 0.2 } }
  })
})

afterEach(() => {
  clearAllCooldowns()
  clearAllQuotas()
})

/**
 * Reads the dry run of the alias, as the Router page does.
 *
 * @returns the status and the body
 */
async function dryRun(): Promise<{ status: number; body: unknown }> {
  const response = await adminRequest(app, {
    method: 'GET',
    path: `/aliases/${ALIAS}/dry-run`,
    role: 'viewer'
  })
  return { status: response.status, body: await jsonBody(response) }
}

/**
 * Sends one chat request for the alias, through the proxy as deployed.
 *
 * @returns the status and the body
 */
async function ask(): Promise<{ status: number; body: unknown }> {
  const response = await createApp(testConfig(), fileConfigReader).request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: ALIAS, messages: [{ role: 'user', content: 'Say ok' }] })
  })
  return { status: response.status, body: await jsonBody(response) }
}

describe('the Router dry run', () => {
  // Catches a dry run whose order or skips differ from a request's: the paused first login and
  // the reserve-held second one are passed over, the third is called, and the dry run says so
  // before the request is made, with the same skip reasons `x_pi.attempts` lists.
  test('matches the logins a request passes over and calls', async () => {
    const sentBefore = mock.requests.length
    await adminRequest(app, {
      method: 'POST',
      path: '/logins/groq/pause',
      role: 'editor',
      body: { minutes: PAUSE_MINUTES }
    })
    recordQuota(
      'groq-2',
      new Headers({
        'anthropic-ratelimit-unified-5h-utilization': '0.95',
        'anthropic-ratelimit-unified-5h-reset': String(Math.ceil(Date.now() / 1000) + 3600)
      })
    )

    const planned = await dryRun()
    const answer = await ask()

    const target =
      isRecord(planned.body) && Array.isArray(planned.body['targets'])
        ? planned.body['targets'][0]
        : undefined
    const rows = isRecord(target) && Array.isArray(target['rows']) ? target['rows'] : []
    const skippedByDryRun = rows.filter((row) => isRecord(row) && row['eligible'] === false)
    expect(planned.body).toMatchObject({
      next: { model: `groq/${MODEL}`, login: 'groq-3' }
    })
    expect(skippedByDryRun).toEqual([
      expect.objectContaining({ login: 'groq', reason: 'paused' }),
      expect.objectContaining({ login: 'groq-2', reason: 'quota', until: null })
    ])
    expect(answer).toMatchObject({
      status: 200,
      body: {
        x_pi: {
          login: 'groq-3',
          attempts: [
            { model: `groq/${MODEL}`, login: 'groq', reason: 'paused', skipped: true },
            { model: `groq/${MODEL}`, login: 'groq-2', reason: 'quota', skipped: true }
          ]
        }
      }
    })
    // Only the login the dry run calls reached the upstream: the skipped two were never sent.
    expect(mock.requests.slice(sentBefore).map((sent) => sent.headers.authorization)).toEqual([
      `Bearer ${KEYS['groq-3']}`
    ])
  })

  // Catches a disabled login left out of the dry run, or shown as one a request could reach:
  // routing never calls it, and the dry run lists it last, skipped as disabled.
  test('lists a disabled login last, skipped as disabled', async () => {
    writeProxyConfig(agentDir.path, {
      aliases: { [ALIAS]: { targets: [`groq/${MODEL}`], fallbackOn: [] } },
      routing: { logins: { disabled: ['groq'] } }
    })

    const planned = await dryRun()

    expect(planned.body).toMatchObject({
      next: { login: 'groq-2' },
      targets: [
        {
          rows: [
            { login: 'groq-2', eligible: true },
            { login: 'groq-3', eligible: true },
            { login: 'groq', eligible: false, reason: 'disabled' }
          ]
        }
      ]
    })
  })

  // Catches a pause's end time reported as something other than the moment routing stops passing
  // the login over: the dry run's `until` is the pause's own end, in Unix seconds.
  test('reports the end of a pause as the time routing stops skipping the login', async () => {
    await adminRequest(app, {
      method: 'POST',
      path: '/logins/groq/pause',
      role: 'editor',
      body: { minutes: PAUSE_MINUTES }
    })

    const planned = await dryRun()
    const endsAt = Math.ceil((Date.now() + PAUSE_MINUTES * 60_000) / 1000)

    const rows = JSON.stringify(planned.body)
    expect(rows).toContain('"reason":"paused"')
    const until = Number(/"until":(\d+)/u.exec(rows)?.[1])
    expect(until).toBeGreaterThan(endsAt - 5)
    expect(until).toBeLessThanOrEqual(endsAt)
  })
})
