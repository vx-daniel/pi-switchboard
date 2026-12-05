/**
 * The admin UI's own settings (#428) through the Settings API against a real `proxy-config.json`:
 * the two it never writes are refused by name, the last editor and the operator's own entry are
 * kept, an address the listener's start checks reject is refused with their text, owners are shown
 * but never written, a flag or env var locks a setting, and each write is recorded.
 */

import { resetSync } from '@logtape/logtape'
import { ADMIN_UI_DEFAULTS } from '@proxy/config/admin-schema'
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
import { testConfig } from '../helpers'

/** Sign-in secrets: the start checks (`adminUiProblems`) read them from the environment. */
const SIGN_IN_ENV = {
  PI_SWITCHBOARD_GITHUB_CLIENT_ID: 'Iv1.notarealclient',
  PI_SWITCHBOARD_GITHUB_CLIENT_SECRET: 'notarealsecret-client-secret',
  PI_SWITCHBOARD_ADMIN_SESSION_KEY: 'notarealsecret-session-key-0123456789abcdef'
}

let agentDir: FixtureAgentDir
let lines: string[]
let app: Hono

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
  for (const [envVar, envValue] of Object.entries(SIGN_IN_ENV)) vi.stubEnv(envVar, envValue)
  // No owner unless a test names one. Unset, not empty: an empty owners var is refused.
  vi.stubEnv('PI_SWITCHBOARD_ADMIN_OWNERS', undefined)
  writeAdminUi({ editors: ['alice'], viewers: ['bob'] })
  lines = []
  configureLogging({ level: 'info', format: 'json', write: (line) => lines.push(line) })
  app = adminApp()
})

afterEach(() => {
  resetSync()
})

/**
 * Writes the config file's `adminUi` section: the defaults, with these fields changed.
 *
 * @param adminUi - the fields to change
 */
function writeAdminUi(adminUi: Record<string, unknown>): void {
  writeProxyConfig(agentDir.path, { port: 4141, adminUi: { ...ADMIN_UI_DEFAULTS, ...adminUi } })
}

/**
 * Changes a setting from the admin UI as an editor or a viewer.
 *
 * @param role - who changes it
 * @param key - the setting
 * @param value - the value sent
 * @param confirm - whether the change is confirmed
 * @returns the response
 */
function put(role: TestRole, key: string, value: unknown, confirm = false): Promise<Response> {
  return adminRequest(app, {
    method: 'PUT',
    path: `/settings/${key}`,
    role,
    body: { value, confirm }
  })
}

/**
 * Reads the newest activity entries as a viewer.
 *
 * @param query - the query string
 * @returns the response's body
 */
async function activity(query = '?limit=5'): Promise<unknown> {
  const response = await adminRequest(app, {
    method: 'GET',
    path: `/activity${query}`,
    role: 'viewer'
  })
  return response.json()
}

describe("the admin UI's own settings (#428)", () => {
  // Catches a write to githubUrl or enabled that reaches the file, or that is refused without
  // naming the setting: a changed GitHub address lets whoever runs it sign in as anyone.
  test.each([
    { key: 'adminUi.githubUrl', value: 'https://example.com' },
    { key: 'adminUi.enabled', value: false }
  ])('refuses $key by name and saves nothing', async ({ key, value }) => {
    const response = await put('editor', key, value)
    const body: unknown = await response.json()

    expect(response.status).toBe(400)
    expect(body).toMatchObject({ error: { code: 'not_from_admin_ui' } })
    expect(JSON.stringify(body)).toContain(key)
    expect(savedConfig(agentDir.path)).toMatchObject({ adminUi: { editors: ['alice'] } })
  })

  // Catches the last editor removed while nobody owns the admin UI: everyone would be locked out.
  test('refuses an empty editors list when no owner is set', async () => {
    const response = await put('editor', 'adminEditors', [])

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: { code: 'last_editor' } })
    expect(savedConfig(agentDir.path)).toMatchObject({ adminUi: { editors: ['alice'] } })
  })

  // Catches owners (`PI_SWITCHBOARD_ADMIN_OWNERS`) not counting as editors: with an owner set, an
  // empty editors list is allowed, since the owner still signs in.
  test('allows an empty editors list while an owner is set', async () => {
    vi.stubEnv('PI_SWITCHBOARD_ADMIN_OWNERS', 'carol')

    const response = await put('editor', 'adminEditors', [], true)

    expect(response.status).toBe(200)
    expect(savedConfig(agentDir.path)).toMatchObject({ adminUi: { editors: [] } })
  })

  // Catches an editor locking themselves out by removing their own entry without confirming it.
  test('asks an editor to confirm removing their own entry, and saves once confirmed', async () => {
    writeAdminUi({ editors: ['alice', 'bob'] })

    const asked = await put('editor', 'adminEditors', ['bob'])
    expect(asked.status).toBe(400)
    expect(await asked.json()).toMatchObject({
      error: { code: 'confirm_required', message: expect.stringContaining('your own entry') }
    })
    expect(savedConfig(agentDir.path)).toMatchObject({ adminUi: { editors: ['alice', 'bob'] } })

    const confirmed = await put('editor', 'adminEditors', ['bob'], true)
    expect(confirmed.status).toBe(200)
    expect(savedConfig(agentDir.path)).toMatchObject({ adminUi: { editors: ['bob'] } })
  })

  // Catches an editor adding themselves to the viewers unasked, and a change to someone else's
  // entry asking for a confirmation it does not need.
  test("asks to confirm adding oneself to the viewers, not changing someone else's entry", async () => {
    const own = await put('editor', 'adminViewers', ['bob', 'alice'])
    expect(own.status).toBe(400)
    expect(await own.json()).toMatchObject({ error: { code: 'confirm_required' } })

    const others = await put('editor', 'adminViewers', ['bob', 'carol'])
    expect(others.status).toBe(200)
    expect(savedConfig(agentDir.path)).toMatchObject({ adminUi: { viewers: ['bob', 'carol'] } })
  })

  // Catches a listener address the start checks reject saved, or refused without their text: a
  // non-https address beyond loopback is what the listener would refuse to start with.
  test('refuses a listener address the start checks reject, with their text', async () => {
    const response = await put('editor', 'adminHost', '0.0.0.0', true)

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      error: { code: 'invalid_value', message: expect.stringContaining('is not https') }
    })
    expect(savedConfig(agentDir.path)).toMatchObject({ adminUi: { host: '127.0.0.1' } })
  })

  // Catches a valid address saved without confirmation, or confirmed without naming the address
  // the listener moves to: the answer says where to open the admin UI after the restart.
  test('asks to confirm a valid address, names it, then saves it', async () => {
    const asked = await put('editor', 'adminPublicUrl', 'https://admin.example.com')
    expect(asked.status).toBe(400)
    expect(await asked.json()).toMatchObject({
      error: {
        code: 'confirm_required',
        message: expect.stringContaining('https://admin.example.com')
      }
    })

    const confirmed = await put('editor', 'adminPublicUrl', 'https://admin.example.com', true)
    expect(confirmed.status).toBe(200)
    expect(await confirmed.json()).toMatchObject({ adminAddress: 'https://admin.example.com' })
    expect(savedConfig(agentDir.path)).toMatchObject({
      adminUi: { publicUrl: 'https://admin.example.com' }
    })
  })

  // Catches a port outside the TCP range saved, or a valid port saved without naming the listener's
  // own address after the restart.
  test('refuses a port out of range, and names the new listener address once confirmed', async () => {
    const outOfRange = await put('editor', 'adminPort', 70_000, true)
    expect(outOfRange.status).toBe(400)
    expect(await outOfRange.json()).toMatchObject({ error: { code: 'invalid_value' } })

    const confirmed = await put('editor', 'adminPort', 4150, true)
    expect(confirmed.status).toBe(200)
    expect(await confirmed.json()).toMatchObject({ adminAddress: 'http://127.0.0.1:4150' })
  })

  // Catches an admin port equal to the API's saved: at the next start the admin listener can't
  // bind, and the proxy stops with it (#465 review).
  test('refuses the API listener’s port for the admin listener', async () => {
    const clash = await put('editor', 'adminPort', 4141, true)

    expect(clash.status).toBe(400)
    expect(await clash.json()).toMatchObject({
      error: { code: 'invalid_value', message: expect.stringContaining("API listener's") }
    })
  })

  // Catches owners written from the admin UI, or shown as anything but the environment's list.
  test('shows the owners read-only and refuses any write to them', async () => {
    const owned = adminApp({
      running: { ...testConfig(), adminUi: { ...testConfig().adminUi, owners: ['carol'] } }
    })
    const snapshot = await adminRequest(owned, { method: 'GET', path: '/settings', role: 'viewer' })
    expect(await snapshot.json()).toMatchObject({ owners: ['carol'] })

    const write = await adminRequest(owned, {
      method: 'PUT',
      path: '/settings/adminOwners',
      role: 'editor',
      body: { value: ['dave'], confirm: true }
    })
    expect(write.status).toBe(404)
    expect(await write.json()).toMatchObject({ error: { code: 'unknown_setting' } })
  })

  // Catches a setting an env var holds offered for a write that the file would not show: the
  // lock applies to the admin UI's settings as to the others.
  test('refuses a write to a setting an env var holds, with 409', async () => {
    const locked = adminApp({ overrides: { adminEditors: 'PI_SWITCHBOARD_ADMIN_EDITORS' } })
    const response = await adminRequest(locked, {
      method: 'PUT',
      path: '/settings/adminEditors',
      role: 'editor',
      body: { value: ['bob'], confirm: false }
    })

    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: 'set_by_override' } })
  })

  // Catches the admin UI's settings missing from the Settings page, or listed in the wrong section
  // or with the wrong input.
  test('lists them in the Admin UI section with the inputs they take', async () => {
    const response = await adminRequest(app, { method: 'GET', path: '/settings', role: 'viewer' })

    expect(await response.json()).toMatchObject({
      adminAddress: 'http://127.0.0.1:4142',
      settings: expect.arrayContaining([
        expect.objectContaining({
          key: 'adminEditors',
          section: 'admin',
          applies: 'restart',
          input: { kind: 'logins' }
        }),
        expect.objectContaining({
          key: 'adminPort',
          section: 'admin',
          input: { kind: 'int', min: 1, max: 65_535 }
        })
      ])
    })
  })

  // Catches the listener's switch and the GitHub address missing from the snapshot the page shows
  // them read-only from (#445), or shown as the file's values but not the ones the file holds.
  test('gives the listener switch and the GitHub address read-only', async () => {
    writeAdminUi({ enabled: true, githubUrl: 'https://ghe.example.com' })
    const response = await adminRequest(app, { method: 'GET', path: '/settings', role: 'viewer' })

    expect(await response.json()).toMatchObject({
      adminEnabled: true,
      githubUrl: 'https://ghe.example.com'
    })
  })

  // Catches a write that is saved but not recorded, or recorded without who, what and the values
  // before and after; and a refusal missing from the record.
  test('records each write in the activity record and the audit log, and each refusal', async () => {
    await put('editor', 'adminViewers', ['bob', 'carol'])
    await put('editor', 'adminEditors', [])

    expect(await activity('?limit=2')).toMatchObject({
      entries: [
        { actor: 'alice', action: 'refused', target: 'PUT /admin/api/settings/adminEditors' },
        {
          actor: 'alice',
          surface: 'web',
          action: 'setting',
          target: 'adminViewers',
          before: 'bob',
          after: 'bob, carol'
        }
      ]
    })
    expect(auditRecords(lines)).toMatchObject([
      {
        properties: {
          login: 'alice',
          setting: 'adminViewers',
          before: 'bob',
          after: 'bob, carol'
        }
      }
    ])
  })
})
