/**
 * The proxy runs from its own directory (#408): pi's logins, `models.json` and `settings.json` in
 * pi's agent directory never change what it serves, and it writes nothing there. A directory with
 * no login says how to sign in; pointed at pi's directory on purpose, it serves pi's as before.
 */

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resetSync } from '@logtape/logtape'
import { saveConfigToFile, DEFAULT_CONFIG } from '@proxy/config/schema'
import { configureLogging } from '@proxy/logging'
import { rotatingFileSink } from '@proxy/logging/rotating-file'
import { getAvailableModels, getEnabledModels, initRegistry } from '@proxy/pi/registry'
import { loadConfigWithLogging } from '@proxy/server/startup'
import { isRecord } from '@proxy/utils/guards'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

/** Permission bits of an owner-only directory. */
const OWNER_ONLY_DIR = 0o700
/** Masks a mode down to its permission bits. */
const PERMISSION_BITS = 0o777
/** Permission bits of an owner-only file. */
const OWNER_ONLY_FILE = 0o600

/** An API-key login for a built-in provider: its models are served wherever this file is read. */
const PI_LOGIN = JSON.stringify({
  openrouter: { type: 'api_key', key: 'notarealsecret-pi-only-openrouter-key' }
})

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

/**
 * Lists the providers whose models are available.
 *
 * @returns their IDs, once each, sorted
 */
function servedProviders(): string[] {
  return [...new Set(getAvailableModels().map((model) => model.provider))].toSorted()
}

describe("the proxy's own directory", () => {
  // Catches the proxy serving pi's logins, pi's models.json or pi's enabledModels again, a
  // project's .pi/settings.json in the directory it starts from choosing its models, or pi's
  // runtime writing its files (auth.json, models-store.json) into pi's directory: the operator's
  // pi setup would change what the proxy serves, which #408 exists to stop.
  test("serves its own directory's logins, models and settings, never pi's, and writes nothing to pi's", async () => {
    writeFileSync(join(piDirectory, 'auth.json'), PI_LOGIN, { mode: 0o600 })
    writeFileSync(join(piDirectory, 'models.json'), modelsJson('pi-only'))
    writeFileSync(join(piDirectory, 'settings.json'), JSON.stringify({ enabledModels: ['x/y'] }))
    const project = join(proxyDirectory, '..', 'project')
    mkdirSync(join(project, '.pi'), { recursive: true })
    writeFileSync(
      join(project, '.pi', 'settings.json'),
      JSON.stringify({ enabledModels: ['x/project'] })
    )
    vi.spyOn(process, 'cwd').mockReturnValue(project)
    mkdirSync(proxyDirectory, { recursive: true })
    writeFileSync(join(proxyDirectory, 'models.json'), modelsJson('proxy-only'))
    writeFileSync(
      join(proxyDirectory, 'settings.json'),
      JSON.stringify({ enabledModels: ['acme/proxy-only'] })
    )
    const piFilesBefore = filesIn(piDirectory)

    await initRegistry()
    vi.restoreAllMocks()

    expect({
      providers: servedProviders(),
      acmeModels: getAvailableModels()
        .filter((model) => model.provider === 'acme')
        .map((model) => model.id),
      enabledModels: await getEnabledModels(),
      piFiles: filesIn(piDirectory)
    }).toEqual({
      providers: ['acme'],
      acmeModels: ['proxy-only'],
      enabledModels: ['acme/proxy-only'],
      piFiles: piFilesBefore
    })
  })

  // Catches PI_SWITCHBOARD_AGENT_DIR not honoured as written: pointing it at pi's directory is the
  // documented way to keep the old behaviour, serving pi's logins and models.
  test("pointed at pi's directory on purpose, serves pi's logins and models", async () => {
    vi.stubEnv('PI_SWITCHBOARD_AGENT_DIR', piDirectory)
    writeFileSync(join(piDirectory, 'auth.json'), PI_LOGIN, { mode: 0o600 })
    writeFileSync(join(piDirectory, 'models.json'), modelsJson('pi-only'))

    await initRegistry()

    expect(servedProviders()).toEqual(['acme', 'openrouter'])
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

describe('a first run, with no directory yet', () => {
  // Catches the console's log file failing on a first run (#409 review): it opens before pi's
  // runtime creates the directory, and a sink whose file won't open stops for good.
  test('startup creates the directory owner-only, before the console log opens there', () => {
    const write = vi.fn<(line: string) => void>()
    loadConfigWithLogging({}, { format: 'json', write })
    const logPath = join(proxyDirectory, 'pi-switchboard.log')
    const failures: unknown[] = []
    const sink = rotatingFileSink(logPath, 1000, (error) => failures.push(error))
    sink({
      category: ['pi-switchboard', 'server'],
      level: 'info',
      message: ['first run'],
      rawMessage: 'first run',
      properties: {},
      timestamp: Date.now()
    })
    sink[Symbol.dispose]()

    expect({
      mode: statSync(proxyDirectory).mode & PERMISSION_BITS,
      logged: existsSync(logPath),
      failures
    }).toEqual({ mode: OWNER_ONLY_DIR, logged: true, failures: [] })
  })

  // Catches the first save (the console's Settings, the extension's panel) creating the directory
  // with the process's default mode, readable by other users.
  test('saving the config first creates the directory owner-only, and the file too', () => {
    expect(saveConfigToFile(DEFAULT_CONFIG)).toBe(true)

    expect({
      directory: statSync(proxyDirectory).mode & PERMISSION_BITS,
      file: statSync(join(proxyDirectory, 'proxy-config.json')).mode & PERMISSION_BITS
    }).toEqual({ directory: OWNER_ONLY_DIR, file: OWNER_ONLY_FILE })
  })

  // Catches a save reusing a temp file a crash left behind with a wider mode: the rename would
  // make the config file, and the token in it, readable by other users.
  test('a save narrows a temp file a crash left behind', () => {
    mkdirSync(proxyDirectory, { recursive: true, mode: OWNER_ONLY_DIR })
    writeFileSync(join(proxyDirectory, 'proxy-config.json.tmp'), '{}', { mode: 0o644 })

    expect(saveConfigToFile(DEFAULT_CONFIG)).toBe(true)

    expect(statSync(join(proxyDirectory, 'proxy-config.json')).mode & PERMISSION_BITS).toBe(
      OWNER_ONLY_FILE
    )
  })
})

/**
 * Starts the proxy's config loading, as the CLI and the console do, and collects its warnings.
 *
 * @returns each warning's properties
 */
function startupWarnings(): unknown[] {
  const lines: string[] = []
  loadConfigWithLogging({}, { format: 'json', write: (line) => lines.push(line) })
  return lines
    .map((line): unknown => JSON.parse(line))
    .filter((record) => isRecord(record) && record['level'] === 'WARN')
    .map((record) => (isRecord(record) ? record['properties'] : undefined))
}

describe('an upgraded install', () => {
  // Catches an upgraded proxy that has models (from environment keys, say) starting on default
  // settings without a word, its aliases and routing gone; or the warning repeated once the
  // operator has copied the file.
  test("warns that pi's proxy-config.json is no longer read, until the proxy has its own", () => {
    writeFileSync(join(piDirectory, 'proxy-config.json'), '{"port":5000}')
    const before = startupWarnings()
    writeFileSync(join(proxyDirectory, 'proxy-config.json'), '{"port":5000}', { mode: 0o600 })

    expect({ before, after: startupWarnings() }).toEqual({
      before: [{ piConfigPath: join(piDirectory, 'proxy-config.json'), agentDir: proxyDirectory }],
      after: []
    })
  })

  // Catches a directory made by hand with `mkdir -p` (the umask's 0755) left open to other users
  // without a word: it holds the proxy token, the stats and the logs.
  test('warns once when its directory is open to other users', () => {
    mkdirSync(proxyDirectory, { recursive: true, mode: 0o755 })
    chmodSync(proxyDirectory, 0o755)

    expect([...startupWarnings(), ...startupWarnings()]).toEqual([
      { agentDir: proxyDirectory, mode: '755' }
    ])
  })
})
