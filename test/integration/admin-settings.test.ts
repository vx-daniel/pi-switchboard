/**
 * The admin UI's settings (#367, phase 2) against a real `proxy-config.json`: an editor's change is
 * saved and logged with who made it; a viewer's, the proxy token, a bad value and a write over an
 * unreadable file are refused.
 */

import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { resetSync } from '@logtape/logtape'
import { configureLogging } from '@proxy/logging'
import type { Hono } from 'hono'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi
} from 'vite-plus/test'

import {
  ADMIN_HOST,
  adminApp,
  adminRequest,
  auditRecords,
  savedConfig,
  sessionCookie,
  type TestRole
} from '../fixtures/admin-app'
import {
  type FixtureAgentDir,
  loadFixtureAgentDir,
  offlineProvider,
  writeProxyConfig
} from '../fixtures/agent-dir'

const TOKEN = 'notarealsecret-proxy-token'

let agentDir: FixtureAgentDir
let lines: string[]
let app: Hono

beforeAll(async () => {
  agentDir = await loadFixtureAgentDir({
    modelsJson: { providers: { local: offlineProvider('alpha') } }
  })
  // A running proxy without proxy auth, with `--port` given and the docs page set by env var.
  app = adminApp({ overrides: { port: '--port', docsUi: 'PI_SWITCHBOARD_DOCS_UI' } })
})

afterAll(() => {
  agentDir.remove()
  vi.unstubAllEnvs()
})

beforeEach(() => {
  writeProxyConfig(agentDir.path, { authToken: TOKEN, port: 4141 })
  lines = []
  configureLogging({ level: 'info', format: 'json', write: (line) => lines.push(line) })
})

afterEach(() => {
  resetSync()
})

/**
 * Changes a setting from the admin UI.
 *
 * @param role - who changes it
 * @param key - the setting
 * @param body - what is sent
 * @returns the response
 */
function put(role: TestRole, key: string, body: unknown): Promise<Response> {
  return adminRequest(app, { method: 'PUT', path: `/settings/${key}`, role, body })
}

describe('admin settings', () => {
  // Catches the page told nothing of the token, or given it: proxy auth shows on or off only, a
  // setting a flag holds says so, and a restart-only setting says when it applies.
  test('lists each setting with its value, its input and what holds it', async () => {
    const response = await adminRequest(app, { method: 'GET', path: '/settings', role: 'viewer' })
    const text = await response.text()

    expect(text).not.toContain(TOKEN)
    expect(JSON.parse(text)).toMatchObject({
      fileProblem: null,
      settings: expect.arrayContaining([
        expect.objectContaining({
          key: 'authToken',
          saved: 'on',
          value: null,
          input: { kind: 'token', beyondLoopback: false }
        }),
        expect.objectContaining({
          key: 'port',
          override: '--port',
          applies: 'restart',
          input: { kind: 'int', min: 1, max: 65_535 }
        }),
        expect.objectContaining({
          key: 'customModels',
          input: { kind: 'many', options: ['local/alpha'] }
        })
      ])
    })
  })

  // Catches Turn off offered while the saved bind address is beyond loopback: the route refuses
  // it, so the page must disable it too (#466 review).
  test('marks proxy auth beyond loopback when the saved bind address is', async () => {
    writeProxyConfig(agentDir.path, { authToken: TOKEN, port: 4141, host: '0.0.0.0' })

    const response = await adminRequest(app, { method: 'GET', path: '/settings', role: 'viewer' })

    expect(await response.json()).toMatchObject({
      settings: expect.arrayContaining([
        expect.objectContaining({
          key: 'authToken',
          input: { kind: 'token', beyondLoopback: true }
        })
      ])
    })
  })

  // Catches an editor's change not saved where the proxy reads it, or saved with no record of who
  // made it.
  test("saves an editor's change and logs who made it", async () => {
    const response = await put('editor', 'upstreamTimeoutSec', { value: 300 })

    expect(response.status).toBe(200)
    expect(savedConfig(agentDir.path)).toMatchObject({ upstreamTimeoutSec: 300, authToken: TOKEN })
    expect(auditRecords(lines)).toMatchObject([
      {
        properties: {
          login: 'alice',
          setting: 'upstreamTimeoutSec',
          before: '120 s',
          after: '300 s'
        }
      }
    ])
  })

  // Catches a viewer, the proxy token, a value the file would refuse, or listening beyond loopback
  // without confirming getting through: none changes the file.
  test.each([
    {
      refused: "a viewer's change",
      role: 'viewer',
      key: 'stats',
      body: { value: false },
      status: 403,
      code: 'editor_only'
    },
    {
      refused: 'the proxy token',
      role: 'editor',
      key: 'authToken',
      body: { value: 'x' },
      status: 400,
      code: 'use_token_route'
    },
    {
      refused: 'a timeout out of range',
      role: 'editor',
      key: 'upstreamTimeoutSec',
      body: { value: 10_000_000 },
      status: 400,
      code: 'invalid_value'
    },
    {
      refused: 'a setting a flag sets',
      role: 'editor',
      key: 'port',
      body: { value: 4000 },
      status: 409,
      code: 'set_by_override'
    },
    {
      refused: 'a setting an env var sets',
      role: 'editor',
      key: 'docsUi',
      body: { value: true },
      status: 409,
      code: 'set_by_override'
    },
    {
      refused: 'an unknown setting',
      role: 'editor',
      key: 'colour',
      body: { value: 1 },
      status: 404,
      code: 'unknown_setting'
    },
    {
      refused: 'listening everywhere unconfirmed',
      role: 'editor',
      key: 'host',
      body: { value: '0.0.0.0' },
      status: 400,
      code: 'confirm_required'
    }
  ] as const)('refuses $refused', async ({ role, key, body, status, code }) => {
    const before = savedConfig(agentDir.path)

    const response = await put(role, key, body)

    expect(response.status).toBe(status)
    expect(await response.json()).toMatchObject({ error: { code } })
    expect(savedConfig(agentDir.path)).toEqual(before)
  })

  // Catches the admin UI writing over a file it can't parse, which would lose what the operator had.
  test('never writes over an unusable file', async () => {
    writeFileSync(join(agentDir.path, 'proxy-config.json'), '{ not json')

    const response = await put('editor', 'stats', { value: false })

    expect(response.status).toBe(409)
    expect(readFileSync(join(agentDir.path, 'proxy-config.json'), 'utf8')).toBe('{ not json')
  })

  // Catches a cross-site page changing settings through an editor's browser: a write without the
  // admin UI's Origin is refused before it reaches the setting.
  test('refuses a write without the admin UI’s Origin', async () => {
    const response = await app.request('/admin/api/settings/stats', {
      method: 'PUT',
      headers: {
        'host': ADMIN_HOST,
        'cookie': sessionCookie('editor'),
        'content-type': 'application/json'
      },
      body: JSON.stringify({ value: false })
    })

    expect(response.status).toBe(403)
    expect(savedConfig(agentDir.path)).not.toHaveProperty('stats')
  })

  describe('where each setting comes from (#436)', () => {
    // Catches a source misnamed: the flag or env var that wins, the file naming a setting (in
    // `routing` too), or the default for one it leaves out, each with the default to put back;
    // and a row missing the flag and env var that can set it, or naming a flag where none exists.
    test('names each setting’s source and default', async () => {
      writeProxyConfig(agentDir.path, {
        authToken: TOKEN,
        port: 4141,
        upstreamTimeoutSec: 300,
        routing: { reserve: { local: 10 } }
      })

      const response = await adminRequest(app, { method: 'GET', path: '/settings', role: 'viewer' })
      const body: unknown = await response.json()

      expect(body).toMatchObject({
        settings: expect.arrayContaining([
          expect.objectContaining({
            key: 'port',
            source: 'flag',
            override: '--port',
            flag: '--port',
            env: 'PI_SWITCHBOARD_PORT'
          }),
          expect.objectContaining({ key: 'consoleLog', flag: null }),
          expect.objectContaining({
            key: 'docsUi',
            source: 'env',
            override: 'PI_SWITCHBOARD_DOCS_UI'
          }),
          expect.objectContaining({
            key: 'upstreamTimeoutSec',
            source: 'file',
            value: 300,
            defaultValue: 120,
            atDefault: false
          }),
          expect.objectContaining({ key: 'reserve', source: 'file', defaultValue: {} }),
          expect.objectContaining({
            key: 'stats',
            source: 'default',
            value: true,
            atDefault: true
          })
        ])
      })
    })

    // Catches a reset that writes something other than the default, or that leaves no record.
    test('a reset writes the default and is logged', async () => {
      writeProxyConfig(agentDir.path, { authToken: TOKEN, upstreamTimeoutSec: 300 })

      const response = await put('editor', 'upstreamTimeoutSec', { value: 120 })
      const body: unknown = await response.json()

      expect(savedConfig(agentDir.path)).toMatchObject({ upstreamTimeoutSec: 120 })
      expect(body).toMatchObject({
        settings: expect.arrayContaining([
          expect.objectContaining({ key: 'upstreamTimeoutSec', atDefault: true })
        ])
      })
      expect(auditRecords(lines)).toMatchObject([
        { properties: { setting: 'upstreamTimeoutSec', before: '300 s', after: '120 s' } }
      ])
    })

    // Catches the file view giving a secret away to a viewer: the proxy token, the usage export's
    // header values (a collector's API key, #424) or a key in its endpoint's query; or showing a
    // file when there is none.
    test('shows the file with its secrets masked, or none without a file', async () => {
      writeProxyConfig(agentDir.path, {
        authToken: TOKEN,
        port: 4141,
        usageExport: {
          otlp: {
            endpoint: 'http://127.0.0.1:4318/ingest?key=notarealsecret-query-key',
            headers: { Authorization: 'Bearer notarealsecret-collector-key' }
          }
        }
      })
      const withFile = await adminRequest(app, { method: 'GET', path: '/settings', role: 'viewer' })
      const text = await withFile.text()
      rmSync(join(agentDir.path, 'proxy-config.json'))
      const withoutFile = await adminRequest(app, {
        method: 'GET',
        path: '/settings',
        role: 'viewer'
      })

      expect(text).not.toMatch(/notarealsecret/u)
      expect(JSON.parse(text)).toMatchObject({
        configFile: {
          port: 4141,
          authToken: '•••• (set)',
          usageExport: {
            otlp: {
              endpoint: 'http://127.0.0.1:4318/ingest?••••',
              headers: { Authorization: '•••• (set in the file)' }
            }
          }
        }
      })
      expect(await withoutFile.json()).toMatchObject({ configFile: null })
    })
  })
})
