/**
 * The admin UI's proxy token routes (#430) against a real `proxy-config.json` and the API app
 * sharing its proxy auth: an editor makes a token, which is answered once and applied at once; the
 * old token is refused right after; turning auth off is refused beyond loopback; a flag or env var
 * and a viewer are refused; no token value reaches a log line or the activity record.
 */

import { resetSync } from '@logtape/logtape'
import { configureLogging } from '@proxy/logging'
import { createProxyAuthSwitch, type ProxyAuthSwitch } from '@proxy/server/proxy-auth'
import type { ProxyEnv } from '@proxy/server/types'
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
import * as z from 'zod'

import {
  adminApp,
  adminRequest,
  auditRecords,
  savedConfig,
  type TestRole
} from '../fixtures/admin-app'
import {
  type FixtureAgentDir,
  loadFixtureAgentDir,
  offlineProvider,
  writeProxyConfig
} from '../fixtures/agent-dir'
import { testApp, testConfig } from '../helpers'

/** The token the config file starts with. */
const OLD_TOKEN = 'notarealsecret-old-proxy-token'
/** The path past proxy auth answers 404 (the route is off); before it, proxy auth answers 401. */
const PAST_AUTH = 404
const REFUSED = 401
/** The API listener's bind address for a proxy that is not on this machine only. */
const BEYOND_LOOPBACK = '0.0.0.0'

/** What `GET /admin/api/settings` answers, as far as this test reads it. */
const SettingsReadSchema = z.looseObject({
  settings: z.array(
    z.looseObject({ key: z.string().trim(), saved: z.string().trim(), value: z.unknown() })
  )
})

let agentDir: FixtureAgentDir
let lines: string[]

beforeAll(async () => {
  agentDir = await loadFixtureAgentDir({
    modelsJson: { providers: { local: offlineProvider('alpha') } }
  })
})

afterAll(() => {
  agentDir.remove()
  vi.unstubAllEnvs()
})

beforeEach(() => {
  writeProxyConfig(agentDir.path, { authToken: OLD_TOKEN, port: 4141 })
  lines = []
  configureLogging({ level: 'info', format: 'json', write: (line) => lines.push(line) })
})

afterEach(() => {
  resetSync()
})

/** One proxy: its API and its admin app, sharing one proxy auth switch as the server does. */
interface Proxy {
  readonly api: Hono<ProxyEnv>
  readonly admin: Hono
  readonly proxyAuth: ProxyAuthSwitch
}

/**
 * Starts a proxy with the old token, on a bind address, with optional overrides.
 *
 * @param host - the API listener's bind address
 * @param overrides - the settings a flag or env var holds
 * @returns the API and the admin app over it
 */
function proxyOn(host: string, overrides: Record<string, string> = {}): Proxy {
  const proxyAuth = createProxyAuthSwitch({ kind: 'token', token: OLD_TOKEN })
  const running = { ...testConfig(), host, proxyAuth: { kind: 'token' as const, token: OLD_TOKEN } }
  return {
    api: testApp(running, undefined, proxyAuth),
    admin: adminApp({ running, overrides, proxyAuth }),
    proxyAuth
  }
}

/**
 * Sends a request to the API with a token, or none, and says whether proxy auth let it past.
 *
 * @param api - the API app
 * @param token - the bearer token to send, or `undefined` for none
 * @returns the status: 401 when proxy auth refused it
 */
async function apiStatus(api: Hono<ProxyEnv>, token: string | undefined): Promise<number> {
  const response = await api.request('/v1/responses', {
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` }
  })
  await response.text()
  return response.status
}

/**
 * Asks the admin API for the proxy token, as a role.
 *
 * @param admin - the admin app
 * @param role - who asks
 * @returns the response
 */
function generate(admin: Hono, role: TestRole): Promise<Response> {
  return adminRequest(admin, { method: 'POST', path: '/proxy-token', role })
}

/**
 * Turns proxy auth off through the admin API, as a role.
 *
 * @param admin - the admin app
 * @param role - who asks
 * @returns the response
 */
function turnOff(admin: Hono, role: TestRole): Promise<Response> {
  return adminRequest(admin, { method: 'DELETE', path: '/proxy-token', role })
}

/**
 * Reads the token a generate answer carried.
 *
 * @param response - the answer to a generate request
 * @returns the token
 */
async function tokenOf(response: Response): Promise<string> {
  const body: unknown = await response.json()
  if (typeof body !== 'object' || body === null || !('token' in body)) {
    throw new Error('the answer carries no token')
  }
  return String(body.token)
}

describe('admin proxy token', () => {
  // Catches a token shown again on a later read, or one not sent with no-store: the answer carries
  // it once, and the settings read says only that auth is on.
  test('answers a generated token once, no-store, and later reads show only on', async () => {
    const { admin } = proxyOn('127.0.0.1')

    const response = await generate(admin, 'editor')
    const token = await tokenOf(response)
    const settings = await adminRequest(admin, { method: 'GET', path: '/settings', role: 'viewer' })
    const text = await settings.text()
    const row = SettingsReadSchema.parse(JSON.parse(text)).settings.find(
      (setting) => setting.key === 'authToken'
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(token).not.toBe(OLD_TOKEN)
    expect(text).not.toContain(token)
    expect(row).toMatchObject({ saved: 'on', value: null })
  })

  // Catches the new token only applied at the next start, or saved elsewhere than the file the
  // proxy reads at startup: the token is in the file, and the API refuses the old one at once.
  test('the old token gets 401 right after a new one is made, and the new one passes', async () => {
    const { api, admin } = proxyOn('127.0.0.1')
    expect(await apiStatus(api, OLD_TOKEN)).toBe(PAST_AUTH)

    const token = await tokenOf(await generate(admin, 'editor'))

    expect(savedConfig(agentDir.path)).toMatchObject({ authToken: token })
    expect(await apiStatus(api, OLD_TOKEN)).toBe(REFUSED)
    expect(await apiStatus(api, token)).toBe(PAST_AUTH)
    expect(await apiStatus(api, undefined)).toBe(REFUSED)
  })

  // Catches turning auth off beyond this machine: the listener is refused with a named error, auth
  // stays on, and the file keeps its token.
  test('turning auth off is refused beyond loopback, and the token still works', async () => {
    const { api, admin } = proxyOn(BEYOND_LOOPBACK)

    const response = await turnOff(admin, 'editor')

    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({
      error: { code: 'auth_required_beyond_loopback' }
    })
    expect(savedConfig(agentDir.path)).toMatchObject({ authToken: OLD_TOKEN })
    expect(await apiStatus(api, OLD_TOKEN)).toBe(PAST_AUTH)
  })

  // Catches turning auth off on loopback refused, unsaved, or unaudited: it turns off at once, the
  // file saves it, and the audit record names the change.
  test('turning auth off works on loopback: saved, applied, and audited', async () => {
    const { api, admin } = proxyOn('127.0.0.1')

    const response = await turnOff(admin, 'editor')

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ proxyAuth: 'off' })
    expect(savedConfig(agentDir.path)).toMatchObject({ authToken: '' })
    expect(await apiStatus(api, undefined)).toBe(PAST_AUTH)
    expect(auditRecords(lines)).toMatchObject([{ properties: { login: 'alice' } }])
  })

  // Catches the one ordering that slipped past both guards: on a loopback proxy, a bind address
  // beyond this machine saved for the next start, then auth turned off, would leave a file that
  // starts open (#466 review). The saved address counts too.
  test('turning auth off is refused when the saved bind address is beyond loopback', async () => {
    writeProxyConfig(agentDir.path, { authToken: OLD_TOKEN, port: 4141, host: '0.0.0.0' })
    const { admin } = proxyOn('127.0.0.1')

    const response = await turnOff(admin, 'editor')

    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({
      error: { code: 'auth_required_beyond_loopback', message: expect.stringContaining('saved') }
    })
    expect(savedConfig(agentDir.path)).toMatchObject({ authToken: OLD_TOKEN })
  })

  // Catches a change to a token a flag or env var sets: it wins at the next start, so both routes
  // refuse it and the file keeps its token.
  test.each([['--auth-token'], ['PI_SWITCHBOARD_AUTH_TOKEN']])(
    'a token set by %s is refused by both routes',
    async (source) => {
      const { api, admin } = proxyOn('127.0.0.1', { authToken: source })

      const made = await generate(admin, 'editor')
      const off = await turnOff(admin, 'editor')

      expect(made.status).toBe(409)
      expect(off.status).toBe(409)
      expect(await made.json()).toMatchObject({ error: { code: 'set_by_override' } })
      expect(savedConfig(agentDir.path)).toMatchObject({ authToken: OLD_TOKEN })
      expect(await apiStatus(api, OLD_TOKEN)).toBe(PAST_AUTH)
    }
  )

  // Catches a viewer who changes the token: the API refuses a viewer's write before any route, and
  // the token and the file stay as they were.
  test('a viewer is refused both routes', async () => {
    const { api, admin } = proxyOn('127.0.0.1')

    const made = await generate(admin, 'viewer')
    const off = await turnOff(admin, 'viewer')

    expect(made.status).toBe(403)
    expect(off.status).toBe(403)
    expect(await made.json()).toMatchObject({ error: { code: 'editor_only' } })
    expect(savedConfig(agentDir.path)).toMatchObject({ authToken: OLD_TOKEN })
    expect(await apiStatus(api, OLD_TOKEN)).toBe(PAST_AUTH)
  })

  // Catches a token value in a log line or in the activity record: the change is logged and
  // recorded as changed or off, and neither the generated token nor the old one appears in either.
  test('no token value reaches a log line or the activity record', async () => {
    const { admin } = proxyOn('127.0.0.1')
    const token = await tokenOf(await generate(admin, 'editor'))
    await turnOff(admin, 'editor')

    const activity = await adminRequest(admin, {
      method: 'GET',
      path: '/activity',
      role: 'viewer'
    })
    const activityText = await activity.text()

    expect(lines.join('\n')).toContain('changed the proxy token')
    expect(activityText).toContain('authToken')
    for (const secret of [token, OLD_TOKEN]) {
      expect(lines.join('\n')).not.toContain(secret)
      expect(activityText).not.toContain(secret)
    }
  })
})
