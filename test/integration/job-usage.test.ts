/**
 * `GET /v1/switchboard/jobs/{job}/usage` (#403), end to end: two chat requests tagged with a job
 * key, the first login rate limited and the second answering, recorded to the stats file and read
 * back by the route. Proxy auth is on, as a job is only counted then.
 */

import { clearAllCooldowns } from '@proxy/pi/cooldowns'
import { createApp } from '@proxy/server/app'
import { fileConfigReader } from '@proxy/server/routes'
import { recordStatsToFile } from '@proxy/stats/recorder'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

import { type FixtureAgentDir, loadFixtureAgentDir, writeProxyConfig } from '../fixtures/agent-dir'
import {
  finishChunk,
  httpError,
  type MockProvider,
  type MockReply,
  sse,
  startMockProvider,
  textChunks
} from '../fixtures/mock-provider'
import { jsonBody, testConfig } from '../helpers'

/** The proxy's token: with proxy auth on, the client's `Authorization` and a job are counted. */
const TOKEN = 'notarealsecret-proxy-token'
/** The first login's key, set in models.json as pi's own `groq` provider allows. */
const FIRST_KEY = 'notarealsecret-first-login-key'
/** The second login's key, stored in pi's auth.json under the copy's ID, as a login would. */
const SECOND_KEY = 'notarealsecret-second-login-key'
/** One of pi's built-in Groq models: the logins share the built-in catalog. */
const MODEL = 'qwen/qwen3.8-27b'
/** The job key of a j5 job (#403), as the client sends it in `X-Switchboard-Job`. */
const JOB = 'Viaanix/number-5:JOB#build#build#613#abc123'
/** The job usage route for {@link JOB}, which the path names URL-encoded. */
const JOB_USAGE_PATH = `/v1/switchboard/jobs/${encodeURIComponent(JOB)}/usage`
/** The proxy's config with stats on and proxy auth on, as a deployed proxy runs it. */
const CONFIG = {
  ...testConfig(),
  statsEnabled: true,
  proxyAuth: { kind: 'token' as const, token: TOKEN }
}

/** A 429 as OpenAI sends it. */
const RATE_LIMITED = httpError(429, {
  error: { message: 'Rate limit reached', type: 'rate_limit_error' }
})
/** A short answer that reports 12 prompt and 7 completion tokens. */
const ANSWER = sse([
  ...textChunks('ok'),
  finishChunk('stop', { prompt_tokens: 12, completion_tokens: 7 })
])

/**
 * Answers by the key the request carries: the first login is rate limited, any other answers.
 *
 * @param response - the response to write
 * @param request - the request, whose `Authorization` names the login
 */
const byLogin: MockReply = (response, request) =>
  request.headers.authorization === `Bearer ${FIRST_KEY}`
    ? RATE_LIMITED(response, request)
    : ANSWER(response, request)

let mock: MockProvider
let agentDir: FixtureAgentDir
let stopRecording: (() => void) | undefined

beforeAll(async () => {
  mock = await startMockProvider({ [MODEL]: byLogin })
  agentDir = await loadFixtureAgentDir({
    modelsJson: {
      providers: {
        'groq': { baseUrl: `${mock.origin}/v1`, apiKey: FIRST_KEY },
        'groq-2': { baseUrl: `${mock.origin}/v1` }
      }
    },
    authJson: { 'groq-2': { type: 'api_key', key: SECOND_KEY } }
  })
  writeProxyConfig(agentDir.path, {})
  clearAllCooldowns()
  stopRecording = recordStatsToFile()
  // Two requests under the job: the first login is rate limited and the second answers; the
  // second request goes to the second login while the first cools down.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await createApp(CONFIG, fileConfigReader).request('/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${TOKEN}`,
        'X-Switchboard-Job': JOB
      },
      body: JSON.stringify({
        model: MODEL,
        messages: [{ role: 'user', content: 'Say ok' }]
      })
    })
    await response.text()
  }
  // Writes what the recorder holds and closes the file, so the route reads every row.
  stopRecording?.()
})

beforeEach(() => {
  clearAllCooldowns()
})

afterAll(async () => {
  vi.unstubAllEnvs()
  await mock.close()
  agentDir.remove()
})

/**
 * Reads a job usage route answer through the proxy, with the proxy's token.
 *
 * @param path - the route's path
 * @param config - the proxy's config
 * @returns the status and the parsed body
 */
async function readJobUsage(
  path: string,
  config = CONFIG
): Promise<{ status: number; body: unknown }> {
  const response = await createApp(config, fileConfigReader).request(path, {
    headers: { Authorization: `Bearer ${TOKEN}` }
  })
  return { status: response.status, body: await jsonBody(response) }
}

describe('GET /v1/switchboard/jobs/{job}/usage', () => {
  // Catches a job's calls not joining its key: a login missing, the 429 not counted as a rate
  // limit, tokens dropped, or the logins not listed in order. The job key carries `/`, `#` and `:`,
  // so the path must decode it.
  test('lists each login the job used, with its 429 and tokens', async () => {
    const answer = await readJobUsage(JOB_USAGE_PATH)

    expect(answer.status).toBe(200)
    expect(answer.body).toMatchObject({
      object: 'switchboard.job_usage',
      job: JOB,
      logins: [
        {
          login: 'groq',
          model: `groq/${MODEL}`,
          attempts: 1,
          failures: 1,
          rate_limited: 1,
          input_tokens: 0,
          output_tokens: 0
        },
        {
          login: 'groq-2',
          model: `groq/${MODEL}`,
          attempts: 2,
          failures: 0,
          rate_limited: 0,
          input_tokens: 24,
          output_tokens: 14
        }
      ]
    })
  })

  // Catches a job the stats never saw answering as if it had calls: nothing should be invented
  // for a key with no rows, and the route must say so rather than send an empty usage body.
  test('answers 404 for a job the stats hold no rows for', async () => {
    const answer = await readJobUsage(
      `/v1/switchboard/jobs/${encodeURIComponent('JOB#unknown')}/usage`
    )

    expect(answer.status).toBe(404)
    expect(answer.body).toMatchObject({ error: { type: 'invalid_request_error', param: 'job' } })
  })

  // Catches a malformed key passed through to the stats (where it could match nothing, or a row
  // that a client names by a control character): it must be refused, naming the parameter.
  test('answers 400 naming the parameter for a key that is not one', async () => {
    const answer = await readJobUsage(
      `/v1/switchboard/jobs/${encodeURIComponent('-leading dash')}/usage`
    )

    expect(answer.status).toBe(400)
    expect(answer.body).toMatchObject({ error: { type: 'invalid_request_error', param: 'job' } })
  })

  // Catches the route answering with rows when stats are off (`--no-stats`): it must say stats are
  // off, as the usage route does, rather than read a file the proxy does not keep.
  test('answers 503 when stats are off, as the usage route does', async () => {
    const answer = await readJobUsage(JOB_USAGE_PATH, { ...CONFIG, statsEnabled: false })

    expect(answer.status).toBe(503)
    expect(answer.body).toMatchObject({ error: { code: 'stats_unavailable' } })
  })
})
