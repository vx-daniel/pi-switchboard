/**
 * Logging a login in again from the admin UI (#484), through the admin routes and pi's real
 * `ModelRuntime.login` against a fixture agent directory: refused while `adminUi.allowLogin` is
 * off, and with it on an editor answers pi's choice and code and pi replaces the stored
 * credential. One flow at a time, only an account login, a cancel stores nothing, a secret prompt
 * ends the flow, the flow expires, and the pasted code reaches neither an answer nor the log. The
 * alerts name a failing login and the provider it leaves without a working one.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { CredentialSynchronizationError } from '@earendil-works/pi-coding-agent'
import { resetSync } from '@logtape/logtape'
import { readActivity } from '@proxy/activity/trail'
import {
  answerLoginAgain,
  cancelLoginAgain,
  readLoginAgain,
  resetLoginAgain,
  startLoginAgain
} from '@proxy/admin/login-again'
import { configureLogging } from '@proxy/logging'
import { clearLoginHealth, noteCredentialFailure } from '@proxy/pi/login-health'
import { getRuntime } from '@proxy/pi/registry'
import { isRecord } from '@proxy/utils/guards'
import type { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

import { adminApp, adminRequest, auditRecords } from '../fixtures/admin-app'
import { type FixtureAgentDir, loadFixtureAgentDir } from '../fixtures/agent-dir'
import { deferred } from '../fixtures/deferred'
import { testConfig } from '../helpers'

/** The account provider the tests register: its login asks for a method, then a code. */
const PROVIDER = 'test-account'
/** The code the editor pastes: it must reach pi and nothing else. */
const CODE = 'notarealsecret-pasted-code'
/** The credential stored before the login again. */
const OLD_ACCESS = 'notarealsecret-old-access'
/** Ten minutes and a second, past a flow's lifetime. */
const PAST_LIFETIME_MS = 601_000
/** What a refusing token endpoint answers: it must reach neither an answer nor the log. */
const ERROR_BODY = 'notarealsecret-token-endpoint-body'
/** A code the provider refuses. */
const REFUSED_CODE = 'refuse-notarealsecret-code'

let agentDir: FixtureAgentDir

let lines: string[]

/**
 * Registers an account provider whose login asks for a method, shows a sign-in URL and asks for a
 * code, then stores an access token made of both answers. A code starting `refuse` fails the
 * exchange with an error that quotes the code and a secret-looking body, as a token endpoint's
 * answer can. Nothing leaves the machine.
 */
function registerAccountProvider(): void {
  getRuntime().registerProvider(PROVIDER, {
    name: 'Test account',
    baseUrl: 'http://127.0.0.1:9/v1',
    api: 'openai-completions',
    models: [
      {
        id: 'account-model',
        name: 'Account model',
        reasoning: false,
        input: ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 4096
      }
    ],
    oauth: {
      name: 'Test account',
      login: async (callbacks) => {
        const method = await callbacks.onSelect({
          message: 'Login method',
          options: [
            { id: 'browser', label: 'In a browser' },
            { id: 'paste', label: 'Copy a code' }
          ]
        })
        callbacks.onAuth({
          url: 'https://login.example.invalid/authorize',
          instructions: 'Sign in'
        })
        const code = await callbacks.onPrompt({ message: 'Paste the code' })
        if (code.startsWith('refuse')) {
          throw new Error(`Token exchange failed (400): ${ERROR_BODY} for code ${code}`)
        }
        return {
          access: `${method ?? 'none'}:${code}`,
          refresh: 'notarealsecret-refresh',
          expires: Date.now() + 3_600_000
        }
      },
      refreshToken: async (credentials) => credentials,
      getApiKey: (credentials) => credentials.access
    }
  })
}

/**
 * Reads the stored credential of a login from the fixture's `auth.json`.
 *
 * @param login - the login
 * @returns its entry, or `undefined`
 */
function stored(login: string): unknown {
  const parsed: unknown = JSON.parse(readFileSync(join(agentDir.path, 'auth.json'), 'utf8'))
  return isRecord(parsed) ? parsed[login] : undefined
}

/**
 * Creates the admin app, with logging in from the admin UI on or off.
 *
 * @param allowLogin - whether `adminUi.allowLogin` is on
 * @returns the app
 */
function appWith(allowLogin: boolean): Hono {
  const running = testConfig()
  return adminApp({ running: { ...running, adminUi: { ...running.adminUi, allowLogin } } })
}

/**
 * Reads a JSON answer as a record.
 *
 * @param response - the answer
 * @returns its body, or `{}` when it is not an object
 */
async function bodyOf(response: Response): Promise<Record<string, unknown>> {
  const body: unknown = await response.json()
  return isRecord(body) ? body : {}
}

/**
 * Reads the editor's flow until it asks something, then returns the prompt.
 *
 * @param app - the admin app
 * @param kind - the prompt's kind to wait for
 * @returns the flow and the prompt
 */
async function promptOf(
  app: Hono,
  kind: string
): Promise<{ readonly flow: Record<string, unknown>; readonly prompt: Record<string, unknown> }> {
  let found: { flow: Record<string, unknown>; prompt: Record<string, unknown> } | undefined
  await vi.waitFor(async () => {
    const read = await bodyOf(
      await adminRequest(app, { method: 'GET', path: '/login-again', role: 'editor' })
    )
    const flow = isRecord(read['flow']) ? read['flow'] : {}
    const prompt = isRecord(flow['prompt']) ? flow['prompt'] : {}
    expect(prompt['kind']).toBe(kind)
    found = { flow, prompt }
  })
  if (found === undefined) throw new Error('no prompt')
  return found
}

/**
 * Reads the editor's flow until it has ended, then returns it.
 *
 * @param app - the admin app
 * @returns the ended flow
 */
async function endedFlow(app: Hono): Promise<Record<string, unknown>> {
  let ended: Record<string, unknown> = {}
  await vi.waitFor(async () => {
    const read = await bodyOf(
      await adminRequest(app, { method: 'GET', path: '/login-again', role: 'editor' })
    )
    ended = isRecord(read['flow']) ? read['flow'] : {}
    expect(ended['state']).not.toBe('running')
  })
  return ended
}

beforeEach(async () => {
  agentDir = await loadFixtureAgentDir({
    authJson: {
      [PROVIDER]: {
        type: 'oauth',
        access: OLD_ACCESS,
        refresh: 'notarealsecret-old-refresh',
        expires: Date.now() + 3_600_000
      },
      openai: { type: 'api_key', key: 'notarealsecret-openai-key' }
    }
  })
  registerAccountProvider()
  clearLoginHealth()
  lines = []
  configureLogging({ level: 'info', format: 'json', write: (line) => lines.push(line) })
})

afterEach(() => {
  resetLoginAgain()
  vi.useRealTimers()
  vi.restoreAllMocks()
  resetSync()
  agentDir.remove()
})

describe('logging a login in again from the admin UI', () => {
  // Catches the web login reachable without the operator's opt-in (constitution principle III):
  // refused, with the console command, and no flow starts.
  test('is refused while adminUi.allowLogin is off, naming the console command', async () => {
    const app = appWith(false)
    const response = await adminRequest(app, {
      method: 'POST',
      path: `/logins/${PROVIDER}/login-again`,
      role: 'editor'
    })

    expect(response.status).toBe(403)
    const body = await bodyOf(response)
    expect(body['error']).toMatchObject({ code: 'login_not_allowed' })
    expect(JSON.stringify(body)).toContain('pi-switchboard tui')
    const read = await bodyOf(
      await adminRequest(app, { method: 'GET', path: '/login-again', role: 'editor' })
    )
    expect(read).toEqual({ flow: null, busy: null })
  })

  // Catches the switch turned on from the web, which a stolen session could then use.
  test('refuses a settings write of adminUi.allowLogin', async () => {
    const response = await adminRequest(appWith(false), {
      method: 'PUT',
      path: '/settings/adminUi.allowLogin',
      role: 'editor',
      body: { value: true }
    })

    expect(response.status).toBe(400)
    expect((await bodyOf(response))['error']).toMatchObject({ code: 'not_from_admin_ui' })
  })

  // Catches the whole flow broken: pi's choice and code relayed, the credential replaced, and the
  // pasted code kept out of every answer, the log and the audit.
  test("relays pi's choice and code to the editor and replaces the stored credential", async () => {
    const app = appWith(true)
    const started = await adminRequest(app, {
      method: 'POST',
      path: `/logins/${PROVIDER}/login-again`,
      role: 'editor'
    })
    expect(started.status).toBe(200)

    const choice = await promptOf(app, 'choose')
    expect(choice.prompt['options']).toEqual([
      { id: 'browser', label: 'In a browser', description: null },
      { id: 'paste', label: 'Copy a code', description: null }
    ])
    const chosen = await adminRequest(app, {
      method: 'POST',
      path: '/login-again/answer',
      role: 'editor',
      body: { flow: choice.flow['id'], prompt: choice.prompt['id'], value: 'paste' }
    })
    expect(chosen.status).toBe(200)

    const code = await promptOf(app, 'text')
    expect(code.flow['authUrl']).toEqual({
      url: 'https://login.example.invalid/authorize',
      instructions: 'Sign in'
    })
    const answered = await adminRequest(app, {
      method: 'POST',
      path: '/login-again/answer',
      role: 'editor',
      body: { flow: code.flow['id'], prompt: code.prompt['id'], value: CODE }
    })
    expect(await answered.text()).not.toContain(CODE)

    const ended = await endedFlow(app)
    expect(ended).toMatchObject({ state: 'done', reason: null, prompt: null })
    expect(JSON.stringify(ended)).not.toContain(CODE)
    expect(stored(PROVIDER)).toMatchObject({ type: 'oauth', access: `paste:${CODE}` })
    expect(lines.join('\n')).not.toContain(CODE)
    for (const step of ['started', 'done']) {
      expect(auditRecords(lines)).toContainEqual(
        expect.objectContaining({ properties: { operator: 'alice', login: PROVIDER, step } })
      )
    }
    const signins = readActivity({ limit: 10 }).entries.filter(
      (change) => change.action === 'login.signin' && change.target === PROVIDER
    )
    expect(signins.map((change) => change.after)).toEqual(['done', 'started'])
  })

  // Catches pi's or the provider's error text, which may quote a token endpoint's body or the
  // pasted code, reaching the editor or the log: a refused exchange reads in fixed words.
  test('reports a refused exchange in fixed words, quoting neither the error nor the code', async () => {
    const app = appWith(true)
    await adminRequest(app, {
      method: 'POST',
      path: `/logins/${PROVIDER}/login-again`,
      role: 'editor'
    })
    const choice = await promptOf(app, 'choose')
    await adminRequest(app, {
      method: 'POST',
      path: '/login-again/answer',
      role: 'editor',
      body: { flow: choice.flow['id'], prompt: choice.prompt['id'], value: 'paste' }
    })
    const code = await promptOf(app, 'text')
    await adminRequest(app, {
      method: 'POST',
      path: '/login-again/answer',
      role: 'editor',
      body: { flow: code.flow['id'], prompt: code.prompt['id'], value: REFUSED_CODE }
    })

    const ended = await endedFlow(app)
    expect(ended).toMatchObject({ state: 'failed' })
    expect(String(ended['reason'])).toContain('The login was not changed')
    const everything = `${JSON.stringify(ended)}\n${lines.join('\n')}`
    expect(everything).not.toContain(ERROR_BODY)
    expect(everything).not.toContain(REFUSED_CODE)
    expect(stored(PROVIDER)).toMatchObject({ access: OLD_ACCESS })
  })

  // Catches a flow left answerable after a reload turned logging in from the admin UI off: the
  // new app stops it, withdraws its prompt and refuses an answer.
  test('stops a running flow when a reload turns allowLogin off', async () => {
    const on = appWith(true)
    await adminRequest(on, {
      method: 'POST',
      path: `/logins/${PROVIDER}/login-again`,
      role: 'editor'
    })
    const { flow, prompt } = await promptOf(on, 'choose')

    const off = appWith(false)
    const answered = await adminRequest(off, {
      method: 'POST',
      path: '/login-again/answer',
      role: 'editor',
      body: { flow: flow['id'], prompt: prompt['id'], value: 'paste' }
    })

    expect(answered.status).toBe(403)
    expect((await bodyOf(answered))['error']).toMatchObject({ code: 'login_not_allowed' })
    const ended = await endedFlow(off)
    expect(ended).toMatchObject({ state: 'cancelled', prompt: null })
    expect(String(ended['reason'])).toContain('turned off')
    expect(stored(PROVIDER)).toMatchObject({ access: OLD_ACCESS })
  })

  // Catches two flows racing for one credential, and a viewer starting one.
  test('runs one flow at a time, for an editor only', async () => {
    const app = appWith(true)
    const path = `/logins/${PROVIDER}/login-again`
    expect((await adminRequest(app, { method: 'POST', path, role: 'viewer' })).status).toBe(403)
    expect((await adminRequest(app, { method: 'POST', path, role: 'editor' })).status).toBe(200)

    const second = await adminRequest(app, { method: 'POST', path, role: 'editor' })
    expect(second.status).toBe(409)
    expect((await bodyOf(second))['error']).toMatchObject({ code: 'login_in_progress' })
    const viewerRead = await bodyOf(
      await adminRequest(app, { method: 'GET', path: '/login-again', role: 'viewer' })
    )
    expect(viewerRead['flow']).toBeNull()
    expect(viewerRead['busy']).toMatchObject({ login: PROVIDER, operator: 'alice' })
  })

  // Catches a cancel that leaves pi waiting, or stores half a credential.
  test('cancelled, ends the flow once pi stops and keeps the old credential', async () => {
    const app = appWith(true)
    await adminRequest(app, {
      method: 'POST',
      path: `/logins/${PROVIDER}/login-again`,
      role: 'editor'
    })
    const { flow } = await promptOf(app, 'choose')

    const cancelled = await adminRequest(app, {
      method: 'DELETE',
      path: `/login-again/${String(flow['id'])}`,
      role: 'editor'
    })

    expect(cancelled.status).toBe(200)
    expect(await bodyOf(cancelled)).toMatchObject({ cancellable: false })
    expect(await endedFlow(app)).toMatchObject({ state: 'cancelled', reason: null })
    expect(stored(PROVIDER)).toMatchObject({ access: OLD_ACCESS })
  })

  // Catches an API key or an unknown login reaching pi's login over HTTP.
  test.each([
    ['openai', 409, 'not_an_account_login'],
    ['no-such-login', 404, 'unknown_login']
  ])('refuses %s with %s %s', async (login, status, code) => {
    const response = await adminRequest(appWith(true), {
      method: 'POST',
      path: `/logins/${login}/login-again`,
      role: 'editor'
    })

    expect(response.status).toBe(status)
    expect((await bodyOf(response))['error']).toMatchObject({ code })
  })

  // Catches an answer to a choice pi never offered passed on to pi.
  test('refuses a choice pi does not offer', async () => {
    const app = appWith(true)
    await adminRequest(app, {
      method: 'POST',
      path: `/logins/${PROVIDER}/login-again`,
      role: 'editor'
    })
    const { flow, prompt } = await promptOf(app, 'choose')

    const response = await adminRequest(app, {
      method: 'POST',
      path: '/login-again/answer',
      role: 'editor',
      body: { flow: flow['id'], prompt: prompt['id'], value: 'device' }
    })

    expect(response.status).toBe(409)
    expect((await bodyOf(response))['error']).toMatchObject({ code: 'invalid_choice' })
  })
})

describe('a login flow pi drives', () => {
  // Catches an API key typed into the web: a secret prompt ends the flow before anyone answers.
  test('ends when pi asks for a secret', async () => {
    const view = await startLoginAgain({
      operator: 'alice',
      login: PROVIDER,
      allowed: () => true,
      now: Date.now(),
      accountLogin: async () => true,
      run: async (_login, interaction) => {
        await interaction.prompt({ type: 'secret', message: 'API key' })
        return 'synchronized'
      }
    })
    if ('status' in view) throw new Error('refused')

    await vi.waitFor(() => {
      const read = aliceFlow()
      expect(read).toMatchObject({ state: 'failed' })
      expect(String(read?.['reason'])).toContain('never takes')
    })
  })

  // Catches a flow left open forever: it ends on its own after 10 minutes, and pi's login stops.
  test('expires after 10 minutes', async () => {
    vi.useFakeTimers()
    let aborted = false
    const view = await startLoginAgain({
      operator: 'alice',
      login: PROVIDER,
      allowed: () => true,
      now: Date.now(),
      accountLogin: async () => true,
      run: async (_login, interaction) => {
        interaction.signal?.addEventListener('abort', () => {
          aborted = true
        })
        await interaction.prompt({ type: 'manual_code', message: 'Paste the code' })
        return 'synchronized'
      }
    })
    if ('status' in view) throw new Error('refused')

    await vi.advanceTimersByTimeAsync(PAST_LIFETIME_MS)

    expect(aliceFlow()).toMatchObject({ state: 'expired' })
    expect(aborted).toBe(true)
  })

  // Catches a cancel reported before pi settles: after the code is sent, the flow keeps its slot
  // while pi exchanges it, and ends cancelled only when pi stops without storing anything.
  test('a cancel after the code is sent holds the slot until pi stops', async () => {
    const exchange = deferred()
    const view = await startLoginAgain({
      operator: 'alice',
      login: PROVIDER,
      allowed: () => true,
      now: Date.now(),
      accountLogin: async () => true,
      run: async (_login, interaction) => {
        await interaction.prompt({ type: 'manual_code', message: 'Paste the code' })
        await exchange.promise
        return 'synchronized'
      }
    })
    if ('status' in view) throw new Error('refused')
    await vi.waitFor(() => expect(aliceFlow()?.['prompt']).not.toBeNull())
    const prompt = aliceFlow()?.['prompt']
    answerLoginAgain({
      operator: 'alice',
      flow: view.id,
      prompt: isRecord(prompt) ? Number(prompt['id']) : 0,
      value: CODE
    })

    expect(cancelLoginAgain('alice', view.id)).toMatchObject({ state: 'running', stopping: true })
    const second = await startLoginAgain({
      operator: 'alice',
      login: PROVIDER,
      allowed: () => true,
      now: Date.now(),
      accountLogin: async () => true
    })
    expect(second).toMatchObject({ body: { error: { code: 'login_in_progress' } } })

    exchange.reject(new Error('Login cancelled'))
    await vi.waitFor(() => expect(aliceFlow()).toMatchObject({ state: 'cancelled' }))
  })

  // Catches "cancelled, not changed" told after pi stored the credential: past that point a cancel
  // is refused, and the flow ends done.
  test('refuses a cancel once pi has stored the credential, and ends done', async () => {
    const refresh = deferred()
    const view = await startLoginAgain({
      operator: 'alice',
      login: PROVIDER,
      allowed: () => true,
      now: Date.now(),
      accountLogin: async () => true,
      run: async (_login, _interaction, onStored) => {
        onStored()
        await refresh.promise
        return 'synchronized'
      }
    })
    if ('status' in view) throw new Error('refused')
    await vi.waitFor(() => expect(aliceFlow()).toMatchObject({ cancellable: false }))

    expect(cancelLoginAgain('alice', view.id)).toMatchObject({
      body: { error: { code: 'already_stored' } }
    })
    refresh.resolve()
    await vi.waitFor(() => expect(aliceFlow()).toMatchObject({ state: 'done' }))
  })

  // Catches a login pi committed reported as "not changed" because pi's own state failed to
  // follow (its CredentialSynchronizationError): the store really changes, pi then rejects, and
  // the flow ends done, saying the model list did not follow, and quoting nothing of the error.
  test('a login pi stored but could not synchronize ends done, saying so', async () => {
    const runtime = getRuntime()
    const login = runtime.login.bind(runtime)
    vi.spyOn(runtime, 'login').mockImplementationOnce(
      async (provider, type, interaction, options) => {
        const credential = await login(provider, type, interaction, options)
        throw new CredentialSynchronizationError(provider, 'login', credential, {
          cause: new Error(`sync failed ${ERROR_BODY}`)
        })
      }
    )
    const app = appWith(true)
    await adminRequest(app, {
      method: 'POST',
      path: `/logins/${PROVIDER}/login-again`,
      role: 'editor'
    })
    const choice = await promptOf(app, 'choose')
    await adminRequest(app, {
      method: 'POST',
      path: '/login-again/answer',
      role: 'editor',
      body: { flow: choice.flow['id'], prompt: choice.prompt['id'], value: 'paste' }
    })
    const code = await promptOf(app, 'text')
    await adminRequest(app, {
      method: 'POST',
      path: '/login-again/answer',
      role: 'editor',
      body: { flow: code.flow['id'], prompt: code.prompt['id'], value: CODE }
    })

    const ended = await endedFlow(app)
    expect(ended).toMatchObject({ state: 'done' })
    expect(String(ended['reason'])).toContain('could not update its model list')
    expect(stored(PROVIDER)).toMatchObject({ access: `paste:${CODE}` })
    const everything = `${JSON.stringify(ended)}\n${lines.join('\n')}`
    expect(everything).not.toContain(ERROR_BODY)
    expect(everything).not.toContain(CODE)
  })
})

describe('the alerts about logins', () => {
  // Catches a dead login the admin UI shows as healthy (the 2026-12-09 outage): the status names
  // it, since when and why, and its provider as down; the Accounts read marks it failing.
  test('name a failing login and the provider it leaves without a working one', async () => {
    noteCredentialFailure(PROVIDER, 'OAuth refresh failed', 1000)
    noteCredentialFailure(PROVIDER, 'OAuth refresh failed', 2000)
    const app = appWith(false)

    const status = await bodyOf(
      await adminRequest(app, { method: 'GET', path: '/status', role: 'viewer' })
    )
    expect(status['logins']).toMatchObject({
      allowLogin: false,
      failing: [{ login: PROVIDER, since: 1000, reason: 'OAuth refresh failed', disabled: false }],
      providersDown: [PROVIDER]
    })
    const accounts: unknown = await (
      await adminRequest(app, { method: 'GET', path: '/accounts', role: 'viewer' })
    ).json()
    const account = Array.isArray(accounts)
      ? accounts.find((login: unknown) => isRecord(login) && login['provider'] === PROVIDER)
      : undefined
    expect(account).toMatchObject({ credential: { status: 'failing', failingSince: 1000 } })
  })
})
/**
 * Reads alice's flow straight from the module, as the route would.
 *
 * @returns the flow's view, or `undefined` when she has none
 */
function aliceFlow(): Record<string, unknown> | undefined {
  const read: unknown = JSON.parse(JSON.stringify(readLoginAgain('alice', Date.now())))
  return isRecord(read) && isRecord(read['flow']) ? read['flow'] : undefined
}
