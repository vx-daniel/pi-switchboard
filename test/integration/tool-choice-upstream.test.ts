/**
 * A forced `tool_choice` end to end, on the APIs that speak OpenAI's Responses API (#365): the
 * body pi sends upstream names the function as `{ type: "function", name }`, from chat
 * completions and from `POST /v1/responses` alike. The proxy sets it in pi's `onPayload`, so this
 * also catches a pi that sets `tool_choice` after the hook runs.
 *
 * The mock answers in chat-completions format, which the Responses and Codex adapters cannot
 * parse; these tests read the request pi sent, which is complete either way.
 */

import { isRecord } from '@proxy/utils/guards'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vite-plus/test'

import { type FixtureAgentDir, loadFixtureAgentDir } from '../fixtures/agent-dir'
import { FAKE_CODEX_TOKEN } from '../fixtures/codex-token'
import {
  finishChunk,
  type MockProvider,
  sse,
  startMockProvider,
  textChunks
} from '../fixtures/mock-provider'
import { testApp, testConfig } from '../helpers'

const TOOL_NAME = 'set_thermostat'
const TOOL_PARAMETERS = { type: 'object', properties: { celsius: { type: 'number' } } }

let mock: MockProvider
let agentDir: FixtureAgentDir

beforeAll(async () => {
  const answer = sse([...textChunks('ok'), finishChunk('stop')])
  mock = await startMockProvider({ 'codex-mock': answer, 'responses-mock': answer })
  agentDir = await loadFixtureAgentDir({
    modelsJson: {
      providers: {
        codex: {
          baseUrl: mock.origin,
          api: 'openai-codex-responses',
          apiKey: FAKE_CODEX_TOKEN,
          models: [{ id: 'codex-mock' }]
        },
        responses: {
          baseUrl: `${mock.origin}/v1`,
          api: 'openai-responses',
          apiKey: 'notarealsecret-responses-key',
          models: [{ id: 'responses-mock' }]
        }
      }
    }
  })
})

afterAll(async () => {
  vi.unstubAllEnvs()
  await mock.close()
  agentDir.remove()
})

/**
 * Sends one request through the proxy and returns the `tool_choice` of the body pi POSTed for it.
 *
 * @param path - the proxy route, chat completions or the Responses API
 * @param body - the client's request body
 * @returns the upstream body's `tool_choice`
 * @throws Error when pi sent no request with a JSON object body
 */
async function upstreamToolChoice(path: string, body: Record<string, unknown>): Promise<unknown> {
  const before = mock.requests.length
  await testApp({ ...testConfig(), responsesApiEnabled: true }).request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  const posted = mock.requests.slice(before).find((request) => isRecord(request.body))
  if (posted === undefined || !isRecord(posted.body)) throw new Error('pi sent no request body')
  return posted.body['tool_choice']
}

describe.each(['codex/codex-mock', 'responses/responses-mock'])('a forced tool on %s', (model) => {
  // Catches the chat shape `{ type, function: { name } }` reaching a Responses API, which Codex
  // refuses ("Missing required parameter: 'tool_choice.name'"), answered to the client as 502.
  test('from chat completions, goes upstream as { type, name }', async () => {
    const toolChoice = await upstreamToolChoice('/v1/chat/completions', {
      model,
      messages: [{ role: 'user', content: 'Set it to 21' }],
      tools: [{ type: 'function', function: { name: TOOL_NAME, parameters: TOOL_PARAMETERS } }],
      tool_choice: { type: 'function', function: { name: TOOL_NAME } }
    })
    expect(toolChoice).toEqual({ type: 'function', name: TOOL_NAME })
  })

  // Catches the Responses route's own conversion to the chat shape leaking upstream: the client
  // sent the Responses shape, and the provider must get it back.
  test('from POST /v1/responses, goes upstream as { type, name }', async () => {
    const toolChoice = await upstreamToolChoice('/v1/responses', {
      model,
      input: 'Set it to 21',
      tools: [{ type: 'function', name: TOOL_NAME, parameters: TOOL_PARAMETERS }],
      tool_choice: { type: 'function', name: TOOL_NAME }
    })
    expect(toolChoice).toEqual({ type: 'function', name: TOOL_NAME })
  })
})
