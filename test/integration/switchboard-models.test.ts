/**
 * `GET /v1/switchboard/models`'s catalogue data (#173): each exposed model's pi catalogue entry, as
 * pi resolves it from `models.json`, so a client can choose models by price, context window and
 * capabilities instead of hard-coding them.
 */

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { readInstanceId } from '@proxy/config/instance-id'
import { createApp } from '@proxy/server/app'
import { fileConfigReader } from '@proxy/server/routes'
import { isRecord } from '@proxy/utils/guards'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vite-plus/test'

import { type FixtureAgentDir, loadFixtureAgentDir, offlineProvider } from '../fixtures/agent-dir'
import { testConfig } from '../helpers'

let agentDir: FixtureAgentDir

beforeAll(async () => {
  agentDir = await loadFixtureAgentDir({
    modelsJson: {
      providers: {
        acme: offlineProvider(
          {
            id: 'big-mock',
            reasoning: true,
            input: ['text', 'image'],
            contextWindow: 400000,
            maxTokens: 64000,
            cost: { input: 2.5, output: 15, cacheRead: 0.25, cacheWrite: 3.125 }
          },
          'plain-mock'
        )
      }
    }
  })
  writeFileSync(
    join(agentDir.path, 'proxy-config.json'),
    JSON.stringify({ aliases: { big: 'acme/big-mock' } })
  )
})

afterAll(() => {
  vi.unstubAllEnvs()
  agentDir.remove()
})

/**
 * Lists `/v1/switchboard/models` by public ID.
 *
 * @returns each entry, by its `id`
 */
async function catalogue(): Promise<Map<unknown, unknown>> {
  const response = await createApp(testConfig(), fileConfigReader).request('/v1/switchboard/models')
  const body: unknown = await response.json()
  const data = isRecord(body) && Array.isArray(body['data']) ? body['data'] : []
  return new Map(data.map((listed: unknown) => [isRecord(listed) ? listed['id'] : listed, listed]))
}

/** A login no call has reached yet (#388). */
const UNKNOWN_CREDENTIAL = { status: 'unknown', last_ok: null, last_failure: null }

describe("GET /v1/switchboard/models: pi's catalogue entry per model", () => {
  // Catches a field missing, renamed, or taken from the wrong pi field (`maxTokens` as the context
  // window, `cacheWrite` as the read price): a client prices and sizes its runs from these.
  test("a model's entry carries its models.json values", async () => {
    expect((await catalogue()).get('big-mock')).toEqual({
      id: 'big-mock',
      provider: 'acme',
      reasoning: true,
      reasoning_efforts: expect.arrayContaining(['low', 'high']),
      reasoning_effort_fixed: false,
      input: ['text', 'image'],
      context_window: 400000,
      max_output_tokens: 64000,
      cost: { input: 2.5, output: 15, cache_read: 0.25, cache_write: 3.125 },
      cooldown: null,
      quota: null,
      credential: UNKNOWN_CREDENTIAL,
      routing: { next: { model: 'acme/big-mock', login: 'acme' }, skipped: [] },
      availability: 'unknown',
      logins: [
        { id: 'acme', disabled: false, cooldown: null, quota: null, credential: UNKNOWN_CREDENTIAL }
      ]
    })
  })

  // Catches an alias listed without its target's data, or with another model's: a client choosing
  // by an alias sees what the alias runs.
  test("an alias carries its target's entry", async () => {
    const entries = await catalogue()
    const target = entries.get('big-mock')

    expect(entries.get('big')).toEqual({ ...(isRecord(target) ? target : {}), id: 'big' })
  })

  // Catches a model without prices or limits in models.json shown with none: pi's defaults apply,
  // and the entry still has every field.
  test("a model with no catalogue values gets pi's defaults, every field present", async () => {
    expect((await catalogue()).get('plain-mock')).toEqual({
      id: 'plain-mock',
      provider: 'acme',
      reasoning: false,
      reasoning_efforts: ['none'],
      reasoning_effort_fixed: false,
      input: ['text'],
      context_window: expect.any(Number),
      max_output_tokens: expect.any(Number),
      cost: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
      cooldown: null,
      quota: null,
      credential: UNKNOWN_CREDENTIAL,
      routing: { next: { model: 'acme/plain-mock', login: 'acme' }, skipped: [] },
      availability: 'unknown',
      logins: [
        { id: 'acme', disabled: false, cooldown: null, quota: null, credential: UNKNOWN_CREDENTIAL }
      ]
    })
  })
})

describe("GET /v1/switchboard/models: the proxy's instance ID (#612)", () => {
  // Catches the answer leaving the ID out, or a different one from the proxy's directory's file: a
  // client reaching this proxy by two addresses counts it once only by a shared ID.
  test("the answer names the ID kept in the proxy's directory, on every answer", async () => {
    const kept = readInstanceId(join(agentDir.path, 'pi-switchboard-instance-id'))
    const app = createApp(testConfig(), fileConfigReader)

    const first: unknown = await (await app.request('/v1/switchboard/models')).json()
    const second: unknown = await (await app.request('/v1/switchboard/models')).json()

    expect(isRecord(first) ? first['instance'] : undefined).toBe(kept)
    expect(isRecord(second) ? second['instance'] : undefined).toBe(kept)
  })
})
