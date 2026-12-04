import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { EDITOR, renderApp, stubApi, VIEWER } from './harness'

const MINUTE_MS = 60_000

/**
 * One login of `groq`, as the Accounts page reads it.
 *
 * @param extra - what else it has: its last test, or its quota report
 * @returns the account
 */
function login(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    provider: 'groq',
    base: 'groq',
    type: 'api_key',
    availableModelCount: 3,
    label: null,
    quota: null,
    belowReserve: null,
    cooldowns: [],
    place: null,
    ...extra
  }
}

/** A passing test, run a little while ago. */
const PASSED = {
  testedAt: Date.now() - MINUTE_MS,
  ok: true,
  failure: null,
  code: null,
  durationMs: 412,
  model: 'groq/llama-mock'
}

afterEach(() => {
  vi.unstubAllGlobals()
})

/**
 * Finds a login's card.
 *
 * @param provider - the login
 * @returns its card
 */
async function card(provider: string): Promise<HTMLElement> {
  const name = await screen.findByText(provider, { selector: 'span.font-mono' })
  const element = name.closest('.card')
  if (!(element instanceof HTMLElement)) throw new Error(`${provider} should have a card`)
  return element
}

describe('testing a login on the Accounts page', () => {
  // Catches a Test button offered to a viewer, whom the API would refuse.
  test('a viewer sees no Test button', async () => {
    stubApi({ '/session': VIEWER, '/accounts': [login({ lastTest: PASSED })] })
    renderApp('#/accounts')

    expect(within(await card('groq')).queryByRole('button', { name: 'Test' })).toBeNull()
  })

  // Catches a test sent to some other login than the card's, or not sent at all.
  test('an editor tests the login on its card', async () => {
    const calls = stubApi({
      '/session': EDITOR,
      '/accounts': [login()],
      '/logins/groq/test': PASSED
    })
    renderApp('#/accounts')

    fireEvent.click(within(await card('groq')).getByRole('button', { name: 'Test' }))

    await vi.waitFor(() => {
      expect(
        calls.some((call) => call.method === 'POST' && call.path.endsWith('/logins/groq/test'))
      ).toBe(true)
    })
  })

  // Catches a last test shown without its result, its time, or when it ran.
  test('shows the last test as a pass, its time and when it ran', async () => {
    stubApi({ '/session': EDITOR, '/accounts': [login({ lastTest: PASSED })] })
    renderApp('#/accounts')

    const shown = within(await card('groq'))
    expect(shown.getByText('pass')).toBeTruthy()
    expect(shown.getByText('412 ms', { exact: false })).toBeTruthy()
    expect(shown.getByText('tested', { exact: false })).toBeTruthy()
  })

  // Catches a failed test shown as a pass, or without the failure class that routing names.
  test('shows a failed test with its class', async () => {
    const failed = { ...PASSED, ok: false, failure: 'auth', code: 'upstream_auth_error' }
    stubApi({ '/session': EDITOR, '/accounts': [login({ lastTest: failed })] })
    renderApp('#/accounts')

    expect(within(await card('groq')).getByText('fail: auth')).toBeTruthy()
  })

  // Catches a test refused as too soon shown as nothing: the editor sees why it did not run.
  test('shows why a test was refused', async () => {
    stubApi({
      '/session': EDITOR,
      '/accounts': [login()],
      '/logins/groq/test': {
        status: 429,
        body: {
          error: {
            code: 'test_too_soon',
            message: 'Login groq was tested less than a minute ago; test it again in 42 s.'
          }
        }
      }
    })
    renderApp('#/accounts')

    fireEvent.click(within(await card('groq')).getByRole('button', { name: 'Test' }))

    const alert = await within(await card('groq')).findByRole('alert')
    expect(alert.textContent).toContain('less than a minute ago')
  })

  // Catches a quota bar without the time its report was read.
  test('each quota bar says when it was updated', async () => {
    const observedAt = Date.now() - MINUTE_MS
    stubApi({
      '/session': EDITOR,
      '/accounts': [
        login({
          quota: {
            observedAt,
            windows: [{ name: '5h', used: 0.42, resetsAt: Date.now() + 2 * MINUTE_MS }]
          }
        })
      ]
    })
    renderApp('#/accounts')

    expect(within(await card('groq')).getByText('updated', { exact: false })).toBeTruthy()
  })
})
