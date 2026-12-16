/**
 * `unsupportedParams: "drop"` (#507), end to end on the chat and Responses routes: a field the
 * proxy would refuse as unsupported or unknown is removed, the request is answered, the removal is
 * reported in `x_pi.dropped_params`, and what loose mode never drops is still refused.
 */

import type { ServerConfig } from '@proxy/config/env'
import { isRecord } from '@proxy/utils/guards'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vite-plus/test'

import { type FixtureAgentDir, loadFixtureAgentDir } from '../fixtures/agent-dir'
import {
  finishChunk,
  type MockProvider,
  sse,
  startMockProvider,
  textChunks
} from '../fixtures/mock-provider'
import { jsonBody, testApp, testConfig, xPi } from '../helpers'

const HTTP_OK = 200
const HTTP_BAD_REQUEST = 400
const HTTP_UNPROCESSABLE_ENTITY = 422

let mock: MockProvider
let agentDir: FixtureAgentDir

beforeAll(async () => {
  mock = await startMockProvider({ echo: sse([...textChunks('ok'), finishChunk('stop')]) })
  agentDir = await loadFixtureAgentDir({ modelsJson: { providers: { mock: mock.provider() } } })
})

afterAll(async () => {
  vi.unstubAllEnvs()
  await mock.close()
  agentDir.remove()
})

/**
 * Builds the server config with `unsupportedParams` set and the Responses API on.
 *
 * @param mode - the setting
 * @returns the config
 */
function configWith(mode: ServerConfig['unsupportedParams']): ServerConfig {
  return { ...testConfig(), unsupportedParams: mode, responsesApiEnabled: true }
}

/**
 * Posts a JSON body to a route of an app built with `unsupportedParams` set.
 *
 * @param mode - the setting
 * @param path - the route
 * @param body - the request body
 * @returns the response, and the body the mock provider got, when it got one
 */
async function post(
  mode: ServerConfig['unsupportedParams'],
  path: string,
  body: unknown
): Promise<{ response: Response; upstream: unknown }> {
  const before = mock.requests.length
  const response = await testApp(configWith(mode)).request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  return { response, upstream: mock.requests[before]?.body }
}

/** A chat request with a field the proxy refuses by name and one it does not know, on messages. */
const CHAT_WITH_UNSUPPORTED = {
  model: 'mock/echo',
  messages: [
    { role: 'system', content: 'be brief', cache_control: { type: 'ephemeral' } },
    { role: 'user', content: 'hi', cache_control: { type: 'ephemeral' } }
  ],
  logit_bias: { '50256': -100 },
  user: 'client-1'
}

describe('unsupportedParams: drop on chat completions', () => {
  // Catches the request refused although the operator chose to drop, a dropped field reaching
  // the provider, a field the proxy supports (`user`) dropped with them, or the drop hidden from
  // the client: it is named in `x_pi.dropped_params`, in the body and in every chunk.
  test.each([
    ['non-streamed', false],
    ['streamed', true]
  ])('%s: answers, without the fields, and reports them', async (_mode, stream) => {
    const { response, upstream } = await post('drop', '/v1/chat/completions', {
      ...CHAT_WITH_UNSUPPORTED,
      stream
    })
    const text = await response.text()

    expect(response.status).toBe(HTTP_OK)
    const found = xPi(text, stream)
    expect(found.length).toBeGreaterThan(0)
    for (const fields of found) {
      expect(fields).toMatchObject({ dropped_params: ['logit_bias', 'messages[].cache_control'] })
    }
    expect(JSON.stringify(upstream)).not.toContain('logit_bias')
    expect(JSON.stringify(upstream)).not.toContain('cache_control')
    expect(isRecord(upstream) ? upstream['user'] : undefined).toBe('client-1')
  })

  // Catches a request with nothing to drop reporting an empty list: `x_pi` is unchanged.
  test('reports nothing for a request with nothing to drop', async () => {
    const { response } = await post('drop', '/v1/chat/completions', {
      model: 'mock/echo',
      messages: [{ role: 'user', content: 'hi' }]
    })

    expect(response.status).toBe(HTTP_OK)
    expect(xPi(await response.text(), false)[0]).not.toHaveProperty('dropped_params')
  })

  // Catches loose mode dropping what changes the answer unseen (`n: 2`), or a malformed value,
  // or a body that is not JSON: each is answered as the strict proxy answers it.
  test.each([
    ['n other than 1', { n: 2 }, HTTP_UNPROCESSABLE_ENTITY, 'n'],
    ['a malformed value', { temperature: 'hot' }, HTTP_BAD_REQUEST, 'temperature']
  ])('still refuses %s', async (_case, fields, status, param) => {
    const { response, upstream } = await post('drop', '/v1/chat/completions', {
      ...CHAT_WITH_UNSUPPORTED,
      ...fields
    })
    const answer = await jsonBody(response)

    expect(response.status).toBe(status)
    expect(isRecord(answer) && isRecord(answer['error']) ? answer['error']['param'] : null).toBe(
      param
    )
    expect(upstream).toBeUndefined()
  })

  // Catches the drop step breaking a body that is not JSON: it gets the validator's 400.
  test('still answers a body that is not JSON with 400', async () => {
    const response = await testApp(configWith('drop')).request('/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"model": '
    })

    expect(response.status).toBe(HTTP_BAD_REQUEST)
  })
})

describe('unsupportedParams: refuse (the default)', () => {
  // Catches the default dropping anything: the first unsupported field gets its named 422.
  test('refuses the first unsupported field with a named 422', async () => {
    const { response, upstream } = await post(
      testConfig().unsupportedParams,
      '/v1/chat/completions',
      CHAT_WITH_UNSUPPORTED
    )
    const answer = await jsonBody(response)

    expect(response.status).toBe(HTTP_UNPROCESSABLE_ENTITY)
    expect(isRecord(answer) && isRecord(answer['error']) ? answer['error']['param'] : null).toBe(
      'logit_bias'
    )
    expect(upstream).toBeUndefined()
  })
})

describe('unsupportedParams: drop on the Responses API', () => {
  // Catches the Responses route left strict, or its report missing: two fields refused by name
  // are dropped and named, and the request is answered.
  test('answers without the fields, and reports them', async () => {
    const { response, upstream } = await post('drop', '/v1/responses', {
      model: 'mock/echo',
      input: 'hi',
      include: ['reasoning.encrypted_content'],
      service_tier: 'auto',
      truncation: 'auto'
    })
    const answer = await jsonBody(response)

    expect(response.status).toBe(HTTP_OK)
    expect(isRecord(answer) ? answer['x_pi'] : undefined).toMatchObject({
      dropped_params: ['service_tier', 'truncation']
    })
    expect(JSON.stringify(upstream)).not.toContain('service_tier')
  })

  // Catches stored state, or an `include` asking for more output, dropped: the client would get
  // a different answer without knowing, so the request is refused.
  test.each([
    ['previous_response_id', { previous_response_id: 'resp_1' }],
    ['an include asking for logprobs', { include: ['message.output_text.logprobs'] }]
  ])('still refuses %s', async (_case, fields) => {
    const { response } = await post('drop', '/v1/responses', {
      model: 'mock/echo',
      input: 'hi',
      ...fields
    })

    expect(response.status).toBe(HTTP_UNPROCESSABLE_ENTITY)
  })
})
