import { hourMinute } from '@proxy/admin/web/format'
import { fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, test } from 'vite-plus/test'

import { login, MINUTE_MS } from './accounts-drawer'
import { renderApp, stubApi, VIEWER } from './harness'

/**
 * The login names the table shows, in the order its rows are.
 *
 * @returns each row's login name
 */
function rowNames(): string[] {
  return screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => row.querySelector('button')?.textContent ?? '')
}

describe('the Accounts table', () => {
  // Catches a login's status shown as something other than its real cooldown: a paused login says
  // until when, a cooling one until when and why, a disabled one is disabled, the rest are ok.
  test('shows the status routing sees: paused, cooling, disabled or ok', async () => {
    const until = Date.now() + 15 * MINUTE_MS
    const cooling = Date.now() + 5 * MINUTE_MS
    stubApi({
      '/session': VIEWER,
      '/accounts': [
        login('groq', { cooldowns: [{ reason: 'paused', until, by: 'vx-daniel' }] }),
        login('groq-2', { cooldowns: [{ reason: 'rate_limit', until: cooling }] }),
        login('groq-3', { place: { position: 3, count: 3, first: false, disabled: true } }),
        login('openai', { base: 'openai' })
      ]
    })

    renderApp('#/accounts')

    const page = within(await screen.findByRole('main'))
    expect(await page.findByText(`until ${hourMinute(until)} · by vx-daniel`)).toBeTruthy()
    expect(page.getByText(`until ${hourMinute(cooling)} · rate_limit`)).toBeTruthy()
    expect(page.getByText('paused', { selector: 'span.badge' })).toBeTruthy()
    expect(page.getByText('in cooldown', { selector: 'span.badge' })).toBeTruthy()
    expect(page.getByText('disabled', { selector: 'span.badge' })).toBeTruthy()
    expect(page.getByText('healthy', { selector: 'span.badge' })).toBeTruthy()
  })

  // Catches a cooldown of one model (a 503/529, under every login) shown as the login cooling: the
  // login stays ok, and the status names the model (#469 review).
  test('names a model cooling down rather than calling the login cooling', async () => {
    const until = Date.now() + 5 * MINUTE_MS
    stubApi({
      '/session': VIEWER,
      '/accounts': [
        login('groq', { cooldowns: [{ model: 'groq/qwen', reason: 'unavailable', until }] })
      ]
    })

    renderApp('#/accounts')

    const page = within(await screen.findByRole('main'))
    expect(
      await page.findByText(`groq/qwen cooling until ${hourMinute(until)}, unavailable`)
    ).toBeTruthy()
  })

  // Catches a quota window without when its report was read, or a window of another login shown.
  test('each quota window says when its report was read', async () => {
    stubApi({
      '/session': VIEWER,
      '/accounts': [
        login('groq', {
          quota: {
            observedAt: Date.now() - 90_000,
            windows: [{ name: '5h', used: 0.42 }]
          }
        })
      ]
    })

    renderApp('#/accounts')

    expect(await screen.findByText('read 1m ago', { exact: false })).toBeTruthy()
    expect(screen.getAllByText('5h', { exact: false }).length).toBeGreaterThan(0)
  })

  // Catches a pay-as-you-go login (an API key) shown as a quota that is missing, rather than as
  // paying as it goes with no usage window to show.
  test('shows a pay-as-you-go login with no usage window', async () => {
    stubApi({ '/session': VIEWER, '/accounts': [login('groq')] })

    renderApp('#/accounts')

    expect(await screen.findByText('pay as you go, no usage window')).toBeTruthy()
  })

  // Catches a column that sorts by another column, a header that sorts nothing, or a second click
  // that does not flip the order.
  test('sorts by a column, and flips it on a second click', async () => {
    stubApi({
      '/session': VIEWER,
      '/accounts': [
        login('groq-2', { place: { position: 2, count: 3, first: false, disabled: false } }),
        login('groq', { place: { position: 1, count: 3, first: true, disabled: false } }),
        login('groq-3', { place: { position: 3, count: 3, first: false, disabled: false } })
      ]
    })

    renderApp('#/accounts')
    await screen.findByRole('button', { name: 'groq' })
    expect(rowNames()).toEqual(['groq-2', 'groq', 'groq-3'])

    fireEvent.click(screen.getByRole('button', { name: 'Account' }))
    expect(rowNames()).toEqual(['groq', 'groq-2', 'groq-3'])
    fireEvent.click(screen.getByRole('button', { name: /^Account/u }))
    expect(rowNames()).toEqual(['groq-3', 'groq-2', 'groq'])

    fireEvent.click(screen.getByRole('button', { name: 'Order' }))
    expect(rowNames()).toEqual(['groq', 'groq-2', 'groq-3'])
    expect(screen.getByRole('columnheader', { name: /^Order/u }).getAttribute('aria-sort')).toBe(
      'ascending'
    )
    expect(screen.getByRole('button', { name: 'Order ▲' })).toBeTruthy()
  })

  // Catches a text filter that matches nothing it should, or a login the text does not name shown.
  test('filters by a text the name, label or status contains', async () => {
    stubApi({
      '/session': VIEWER,
      '/accounts': [login('groq'), login('groq-2', { label: 'work' }), login('openai')]
    })

    renderApp('#/accounts')
    await screen.findByRole('button', { name: 'groq' })

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search logins' }), {
      target: { value: 'WORK' }
    })
    expect(rowNames()).toEqual(['work'])

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search logins' }), {
      target: { value: 'openai' }
    })
    expect(rowNames()).toEqual(['openai'])
  })

  // Catches a disabled login kept in the table when hidden, or the others hidden with it.
  test('hides the disabled logins when asked', async () => {
    stubApi({
      '/session': VIEWER,
      '/accounts': [
        login('groq', { place: { position: 1, count: 2, first: true, disabled: false } }),
        login('groq-2', { place: { position: 2, count: 2, first: false, disabled: true } })
      ]
    })

    renderApp('#/accounts')
    await screen.findByRole('button', { name: 'groq' })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Hide disabled' }))

    expect(rowNames()).toEqual(['groq'])
  })

  // Catches an empty proxy shown as a blank page rather than where logins come from.
  test('points at a terminal when there is no login', async () => {
    stubApi({ '/session': VIEWER, '/accounts': [] })

    renderApp('#/accounts')

    expect(
      await screen.findByText('No logins yet. A login is added in a terminal, never over the web.')
    ).toBeTruthy()
  })
})
