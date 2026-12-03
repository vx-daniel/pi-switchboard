/**
 * Reasoning effort on Bedrock models that pi sends no effort to (#422), end to end: pi's Converse
 * adapter sends a model that is neither Claude nor GPT an effort only as its `thinkingLevelMap`
 * names it, so Amazon Ergo, which has no map, runs at its own. The proxy lists no effort for it on
 * `/v1/switchboard/models` and refuses a request that sets one, before any call; a model whose
 * map names some levels lists those alone.
 */

import { createApp } from '@proxy/server/app'
import { fileConfigReader } from '@proxy/server/routes'
import { isRecord } from '@proxy/utils/guards'
import { afterAll, beforeAll, describe, expect, test } from 'vite-plus/test'

import { type FixtureAgentDir, loadFixtureAgentDir, writeProxyConfig } from '../fixtures/agent-dir'
import { type MockProvider, startMockProvider } from '../fixtures/mock-provider'
import { jsonBody, testConfig } from '../helpers'

/** Bedrock's fake API key, set in models.json as pi's own provider allows. */
const BEDROCK_KEY = 'notarealsecret-bedrock-key'
/** pi's built-in Ergo, on its global inference profile: no `thinkingLevelMap`. */
const ERGO = 'global.amazon.ergo-1.0'
/** pi's built-in GLM 5.3, whose map names low to max and leaves `off` out. */
const GLM = 'global.zai.glm-5.3'

let mock: MockProvider
let agentDir: FixtureAgentDir

beforeAll(async () => {
  // Nothing should reach it: every case here is answered before a call.
  mock = await startMockProvider({})
  agentDir = await loadFixtureAgentDir({
    modelsJson: {
      providers: { 'amazon-bedrock': { baseUrl: mock.origin, apiKey: BEDROCK_KEY } }
    }
  })
  writeProxyConfig(agentDir.path, {})
})

afterAll(async () => {
  await mock.close()
  agentDir.remove()
})

/**
 * Reads the efforts `/v1/switchboard/models` lists for a model.
 *
 * @param publicId - the model's public ID: its bare ID, since no other provider shares it here
 * @returns its `reasoning_efforts`, or `undefined` when it isn't listed
 */
async function listedEfforts(publicId: string): Promise<unknown> {
  const response = await createApp(testConfig(), fileConfigReader).request('/v1/switchboard/models')
  const body = await jsonBody(response)
  const data = isRecord(body) && Array.isArray(body['data']) ? body['data'] : []
  const listed: unknown = data.find((model: unknown) => isRecord(model) && model['id'] === publicId)
  return isRecord(listed) ? listed['reasoning_efforts'] : undefined
}

describe('reasoning effort on a Bedrock model pi sends none (#422)', () => {
  // Catches the proxy advertising efforts Ergo never gets: pi lists every level for it, but its
  // Converse adapter sends none of them.
  test('lists no effort for Ergo, and only the mapped levels for GLM 5.3', async () => {
    expect({
      ergo: await listedEfforts(ERGO),
      glm: await listedEfforts(GLM)
    }).toEqual({
      ergo: [],
      glm: ['low', 'medium', 'high', 'xhigh', 'max']
    })
  })

  // Catches a silent drop (constitution principle I): the request would run at Ergo's own effort
  // and the answer would report the one asked for.
  test('refuses a request that sets reasoning_effort for Ergo, before any call', async () => {
    const before = mock.requests.length
    const response = await createApp(testConfig(), fileConfigReader).request(
      '/v1/chat/completions',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: `amazon-bedrock/${ERGO}`,
          reasoning_effort: 'high',
          messages: [{ role: 'user', content: 'hi' }]
        })
      }
    )

    expect({
      status: response.status,
      body: await jsonBody(response),
      calls: mock.requests.length - before
    }).toEqual({
      status: 422,
      body: {
        error: {
          message: expect.stringContaining('runs at its own reasoning effort'),
          type: 'invalid_request_error',
          param: 'reasoning_effort',
          code: 'unsupported_parameter'
        }
      },
      calls: 0
    })
  })
})
