/**
 * Cooldowns after rate limits (#68), end to end: a 429 cools its provider for as long as the
 * response says, a fallback chain that names `rate_limit` skips it meanwhile, and the state shows on
 * `/healthz/models` and `/v1/switchboard/models`. The proxy runs as deployed (its config file read
 * per request) through pi's OpenAI chat completions adapter against the mock provider.
 */

import type { AliasTarget } from '@proxy/config/schema'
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

import {
  type FixtureAgentDir,
  loadFixtureAgentDir,
  setAliases,
  writeProxyConfig
} from '../fixtures/agent-dir'
import { FAKE_CODEX_TOKEN } from '../fixtures/codex-token'
import {
  finishChunk,
  googleSse,
  type MockProvider,
  type MockReply,
  sse,
  startMockProvider,
  textChunks
} from '../fixtures/mock-provider'
import { testConfig } from '../helpers'

const MOCK_KEY = 'notarealsecret-mock-provider-key'
/** How long the rate-limited model says to wait, in seconds. */
const RETRY_AFTER_SECONDS = 30

let mock: MockProvider
let agentDir: FixtureAgentDir
/** Whether `limited-mock` answers 429 (true) or answers normally (false). */
let limiting = true

/**
 * Answers `status` with `retry-after` while {@link limiting}, else with an answer.
 *
 * @param status - the failure status: 429, 503 or 529
 * @param answer - the normal answer
 * @returns the reply
 */
function failingWith(status: number, answer: MockReply): MockReply {
  return (response, request) => {
    if (!limiting) return answer(response, request)
    response.writeHead(status, {
      'content-type': 'application/json',
      'retry-after': String(RETRY_AFTER_SECONDS)
    })
    // Google's SDK error has no status the proxy reads, so it classifies by the message's words.
    const message = status === 429 ? 'Rate limit reached' : 'The model is overloaded'
    response.end(JSON.stringify({ error: { message, type: 'upstream_error' } }))
    return undefined
  }
}

/** How long Codex's usage limit says to wait, in seconds. */
const CODEX_RESETS_IN_SECONDS = 3600

/**
 * Answers as Codex does when a ChatGPT plan's usage limit is reached: 429, the reset in the body
 * and no `retry-after` (the shape pi's adapter reads, `parseErrorResponse`).
 *
 * @param response - the mock's response
 */
const codexUsageLimit: MockReply = (response) => {
  response.writeHead(429, { 'content-type': 'application/json' })
  response.end(
    JSON.stringify({
      error: {
        type: 'usage_limit_reached',
        message: 'The usage limit has been reached',
        plan_type: 'plus',
        resets_in_seconds: CODEX_RESETS_IN_SECONDS
      }
    })
  )
  return undefined
}

/** A wait no client should retry within: a plan's weekly window, in seconds. */
const WEEKLY_RESET_SECONDS = 86_400

/**
 * Answers a 429 with no usage-limit wording, only a wait of a day: a usage limit by its length.
 *
 * @param response - the mock's response
 */
const weeklyLimit: MockReply = (response) => {
  response.writeHead(429, {
    'content-type': 'application/json',
    'retry-after': String(WEEKLY_RESET_SECONDS)
  })
  response.end(JSON.stringify({ error: { message: 'Rate limit reached', type: 'upstream_error' } }))
  return undefined
}

/** Bedrock's fake API key, set in models.json as pi's own provider allows. */
const BEDROCK_KEY = 'notarealsecret-bedrock-key'
/** pi's built-in Ergo on Bedrock. */
const ERGO = 'global.amazon.ergo-1.0'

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
  const answer = sse([...textChunks('ok'), finishChunk('stop')])
  mock = await startMockProvider({
    'limited-mock': failingWith(429, answer),
    'sibling-mock': answer,
    'answer-mock': answer,
    'limited-gemini': failingWith(429, googleSse('ok')),
    'unavailable-mock': failingWith(503, answer),
    'overloaded-mock': failingWith(529, answer),
    'steady-mock': answer,
    'limited-codex': codexUsageLimit,
    'weekly-mock': weeklyLimit,
    [ERGO]: bedrockThrottle
  })
  const provider = (models: string[]): Record<string, unknown> => ({
    baseUrl: `${mock.origin}/v1`,
    api: 'openai-completions',
    apiKey: MOCK_KEY,
    models: models.map((modelId) => ({ id: modelId }))
  })
  agentDir = await loadFixtureAgentDir({
    modelsJson: {
      providers: {
        'alpha': provider(['limited-mock', 'sibling-mock']),
        'beta': provider(['answer-mock']),
        'gamma': provider(['unavailable-mock', 'overloaded-mock', 'steady-mock']),
        'delta': provider(['weekly-mock']),
        'google': { ...mock.provider('google-generative-ai'), models: [{ id: 'limited-gemini' }] },
        'amazon-bedrock': { baseUrl: mock.origin, apiKey: BEDROCK_KEY },
        'codex': {
          baseUrl: mock.origin,
          api: 'openai-codex-responses',
          apiKey: FAKE_CODEX_TOKEN,
          models: [{ id: 'limited-codex' }]
        }
      }
    }
  })
})

beforeEach(() => {
  clearAllCooldowns()
  limiting = true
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
 * Sends one chat request and records which models the upstream was asked for.
 *
 * @param model - the request's `model`
 * @param headers - extra request headers
 * @returns the status, the parsed body, the response's headers, and the upstream models in call
 *   order
 */
async function ask(
  model: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: unknown; headers: Headers; upstream: unknown[] }> {
  const before = mock.requests.length
  const response = await createApp(testConfig(), fileConfigReader).request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Say ok' }] })
  })
  const body: unknown = await response.json()
  const upstream = mock.requests
    .slice(before)
    .map((request) => (isRecord(request.body) ? request.body['model'] : undefined))
  return { status: response.status, body, headers: response.headers, upstream }
}

/**
 * Reads the retry headers a response carries.
 *
 * @param headers - the response's headers
 * @returns `retry-after`, `retry-after-ms` and `x-should-retry`, `null` where absent
 */
function retryHeaders(headers: Headers): Record<string, string | null> {
  return {
    'retry-after': headers.get('retry-after'),
    'retry-after-ms': headers.get('retry-after-ms'),
    'x-should-retry': headers.get('x-should-retry')
  }
}

/**
 * Reads a GET route's JSON body.
 *
 * @param path - the route
 * @returns the body
 */
async function getJson(path: string): Promise<Record<string, unknown>> {
  const body: unknown = await (await createApp(testConfig(), fileConfigReader).request(path)).json()
  return isRecord(body) ? body : {}
}

const CHAIN: AliasTarget = {
  targets: ['alpha/limited-mock', 'beta/answer-mock'],
  fallbackOn: ['rate_limit']
}

describe('a 429 cools its provider down', () => {
  // Catches every request rediscovering a rate-limited provider: after the 429 says to wait 30 s,
  // the chain goes straight to the next model and reports the skip, until the time is up.
  test('a chain that names rate_limit skips it for as long as the response says', async () => {
    setAliases(agentDir.path, { chain: CHAIN })

    expect((await ask('chain')).upstream).toEqual(['limited-mock', 'answer-mock'])

    const skipping = await ask('chain')
    expect(skipping.upstream).toEqual(['answer-mock'])
    expect(skipping.body).toMatchObject({
      x_pi: { attempts: [{ model: 'alpha/limited-mock', reason: 'rate_limit', skipped: true }] }
    })

    vi.setSystemTime(new Date(Date.now() + RETRY_AFTER_SECONDS * 1000))
    limiting = false
    expect((await ask('chain')).upstream).toEqual(['limited-mock'])
  })

  // Catches a 429 cooling only its own model, when the account's limit covers the provider: the
  // provider's other model is skipped too.
  test("the provider's other models are skipped too", async () => {
    setAliases(agentDir.path, {
      chain: CHAIN,
      sibling: { targets: ['alpha/sibling-mock', 'beta/answer-mock'], fallbackOn: ['rate_limit'] }
    })
    await ask('chain')

    expect((await ask('sibling')).upstream).toEqual(['answer-mock'])
  })

  // Catches routing a request by a failure the configuration doesn't name (principle VI): a
  // request that names the model, and a chain without rate_limit, still call it.
  test('a request that names the model, or a chain that does not name rate_limit, still calls it', async () => {
    setAliases(agentDir.path, {
      chain: CHAIN,
      plain: { targets: ['alpha/limited-mock', 'beta/answer-mock'], fallbackOn: ['timeout'] }
    })
    await ask('chain')

    expect((await ask('limited-mock')).upstream).toEqual(['limited-mock'])
    expect((await ask('plain')).upstream).toEqual(['limited-mock'])
  })

  // Catches a cooldown invisible to the operator and to clients that pick models themselves:
  // /healthz/models lists it with the time left, /v1/switchboard/models marks each model under it.
  test('shows on /healthz/models and /v1/switchboard/models', async () => {
    setAliases(agentDir.path, { chain: CHAIN })
    await ask('chain')

    const health = await getJson('/healthz/models')
    expect(health['cooldowns']).toEqual([
      expect.objectContaining({
        scope: 'provider',
        provider: 'alpha',
        model: null,
        reason: 'rate_limit',
        secondsLeft: RETRY_AFTER_SECONDS,
        source: 'response'
      })
    ])
    const data = (await getJson('/v1/switchboard/models'))['data']
    const byId = new Map(
      (Array.isArray(data) ? data : []).map((listed: unknown) => [
        isRecord(listed) ? listed['id'] : listed,
        isRecord(listed) ? listed['cooldown'] : undefined
      ])
    )
    const until = Math.ceil(Date.now() / 1000) + RETRY_AFTER_SECONDS
    expect(byId.get('limited-mock')).toEqual({ reason: 'rate_limit', scope: 'provider', until })
    expect(byId.get('sibling-mock')).toEqual({ reason: 'rate_limit', scope: 'provider', until })
    expect(byId.get('answer-mock')).toBeNull()
  })
})

/**
 * Reads the active cooldowns `/healthz/models` lists.
 *
 * @returns the `cooldowns` list
 */
async function listedCooldowns(): Promise<unknown> {
  return (await getJson('/healthz/models'))['cooldowns']
}

describe('what does not cool the shared login', () => {
  // Catches a client's own key cooling the login every other client shares (fourth #181 review):
  // its 429 is about that key, so nothing is recorded, and the chain still calls the provider.
  test('a 429 on a request with its own upstream key', async () => {
    setAliases(agentDir.path, { chain: CHAIN })

    const own = await ask('chain', {
      'X-Switchboard-Upstream-Api-Key': 'notarealsecret-client-key'
    })

    expect(own.status).toBe(429)
    expect(await listedCooldowns()).toEqual([])
    expect((await ask('chain')).upstream).toEqual(['limited-mock', 'answer-mock'])
  })
})

describe("Google's adapter", () => {
  // Catches the capturing fetch passed to pi's Google adapter, which refuses any custom fetch and
  // would fail every Google call; without it, a 429 still cools the provider, for the default 60 s.
  test('cools down for the default time, as the proxy cannot read its response', async () => {
    setAliases(agentDir.path, {
      gchain: { targets: ['google/limited-gemini', 'beta/answer-mock'], fallbackOn: ['rate_limit'] }
    })

    expect((await ask('gchain')).status).toBe(200)
    expect(await listedCooldowns()).toEqual([
      expect.objectContaining({
        provider: 'google',
        reason: 'rate_limit',
        source: 'backoff',
        secondsLeft: 60
      })
    ])
  })
})

describe("Bedrock's adapter", () => {
  // Catches a Bedrock throttle answered as a 502 provider failure (pi's message, "Throttling
  // error: Too many tokens, …", reports no status), which no `fallbackOn: rate_limit` moves on
  // from; and its wait going unread, as Bedrock takes no custom fetch: pi's `onResponse` hook
  // carries the response's `retry-after`, so the cooldown is the response's 30 s, not 60. Also
  // catches the AWS SDK retrying the throttle itself, 3 calls waiting out `retry-after` between
  // them, which the patch on pi-ai (patches/, earendil-works/pi#8681) turns off.
  test('a throttle is a rate limit, cooling the provider as long as the response says', async () => {
    setAliases(agentDir.path, {
      bchain: {
        targets: [`amazon-bedrock/${ERGO}`, 'beta/answer-mock'],
        fallbackOn: ['rate_limit']
      }
    })
    const before = mock.requests.length

    expect((await ask('bchain')).status).toBe(200)
    const bedrockCalls = mock.requests
      .slice(before)
      .filter((request) => request.path.includes('/converse'))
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

describe('a 503 or 529 cools only its model', () => {
  // Catches an overload cooling the whole provider, when it is about one model: the chain skips
  // the overloaded model, while a chain starting at its sibling still calls the sibling.
  test.each([
    ['503', 'unavailable-mock'],
    ['529', 'overloaded-mock']
  ])('after a %s', async (_status, failing) => {
    setAliases(agentDir.path, {
      overload: { targets: [`gamma/${failing}`, 'beta/answer-mock'], fallbackOn: ['unavailable'] },
      sibling: { targets: ['gamma/steady-mock', 'beta/answer-mock'], fallbackOn: ['unavailable'] }
    })

    expect((await ask('overload')).upstream).toEqual([failing, 'answer-mock'])
    expect((await ask('overload')).upstream).toEqual(['answer-mock'])
    expect((await ask('sibling')).upstream).toEqual(['steady-mock'])
    expect(await listedCooldowns()).toEqual([
      expect.objectContaining({
        scope: 'model',
        provider: 'gamma',
        model: `gamma/${failing}`,
        reason: 'unavailable',
        secondsLeft: RETRY_AFTER_SECONDS,
        source: 'response'
      })
    ])
  })
})

describe('a Codex usage limit (#185)', () => {
  // Catches a Codex usage limit reaching the client as a 502 provider failure (pi throws it with
  // only its own wording, no status), or as a plain rate limit the client retries in seconds
  // (#199): it is OpenAI's insufficient_quota, with x-should-retry: false.
  test('answers 429 insufficient_quota, telling the client not to retry', async () => {
    setAliases(agentDir.path, {})

    const named = await ask('limited-codex')

    expect(named.status).toBe(429)
    expect(named.body).toMatchObject({
      error: { type: 'insufficient_quota', code: 'insufficient_quota' }
    })
    expect(retryHeaders(named.headers)).toEqual({
      'retry-after': null,
      'retry-after-ms': null,
      'x-should-retry': 'false'
    })
  })

  // Catches the proxy calling Codex over pi's WebSocket, where it sees no response: the 429 body's
  // resets_in_seconds then never reaches the cooldown, which falls back to the 60 s default.
  test('cools the provider for the reset Codex gives, read over SSE', async () => {
    setAliases(agentDir.path, {
      codexChain: {
        targets: ['codex/limited-codex', 'beta/answer-mock'],
        fallbackOn: ['rate_limit']
      }
    })
    const upgradesBefore = mock.upgrades

    expect((await ask('codexChain')).status).toBe(200)
    expect(mock.upgrades).toBe(upgradesBefore)
    expect(await listedCooldowns()).toEqual([
      expect.objectContaining({
        scope: 'provider',
        provider: 'codex',
        reason: 'rate_limit',
        source: 'response',
        secondsLeft: CODEX_RESETS_IN_SECONDS
      })
    ])
  })
})

describe('what a 429 tells the client (#199)', () => {
  // Catches the provider's wait dropped (the client retries in its own backoff, against a limit
  // still on), or a short limit answered as a usage limit the client then gives up on.
  test('a rate limit with a wait says when to retry', async () => {
    setAliases(agentDir.path, {})

    const named = await ask('alpha/limited-mock')

    expect(named.status).toBe(429)
    expect(named.body).toMatchObject({ error: { code: 'rate_limit' } })
    expect(retryHeaders(named.headers)).toEqual({
      'retry-after': String(RETRY_AFTER_SECONDS),
      'retry-after-ms': String(RETRY_AFTER_SECONDS * 1000),
      'x-should-retry': null
    })
  })

  // Catches a wait of a day passed on as retry-after, which a client honoring it sits out, or
  // answered as a rate limit the SDKs retry at once.
  test('a wait past the threshold is a usage limit, with no wait to sit out', async () => {
    setAliases(agentDir.path, {})

    const named = await ask('delta/weekly-mock')

    expect(named.status).toBe(429)
    expect(named.body).toMatchObject({ error: { code: 'insufficient_quota' } })
    expect(retryHeaders(named.headers)).toEqual({
      'retry-after': null,
      'retry-after-ms': null,
      'x-should-retry': 'false'
    })
  })

  // Catches a wait made up when the proxy could not read one: Google's API hides the response.
  test('a rate limit with no readable wait has no retry headers', async () => {
    setAliases(agentDir.path, {})

    const named = await ask('google/limited-gemini')

    expect(named.status).toBe(429)
    expect(named.body).toMatchObject({ error: { code: 'rate_limit' } })
    expect(retryHeaders(named.headers)).toEqual({
      'retry-after': null,
      'retry-after-ms': null,
      'x-should-retry': null
    })
  })
})

/**
 * Sends `DELETE /v1/switchboard/cooldowns`.
 *
 * @param query - the query string, without `?`
 * @param config - the server config; {@link testConfig} by default
 * @param headers - request headers
 * @returns the status and the parsed body
 */
async function clearCooldowns(
  query = '',
  config = testConfig(),
  headers: Record<string, string> = {}
): Promise<{ status: number; body: unknown }> {
  const response = await createApp(config, fileConfigReader).request(
    `/v1/switchboard/cooldowns${query === '' ? '' : `?${query}`}`,
    { method: 'DELETE', headers }
  )
  return { status: response.status, body: await response.json() }
}

describe('DELETE /v1/switchboard/cooldowns (#182)', () => {
  // Catches the clear not reaching the state routing reads: after it, the chain must call the
  // login again at once, not wait out the 429's time, and /healthz/models must stop listing it.
  test("clearing a login's cooldown has the next chain request call it again", async () => {
    setAliases(agentDir.path, { chain: CHAIN })
    await ask('chain')
    limiting = false

    const cleared = await clearCooldowns('provider=alpha')

    expect(cleared).toEqual({
      status: 200,
      body: {
        object: 'list',
        data: [
          expect.objectContaining({
            scope: 'provider',
            provider: 'alpha',
            reason: 'rate_limit',
            secondsLeft: RETRY_AFTER_SECONDS
          })
        ]
      }
    })
    expect((await ask('chain')).upstream).toEqual(['limited-mock'])
    expect(await listedCooldowns()).toEqual([])
  })

  // Catches a public model ID not resolved to the canonical ID the cooldown is kept under, so the
  // clear answers 200 and ends nothing.
  test('a model is named by its public ID as well', async () => {
    setAliases(agentDir.path, {
      overload: {
        targets: ['gamma/unavailable-mock', 'beta/answer-mock'],
        fallbackOn: ['unavailable']
      }
    })
    await ask('overload')

    const cleared = await clearCooldowns('model=unavailable-mock')

    expect(cleared.status).toBe(200)
    expect(cleared.body).toMatchObject({
      data: [{ scope: 'model', model: 'gamma/unavailable-mock' }]
    })
    expect(await listedCooldowns()).toEqual([])
  })

  // Catches a typo answered like a clear that found nothing, or one that ends something anyway.
  test.each([
    ['provider=alhpa', 'provider', 'login_not_found'],
    ['model=alpha/nope', 'model', 'model_not_found']
  ])('?%s is a 404 and clears nothing', async (query, param, code) => {
    setAliases(agentDir.path, { chain: CHAIN })
    await ask('chain')

    const refused = await clearCooldowns(query)

    expect(refused).toEqual({
      status: 404,
      body: { error: expect.objectContaining({ type: 'invalid_request_error', param, code }) }
    })
    expect(await listedCooldowns()).toHaveLength(1)
  })

  // Catches a name checked against the exposure alone: a cooldown on a login or model the
  // exposure config has hidden since would then be a 404, and only clearing everything would end it.
  test('a login or model hidden since it cooled can still be named', async () => {
    setAliases(agentDir.path, {
      chain: CHAIN,
      overload: {
        targets: ['gamma/unavailable-mock', 'beta/answer-mock'],
        fallbackOn: ['unavailable']
      }
    })
    await ask('chain')
    await ask('overload')
    writeProxyConfig(agentDir.path, {
      modelExposureMode: 'custom',
      customModels: ['beta/answer-mock']
    })
    const listed = await getJson('/v1/models')
    expect(listed['data']).toEqual([expect.objectContaining({ id: 'answer-mock' })])

    const cleared = await clearCooldowns('provider=alpha&model=gamma/unavailable-mock')

    expect(cleared.status).toBe(200)
    expect(cleared.body).toMatchObject({
      data: [
        { scope: 'provider', provider: 'alpha' },
        { scope: 'model', model: 'gamma/unavailable-mock' }
      ]
    })
    expect(await listedCooldowns()).toEqual([])
  })

  // Catches a repeated name failing the query validator into hono-openapi's own 400 shape, or its
  // later value used: the first one counts, as with `window` on /v1/switchboard/usage.
  test.each([
    ['provider=alpha&provider=alhpa', 200],
    ['provider=alhpa&provider=alpha', 404]
  ])('?%s counts by the first value', async (query, status) => {
    setAliases(agentDir.path, { chain: CHAIN })
    await ask('chain')

    expect((await clearCooldowns(query)).status).toBe(status)
  })

  // Catches the one route that writes state reachable without the proxy token.
  test('needs the proxy token when auth is on', async () => {
    setAliases(agentDir.path, { chain: CHAIN })
    await ask('chain')
    const token = 'notarealsecret-cooldowns-token'
    const config = { ...testConfig(), proxyAuth: { kind: 'token', token } as const }

    expect((await clearCooldowns('', config)).status).toBe(401)
    expect(await listedCooldowns()).toHaveLength(1)
    expect(await clearCooldowns('', config, { Authorization: `Bearer ${token}` })).toMatchObject({
      status: 200,
      body: { data: [{ provider: 'alpha' }] }
    })
  })
})
