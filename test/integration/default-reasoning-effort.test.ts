/**
 * `defaultReasoningEffort` (#397), end to end: the effort a reasoning model runs at when a request
 * names none, as pi's Anthropic adapter sends it upstream through the proxy's copy of the model.
 * The second login (`anthropic-2`) is ordered first, so a built-in model's calls also check the
 * request shape on a `{provider}-N` login (#233); this file's own models exist on the base login
 * only, since a login copy takes pi's built-in models. The mock answers with a recorded Anthropic
 * reply, which pi parses; an OpenAI-format stream would fail there.
 */

import type { ServerConfig } from '@proxy/config/env'
import { createApp } from '@proxy/server/app'
import { fileConfigReader } from '@proxy/server/routes'
import { isRecord } from '@proxy/utils/guards'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vite-plus/test'

import { type FixtureAgentDir, loadFixtureAgentDir, writeProxyConfig } from '../fixtures/agent-dir'
import { type MockProvider, type MockRequest, startMockProvider } from '../fixtures/mock-provider'
import { loadRecording, replay } from '../fixtures/recording'
import { testConfig, xPi } from '../helpers'

/** The base login's fake OAuth access token: the second login is ordered ahead of it. */
const BASE_TOKEN = 'sk-ant-oat01-notarealsecret-base-login'
/** The second login's fake OAuth access token. */
const SECOND_TOKEN = 'sk-ant-oat01-notarealsecret-second-login'
/** How long the fake logins stay valid: past any test, so pi never refreshes them. */
const LOGIN_LIFETIME_MS = 3_600_000
/** Claude 5's shape: adaptive thinking that takes mid-conversation effort, and no temperature. */
const ADAPTIVE_MODEL = 'claude-adaptive'
/** Budget-based thinking that can be turned off, so `none` disables it. */
const BUDGET_MODEL = 'claude-budget'
/** A model without reasoning. */
const PLAIN_MODEL = 'claude-plain'
/** A `models.json` entry that takes mid-conversation effort without naming adaptive thinking. */
const MID_CONVO_ONLY_MODEL = 'claude-mid-convo-only'
/** A built-in pi model that takes mid-conversation effort, which a `{provider}-N` login also has. */
const BUILTIN_MODEL = 'claude-sonnet-5-5'
/** The alias this file's alias case uses. */
const ALIAS = 'effort-alias'
/** The login every call takes: `anthropic-2`, ordered first. */
const LOGIN_ORDER = { routing: { logins: { order: { anthropic: ['anthropic-2'] } } } }

const reply = loadRecording('anthropic-messages', 'text')
let mock: MockProvider
let agentDir: FixtureAgentDir

beforeAll(async () => {
  mock = await startMockProvider({
    [ADAPTIVE_MODEL]: replay(reply),
    [BUDGET_MODEL]: replay(reply),
    [PLAIN_MODEL]: replay(reply),
    [MID_CONVO_ONLY_MODEL]: replay(reply),
    [BUILTIN_MODEL]: replay(reply)
  })
  agentDir = await loadFixtureAgentDir({
    modelsJson: {
      providers: {
        'anthropic': {
          baseUrl: mock.origin,
          api: 'anthropic-messages',
          models: [
            {
              id: ADAPTIVE_MODEL,
              reasoning: true,
              thinkingLevelMap: { off: null },
              compat: {
                forceAdaptiveThinking: true,
                supportsMidConvoEffort: true,
                supportsTemperature: false
              }
            },
            { id: BUDGET_MODEL, reasoning: true },
            { id: PLAIN_MODEL },
            { id: MID_CONVO_ONLY_MODEL, reasoning: true, compat: { supportsMidConvoEffort: true } }
          ]
        },
        'anthropic-2': { baseUrl: mock.origin }
      }
    },
    authJson: {
      'anthropic': oauthLogin(BASE_TOKEN),
      'anthropic-2': oauthLogin(SECOND_TOKEN)
    }
  })
  writeProxyConfig(agentDir.path, LOGIN_ORDER)
})

afterAll(async () => {
  vi.unstubAllEnvs()
  await mock.close()
  agentDir.remove()
})

/**
 * Builds a fake Anthropic OAuth login, valid for the whole run.
 *
 * @param access - its access token
 * @returns the auth.json entry
 */
function oauthLogin(access: string): Record<string, unknown> {
  return {
    type: 'oauth',
    access,
    refresh: 'notarealsecret-refresh',
    expires: Date.now() + LOGIN_LIFETIME_MS
  }
}

/** What one call showed: the body pi sent upstream, its headers, and the response's `x_pi`. */
interface Exchange {
  readonly upstream: Record<string, unknown>
  readonly headers: MockRequest['headers'] | undefined
  readonly xPi: unknown
}

/**
 * Sends one non-streamed chat request and reads what reached the provider.
 *
 * @param model - the request's `model`
 * @param request - the request's other fields, such as `reasoning_effort`
 * @param config - the server config to answer with
 * @returns the upstream body and headers of the call, and the response's `x_pi` if it has one
 * @throws Error when no upstream call was made, naming the response
 */
async function ask(
  model: string,
  request: Record<string, unknown> = {},
  config: ServerConfig = testConfig()
): Promise<Exchange> {
  const before = mock.requests.length
  const response = await createApp(config, fileConfigReader).request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, ...request, messages: [{ role: 'user', content: 'Hi' }] })
  })
  const text = await response.text()
  const call = mock.requests[before]
  if (call === undefined || !isRecord(call.body)) {
    throw new Error(`no upstream call, the answer was: ${text}`)
  }
  return { upstream: call.body, headers: call.headers, xPi: xPi(text, false)[0] }
}

describe('a reasoning model with no effort runs at the default (#397)', () => {
  // Catches pi's fixed top-level `low` on a model that takes mid-conversation effort: the asked
  // effort would then reach the model only as a trailing marker, which the model treats as `low`.
  // The top-level effort must be the decided one, and no message may carry a marker.
  test('the top-level effort is medium, with no effort marker, and reported as the default', async () => {
    const { upstream, headers, xPi: report } = await ask(`anthropic/${ADAPTIVE_MODEL}`)

    expect(upstream['output_config']).toEqual({ effort: 'medium' })
    const messages = Array.isArray(upstream['messages']) ? upstream['messages'] : []
    for (const message of messages) {
      expect(isRecord(message) && 'output_config' in message).toBe(false)
    }
    expect(report).toMatchObject({ reasoning_effort: { requested: null, applied: 'medium' } })
    // Catches a beta sent only for markers, which would show the markers came back.
    expect(String(headers?.['anthropic-beta'] ?? '')).not.toContain(
      'mid-conversation-output-config'
    )
  })

  // Catches a `{provider}-N` login (#233) missing the fix: it gets its models as a fresh copy of
  // pi's built-in provider, so a built-in Claude 5.5 model, which takes mid-conversation effort,
  // must reach the provider with the decided effort at the top level through it too.
  test('a built-in Claude 5.5 model on the second login runs at the asked effort', async () => {
    const {
      upstream,
      headers,
      xPi: report
    } = await ask(`anthropic/${BUILTIN_MODEL}`, {
      reasoning_effort: 'medium'
    })

    expect(headers?.['authorization']).toBe(`Bearer ${SECOND_TOKEN}`)
    expect(upstream['output_config']).toEqual({ effort: 'medium' })
    const messages = Array.isArray(upstream['messages']) ? upstream['messages'] : []
    for (const message of messages) {
      expect(isRecord(message) && 'output_config' in message).toBe(false)
    }
    expect(report).toMatchObject({ reasoning_effort: { requested: 'medium', applied: 'medium' } })
  })

  // Catches the proxy's default ignored: the setting must choose the effort a request without one
  // runs at.
  test('defaultReasoningEffort sets the effort', async () => {
    const { upstream, xPi: report } = await ask(
      `anthropic/${ADAPTIVE_MODEL}`,
      {},
      { ...testConfig(), defaultReasoningEffort: 'high' }
    )

    expect(upstream['output_config']).toEqual({ effort: 'high' })
    expect(report).toMatchObject({ reasoning_effort: { requested: null, applied: 'high' } })
  })

  // Catches the default overriding the client: a request's own effort is what runs, and the report
  // names it as requested.
  test("a request's effort is kept over the default", async () => {
    const { upstream, xPi: report } = await ask(
      `anthropic/${ADAPTIVE_MODEL}`,
      { reasoning_effort: 'low' },
      { ...testConfig(), defaultReasoningEffort: 'high' }
    )

    expect(upstream['output_config']).toEqual({ effort: 'low' })
    expect(report).toMatchObject({ reasoning_effort: { requested: 'low', applied: 'low' } })
  })

  // Catches `none` read as "use the model default": with `none` as the default, a model that can
  // turn thinking off must have it off, with no effort sent.
  test('defaultReasoningEffort none turns thinking off on a model that can', async () => {
    const { upstream, xPi: report } = await ask(
      `anthropic/${BUDGET_MODEL}`,
      {},
      { ...testConfig(), defaultReasoningEffort: 'none' }
    )

    expect(isRecord(upstream['thinking']) ? upstream['thinking']['type'] : undefined).toBe(
      'disabled'
    )
    expect(upstream['output_config']).toBeUndefined()
    expect(report).toMatchObject({ reasoning_effort: { requested: null, applied: 'none' } })
  })

  // Catches a `models.json` entry that sets `supportsMidConvoEffort` alone losing its effort: with
  // the flag off, pi sends a top-level effort only with adaptive thinking, and a 1024-token budget
  // otherwise. pi ran such a model adaptively, so it must stay adaptive, at the decided effort.
  test('a models.json model with mid-conversation effort alone stays adaptive, at the effort', async () => {
    const { upstream } = await ask(`anthropic/${MID_CONVO_ONLY_MODEL}`)

    expect(isRecord(upstream['thinking']) ? upstream['thinking']['type'] : undefined).toBe(
      'adaptive'
    )
    expect(upstream['output_config']).toEqual({ effort: 'medium' })
  })

  // Catches the default reaching a model without reasoning: pi would have no level to run it at,
  // and an effort would be sent that the model never takes.
  test('a model without reasoning gets no default and no report', async () => {
    const { upstream, xPi: report } = await ask(`anthropic/${PLAIN_MODEL}`)

    expect(upstream['output_config']).toBeUndefined()
    expect(upstream['thinking']).toBeUndefined()
    expect(isRecord(report) && 'reasoning_effort' in report).toBe(false)
  })

  // Catches an alias target's effort losing to the default (or to the request), which would ignore
  // the operator's choice for that name (#230).
  test("an alias target's effort beats the request and the default", async () => {
    writeProxyConfig(agentDir.path, {
      ...LOGIN_ORDER,
      aliases: { [ALIAS]: { model: `anthropic/${ADAPTIVE_MODEL}`, reasoningEffort: 'low' } }
    })

    const { upstream, xPi: report } = await ask(
      ALIAS,
      { reasoning_effort: 'high' },
      { ...testConfig(), defaultReasoningEffort: 'xhigh' }
    )

    expect(upstream['output_config']).toEqual({ effort: 'low' })
    expect(report).toMatchObject({
      alias: ALIAS,
      reasoning_effort: { requested: 'high', applied: 'low' }
    })
  })
})
