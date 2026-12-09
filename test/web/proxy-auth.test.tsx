import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { EDITOR, renderApp, stubApi, VIEWER, writesTo } from './harness'

/** The token the proxy makes in these tests: stands in for a real one. */
const NEW_TOKEN = 'notarealsecret-fresh-proxy-token'

/**
 * The Proxy auth row as the proxy sends it, with auth on and the API listening on this machine.
 *
 * @param beyondLoopback - whether the API listens beyond this machine
 * @returns the settings page's data
 */
function settingsWithAuth(beyondLoopback: boolean): unknown {
  return {
    path: '/home/op/.pi/agent/proxy-config.json',
    fileProblem: null,
    settings: [
      {
        key: 'authToken',
        label: 'Proxy auth',
        section: 'auth',
        help: 'The bearer token clients must send.',
        saved: 'on',
        applies: 'live',
        value: null,
        source: 'file',
        defaultValue: null,
        atDefault: true,
        env: null,
        input: { kind: 'token', beyondLoopback }
      }
    ],
    pendingRestart: 0,
    owners: [],
    adminAddress: 'http://127.0.0.1:4142',
    adminEnabled: false,
    allowLogin: false,
    githubUrl: 'https://github.com',
    configFile: null
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the Proxy auth row (#430)', () => {
  // Catches a token made without asking, when the old one would stop working at once, or a
  // dialog that keeps the token on screen after it is closed.
  test('an editor generates a token: asked first, shown once, forgotten on close', async () => {
    const confirm = vi.fn(() => true)
    vi.stubGlobal('confirm', confirm)
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const calls = stubApi({
      '/session': EDITOR,
      '/settings': settingsWithAuth(false),
      '/proxy-token': { token: NEW_TOKEN }
    })
    renderApp('#/settings')

    fireEvent.click(await screen.findByRole('button', { name: 'Generate new token' }))

    const dialog = await screen.findByRole('dialog', { name: 'New proxy token' })
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(within(dialog).getByText(/shown once/u)).toBeTruthy()
    expect(within(dialog).getByText(NEW_TOKEN)).toBeTruthy()
    expect(writesTo(calls, 'POST', '/proxy-token')).toEqual([null])

    fireEvent.click(within(dialog).getByRole('button', { name: 'Copy it' }))
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(NEW_TOKEN)
    })

    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'New proxy token' })).toBeNull()
    })
    expect(document.body.textContent).not.toContain(NEW_TOKEN)
  })

  // Catches a token replaced when the editor backs out of the confirmation: nothing is sent, and
  // the old token keeps working.
  test('declining the confirmation sends no request', async () => {
    vi.stubGlobal(
      'confirm',
      vi.fn(() => false)
    )
    const calls = stubApi({
      '/session': EDITOR,
      '/settings': settingsWithAuth(false),
      '/proxy-token': { token: NEW_TOKEN }
    })
    renderApp('#/settings')

    fireEvent.click(await screen.findByRole('button', { name: 'Generate new token' }))

    expect(writesTo(calls, 'POST', '/proxy-token')).toEqual([])
    expect(screen.queryByRole('dialog', { name: 'New proxy token' })).toBeNull()
  })

  // Catches turning auth off offered while the API listens beyond this machine: the button is
  // disabled and says why.
  test('turning auth off is disabled beyond loopback, with the reason', async () => {
    stubApi({ '/session': EDITOR, '/settings': settingsWithAuth(true) })
    renderApp('#/settings')

    expect(await screen.findByRole('button', { name: 'Turn off' })).toHaveProperty('disabled', true)
    expect(
      screen.getByText(
        /can't be turned off while the API listens, or is saved to listen, beyond this machine/u
      )
    ).toBeTruthy()
  })

  // Catches a refused token change shown as nothing: the proxy's reason reaches the editor.
  test("a refused change shows the proxy's reason", async () => {
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true)
    )
    stubApi({
      '/session': EDITOR,
      '/settings': settingsWithAuth(false),
      '/proxy-token': {
        status: 409,
        body: {
          error: {
            code: 'set_by_override',
            message: '--auth-token sets Proxy auth, and wins over the config file.'
          }
        }
      }
    })
    renderApp('#/settings')

    fireEvent.click(await screen.findByRole('button', { name: 'Generate new token' }))

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByText(/--auth-token sets Proxy auth/u)).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: 'New proxy token' })).toBeNull()
  })

  // Catches a viewer offered the token's buttons, which the API would refuse: a viewer reads on
  // or off only.
  test('a viewer sees on or off, and no token controls', async () => {
    stubApi({ '/session': VIEWER, '/settings': settingsWithAuth(false) })
    renderApp('#/settings')

    expect(await screen.findByText('on')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Generate new token' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Turn off' })).toBeNull()
  })
})
