import { fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, test, vi } from 'vite-plus/test'

import { renderApp, STATUS, stubApi, VIEWER } from './harness'

const NOW = Date.now()

describe('the top bar', () => {
  // Catches the bar showing another proxy than the one asked: its port and whether auth is on,
  // with auth off on this machine a warning.
  test("shows the proxy's port and that auth is off", async () => {
    stubApi({ '/session': VIEWER })

    renderApp()

    const header = within(await screen.findByRole('banner'))
    expect(await header.findByText('proxy up · :4141')).toBeTruthy()
    expect(header.getByText('auth off').className).toContain('text-warning')
  })

  // Catches a proxy with a token reported as unprotected.
  test('says auth is on when the proxy has a token', async () => {
    stubApi({ '/session': VIEWER, '/status': { ...STATUS, proxyAuth: 'token' } })

    renderApp()

    const header = within(await screen.findByRole('banner'))
    expect((await header.findByText('auth on')).className).toContain('text-primary')
  })

  // Catches proxy auth off beyond loopback shown as a plain warning, as on loopback, rather than
  // an alert over the page and an error in the bar.
  test('alerts when auth is off beyond this machine', async () => {
    stubApi({
      '/session': VIEWER,
      '/status': { ...STATUS, address: '0.0.0.0:4141', beyondLoopback: true }
    })

    renderApp()

    const alert = await screen.findByText(/Proxy auth is off on 0\.0\.0\.0:4141/u)
    expect(alert.closest('[role="alert"]')?.className).toContain('alert-error')
    expect(screen.getByText('auth off').className).toContain('text-error')
  })

  // Catches the Doctor's rail link not counting what needs fixing (advice alone shows none), or
  // not in the color of the worst.
  test("the Doctor's link counts the errors and warnings, in the worst one's color", async () => {
    const found = (severity: string): Record<string, string> => ({
      check: severity,
      severity,
      message: `a ${severity}`,
      recommendation: 'fix it'
    })
    stubApi({
      '/session': VIEWER,
      '/doctor?window=today': {
        general: [found('error'), found('warning')],
        cache: [found('advice')],
        window: 'today',
        statsAvailable: true,
        limits: []
      }
    })

    renderApp()

    const link = await screen.findByRole('link', { name: /Doctor/u })
    const badge = await within(link).findByText('2')
    expect(badge.className).toContain('bg-error')
  })

  // Catches the keys not working: a digit picks the page in the rail's order, and a window key
  // moves the Stats page to that window.
  test('the keys pick the page and the window', async () => {
    const calls = stubApi({
      '/session': VIEWER,
      '/stats?window=week': {
        window: 'week',
        from: '2026-11-11T00:00:00.000Z',
        bucket_minutes: 360,
        aliases: [],
        models: [],
        failures: [],
        rejected: [],
        timeline: []
      }
    })
    renderApp()
    await screen.findByRole('navigation', { name: 'Pages' })

    fireEvent.keyDown(window, { key: '5' })
    fireEvent.keyDown(window, { key: 'w' })

    expect(window.location.hash).toBe('#/stats')
    expect(await screen.findByRole('button', { name: 'Week', pressed: true })).toBeTruthy()
    expect(calls.some((call) => call.path === '/admin/api/stats?window=week')).toBe(true)
  })
})

/** A setting the palette offers and the Settings page lists. */
const LOG_LEVEL = {
  key: 'logLevel',
  label: 'Log level',
  section: 'server',
  help: 'The lowest level the proxy logs.',
  saved: 'info',
  applies: 'live',
  value: 'info',
  source: 'file',
  defaultValue: 'info',
  atDefault: true,
  env: null,
  input: { kind: 'choice', options: ['info', 'debug'] }
}

describe('the page rail (#438)', () => {
  // Catches the rail not saying where to look: logins off healthy (cooling, below reserve or
  // disabled, not a healthy one) counted on Accounts, and settings waiting for a reload marked
  // on Settings.
  test('marks the logins off healthy and the settings waiting for a reload', async () => {
    const login = (provider: string, change: Record<string, unknown>): Record<string, unknown> => ({
      provider,
      base: provider,
      type: 'oauth',
      availableModelCount: 1,
      credential: { status: 'unknown', lastOk: null, lastFailure: null, failingSince: null },
      label: null,
      quota: null,
      belowReserve: null,
      cooldowns: [],
      place: null,
      ...change
    })
    stubApi({
      '/session': VIEWER,
      '/accounts': [
        login('a', { cooldowns: [{ reason: 'rate_limit', until: NOW + 60_000 }] }),
        login('b', { place: { position: 1, count: 1, first: true, disabled: true } }),
        login('c', {})
      ],
      '/settings': {
        path: '/agent/proxy-config.json',
        fileProblem: null,
        settings: [LOG_LEVEL],
        pendingRestart: 1,
        owners: [],
        adminAddress: 'http://127.0.0.1:4142',
        adminEnabled: false,
        allowLogin: false,
        githubUrl: 'https://github.com',
        configFile: null
      }
    })

    renderApp()

    const accounts = await screen.findByRole('link', { name: /Accounts/u })
    expect(await within(accounts).findByText('2')).toBeTruthy()
    expect(
      await screen.findByRole('status', { name: '1 saved setting waits for a reload' })
    ).toBeTruthy()
  })
})

describe('the jump palette (#438)', () => {
  // Catches the palette not opening on its key, not finding a setting by part of its name, or
  // going to the Settings page without bringing that setting into view.
  test('Ctrl K finds a setting and Enter opens it on the Settings page', async () => {
    stubApi({
      '/session': VIEWER,
      '/settings': {
        path: '/agent/proxy-config.json',
        fileProblem: null,
        settings: [LOG_LEVEL],
        pendingRestart: 0,
        owners: [],
        adminAddress: 'http://127.0.0.1:4142',
        adminEnabled: false,
        allowLogin: false,
        githubUrl: 'https://github.com',
        configFile: null
      }
    })
    renderApp()
    await screen.findByRole('navigation', { name: 'Pages' })

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    const box = await screen.findByRole('searchbox', { name: 'Page or setting' })
    fireEvent.change(box, { target: { value: 'level' } })
    fireEvent.keyDown(box, { key: 'Enter' })

    expect(window.location.hash).toBe('#/settings/logLevel')
    expect(screen.queryByRole('dialog', { name: 'Jump to a page or setting' })).toBeNull()
    const row = await screen.findByText('Log level')
    await vi.waitFor(() => {
      expect(document.activeElement?.getAttribute('aria-current')).toBe('location')
    })
    expect(document.activeElement?.contains(row)).toBe(true)
  })

  // Catches the arrows not moving the choice, the letters of a query in order not finding a page
  // ("dctr" for Doctor), or Escape leaving the palette open.
  test('the arrows pick, letters in order match, and Escape closes', async () => {
    stubApi({ '/session': VIEWER })
    renderApp()
    await screen.findByRole('navigation', { name: 'Pages' })

    fireEvent.keyDown(window, { key: 'K', metaKey: true })
    const box = await screen.findByRole('searchbox', { name: 'Page or setting' })
    fireEvent.change(box, { target: { value: 'dctr' } })
    expect(screen.getByRole('button', { current: true }).textContent).toContain('Doctor')

    // "s" starts Stats, then Settings, in the pages' order.
    fireEvent.change(box, { target: { value: 's' } })
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    expect(screen.getByRole('button', { current: true }).textContent).toContain('Settings')

    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Jump to a page or setting' })).toBeNull()
  })

  // Catches the same setting picked twice not brought into view again: the hash doesn't change,
  // so the page's own effect doesn't run (#450 review).
  test('picking the setting the address already names brings it into view again', async () => {
    const settings = {
      path: '/agent/proxy-config.json',
      fileProblem: null,
      settings: [LOG_LEVEL],
      pendingRestart: 0,
      owners: [],
      adminAddress: 'http://127.0.0.1:4142',
      adminEnabled: false,
      allowLogin: false,
      githubUrl: 'https://github.com',
      configFile: null
    }
    stubApi({ '/session': VIEWER, '/settings': settings })
    renderApp('#/settings/logLevel')
    await screen.findByText('Log level')
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    expect(document.activeElement?.getAttribute('aria-current')).not.toBe('location')

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    const box = await screen.findByRole('searchbox', { name: 'Page or setting' })
    fireEvent.change(box, { target: { value: 'log level' } })
    fireEvent.keyDown(box, { key: 'Enter' })

    await vi.waitFor(() => {
      expect(document.activeElement?.getAttribute('aria-current')).toBe('location')
    })
  })
})

describe('a hash the router cannot read', () => {
  // Catches a bad escape in the address (`#/settings/%E0`, a truncated link) throwing during
  // render and blanking the whole admin UI (#450 review): the page opens at its top instead. The
  // page's own rows, not just the title bar, must render: the detail is read where they are.
  test('opens the page at its top', async () => {
    stubApi({ '/session': VIEWER })
    renderApp('#/settings/%E0')

    expect(await screen.findByText(/Saved to/u)).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy()
  })
})
