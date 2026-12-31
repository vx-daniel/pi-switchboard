import { fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, test } from 'vite-plus/test'

import { login, MINUTE_MS, openDrawer } from './accounts-drawer'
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

describe('the Accounts table sorted by its other columns', () => {
  // Catches a column that sorts by another column: status, served and last error each put the
  // logins in their own order.
  test('sorts by status, served / tried and last error', async () => {
    const now = Date.now()
    stubApi({
      '/session': VIEWER,
      '/accounts': [
        login('groq', {
          traffic: { served: 1, tried: 2, lastUsedAt: null, lastFailure: null },
          lastTest: {
            testedAt: now - 2 * MINUTE_MS,
            ok: true,
            failure: null,
            code: null,
            durationMs: 1,
            model: 'm'
          }
        }),
        login('groq-2', {
          cooldowns: [{ reason: 'rate_limit', until: now + MINUTE_MS }],
          traffic: {
            served: 0,
            tried: 0,
            lastUsedAt: now,
            lastFailure: { at: now - MINUTE_MS, failure: 'auth' }
          }
        }),
        login('openai', {
          place: { position: 1, count: 1, first: true, disabled: true },
          traffic: {
            served: 3,
            tried: 3,
            lastUsedAt: now,
            lastFailure: { at: now - 3 * MINUTE_MS, failure: null }
          },
          lastTest: {
            testedAt: now - MINUTE_MS,
            ok: false,
            failure: 'auth',
            code: null,
            durationMs: 1,
            model: 'm'
          }
        })
      ]
    })

    renderApp('#/accounts')
    await screen.findByRole('button', { name: 'groq' })

    fireEvent.click(screen.getByRole('button', { name: 'Status' }))
    expect(rowNames()).toEqual(['groq', 'groq-2', 'openai'])
    fireEvent.click(screen.getByRole('button', { name: /^Served/u }))
    expect(rowNames()).toEqual(['groq-2', 'groq', 'openai'])
    fireEvent.click(screen.getByRole('button', { name: /^Last error/u }))
    expect(rowNames()).toEqual(['groq', 'openai', 'groq-2'])
  })
})

describe("a login's limits tab", () => {
  // Catches a below-reserve login shown as fine, or a reserve share the login keeps left out, or a
  // pay-as-you-go login given a dollar reserve it does not have.
  test('shows the reserve it keeps and that it is below it', async () => {
    stubApi({
      '/session': VIEWER,
      '/accounts': [
        login('groq', {
          reserve: 0.2,
          belowReserve: { window: '5h', left: 0.1, reserve: 0.2 }
        })
      ]
    })

    renderApp('#/accounts')

    const drawer = await openDrawer('groq', 'Limits & quotas')
    expect(within(drawer).getByText('20% of each window kept free')).toBeTruthy()
    expect(within(drawer).getByRole('alert').textContent).toContain('10% of 5h left')
    expect(within(drawer).getByText('pay as you go', { exact: false })).toBeTruthy()
  })
})

/**
 * An exposed model, as the models route lists it: under its provider, never under a second login.
 *
 * @param id - its public ID
 * @param provider - its provider
 * @returns the model
 */
function exposed(id: string, provider: string): Record<string, unknown> {
  return { id, provider, reasoning_efforts: [], input: ['text'] }
}

describe("a login's routing tab", () => {
  // Catches an alias that reaches the login through a family, or through its base provider's
  // name (a `{provider}-N` login), left out of "Aliases it is in" (#469 review).
  test('lists the aliases that name its base provider, by model or by family', async () => {
    stubApi({
      '/session': VIEWER,
      '/accounts': [login('anthropic-2', { base: 'anthropic' })],
      '/models': {
        models: [exposed('claude-opus-5-6', 'anthropic'), exposed('gpt-6-sol', 'openai-codex')],
        aliases: [],
        configured: {
          deep: { targets: [{ family: 'anthropic/claude-opus' }], fallbackOn: [] },
          quick: 'anthropic/claude-haiku-5-5',
          other: 'openai-codex/gpt-6-sol'
        },
        latest: {},
        aliasDiagnostics: [],
        available: 0,
        modelsJsonError: null,
        logins: {
          allowLogin: false,
          howTo: 'run the console',
          command: 'pi-switchboard tui',
          failing: [],
          providersDown: []
        },
        options: { models: [], families: [], failures: [] }
      }
    })
    renderApp('#/accounts')

    const drawer = await openDrawer('anthropic-2', 'Routing')

    // The models read starts when the tab opens, after the accounts read.
    expect(await within(drawer).findByText(/^deep →/u, undefined, { timeout: 3000 })).toBeTruthy()
    expect(within(drawer).getByText(/^quick →/u)).toBeTruthy()
    expect(within(drawer).queryByText(/^other →/u)).toBeNull()
    // Catches a `{provider}-N` login said to serve no model: a model is listed under the base.
    expect(within(drawer).getByText('claude-opus-5-6')).toBeTruthy()
    expect(within(drawer).queryByText('gpt-6-sol')).toBeNull()
  })
})
