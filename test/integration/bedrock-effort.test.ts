/**
 * Reasoning effort on Bedrock models (#422), end to end through pi's own Converse adapter and the
 * AWS SDK, against the mock: pi sends a model that is neither Claude nor GPT an effort only as its
 * `thinkingLevelMap` names it. Amazon Ergo has no map, so it runs at its own: the proxy lists no
 * effort for it, drops a requested one (reporting `applied: null`) and applies no default. GLM 5.3
 * maps low to max, so `none` is clamped to `low`. Each case checks the body pi sent, so a change in
 * pi's rule shows here, not only in the proxy's copy of it. Every case also fails with a 502 when
 * the proxy hands pi's Bedrock adapter a custom `fetch`, which it refuses since pi 1.9.0.
 */

import { createApp } from '@proxy/server/app'
import { fileConfigReader } from '@proxy/server/routes'
import { isRecord } from '@proxy/utils/guards'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vite-plus/test'

import { type FixtureAgentDir, loadFixtureAgentDir, writeProxyConfig } from '../fixtures/agent-dir'
import { converseText } from '../fixtures/bedrock-converse'
import { type MockProvider, startMockProvider } from '../fixtures/mock-provider'
import { jsonBody, testConfig, xPi } from '../helpers'

/** Bedrock's fake API key, set in models.json as pi's own provider allows. */
const BEDROCK_KEY = 'notarealsecret-bedrock-key'
/** pi's built-in Ergo, on its global inference profile: no `thinkingLevelMap`. */
const ERGO = 'global.amazon.ergo-1.0'
/** pi's built-in GLM 5.3, whose map names low to max and leaves `off` out. */
const GLM = 'global.zai.glm-5.3'

let mock: MockProvider
let agentDir: FixtureAgentDir

beforeAll(async () => {
  // The AWS SDK speaks HTTP/2 to Bedrock; the mock is HTTP/1.1, which pi's switch selects.
  vi.stubEnv('AWS_BEDROCK_FORCE_HTTP1', '1')
  mock = await startMockProvider({ [ERGO]: converseText('ok'), [GLM]: converseText('ok') })
  agentDir = await loadFixtureAgentDir({
    modelsJson: {
      providers: { 'amazon-bedrock': { baseUrl: mock.origin, apiKey: BEDROCK_KEY } }
    }
  })
  writeProxyConfig(agentDir.path, {})
})

afterAll(async () => {
  vi.unstubAllEnvs()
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

/**
 * Asks a Bedrock model once, with or without an effort.
 *
 * @param id - the model's Bedrock ID
 * @param effort - the request's `reasoning_effort`, if any
 * @returns the status, the answer's `x_pi.reasoning_effort`, and the effort pi sent Bedrock
 */
async function ask(
  id: string,
  effort?: string
): Promise<{ status: number; reported: unknown; sent: unknown }> {
  const before = mock.requests.length
  const response = await createApp(testConfig(), fileConfigReader).request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: `amazon-bedrock/${id}`,
      messages: [{ role: 'user', content: 'hi' }],
      ...(effort === undefined ? {} : { reasoning_effort: effort })
    })
  })
  const [xpi] = xPi(await response.text(), false)
  const call = mock.requests[before]?.body
  const fields = isRecord(call) ? call['additionalModelRequestFields'] : undefined
  return {
    status: response.status,
    reported: isRecord(xpi) ? xpi['reasoning_effort'] : undefined,
    sent: isRecord(fields) ? fields['reasoning_effort'] : undefined
  }
}

describe('reasoning effort on Bedrock models (#422)', () => {
  // Catches the proxy advertising efforts Ergo never gets: pi lists every level for it, but its
  // Converse adapter sends none of them.
  test('lists no effort for Ergo, and only the mapped levels for GLM 5.3', async () => {
    expect({ ergo: await listedEfforts(ERGO), glm: await listedEfforts(GLM) }).toEqual({
      ergo: [],
      glm: ['low', 'medium', 'high', 'xhigh', 'max']
    })
  })

  // Catches a client that sends one effort to every model refused by Ergo (j5 sends one on every
  // request), or the answer claiming the effort was applied: it is dropped, reported as such.
  test('drops a requested effort on Ergo and reports it as not applied', async () => {
    expect(await ask(ERGO, 'medium')).toEqual({
      status: 200,
      reported: { requested: 'medium', applied: null },
      sent: undefined
    })
  })

  // Catches the default reported as applied on a model it never reaches.
  test('applies and reports no default effort on Ergo', async () => {
    expect(await ask(ERGO)).toEqual({ status: 200, reported: undefined, sent: undefined })
  })

  // Catches a level pi sends nothing for being kept: GLM 5.3's map leaves `off` out, so `none` runs
  // at `low`, and pi sends exactly that.
  test('clamps an unmapped level to a mapped one, as pi sends it', async () => {
    expect(await ask(GLM, 'none')).toEqual({
      status: 200,
      reported: { requested: 'none', applied: 'low' },
      sent: 'low'
    })
  })
})
