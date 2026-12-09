import { fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, test, vi } from 'vite-plus/test'

import { login, MINUTE_MS, openDrawer } from './accounts-drawer'
import { EDITOR, renderApp, STATUS, stubApi, writesTo } from './harness'

/** The code the provider shows: typed once, and never to be on the page after it is sent. */
const CODE = 'SECRET-CODE-7731'
/** When the flows start: now, and expire ten minutes on. */
const NOW = Date.now()
const EXPIRES = NOW + 10 * MINUTE_MS

/** The flow at pi's first question: which way to log in. */
const CHOICE = {
  id: 'flow-1',
  login: 'anthropic',
  startedAt: NOW,
  expiresAt: EXPIRES,
  state: 'running',
  reason: null,
  stopping: false,
  cancellable: true,
  authUrl: null,
  deviceCode: null,
  info: [],
  progress: null,
  prompt: {
    id: 1,
    kind: 'choose',
    message: 'How do you want to log in?',
    options: [
      { id: 'browser', label: 'Browser login', description: null },
      { id: 'code', label: 'Copy code login (headless)', description: null }
    ]
  }
}

/** The flow once the browser login is chosen: an address to sign in at, and a code to paste. */
const CODE_ASKED = {
  ...CHOICE,
  authUrl: {
    url: 'https://claude.example/authorize',
    instructions: 'Sign in, then copy the code.'
  },
  prompt: { id: 2, kind: 'code', message: 'Paste the code', placeholder: null }
}

/** The flow once the code is accepted. */
const DONE = { ...CODE_ASKED, state: 'done', cancellable: false, authUrl: null, prompt: null }

/** The status with logging in again allowed, as an operator who turned it on sees it. */
const ALLOWED = {
  ...STATUS,
  logins: {
    allowLogin: true,
    howTo: 'run the console',
    command: 'pi-switchboard tui',
    failing: [],
    providersDown: []
  }
}

/** The status with logging in again off, so the console is the way. */
const NOT_ALLOWED = {
  ...STATUS,
  logins: {
    allowLogin: false,
    howTo: 'run the console',
    command: 'pi-switchboard tui',
    failing: [],
    providersDown: []
  }
}

/** One Anthropic login, signed in with OAuth, whose credential is not checked yet. */
const OAUTH = [
  login('anthropic', {
    type: 'oauth',
    credential: { status: 'unknown', lastOk: null, lastFailure: null, failingSince: null }
  })
]

/**
 * Scripts the login-again routes over the stubbed API: each answer moves the flow on the way pi's
 * login does. Every body the page sends to the answer route is kept, for the test to read.
 *
 * @param base - the stubbed `fetch` that answers every other route
 * @returns the bodies sent to the answer route, in order
 */
function scriptLoginAgain(base: typeof fetch): string[] {
  const sent: string[] = []
  let flow: unknown = null
  vi.stubGlobal('fetch', (input: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? 'GET'
    if (input === '/admin/api/logins/anthropic/login-again' && method === 'POST') {
      flow = CHOICE
      return Promise.resolve(Response.json(CHOICE))
    }
    if (input === '/admin/api/login-again' && method === 'GET') {
      return Promise.resolve(Response.json({ flow, busy: null }))
    }
    if (input === '/admin/api/login-again/answer' && method === 'POST') {
      sent.push(typeof init?.body === 'string' ? init.body : '')
      flow = flow === CHOICE ? CODE_ASKED : DONE
      return Promise.resolve(Response.json(flow))
    }
    return base(input, init)
  })
  return sent
}

describe('logging a login in again from the admin UI', () => {
  // Catches the code being sent twice, left in the field or on the page after it is sent, or the
  // flow not finishing when the provider accepts it.
  test("walks pi's choice and a pasted code, sending the code once", async () => {
    stubApi({ '/session': EDITOR, '/status': ALLOWED, '/accounts': OAUTH })
    const sent = scriptLoginAgain(globalThis.fetch)
    renderApp('#/accounts')

    const drawer = await openDrawer('anthropic', 'Health')
    fireEvent.click(within(drawer).getByRole('button', { name: 'Log in again' }))
    const dialog = await screen.findByRole('dialog', { name: 'Log in again: anthropic' })
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Browser login' }))
    const input = await within(dialog).findByLabelText(/Paste the code/u)
    fireEvent.change(input, { target: { value: CODE } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send' }))

    expect(
      await within(dialog).findByText('Logged in again. The login is ready to use.')
    ).toBeTruthy()
    expect(sent.filter((body) => body.includes(CODE))).toHaveLength(1)
    expect(within(dialog).queryByDisplayValue(CODE)).toBeNull()
    expect(document.body.textContent).not.toContain(CODE)
  })

  // Catches the proxy's reason for refusing hidden behind a generic error: the message is what the
  // operator needs to act on.
  test("shows the proxy's reason when it refuses to start", async () => {
    stubApi({
      '/session': EDITOR,
      '/status': ALLOWED,
      '/accounts': OAUTH,
      '/logins/anthropic/login-again': {
        status: 403,
        body: { error: { code: 'login_not_allowed', message: 'Logging in again is off here.' } }
      }
    })
    renderApp('#/accounts')

    const drawer = await openDrawer('anthropic', 'Health')
    fireEvent.click(within(drawer).getByRole('button', { name: 'Log in again' }))
    expect(await within(drawer).findByText('Logging in again is off here.')).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: 'Log in again: anthropic' })).toBeNull()
  })

  // Catches a start sent while the admin UI may not log a login in again: the page shows the
  // console command instead of calling the proxy.
  test('offers the console command instead of a start while logging in is off', async () => {
    const calls = stubApi({ '/session': EDITOR, '/status': NOT_ALLOWED, '/accounts': OAUTH })
    renderApp('#/accounts')

    const drawer = await openDrawer('anthropic', 'Health')
    expect(await within(drawer).findByText('pi-switchboard tui')).toBeTruthy()
    expect(within(drawer).queryByRole('button', { name: 'Log in again' })).toBeNull()
    expect(writesTo(calls, 'POST', '/logins/anthropic/login-again')).toEqual([])
  })
})
