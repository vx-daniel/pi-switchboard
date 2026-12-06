/**
 * The Connect page's client snippets (`src/admin/web/connect-snippets.ts`, #446).
 *
 * Tests cover:
 * - baseUrlOf: the API address a client calls, with the page's host for a listener on every interface
 * - zedSnippet: the same settings `syncToZed` writes for the same models
 * - the OpenAI SDK, pi and Cursor snippets: the keyword names, variables and placeholders each
 *   client's documented format takes
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

import type { Api, Model } from '@earendil-works/pi-ai'
import {
  baseUrlOf,
  type ConnectModel,
  cursorSteps,
  openaiJsSnippet,
  openaiPythonSnippet,
  PROVIDER_NAME,
  piModelsSnippet,
  TOKEN_VARIABLE,
  zedSnippet
} from '@proxy/admin/web/connect-snippets'
import type { ExposedModel } from '@proxy/openai/model-exposure'
import { syncToZed } from '@proxy/sync/zed'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

/** The base URL the snippets are built from. */
const BASE = 'http://127.0.0.1:4141/v1'

/**
 * Builds a pi model with the given ID and a display name of its own, so the one field the snippet
 * writes differently from the Zed sync (`display_name`: the ID, not the name) shows.
 *
 * @param id - the model's ID
 * @param input - the input types it takes
 * @returns the model
 */
function makeModel(id: string, input: Model<Api>['input']): Model<Api> {
  return {
    id,
    name: `${id} model`,
    api: 'openai-completions',
    provider: 'local',
    baseUrl: 'http://127.0.0.1:9/v1',
    reasoning: false,
    input,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200_000,
    maxTokens: 8192
  }
}

/**
 * Builds an exposed model for a model, public under the same ID.
 *
 * @param model - the pi model
 * @returns the exposed model
 */
function exposedOf(model: Model<Api>): ExposedModel {
  return {
    publicId: model.id,
    canonicalId: `local/${model.id}`,
    model,
    provider: 'local',
    login: 'local'
  }
}

/**
 * Two models, one with images, as the Connect page lists them. Their limits are the ones
 * `makeModel` gives the pi models the Zed sync is given, so the two write the same numbers.
 */
const MODELS: readonly ConnectModel[] = [
  { id: 'main', contextWindow: 200_000, maxOutputTokens: 8192, images: true },
  { id: 'fast', contextWindow: 200_000, maxOutputTokens: 8192, images: false }
]

describe('baseUrlOf', () => {
  // Catches a client handed the bind address of a listener on every interface, which no client can call.
  test('uses the page host for a listener on every interface', () => {
    expect(baseUrlOf('0.0.0.0:4141', 'proxy.lan')).toBe('http://proxy.lan:4141/v1')
    expect(baseUrlOf(':::4141', 'proxy.lan')).toBe('http://proxy.lan:4141/v1')
  })

  // Catches a loopback or LAN address the proxy listens on being replaced by the page's host.
  test('keeps the address the API listens on', () => {
    expect(baseUrlOf('127.0.0.1:4141', 'proxy.lan')).toBe(BASE)
  })

  // Catches an IPv6 address written without brackets, which a client cannot parse as a host and port.
  test('brackets an IPv6 address once', () => {
    expect(baseUrlOf('::1:4141', 'localhost')).toBe('http://[::1]:4141/v1')
    expect(baseUrlOf('[::1]:4141', 'localhost')).toBe('http://[::1]:4141/v1')
  })
})

describe('zedSnippet', () => {
  let tempDir: string

  beforeEach(() => {
    tempDir = resolve(tmpdir(), `connect-zed-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    const zedDir = resolve(tempDir, '.config', 'zed')
    mkdirSync(zedDir, { recursive: true })
    writeFileSync(resolve(zedDir, 'settings.json'), '{}')
    vi.stubEnv('CUSTOM_DATA_DIR', undefined)
    vi.stubEnv('XDG_CONFIG_HOME', undefined)
    vi.stubEnv('HOME', tempDir)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(tempDir, { recursive: true, force: true })
  })

  // Catches the Connect page's Zed settings drifting from what the proxy's own Zed sync writes for
  // the same models: they differ in one field only, `display_name`, the ID here (#472 review).
  test('matches the settings syncToZed writes, but for the display name', () => {
    const settingsPath = resolve(tempDir, '.config', 'zed', 'settings.json')
    const exposed = [makeModel('main', ['text', 'image']), makeModel('fast', ['text'])].map(
      exposedOf
    )
    const result = syncToZed(exposed, { providerName: PROVIDER_NAME, apiUrl: BASE, dryRun: false })
    expect(result.ok).toBe(true)

    const written = readFileSync(settingsPath, 'utf-8')
    expect(written).toContain('"display_name": "main model"')
    const sameNames = written.replaceAll(
      /"display_name": "(?<id>[^"]+) model"/gu,
      '"display_name": "$<id>"'
    )
    expect(JSON.parse(zedSnippet(BASE, MODELS))).toEqual(JSON.parse(sameNames))
  })

  // Catches a field pi has no value for being written as null, which Zed would reject.
  test('leaves out a limit pi has no value for', () => {
    const snippet: unknown = JSON.parse(zedSnippet(BASE, [{ id: 'bare', images: false }]))
    expect(snippet).toEqual({
      language_models: {
        openai_compatible: {
          [PROVIDER_NAME]: {
            api_url: BASE,
            available_models: [
              {
                name: 'bare',
                display_name: 'bare',
                capabilities: {
                  tools: true,
                  images: false,
                  parallel_tool_calls: true,
                  prompt_cache_key: true,
                  chat_completions: true
                }
              }
            ]
          }
        }
      }
    })
  })
})

describe('openaiPythonSnippet', () => {
  // Catches the snippet calling the SDK with other keyword names than the client's `base_url` and `api_key`, or a model it does not name.
  test('names base_url, api_key and the model, with the token read from its variable', () => {
    const code = openaiPythonSnippet(BASE, 'main', true)
    expect(code).toContain('from openai import OpenAI')
    expect(code).toContain(`base_url="${BASE}"`)
    expect(code).toContain(`api_key=os.environ["${TOKEN_VARIABLE}"]`)
    expect(code).toContain('model="main"')
    expect(code).toContain('client.chat.completions.create(')
  })

  // Catches the placeholder key being left out with proxy auth off, which the SDK refuses to start without.
  test('writes a placeholder key and no os import with proxy auth off', () => {
    const code = openaiPythonSnippet(BASE, 'main', false)
    expect(code).toContain('api_key="unused"')
    expect(code).not.toContain('import os')
  })
})

describe('openaiJsSnippet', () => {
  // Catches the snippet using other option names than the client's `baseURL` and `apiKey`.
  test('names baseURL and apiKey, with the token read from its variable', () => {
    const code = openaiJsSnippet(BASE, 'fast', true)
    expect(code).toContain('import OpenAI from "openai";')
    expect(code).toContain(`baseURL: "${BASE}"`)
    expect(code).toContain(`apiKey: process.env.${TOKEN_VARIABLE}`)
    expect(code).toContain('model: "fast"')
  })

  // Catches a placeholder key missing with proxy auth off, or the token written into the code.
  test('writes a placeholder key with proxy auth off', () => {
    expect(openaiJsSnippet(BASE, 'fast', false)).toContain('apiKey: "unused"')
  })
})

describe('piModelsSnippet', () => {
  // Catches the entry losing pi's fields: the base URL, the chat-completions API, the `$NAME` key and one model per ID.
  test("is pi's models.json provider entry with the token as an environment reference", () => {
    const entry: unknown = JSON.parse(piModelsSnippet(BASE, ['main', 'fast'], true))
    expect(entry).toEqual({
      providers: {
        [PROVIDER_NAME]: {
          baseUrl: BASE,
          api: 'openai-completions',
          apiKey: `$${TOKEN_VARIABLE}`,
          models: [{ id: 'main' }, { id: 'fast' }]
        }
      }
    })
  })

  // Catches a key pi would not list models for being left empty with proxy auth off.
  test('writes a placeholder key with proxy auth off', () => {
    const entry: unknown = JSON.parse(piModelsSnippet(BASE, ['main'], false))
    expect(entry).toMatchObject({ providers: { [PROVIDER_NAME]: { apiKey: 'unused' } } })
  })
})

describe('cursorSteps', () => {
  // Catches the steps leaving out the override base URL or the custom model Cursor needs to call the proxy.
  test('names the override base URL, the key and the custom model', () => {
    const steps = cursorSteps(BASE, ['main'], true).join('\n')
    expect(steps).toContain('Override OpenAI Base URL')
    expect(steps).toContain(BASE)
    expect(steps).toContain('+ Add Custom Model')
    expect(steps).toContain(`(from ${TOKEN_VARIABLE})`)
  })

  // Catches the steps naming a model that is not one the proxy lists, when there are none.
  test('asks for a listed ID when the proxy lists none', () => {
    expect(cursorSteps(BASE, [], false).join('\n')).toContain('one of the IDs above')
    expect(cursorSteps(BASE, [], false).join('\n')).toContain('any value')
  })
})
