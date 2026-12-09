/**
 * The in-process reload (#429): `POST /admin/api/reload` applies the saved config to the running
 * proxy, refuses a config it cannot run with and keeps the old one, and moves a listener whose
 * address changed without cutting an answer in flight off.
 */

import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
import { Agent, createServer, request as httpRequest, type Server } from 'node:http'
import type { Socket } from 'node:net'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { readActivity } from '@proxy/activity/trail'
import { readLoginAgain, resetLoginAgain, startLoginAgain } from '@proxy/admin/login-again'
import { loadConfig, type ServerConfig } from '@proxy/config/env'
import { createProxyAuthSwitch } from '@proxy/server/proxy-auth'
import { ListenFailure, type ProxyProcess, startProxy } from '@proxy/server/proxy-process'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vite-plus/test'

import { sessionCookie } from '../fixtures/admin-app'
import { type FixtureAgentDir, loadFixtureAgentDir, writeProxyConfig } from '../fixtures/agent-dir'
import { freePort } from '../fixtures/local-server'
import {
  chunk,
  type MockProvider,
  sse,
  startMockProvider,
  textChunks
} from '../fixtures/mock-provider'

/** One megabyte, in bytes: the body-size limit is set in megabytes. */
const MB = 1024 * 1024
/** Between the slow stream's chunks: long enough to reload while it streams. */
const CHUNK_INTERVAL_MS = 150
/** The text the slow stream sends, one chunk each. */
const STREAM_TEXT = ['one ', 'two ', 'three ', 'four']
/** How often a test looks for a retired listener to refuse, and how many times. */
const RETIRE_POLL_MS = 20
const RETIRE_POLLS = 50
/** The key the admin UI seals sessions with, given to the process through the environment. */
const SESSION_KEY = 'notarealsecret-session-key-0123456789abcdef'

let mock: MockProvider
let agentDir: FixtureAgentDir
let proxy: ProxyProcess | undefined
/** The admin listener's port, as the file names it now. */
let adminPort: number

beforeAll(async () => {
  mock = await startMockProvider({
    'slow-mock': sse([...textChunks(...STREAM_TEXT), chunk({}, 'stop')], {
      intervalMs: CHUNK_INTERVAL_MS
    })
  })
  vi.stubEnv('PI_SWITCHBOARD_GITHUB_CLIENT_ID', 'Iv1.notarealclient')
  vi.stubEnv('PI_SWITCHBOARD_GITHUB_CLIENT_SECRET', 'notarealsecret-client-secret')
  vi.stubEnv('PI_SWITCHBOARD_ADMIN_SESSION_KEY', SESSION_KEY)
  agentDir = await loadFixtureAgentDir({
    modelsJson: {
      providers: {
        alpha: {
          baseUrl: `${mock.origin}/v1`,
          api: 'openai-completions',
          apiKey: 'notarealsecret-mock-provider-key',
          models: [{ id: 'slow-mock' }]
        }
      }
    }
  })
})

afterAll(async () => {
  proxy?.close()
  await mock.close()
  vi.unstubAllEnvs()
  agentDir.remove()
})

/**
 * The `proxy-config.json` a test saves: the API on a free port, the admin UI on `admin`, and the
 * settings given.
 *
 * @param api - the API listener's port
 * @param settings - the settings beyond the listeners
 * @param admin - the admin UI's port
 * @returns the file's contents
 */
function fileWith(
  api: number,
  settings: Record<string, unknown>,
  admin: number = adminPort
): Record<string, unknown> {
  return { host: '127.0.0.1', port: api, ...settings, adminUi: adminSection(admin) }
}

/**
 * The `adminUi` section of the file: the admin UI on at `admin`, with `alice` an editor and `bob`
 * a viewer.
 *
 * @param admin - the admin listener's port
 * @returns the section
 */
function adminSection(admin: number): {
  enabled: boolean
  host: string
  port: number
  publicUrl: string
  editors: string[]
  viewers: string[]
} {
  return {
    enabled: true,
    host: '127.0.0.1',
    port: admin,
    publicUrl: `http://127.0.0.1:${String(admin)}`,
    editors: ['alice'],
    viewers: ['bob']
  }
}

/**
 * Saves a config and starts the proxy on it, retiring any proxy a test started before.
 *
 * @param settings - the settings beyond the listeners
 * @returns the running proxy
 */
async function start(settings: Record<string, unknown> = {}): Promise<ProxyProcess> {
  proxy?.close()
  adminPort = await freePort()
  writeProxyConfig(agentDir.path, fileWith(await freePort(), settings))
  const config = loadConfig({})
  proxy = await startProxy({
    config,
    overrides: {},
    proxyAuth: createProxyAuthSwitch(config.proxyAuth),
    load: () => loadConfig({}),
    logAs: () => {}
  })
  return proxy
}

/**
 * The running proxy, for the current config and addresses.
 *
 * @returns the proxy
 */
function running(): ProxyProcess {
  if (proxy === undefined) throw new Error('no proxy running')
  return proxy
}

/**
 * The API's base URL, for the listener's address now.
 *
 * @param config - the config the proxy runs
 * @returns the URL
 */
function apiUrlOf(config: ServerConfig): string {
  return `http://${config.host}:${String(config.port)}`
}

/**
 * Asks the admin UI to reload, as a signed-in operator.
 *
 * @param role - the operator's role
 * @returns the status and the JSON body
 */
async function reloadAs(
  role: 'editor' | 'viewer' = 'editor'
): Promise<{ status: number; body: Record<string, unknown> }> {
  const origin = `http://127.0.0.1:${String(adminPort)}`
  const response = await fetch(`${origin}/admin/api/reload`, {
    method: 'POST',
    headers: { cookie: sessionCookie(role), origin }
  })
  const body: unknown = await response.json()
  return { status: response.status, body: body as Record<string, unknown> }
}

/**
 * Polls until a condition holds, for a little under a second.
 *
 * @param holds - the condition
 * @returns whether it held in time
 */
async function within(holds: () => boolean): Promise<boolean> {
  for (let poll = 0; poll < RETIRE_POLLS; poll++) {
    if (holds()) return true
    await sleep(RETIRE_POLL_MS)
  }
  return holds()
}

/**
 * Waits until a listener refuses new connections, as a retired one does.
 *
 * @param port - the port it listened on
 * @returns whether it refused within about a second
 */
async function refusesConnections(port: number): Promise<boolean> {
  for (let attempt = 0; attempt < RETIRE_POLLS; attempt++) {
    const reached = await fetch(`http://127.0.0.1:${String(port)}/healthz`).then(
      () => true,
      () => false
    )
    if (!reached) return true
    await new Promise<void>((resolve) => {
      setTimeout(resolve, RETIRE_POLL_MS)
    })
  }
  return false
}

/**
 * Sends a chat request whose body is about `bytes` long: only the body-size limit reads it.
 *
 * @param bytes - the body's length
 * @returns the status
 */
async function postChatOf(bytes: number): Promise<number> {
  const padding = 'x'.repeat(Math.max(0, bytes - 100))
  // Closed after each answer: a 413 closes its connection while the body is still going out.
  const response = await fetch(`${apiUrlOf(running().config())}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'connection': 'close' },
    body: JSON.stringify({
      model: 'alpha/slow-mock',
      messages: [{ role: 'user', content: padding }]
    })
  })
  await response.arrayBuffer()
  return response.status
}

describe('POST /admin/api/reload', () => {
  // Catches a reload that answers 200 while a restart-only setting still runs its old value: the
  // limit must change for the next request, and nothing may still wait for a reload.
  test('applies a restart-only setting and leaves none pending', async () => {
    await start({ maxBodySizeMb: 1 })
    expect(await postChatOf(1.5 * MB)).toBe(413)
    writeProxyConfig(agentDir.path, fileWith(running().config().port, { maxBodySizeMb: 2 }))

    const answer = await reloadAs()

    expect(answer.status).toBe(200)
    expect(answer.body).toMatchObject({ reloaded: true, applied: ['maxBodySizeMb'] })
    expect(running().config().maxBodySize).toBe(2 * MB)
    expect(await postChatOf(1.5 * MB)).not.toBe(413)
    const settings = await fetch(`http://127.0.0.1:${String(adminPort)}/admin/api/settings`, {
      headers: { cookie: sessionCookie('editor') }
    }).then((response) => response.json() as Promise<{ pendingRestart: number }>)
    expect(settings.pendingRestart).toBe(0)
  })

  // Catches a reload that goes on with a config the admin UI cannot run: the refusal names the
  // cause, and the proxy still serves the config it had.
  test('refuses a config the admin UI cannot run with, and keeps the old one', async () => {
    await start({ maxBodySizeMb: 1 })
    const api = running().config().port
    writeProxyConfig(agentDir.path, {
      ...fileWith(api, { maxBodySizeMb: 3 }),
      adminUi: { ...adminSection(adminPort), enabled: false }
    })

    const answer = await reloadAs()

    expect(answer.status).toBe(400)
    expect(answer.body).toMatchObject({ error: { code: 'admin_ui_off' } })
    expect(running().config().maxBodySize).toBe(MB)
    expect((await fetch(`${apiUrlOf(running().config())}/healthz`)).status).toBe(200)
  })

  // Catches a reload that falls back to the defaults when the file cannot be read: the file may
  // hold a token the proxy cannot see, so nothing changes and the answer says why.
  test('refuses a config file that cannot be read, and changes nothing', async () => {
    await start({ maxBodySizeMb: 1 })
    writeFileSync(join(agentDir.path, 'proxy-config.json'), '{ not json')

    const answer = await reloadAs()

    expect(answer.status).toBe(409)
    expect(answer.body).toMatchObject({ error: { code: 'file_unusable' } })
    expect(running().config().maxBodySize).toBe(MB)
  })

  // Catches a reload that cuts an answer in flight off when it moves the API listener: the stream
  // already on the old listener must end in full, and new requests reach the moved one.
  test('lets an answer in flight finish when the reload moves the API listener', async () => {
    await start({ maxBodySizeMb: 1 })
    const first = running().config()
    const streaming = await fetch(`${apiUrlOf(first)}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'alpha/slow-mock',
        stream: true,
        messages: [{ role: 'user', content: 'hi' }]
      })
    })
    const reader = streaming.body?.getReader()
    if (reader === undefined) throw new Error('the stream has no body')
    const decoder = new TextDecoder()
    let text = decoder.decode((await reader.read()).value)

    const movedPort = await freePort()
    writeProxyConfig(agentDir.path, fileWith(movedPort, { maxBodySizeMb: 1 }))
    const answer = await reloadAs()
    expect(answer.status).toBe(200)
    expect(answer.body).toMatchObject({ applied: ['port'] })
    expect(running().config().port).toBe(movedPort)
    expect(await refusesConnections(first.port)).toBe(true)

    for (;;) {
      const read = await reader.read()
      if (read.done) break
      text += decoder.decode(read.value)
    }
    for (const word of STREAM_TEXT) expect(text).toContain(word)
    expect(text).toContain('[DONE]')
    expect((await fetch(`${apiUrlOf(running().config())}/healthz`)).status).toBe(200)
  })

  // Catches a connection to the listener a reload moved away from that stays open after its answer:
  // a client that keeps it alive would be served by the old app for as long as it sends.
  test('ends a connection to the listener it moved from once its answer is sent', async () => {
    await start({ maxBodySizeMb: 1 })
    const first = running().config()
    const agent = new Agent({ keepAlive: true, maxSockets: 1 })
    const sockets: Socket[] = []
    let closed = false
    const streamed = new Promise<void>((resolve, reject) => {
      const clientRequest = httpRequest(
        {
          host: first.host,
          port: first.port,
          path: '/v1/chat/completions',
          method: 'POST',
          agent,
          headers: { 'content-type': 'application/json' }
        },
        (answer) => {
          answer.on('end', resolve)
          answer.resume()
        }
      )
      clientRequest.on('socket', (socket) => {
        sockets.push(socket)
        socket.once('close', () => {
          closed = true
        })
      })
      clientRequest.on('error', reject)
      clientRequest.end(
        JSON.stringify({
          model: 'alpha/slow-mock',
          stream: true,
          messages: [{ role: 'user', content: 'hi' }]
        })
      )
    })
    await sleep(CHUNK_INTERVAL_MS)
    writeProxyConfig(agentDir.path, fileWith(await freePort(), { maxBodySizeMb: 1 }))
    expect((await reloadAs()).status).toBe(200)

    await streamed
    const ended = await within(() => closed)
    agent.destroy()
    expect(sockets).toHaveLength(1)
    expect(ended).toBe(true)
  })

  // Catches a viewer changing the proxy by reloading it: the write is refused before the reload
  // runs, and the proxy keeps its config.
  test('refuses a viewer, and the proxy keeps its config', async () => {
    await start({ maxBodySizeMb: 1 })
    writeProxyConfig(agentDir.path, fileWith(running().config().port, { maxBodySizeMb: 4 }))

    const answer = await reloadAs('viewer')

    expect(answer.status).toBe(403)
    expect(answer.body).toMatchObject({ error: { code: 'editor_only' } })
    expect(running().config().maxBodySize).toBe(MB)
  })

  // Catches a reload that applies a setting without a record of who did it and what it applied.
  test('records who reloaded and which settings it applied', async () => {
    await start({ maxBodySizeMb: 1 })
    writeProxyConfig(agentDir.path, fileWith(running().config().port, { maxBodySizeMb: 5 }))

    await reloadAs()

    expect(readActivity({ limit: 1 }).entries[0]).toMatchObject({
      actor: 'alice',
      surface: 'web',
      action: 'reload',
      target: '*',
      after: 'maxBodySizeMb'
    })
  })

  // Catches the login-again routes reading the setting the app was built with, which a reload
  // builds before it commits (#484): off→on lets a start through at once; on→off stops the flow
  // that runs at the commit and refuses its answer.
  test('applies allowLogin both ways, stopping a running login when it turns off', async () => {
    await start()
    const api = running().config().port
    const origin = `http://127.0.0.1:${String(adminPort)}`
    const editor = { cookie: sessionCookie('editor'), origin }
    const startUnknown = async (): Promise<unknown> =>
      (
        await fetch(`${origin}/admin/api/logins/no-such-login/login-again`, {
          method: 'POST',
          headers: editor
        })
      ).json()
    expect(await startUnknown()).toMatchObject({ error: { code: 'login_not_allowed' } })

    writeProxyConfig(agentDir.path, {
      ...fileWith(api, {}),
      adminUi: { ...adminSection(adminPort), allowLogin: true }
    })
    expect((await reloadAs()).status).toBe(200)
    expect(await startUnknown()).toMatchObject({ error: { code: 'unknown_login' } })

    const flow = await startLoginAgain({
      operator: 'alice',
      login: 'some-account',
      allowed: () => running().config().adminUi.allowLogin,
      now: Date.now(),
      accountLogin: async () => true,
      run: async (_login, interaction) => {
        await interaction.prompt({ type: 'manual_code', message: 'Paste the code' })
        return 'synchronized'
      }
    })
    if ('status' in flow) throw new Error('refused')
    writeProxyConfig(agentDir.path, fileWith(api, {}))
    expect((await reloadAs()).status).toBe(200)

    expect(
      await within(() => readLoginAgain('alice', Date.now()).flow?.state === 'cancelled')
    ).toBe(true)
    const answered = await fetch(`${origin}/admin/api/login-again/answer`, {
      method: 'POST',
      headers: { ...editor, 'content-type': 'application/json' },
      body: JSON.stringify({ flow: flow.id, prompt: 1, value: 'a-code' })
    })
    expect(answered.status).toBe(403)
    resetLoginAgain()
  })

  // Catches an admin listener that moves before its own answer is sent: the reload must come back
  // over the old address, and the new address serves from then on.
  test('answers over the admin address it moves away from', async () => {
    await start({ maxBodySizeMb: 1 })
    const oldAdmin = adminPort
    const movedAdmin = await freePort()
    writeProxyConfig(agentDir.path, fileWith(running().config().port, {}, movedAdmin))

    const answer = await reloadAs()

    expect(answer.status).toBe(200)
    expect(answer.body).toMatchObject({
      adminAddress: `http://127.0.0.1:${String(movedAdmin)}`
    })
    adminPort = movedAdmin
    const session = await fetch(`http://127.0.0.1:${String(movedAdmin)}/admin/api/session`, {
      headers: { cookie: sessionCookie('editor') }
    })
    expect(session.status).toBe(200)
    expect(await refusesConnections(oldAdmin)).toBe(true)
  })
})

describe('startProxy', () => {
  // Catches a proxy that starts over a busy address: the failure names the listener and the
  // address it could not take.
  test('names the listener whose address is taken', async () => {
    const taken: Server = createServer()
    const takenPort = await freePort()
    taken.listen(takenPort, '127.0.0.1')
    await once(taken, 'listening')
    try {
      const config = { ...loadConfig({}), host: '127.0.0.1', port: takenPort }
      await expect(
        startProxy({
          config,
          overrides: {},
          proxyAuth: createProxyAuthSwitch(config.proxyAuth),
          load: () => config,
          logAs: () => {}
        })
      ).rejects.toBeInstanceOf(ListenFailure)
    } finally {
      taken.close()
    }
  })
})
