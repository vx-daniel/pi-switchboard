/**
 * A Bedrock throttle (#495), end to end through pi's own Converse adapter and the AWS SDK, against
 * the mock: pi reports it without a status ("Throttling error: Too many tokens, …"), the proxy
 * reads the status pi records beside the message, and the cooldown takes the response's
 * `retry-after` through pi's `onResponse` hook, as Bedrock's adapter takes no custom `fetch`.
 */

import { clearAllCooldowns } from '@proxy/pi/cooldowns'
import { createApp } from '@proxy/server/app'
import { fileConfigReader } from '@proxy/server/routes'
import { isRecord } from '@proxy/utils/guards'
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

import { type FixtureAgentDir, loadFixtureAgentDir, setAliases } from '../fixtures/agent-dir'
import {
  finishChunk,
  type MockProvider,
  type MockReply,
  sse,
  startMockProvider,
  textChunks
} from '../fixtures/mock-provider'
import { testConfig } from '../helpers'

/** Bedrock's fake API key, set in models.json as pi's own provider allows. */
const BEDROCK_KEY = 'notarealsecret-bedrock-key'
/** pi's built-in Ergo on Bedrock. */
const ERGO = 'global.amazon.ergo-1.0'
/** How long the throttle says to wait, in seconds: shorter than the 60 s default cooldown. */
const RETRY_AFTER_SECONDS = 30

let mock: MockProvider
let agentDir: FixtureAgentDir

/**
 * Answers as Bedrock throttles: 429, a `ThrottlingException` worded "Too many tokens", and a
 * `retry-after`.
 *
 * @param response - the mock's response
 */
const bedrockThrottle: MockReply = (response) => {
  response.writeHead(429, {
    'content-type': 'application/json',
    'x-amzn-errortype': 'ThrottlingException:http://internal.amazon.com/coral/com.amazon.bedrock/',
    'retry-after': String(RETRY_AFTER_SECONDS)
  })
  response.end(JSON.stringify({ message: 'Too many tokens, please wait before trying again.' }))
  return undefined
}

beforeAll(async () => {
  // The AWS SDK speaks HTTP/2 to Bedrock; the mock is HTTP/1.1, which pi's switch selects.
  vi.stubEnv('AWS_BEDROCK_FORCE_HTTP1', '1')
  mock = await startMockProvider({
    [ERGO]: bedrockThrottle,
    'answer-mock': sse([...textChunks('ok'), finishChunk('stop')])
  })
  agentDir = await loadFixtureAgentDir({
    modelsJson: {
      providers: {
        'amazon-bedrock': { baseUrl: mock.origin, apiKey: BEDROCK_KEY },
        'beta': { ...mock.provider(), models: [{ id: 'answer-mock' }] }
      }
    }
  })
})

beforeEach(() => {
  clearAllCooldowns()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-21T12:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
})

afterAll(async () => {
  vi.unstubAllEnvs()
  await mock.close()
  agentDir.remove()
})

/**
 * Sends one chat request.
 *
 * @param model - the request's `model`
 * @returns the response's status
 */
async function ask(model: string): Promise<number> {
  const response = await createApp(testConfig(), fileConfigReader).request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Say ok' }] })
  })
  return response.status
}

/**
 * Reads the active cooldowns `/healthz/models` lists.
 *
 * @returns the `cooldowns` list
 */
async function listedCooldowns(): Promise<unknown> {
  const response = await createApp(testConfig(), fileConfigReader).request('/healthz/models')
  const body: unknown = await response.json()
  return isRecord(body) ? body['cooldowns'] : undefined
}

describe('a Bedrock throttle', () => {
  // Catches a Bedrock throttle answered as a 502 provider failure (pi's message, "Throttling
  // error: Too many tokens, …", reports no status), which no `fallbackOn: rate_limit` moves on
  // from; and its wait going unread, as Bedrock takes no custom fetch: pi's `onResponse` hook
  // carries the response's `retry-after`, so the cooldown is the response's 30 s, not 60. Also
  // catches the AWS SDK retrying the throttle itself, 3 calls waiting out `retry-after` between
  // them, which the patch on pi-ai (patches/, earendil-works/pi#8681) turns off.
  test('is a rate limit, cooling the provider as long as the response says', async () => {
    setAliases(agentDir.path, {
      bchain: {
        targets: [`amazon-bedrock/${ERGO}`, 'beta/answer-mock'],
        fallbackOn: ['rate_limit']
      }
    })

    expect(await ask('bchain')).toBe(200)
    const bedrockCalls = mock.requests.filter((request) => request.path.includes('/converse'))
    expect(bedrockCalls).toHaveLength(1)
    expect(await listedCooldowns()).toEqual([
      expect.objectContaining({
        provider: 'amazon-bedrock',
        reason: 'rate_limit',
        source: 'response',
        secondsLeft: RETRY_AFTER_SECONDS
      })
    ])
  })
})
