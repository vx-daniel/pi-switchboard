import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { EDITOR, renderApp, stubApi, VIEWER, writesTo } from './harness'

/**
 * A setting as the proxy sends it, with the fields every row has: defaults to the shipped value,
 * not waiting, not held by a flag or env var, and no env var named.
 *
 * @param fields - the fields that differ
 * @returns the setting
 */
function setting(fields: Record<string, unknown>): Record<string, unknown> {
  return {
    section: 'server',
    help: 'A setting.',
    saved: 'x',
    applies: 'restart',
    value: 'x',
    source: 'default',
    defaultValue: 'x',
    atDefault: true,
    env: null,
    input: { kind: 'text' },
    ...fields
  }
}

/** The Bind address row, at its default. */
const BIND = setting({ key: 'host', label: 'Bind address', saved: '127.0.0.1' })

/** The timeout row, changed from its default. */
const TIMEOUT = setting({
  key: 'upstreamTimeoutSec',
  label: 'Upstream timeout',
  saved: '300 s',
  value: 300,
  source: 'file',
  defaultValue: 120,
  atDefault: false,
  input: { kind: 'int', min: 1, max: 3600 }
})

/** A switch whose saved value a restart would apply: it waits for a reload. */
const WAITING = setting({
  key: 'stats',
  label: 'Keep request stats',
  section: 'features',
  saved: 'on',
  running: 'off',
  value: true,
  source: 'file',
  input: { kind: 'switch' }
})

/** A setting a flag holds, which names its env var beside the lock. */
const LOCKED = setting({
  key: 'port',
  label: 'Listen port',
  saved: '4000',
  override: '--port',
  flag: '--port',
  env: 'PI_SWITCHBOARD_PORT',
  value: 4000,
  source: 'flag',
  atDefault: false,
  input: { kind: 'int', min: 1, max: 65_535 }
})

/** An admin UI setting, so the Admin console section shows its facts. */
const ADMIN_HOST = setting({
  key: 'adminHost',
  label: 'Admin host',
  section: 'admin',
  saved: '127.0.0.1',
  value: '127.0.0.1',
  input: { kind: 'text' }
})

/**
 * The Settings page's data with these rows, as the proxy sends it.
 *
 * @param settings - the rows
 * @param fields - the page-level fields that differ
 * @returns the data
 */
function page(settings: readonly unknown[], fields: Record<string, unknown> = {}): unknown {
  return {
    path: '/home/op/.pi/agent/proxy-config.json',
    fileProblem: null,
    settings,
    pendingRestart: 0,
    owners: [],
    adminAddress: 'http://127.0.0.1:4142',
    adminEnabled: false,
    allowLogin: false,
    githubUrl: 'https://github.com',
    configFile: null,
    ...fields
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the Settings page filter (#445)', () => {
  // Catches a filter box that keeps rows its text does not match, or drops the one it names, by
  // label or by key: "upstreamtime" finds the timeout through its key alone.
  test('the filter box narrows the rows by label or key', async () => {
    stubApi({ '/session': EDITOR, '/settings': page([BIND, TIMEOUT]) })
    renderApp('#/settings')

    const filter = await screen.findByRole('searchbox', {
      name: 'Filter settings by label or key'
    })
    fireEvent.change(filter, { target: { value: 'upstreamtime' } })

    expect(screen.getByText('Upstream timeout')).toBeTruthy()
    expect(screen.queryByText('Bind address')).toBeNull()
    fireEvent.change(filter, { target: { value: 'BIND' } })
    expect(screen.queryByText('Upstream timeout')).toBeNull()
    expect(screen.getByText('Bind address')).toBeTruthy()
  })

  // Catches "off default only" keeping rows at their shipped default, or hiding the one changed
  // from it: only the timeout, changed from 120 s, stays.
  test('off default only keeps the rows changed from their default', async () => {
    stubApi({ '/session': EDITOR, '/settings': page([BIND, TIMEOUT]) })
    renderApp('#/settings')

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Off default only' }))

    expect(screen.getByText('Upstream timeout')).toBeTruthy()
    expect(screen.queryByText('Bind address')).toBeNull()
    expect(screen.getByText('1 of 7 settings')).toBeTruthy()
  })

  // Catches a filter that matches nothing and says nothing: the page names the empty result.
  test('says when the filter keeps no setting', async () => {
    stubApi({ '/session': EDITOR, '/settings': page([BIND]) })
    renderApp('#/settings')

    fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'zzz' } })

    expect(screen.getByText('Nothing matches the filter.')).toBeTruthy()
  })
})

describe('the rows of the Settings page (#445)', () => {
  // Catches a locked row offered a control, or one that doesn't name the env var that sets it:
  // the flag locks it, the env var is named, and no number box is drawn.
  test('a locked row names its env var and has no control', async () => {
    stubApi({ '/session': EDITOR, '/settings': page([LOCKED]) })
    renderApp('#/settings')

    expect(await screen.findByText('--port · PI_SWITCHBOARD_PORT')).toBeTruthy()
    expect(screen.getByText('set by --port')).toBeTruthy()
    expect(screen.queryByRole('spinbutton', { name: 'Listen port' })).toBeNull()
  })

  // Catches a row showing the file's value while a flag holds the setting: the proxy runs 4143 by
  // --port, so the row reads 4143 and never the 4141 the file saves.
  test('a row a flag holds shows the value the proxy runs', async () => {
    const port = setting({
      key: 'port',
      label: 'Port',
      saved: '4141',
      running: '4143',
      override: '--port',
      value: 4141,
      source: 'flag',
      input: { kind: 'int', min: 1, max: 65_535 }
    })
    stubApi({ '/session': EDITOR, '/settings': page([port]) })
    renderApp('#/settings')

    expect(await screen.findByText('4143')).toBeTruthy()
    expect(screen.queryByText('4141')).toBeNull()
  })

  // Catches a viewer shown no env var for a locked row: the name is the same for every operator.
  test('a viewer sees the env var a locked row names', async () => {
    stubApi({ '/session': VIEWER, '/settings': page([LOCKED]) })
    renderApp('#/settings')

    expect(await screen.findByText('--port · PI_SWITCHBOARD_PORT')).toBeTruthy()
  })

  // Catches the env var named twice on a row it locks ("set by" and "env"), or named beside a lock
  // that is not its own: the env badge is only for a flag's lock (#468 review).
  test('a row an env var locks names it once', async () => {
    const byEnv = { ...LOCKED, override: 'PI_SWITCHBOARD_PORT', source: 'env' }
    stubApi({ '/session': EDITOR, '/settings': page([byEnv]) })
    renderApp('#/settings')

    expect(await screen.findByText('set by PI_SWITCHBOARD_PORT')).toBeTruthy()
    expect(screen.queryByText('env PI_SWITCHBOARD_PORT')).toBeNull()
  })

  // Catches proxy auth hidden by "off default only" while a token is set: its value is never
  // sent, so the row reads as at its default unless auth on counts as changed (#468 review).
  test('off default only keeps proxy auth while it is on', async () => {
    const auth = setting({
      key: 'authToken',
      label: 'Proxy auth',
      section: 'auth',
      saved: 'on',
      applies: 'live',
      value: null,
      source: 'file',
      defaultValue: null,
      atDefault: true,
      input: { kind: 'token', beyondLoopback: false }
    })
    stubApi({ '/session': EDITOR, '/settings': page([BIND, auth]) })
    renderApp('#/settings')

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Off default only' }))

    expect(screen.getByRole('button', { name: 'Generate new token' })).toBeTruthy()
    expect(screen.queryByText('Bind address')).toBeNull()
  })

  // Catches a restart-applied setting that waits for a reload shown without the badge, or a
  // setting at its running value shown as waiting.
  test('a saved setting the proxy runs differently says it waits for a reload', async () => {
    stubApi({ '/session': EDITOR, '/settings': page([WAITING, BIND]) })
    renderApp('#/settings')

    const waiting = await screen.findByText('waiting for reload')
    expect(waiting).toBeTruthy()
    expect(screen.getAllByText('waiting for reload')).toHaveLength(1)
  })

  // Catches a row changed from its default shown without the badge that says so, or a default
  // row marked as changed.
  test('a row changed from its default is marked, and the default row is not', async () => {
    stubApi({ '/session': EDITOR, '/settings': page([TIMEOUT, BIND]) })
    renderApp('#/settings')

    expect(await screen.findByText('changed from default')).toBeTruthy()
    expect(screen.getAllByText('changed from default')).toHaveLength(1)
  })
})

describe('the Edited elsewhere block (#445)', () => {
  // Catches a field edited on another page linked to the wrong page, or Zed sync listed here
  // though the page never shows it.
  test('each field links to the page that edits it, and Zed sync is not listed', async () => {
    stubApi({ '/session': EDITOR, '/settings': page([BIND]) })
    renderApp('#/settings')

    const aliases = await screen.findByRole('group', { name: 'Aliases' })
    expect(within(aliases).getByRole('link').getAttribute('href')).toBe('#/router')
    for (const label of ['Login labels', 'Login order', 'Disabled logins']) {
      const row = screen.getByRole('group', { name: label })
      expect(within(row).getByRole('link').getAttribute('href')).toBe('#/accounts')
    }
    const budgets = screen.getByRole('group', { name: 'Project budgets' })
    expect(within(budgets).getByRole('link').getAttribute('href')).toBe('#/stats')
    expect(screen.queryByText('Zed sync')).toBeNull()
  })
})

describe('the Admin console facts (#445)', () => {
  // Catches the GitHub URL or the listener's switch offered as a control, which the admin UI may
  // not change: both show read-only, and the config file is named as the place to change them.
  test('the GitHub URL and the enabled switch are read-only', async () => {
    stubApi({
      '/session': EDITOR,
      '/settings': page([ADMIN_HOST], { adminEnabled: true, githubUrl: 'https://ghe.example.com' })
    })
    renderApp('#/settings')

    const enabled = await screen.findByRole('checkbox', { name: 'Admin console enabled' })
    expect(enabled).toHaveProperty('checked', true)
    expect(enabled).toHaveProperty('disabled', true)
    expect(screen.getByText('https://ghe.example.com')).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'GitHub URL' })).toBeNull()
    expect(screen.getAllByText('read only')).toHaveLength(2)
  })
})

describe('the Proxy auth row when auth is off (#430, #445)', () => {
  // Catches "Turn on" asking to replace a token that does not exist, or sending no request: with
  // auth off, the one action makes a token and turns auth on, shown once.
  test('turn on makes a token at once, without asking to replace one', async () => {
    const confirm = vi.fn(() => true)
    vi.stubGlobal('confirm', confirm)
    const calls = stubApi({
      '/session': EDITOR,
      '/settings': page([
        setting({
          key: 'authToken',
          label: 'Proxy auth',
          section: 'auth',
          saved: 'off',
          value: null,
          defaultValue: null,
          input: { kind: 'token', beyondLoopback: false }
        })
      ]),
      '/proxy-token': { token: 'notarealsecret-fresh-proxy-token' }
    })
    renderApp('#/settings')

    fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }))

    expect(await screen.findByRole('dialog', { name: 'New proxy token' })).toBeTruthy()
    expect(confirm).not.toHaveBeenCalled()
    expect(writesTo(calls, 'POST', '/proxy-token')).toEqual([null])
  })
})
