/**
 * The proxy runs from its own directory (#408): pi's logins, `models.json` and `settings.json` in
 * pi's agent directory never change what it serves, and it writes nothing there. An upgraded
 * install's `proxy-config.json` is carried over once; a directory with no login says how to sign in.
 */

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resetSync } from '@logtape/logtape'
import { adoptPiProxyConfig } from '@proxy/config/config-adoption'
import { configureLogging } from '@proxy/logging'
import { getAvailableModels, initRegistry } from '@proxy/pi/registry'
import { isRecord } from '@proxy/utils/guards'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

/** pi's agent directory, as the operator's pi uses it. */
let piDirectory = ''
/** The proxy's own directory. */
let proxyDirectory = ''
/** Every log record at warning or above: its message and properties. */
let warnings: { message: string; properties: unknown }[] = []

beforeEach(() => {
  piDirectory = mkdtempSync(join(tmpdir(), 'pi-switchboard-pi-'))
  proxyDirectory = join(mkdtempSync(join(tmpdir(), 'pi-switchboard-own-')), 'not-yet-made')
  vi.stubEnv('PI_CODING_AGENT_DIR', piDirectory)
  vi.stubEnv('PI_SWITCHBOARD_AGENT_DIR', proxyDirectory)
  warnings = []
  configureLogging({
    level: 'warning',
    format: 'json',
    write: (line) => {
      const parsed: unknown = JSON.parse(line)
      if (!isRecord(parsed) || typeof parsed['message'] !== 'string') return
      warnings.push({ message: parsed['message'], properties: parsed['properties'] })
    }
  })
})

afterEach(() => {
  resetSync()
  vi.unstubAllEnvs()
  rmSync(piDirectory, { recursive: true, force: true })
  rmSync(join(proxyDirectory, '..'), { recursive: true, force: true })
})

/**
 * Builds a `models.json` with one model whose provider has a key, so the model is available.
 *
 * @param id - the model's ID
 * @returns the file's content
 */
function modelsJson(id: string): string {
  return JSON.stringify({
    providers: {
      acme: {
        baseUrl: 'http://127.0.0.1:1/v1',
        api: 'openai-completions',
        apiKey: 'notarealsecret-own-dir-key',
        models: [{ id }]
      }
    }
  })
}

/**
 * Reads every file in a directory, by name.
 *
 * @param directory - the directory
 * @returns each file's name and content
 */
function filesIn(directory: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(directory).map((fileName) => [
      fileName,
      readFileSync(join(directory, fileName), 'utf-8')
    ])
  )
}

describe("the proxy's own directory", () => {
  // Catches the proxy serving pi's models.json or pi's logins again, or pi's runtime writing its
  // files (auth.json, models-store.json) into pi's directory: the operator's pi setup would change
  // what the proxy serves, which #408 exists to stop.
  test("serves its own directory's models, never pi's, and writes nothing to pi's", async () => {
    writeFileSync(join(piDirectory, 'models.json'), modelsJson('pi-only'))
    writeFileSync(join(piDirectory, 'settings.json'), JSON.stringify({ enabledModels: ['x/y'] }))
    mkdirSync(proxyDirectory, { recursive: true })
    writeFileSync(join(proxyDirectory, 'models.json'), modelsJson('proxy-only'))
    const piFilesBefore = filesIn(piDirectory)

    await initRegistry()

    expect({
      served: getAvailableModels()
        .filter((model) => model.provider === 'acme')
        .map((model) => model.id),
      piFiles: filesIn(piDirectory)
    }).toEqual({ served: ['proxy-only'], piFiles: piFilesBefore })
  })

  // Catches an upgraded proxy starting with nothing in its new directory and serving no model
  // without saying why, or the hint shown to an install that has logins.
  test('with no login and no model, says where its directory is and how to keep pi’s', async () => {
    await initRegistry()

    expect(warnings.map((warning) => warning.properties)).toEqual([
      { agentDir: proxyDirectory },
      { piAgentDir: piDirectory }
    ])
  })

  // The control for the test above: a directory that serves a model gets no hint.
  test('with a model to serve, says nothing', async () => {
    mkdirSync(proxyDirectory, { recursive: true })
    writeFileSync(join(proxyDirectory, 'models.json'), modelsJson('proxy-only'))

    await initRegistry()

    expect(warnings).toEqual([])
  })
})

describe('adoptPiProxyConfig', () => {
  // Catches an upgraded install losing its settings (the token, aliases) on the first start in
  // its own directory, or a later start overwriting what the operator set there since.
  test("copies pi's proxy-config.json once, and never over the proxy's own", () => {
    writeFileSync(join(piDirectory, 'proxy-config.json'), '{"port":5000}')
    adoptPiProxyConfig()
    writeFileSync(join(piDirectory, 'proxy-config.json'), '{"port":6000}')
    adoptPiProxyConfig()

    expect({
      proxy: readFileSync(join(proxyDirectory, 'proxy-config.json'), 'utf-8'),
      pi: readFileSync(join(piDirectory, 'proxy-config.json'), 'utf-8'),
      warnings
    }).toEqual({ proxy: '{"port":5000}', pi: '{"port":6000}', warnings: [] })
  })

  // Catches the old behaviour, kept on purpose with the setting pointed at pi's directory, taken
  // for an upgrade: the copy would fail against the file itself and warn on every start.
  test('does nothing when the proxy is pointed at pi’s directory', () => {
    vi.stubEnv('PI_SWITCHBOARD_AGENT_DIR', piDirectory)
    writeFileSync(join(piDirectory, 'proxy-config.json'), '{"port":5000}')

    adoptPiProxyConfig()

    expect({ files: Object.keys(filesIn(piDirectory)), warnings }).toEqual({
      files: ['proxy-config.json'],
      warnings: []
    })
  })
})
