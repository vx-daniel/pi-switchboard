import { act, fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, test, vi } from 'vite-plus/test'

import { openedSources, renderApp, STATUS, stubApi, VIEWER } from './harness'

const NOW = Date.now()

describe('the console layout', () => {
  // Catches the strip showing another proxy than the one asked: its version, address, auth, models
  // and uptime, the current rate and today's cost.
  test("the status strip shows the proxy's status", async () => {
    stubApi({ '/session': VIEWER })

    renderApp()

    const header = within(await screen.findByRole('banner'))
    expect(await header.findByText('127.0.0.1:4141')).toBeTruthy()
    expect(header.getByText('0.6.0')).toBeTruthy()
    expect(header.getByText('auth off').className).toContain('badge-warning')
    expect(header.getByText('26/62 models')).toBeTruthy()
    expect(header.getByText('up 3h 12m')).toBeTruthy()
    expect(header.getByText('3/min')).toBeTruthy()
    expect(header.getByText('$1.50 today')).toBeTruthy()
    expect(header.getByRole('img', { name: /per minute/u })).toBeTruthy()
  })

  // Catches proxy auth off beyond loopback shown as a plain badge, as on loopback, rather than the
  // alert the console gives it a row for.
  test('alerts when auth is off beyond this machine', async () => {
    stubApi({
      '/session': VIEWER,
      '/status': { ...STATUS, address: '0.0.0.0:4141', beyondLoopback: true }
    })

    renderApp()

    const alert = await screen.findByText(/Proxy auth is off on 0\.0\.0\.0:4141/u)
    expect(alert.closest('[role="alert"]')?.className).toContain('alert-error')
    expect(screen.getByText('auth off').className).toContain('badge-error')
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
    expect(badge.className).toContain('badge-error')
  })

  // Catches the console's keys not working: a digit picks the page, `s` hides the sidebar, and a
  // window key moves the Stats page to that window.
  test('the keys pick the page, hide the sidebar and pick the window', async () => {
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
    await screen.findByRole('complementary', { name: 'Sidebar' })

    fireEvent.keyDown(window, { key: '3' })
    fireEvent.keyDown(window, { key: 'w' })
    fireEvent.keyDown(window, { key: 's' })

    expect(window.location.hash).toBe('#/stats')
    expect(await screen.findByRole('button', { name: 'Week', pressed: true })).toBeTruthy()
    expect(screen.queryByRole('complementary', { name: 'Sidebar' })).toBeNull()
    expect(calls.some((call) => call.path === '/admin/api/stats?window=week')).toBe(true)
  })

  // Catches the sidebar not following the stream (a request in flight not shown), or the session
  // totals not added up across routes.
  test('the sidebar shows what is in flight and the session so far', async () => {
    stubApi({
      '/session': VIEWER,
      '/status': {
        ...STATUS,
        session: {
          since: 0,
          totals: [
            {
              alias: null,
              model: 'a/one',
              requests: 3,
              failures: 1,
              fallbacks: 0,
              inputTokens: 1000,
              outputTokens: 200,
              cacheReadTokens: 0
            },
            {
              alias: 'quick',
              model: 'a/two',
              requests: 4,
              failures: 0,
              fallbacks: 2,
              inputTokens: 500,
              outputTokens: 100,
              cacheReadTokens: 500
            }
          ]
        }
      }
    })
    renderApp()
    const sidebar = within(await screen.findByRole('complementary', { name: 'Sidebar' }))
    await sidebar.findByText('SESSION')

    act(() => {
      openedSources[0]?.emit('requests', {
        requests: [],
        active: [
          {
            requestId: 'r1',
            alias: 'quick',
            model: 'a/two',
            attempt: 2,
            stream: true,
            project: null,
            startedAt: NOW - 5000,
            attempts: []
          }
        ],
        finished: [],
        events: []
      })
    })

    expect(await sidebar.findByText('quick → a/two (attempt 2)')).toBeTruthy()
    expect(sidebar.getByText('7')).toBeTruthy()
    expect(sidebar.getByText('2K')).toBeTruthy()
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
