import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { EDITOR, renderApp, stubApi, VIEWER, writesTo } from './harness'

/** A setting as the proxy sends it. */
const STATS = {
  key: 'stats',
  label: 'Stats',
  section: 'features',
  help: 'Keeps request statistics.',
  saved: 'on',
  applies: 'restart',
  value: true,
  source: 'default',
  defaultValue: true,
  atDefault: true,
  env: null,
  input: { kind: 'switch' }
}

const HOST = {
  key: 'host',
  label: 'Host',
  section: 'server',
  help: 'The address the proxy listens on.',
  saved: '127.0.0.1',
  applies: 'restart',
  value: '127.0.0.1',
  source: 'default',
  defaultValue: '127.0.0.1',
  atDefault: true,
  env: null,
  input: { kind: 'text' }
}

const AUTH = {
  key: 'authToken',
  label: 'Proxy auth',
  section: 'auth',
  help: 'A token clients must send.',
  saved: 'off',
  applies: 'live',
  value: null,
  source: 'file',
  defaultValue: null,
  atDefault: true,
  env: null,
  input: { kind: 'token', beyondLoopback: false }
}

/** A setting the file changed from its default. */
const TIMEOUT = {
  key: 'upstreamTimeoutSec',
  label: 'Upstream timeout',
  section: 'server',
  help: 'How long a provider may take.',
  saved: '300 s',
  applies: 'restart',
  value: 300,
  source: 'file',
  defaultValue: 120,
  atDefault: false,
  env: null,
  input: { kind: 'int', min: 1, max: 3600 }
}

/** A setting a flag holds. */
const PORT = {
  key: 'port',
  label: 'Port',
  section: 'server',
  help: 'The port the proxy listens on.',
  saved: '4141',
  override: '--port',
  applies: 'restart',
  value: 4141,
  source: 'flag',
  defaultValue: 4141,
  atDefault: true,
  env: null,
  input: { kind: 'int', min: 1, max: 65_535 }
}

const SETTINGS = {
  path: '/home/op/.pi/agent/proxy-config.json',
  fileProblem: null,
  settings: [HOST, STATS, AUTH],
  pendingRestart: 1,
  owners: [],
  adminAddress: 'http://127.0.0.1:4142',
  adminEnabled: false,
  allowLogin: false,
  githubUrl: 'https://github.com',
  configFile: null
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the Settings page', () => {
  // Catches a viewer offered controls the API would refuse, or the restart that applies a saved
  // setting not mentioned.
  test('a viewer reads the settings without controls', async () => {
    stubApi({ '/session': VIEWER, '/settings': SETTINGS })
    renderApp('#/settings')

    expect(await screen.findByText(/read only/u)).toBeTruthy()
    expect(screen.getByText(/1 saved setting waits\s+for a reload/u)).toBeTruthy()
    expect(screen.getByText(/Only an editor may reload/u)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Reload now' })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: 'Stats' })).toBeNull()
  })

  // Catches a reload that runs without asking, or that an editor cannot start from the bar the
  // saved settings wait behind: one confirm, one POST, then the bar goes with the settings it applied.
  test('an editor reloads from the bar, and the bar goes once nothing waits', async () => {
    const confirm = vi.fn(() => true)
    vi.stubGlobal('confirm', confirm)
    const calls = stubApi({
      '/session': EDITOR,
      '/settings': SETTINGS,
      '/reload': { reloaded: true, applied: ['stats'], adminAddress: 'http://127.0.0.1:4142' }
    })
    renderApp('#/settings')

    fireEvent.click(await screen.findByRole('button', { name: 'Reload now' }))

    expect(confirm).toHaveBeenCalledOnce()
    await waitFor(() => {
      expect(
        calls.filter((call) => call.method === 'POST' && call.path === '/admin/api/reload')
      ).toHaveLength(1)
    })
    expect(await screen.findByText(/Reloaded\. Applied:/u)).toBeTruthy()
  })

  // Catches a refused reload shown as success, or the bar hiding the reason a reload was refused.
  test('a refused reload says why and changes nothing on the page', async () => {
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true)
    )
    stubApi({
      '/session': EDITOR,
      '/settings': SETTINGS,
      '/reload': {
        status: 400,
        body: {
          error: {
            code: 'admin_ui_invalid',
            message: 'The new config can not run. Nothing changed.'
          }
        }
      }
    })
    renderApp('#/settings')

    fireEvent.click(await screen.findByRole('button', { name: 'Reload now' }))

    expect(await screen.findByText(/Nothing changed\./u)).toBeTruthy()
    expect(screen.queryByText(/Reloaded\. Applied/u)).toBeNull()
  })

  // Catches a switch that doesn't save, or saves the value it already had.
  test('an editor flips a switch and it is saved', async () => {
    const calls = stubApi({
      '/session': EDITOR,
      '/settings': SETTINGS,
      '/settings/stats': {
        ...SETTINGS,
        settings: [HOST, { ...STATS, saved: 'off', value: false }, AUTH]
      }
    })
    renderApp('#/settings')

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Stats' }))

    await waitFor(() => {
      expect(writesTo(calls, 'PUT', '/settings/stats')).toEqual([{ value: false, confirm: false }])
    })
    expect(screen.getByRole('button', { name: 'Turn on' })).toBeTruthy()
  })

  // Catches listening beyond loopback with auth off saved without asking, or asked again and again
  // when the proxy still refuses: one question, one confirmed resend, then the refusal shown.
  test('asks once before listening beyond this machine', async () => {
    const confirm = vi.fn(() => true)
    vi.stubGlobal('confirm', confirm)
    const calls = stubApi({
      '/session': EDITOR,
      '/settings': SETTINGS,
      '/settings/host': {
        status: 400,
        body: {
          error: { code: 'confirm_required', message: 'Listen beyond this machine with no token?' }
        }
      }
    })
    renderApp('#/settings')

    fireEvent.change(await screen.findByRole('textbox', { name: 'Host' }), {
      target: { value: '0.0.0.0' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Listen beyond this machine with no token?')).toBeTruthy()
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(writesTo(calls, 'PUT', '/settings/host')).toEqual([
      { value: '0.0.0.0', confirm: false },
      { value: '0.0.0.0', confirm: true }
    ])
  })
})

describe('where a setting comes from (#436)', () => {
  // Catches a setting a flag holds offered a control whose save would change nothing, the flag
  // not named, or marked "edited" for a file value that isn't what runs.
  test('a setting a flag sets is locked and names the flag', async () => {
    stubApi({
      '/session': EDITOR,
      '/settings': {
        ...SETTINGS,
        settings: [{ ...PORT, saved: '4000', value: 4000, atDefault: false }]
      }
    })
    renderApp('#/settings')

    expect(
      await screen.findByText(
        "Locked: --port sets it, so the admin UI can't change it. Change it there, then restart."
      )
    ).toBeTruthy()
    expect(screen.getByText('set by --port')).toBeTruthy()
    expect(screen.queryByRole('spinbutton', { name: 'Port' })).toBeNull()
    expect(screen.queryByText('changed from default')).toBeNull()
  })

  // Catches an edited setting with no way back, or a reset that sends something other than the
  // default the proxy gave.
  test('an edited setting is marked, and its reset saves the default', async () => {
    const calls = stubApi({
      '/session': EDITOR,
      '/settings': { ...SETTINGS, settings: [TIMEOUT] },
      '/settings/upstreamTimeoutSec': {
        ...SETTINGS,
        settings: [{ ...TIMEOUT, saved: '120 s', value: 120, atDefault: true }]
      }
    })
    renderApp('#/settings')

    expect(await screen.findByText('changed from default')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Reset to default' }))

    await waitFor(() => {
      expect(writesTo(calls, 'PUT', '/settings/upstreamTimeoutSec')).toEqual([
        { value: 120, confirm: false }
      ])
    })
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Reset to default' })).toBeNull()
    })
    // The number box shows the default too, not the draft it held before the reset.
    expect(
      screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Upstream timeout' }).value
    ).toBe('120')
  })

  // Catches the file view missing, or a page that says the proxy runs on a file it has not got.
  test('shows the config file the proxy sent, or says there is none', async () => {
    stubApi({
      '/session': VIEWER,
      '/settings': {
        ...SETTINGS,
        configFile: { port: 4141, authToken: '•••• (set)' }
      }
    })
    const { unmount } = renderApp('#/settings')

    const file = await screen.findByRole('region', { name: /Config file/u })
    expect(file.textContent).toContain('"authToken": "•••• (set)"')
    unmount()

    stubApi({ '/session': VIEWER, '/settings': SETTINGS })
    renderApp('#/settings')
    expect(await screen.findByText(/There is no usable config file/u)).toBeTruthy()
  })
})

/** The admin UI's editors, as a list the editor types. */
const ADMIN_EDITORS = {
  key: 'adminEditors',
  label: 'Editors',
  section: 'admin',
  help: 'GitHub logins that may change settings on the admin UI.',
  saved: 'alice',
  applies: 'restart',
  value: ['alice'],
  source: 'file',
  defaultValue: [],
  atDefault: false,
  env: null,
  input: { kind: 'logins' }
}

/** The admin address, which an editor changes with a confirmation. */
const ADMIN_PUBLIC_URL = {
  key: 'adminPublicUrl',
  label: 'Admin address',
  section: 'admin',
  help: "The address operators open. Empty: the listener's own.",
  saved: 'http://127.0.0.1:4142',
  applies: 'restart',
  value: '',
  source: 'default',
  defaultValue: '',
  atDefault: true,
  env: null,
  input: { kind: 'text' }
}

describe('the Admin UI section (#428)', () => {
  // Catches the editor's own entry removed without the confirmation the proxy asks for: the
  // question is shown once, and the change is sent again only when the editor confirms it.
  test("asks to confirm removing one's own entry before it is saved", async () => {
    const confirm = vi.fn(() => true)
    vi.stubGlobal('confirm', confirm)
    const calls = stubApi({
      '/session': EDITOR,
      '/settings': { ...SETTINGS, settings: [ADMIN_EDITORS] },
      '/settings/adminEditors': {
        status: 400,
        body: {
          error: {
            code: 'confirm_required',
            message: 'This changes your own entry (alice). Confirm to save it.'
          }
        }
      }
    })
    renderApp('#/settings')

    fireEvent.click(await screen.findByRole('button', { name: 'Remove alice' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Add to Editors' }), {
      target: { value: 'bob' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(confirm).toHaveBeenCalledWith(
        'This changes your own entry (alice). Confirm to save it.'
      )
    })
    expect(writesTo(calls, 'PUT', '/settings/adminEditors')).toEqual([
      { value: ['bob'], confirm: false },
      { value: ['bob'], confirm: true }
    ])
  })

  // Catches a declined confirmation still sending the change, or the listener's address saved
  // without the operator being asked to confirm the address it moves to.
  test('a declined confirmation of the address sends nothing more', async () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    const calls = stubApi({
      '/session': EDITOR,
      '/settings': { ...SETTINGS, settings: [ADMIN_PUBLIC_URL] },
      '/settings/adminPublicUrl': {
        status: 400,
        body: {
          error: {
            code: 'confirm_required',
            message:
              'Confirm to save it: after the restart the admin UI is at https://admin.example.com.'
          }
        }
      }
    })
    renderApp('#/settings')

    fireEvent.change(await screen.findByRole('textbox', { name: 'Admin address' }), {
      target: { value: 'https://admin.example.com' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(confirm).toHaveBeenCalledTimes(1)
    })
    expect(writesTo(calls, 'PUT', '/settings/adminPublicUrl')).toEqual([
      { value: 'https://admin.example.com', confirm: false }
    ])
  })

  // Catches the owners shown as an editable control, or left off the page: they are fixed text
  // that says only the environment sets them, with the address the listener is at after a restart.
  test('shows the owners as fixed text and the address after a restart', async () => {
    stubApi({
      '/session': EDITOR,
      '/settings': {
        ...SETTINGS,
        settings: [ADMIN_EDITORS],
        owners: ['carol'],
        adminAddress: 'https://admin.example.com'
      }
    })
    renderApp('#/settings')

    expect(await screen.findByText('carol')).toBeTruthy()
    expect(screen.getByText(/only the environment changes them/u)).toBeTruthy()
    expect(screen.getByText('https://admin.example.com')).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Owners' })).toBeNull()
  })
})
