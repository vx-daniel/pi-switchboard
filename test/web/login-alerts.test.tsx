import { screen, within } from '@testing-library/react'
import { describe, expect, test } from 'vite-plus/test'

import { login, MINUTE_MS, openDrawer } from './accounts-drawer'
import { EDITOR, renderApp, STATUS, stubApi } from './harness'

/** When the failing credential first failed: five minutes ago. */
const FAILED_AT = Date.now() - 5 * MINUTE_MS

/** One Anthropic login whose credential fails since five minutes ago. */
const FAILING = [
  login('anthropic', {
    type: 'oauth',
    credential: {
      status: 'failing',
      lastOk: null,
      lastFailure: { at: FAILED_AT, reason: 'refresh rejected' },
      failingSince: FAILED_AT
    }
  })
]

/**
 * The text of every alert on the page.
 *
 * @returns each alert's text
 */
function alertTexts(): string[] {
  return screen.getAllByRole('alert').map((alert) => alert.textContent)
}

describe('the proxy alerts about logins', () => {
  // Catches a provider left with no working login going unsaid: its models fail, and nothing else on
  // the page says so. The failing login is named with its reason, and the Accounts link opens it.
  test('alerts a provider with no working login and names the failing login', async () => {
    stubApi({
      '/session': EDITOR,
      '/status': {
        ...STATUS,
        logins: {
          allowLogin: true,
          howTo: 'run the console',
          command: 'pi-switchboard tui',
          failing: [
            {
              login: 'anthropic',
              label: null,
              disabled: false,
              since: FAILED_AT,
              reason: 'refresh rejected'
            }
          ],
          providersDown: ['anthropic']
        }
      },
      '/accounts': FAILING
    })
    renderApp('#/accounts')

    expect(await screen.findByText('Open its details')).toBeTruthy()
    const texts = alertTexts()
    expect(
      texts.some((alertText) =>
        alertText.includes('anthropic has no working login: requests to its models fail.')
      )
    ).toBe(true)
    expect(texts.some((alertText) => alertText.includes('refresh rejected'))).toBe(true)
    expect(screen.getByRole('link', { name: 'Open its details' }).getAttribute('href')).toBe(
      '#/accounts/anthropic'
    )
    expect(texts.some((alertText) => alertText.includes('run the console'))).toBe(false)
  })

  // Catches the console command missing from the alert when the admin UI may not log a login in
  // again: the operator has no other way to fix the login.
  test('shows the console command when logging in again from the admin UI is off', async () => {
    stubApi({
      '/session': EDITOR,
      '/status': {
        ...STATUS,
        logins: {
          allowLogin: false,
          howTo: 'run the console',
          command: 'pi-switchboard tui',
          failing: [
            {
              login: 'anthropic',
              label: null,
              disabled: false,
              since: FAILED_AT,
              reason: 'refresh rejected'
            }
          ],
          providersDown: []
        }
      },
      '/accounts': FAILING
    })
    renderApp('#/accounts')

    expect(await screen.findByRole('button', { name: 'Copy the console command' })).toBeTruthy()
    expect(alertTexts().some((alertText) => alertText.includes('run the console'))).toBe(true)
  })
})

describe('a login whose credential fails', () => {
  // Catches a failing credential shown as healthy: the pill and the Health tab say it fails, with
  // when it started and why.
  test('shows the failing credential on its row and in its Health tab', async () => {
    stubApi({ '/session': EDITOR, '/accounts': FAILING })
    renderApp('#/accounts')

    expect(await screen.findByText('credential failing')).toBeTruthy()
    const drawer = await openDrawer('anthropic', 'Health')
    expect(within(drawer).getByText('failing since')).toBeTruthy()
    expect(within(drawer).getAllByText(/refresh rejected/u).length).toBeGreaterThan(0)
  })
})
