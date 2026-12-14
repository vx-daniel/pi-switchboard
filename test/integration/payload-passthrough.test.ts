/**
 * Request fields pi has no option for, end to end: the proxy sets them on the payload pi builds
 * (`onPayload`), verbatim for an OpenAI-compatible API, translated for Anthropic and Google. The
 * unit tests cover what each translation returns; this covers that pi's real clients send it.
 */

import { isRecord } from '@proxy/utils/guards'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vite-plus/test'

import { type FixtureAgentDir, loadFixtureAgentDir } from '../fixtures/agent-dir'
import {
  finishChunk,
  googleSse,
  interactionsSse,
  type MockProvider,
  sse,
  startMockProvider,
  textChunks
} from '../fixtures/mock-provider'
import { testApp } from '../helpers'

const TOP_P = 0.5
const SEED = 7
/** Fields every API is sent: a stop sequence, top_p and a seed. */
const FIELDS = { stop: ['END'], top_p: TOP_P, seed: SEED }

let mock: MockProvider
let agentDir: FixtureAgentDir

beforeAll(async () => {
  const answer = sse([...textChunks('ok'), finishChunk('stop')])
  mock = await startMockProvider({
    'chat-mock': answer,
    'claude-mock': answer,
    'gemini-mock': googleSse('ok'),
    'ultra-mock': interactionsSse('ok')
  })
  agentDir = await loadFixtureAgentDir({
    modelsJson: {
      providers: {
        completions: { ...mock.provider(), models: [{ id: 'chat-mock' }] },
        anthropic: { ...mock.provider('anthropic-messages'), models: [{ id: 'claude-mock' }] },
        google: { ...mock.provider('google-generative-ai'), models: [{ id: 'gemini-mock' }] },
        // pi's Interactions adapter sends only an Authorization header it is given (Google AI
        // Ultra's login sets one), never the API key
        ultra: {
          ...mock.provider('google-interactions'),
          headers: { Authorization: 'Bearer notarealsecret-mock-ultra' },
          models: [{ id: 'ultra-mock' }]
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
 * Asks `model` with `fields` and returns the body pi sent upstream.
 *
 * @param model - the public model ID to ask
 * @param fields - the request fields beside `model` and `messages`; {@link FIELDS} by default
 * @returns the JSON body of the last request the mock provider received
 * @throws Error when that request has no JSON object body
 */
async function sentBody(
  model: string,
  fields: Record<string, unknown> = FIELDS
): Promise<Record<string, unknown>> {
  await testApp().request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Hi' }], ...fields })
  })
  const body = mock.requests.at(-1)?.body
  if (!isRecord(body)) throw new Error('pi sent no request body')
  return body
}

/** One function tool, so a `tool_choice` has something to choose from. */
const WEATHER_TOOL = {
  type: 'function',
  function: { name: 'get_weather', parameters: { type: 'object', properties: {} } }
}

describe('passthrough fields reach the provider', () => {
  // Catches the payload hook not set, or set where pi never calls it: every field would be lost
  // with no error, as only the unit tests of each translation would still pass.
  test('openai-completions: verbatim', async () => {
    const body = await sentBody('completions/chat-mock')

    expect({ stop: body['stop'], top_p: body['top_p'], seed: body['seed'] }).toEqual(FIELDS)
  })

  // Catches the Anthropic translation not applied: stop must arrive as stop_sequences, and seed,
  // which Anthropic has no field for, must not be sent at all (#81).
  test('anthropic-messages: translated', async () => {
    const body = await sentBody('anthropic/claude-mock')

    expect({
      stop_sequences: body['stop_sequences'],
      top_p: body['top_p'],
      hasStop: 'stop' in body,
      hasSeed: 'seed' in body
    }).toEqual({ stop_sequences: ['END'], top_p: TOP_P, hasStop: false, hasSeed: false })
  })

  // Catches the Google fields written where @google/genai never reads them (#110): pi's client
  // builds the wire request's generationConfig from flat `config` keys, so fields nested under
  // `config.generationConfig` are dropped without an error and the client gets a normal answer.
  test('google-generative-ai: translated into the wire generationConfig', async () => {
    const body = await sentBody('google/gemini-mock')
    const sent = isRecord(body['generationConfig']) ? body['generationConfig'] : {}

    expect({
      topP: sent['topP'],
      stopSequences: sent['stopSequences'],
      seed: sent['seed']
    }).toEqual({ topP: TOP_P, stopSequences: ['END'], seed: SEED })
  })

  // Catches stop and seed dropped on Google AI Ultra (pi's Interactions adapter has no option for
  // them), or written outside `generation_config`, where the Interactions API reads them.
  test('google-interactions: stop and seed in generation_config', async () => {
    const body = await sentBody('ultra/ultra-mock')
    const sent = isRecord(body['generation_config']) ? body['generation_config'] : {}

    expect({ stop_sequences: sent['stop_sequences'], seed: sent['seed'] }).toEqual({
      stop_sequences: ['END'],
      seed: SEED
    })
  })

  // Catches tool_choice dropped on Google AI Ultra: pi sends none, so the model could call a tool
  // the client said not to, or answer in text when the client required a call (#496 review).
  test.each([
    { toolChoice: 'none', sent: 'none' },
    { toolChoice: 'required', sent: 'any' },
    {
      toolChoice: { type: 'function', function: { name: 'get_weather' } },
      sent: { allowed_tools: { mode: 'any', tools: ['get_weather'] } }
    }
  ])('google-interactions: tool_choice $toolChoice', async ({ toolChoice, sent }) => {
    const body = await sentBody('ultra/ultra-mock', {
      tools: [WEATHER_TOOL],
      tool_choice: toolChoice
    })
    const config = isRecord(body['generation_config']) ? body['generation_config'] : {}

    expect(config['tool_choice']).toEqual(sent)
  })
})
