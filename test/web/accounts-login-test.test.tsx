import { dayTime } from '@proxy/admin/web/format'
import { fireEvent, within } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { login, MINUTE_MS, openDrawer } from './accounts-drawer'
import { EDITOR, renderApp, stubApi, VIEWER } from './harness'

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

describe('testing a login on the Accounts page', () => {
  // Catches a Test button offered to a viewer, whom the API would refuse.
  test('a viewer sees no Test button', async () => {
    stubApi({ '/session': VIEWER, '/accounts': [login('groq', { lastTest: PASSED })] })
    renderApp('#/accounts')

    const drawer = await openDrawer('groq', 'Health')
    expect(within(drawer).getByText('pass', { exact: false })).toBeTruthy()
    expect(within(drawer).queryByRole('button', { name: 'Test' })).toBeNull()
  })

  // Catches a test sent to some other login than the drawer's, or not sent at all.
  test('an editor tests the login whose drawer is open', async () => {
    const calls = stubApi({
      '/session': EDITOR,
      '/accounts': [login('groq'), login('groq-2')],
      '/logins/groq/test': PASSED
    })
    renderApp('#/accounts')

    const drawer = await openDrawer('groq', 'Health')
    fireEvent.click(within(drawer).getByRole('button', { name: 'Test' }))

    await vi.waitFor(() => {
      expect(
        calls.some((call) => call.method === 'POST' && call.path.endsWith('/logins/groq/test'))
      ).toBe(true)
    })
    expect(
      calls.some((call) => call.method === 'POST' && call.path.endsWith('/logins/groq-2/test'))
    ).toBe(false)
  })

  // Catches a last test shown without its result, its time, or when it ran.
  test('shows the last test as a pass, its time and when it ran', async () => {
    stubApi({ '/session': EDITOR, '/accounts': [login('groq', { lastTest: PASSED })] })
    renderApp('#/accounts')

    const drawer = await openDrawer('groq', 'Health')
    expect(within(drawer).getByText('pass', { exact: false })).toBeTruthy()
    expect(within(drawer).getByText('412 ms')).toBeTruthy()
    expect(within(drawer).getByText(`pass · ${dayTime(PASSED.testedAt)}`)).toBeTruthy()
  })

  // Catches a failed test shown as a pass, or without the failure class that routing names.
  test('shows a failed test with its class', async () => {
    const failed = { ...PASSED, ok: false, failure: 'auth', code: 'upstream_auth_error' }
    stubApi({ '/session': EDITOR, '/accounts': [login('groq', { lastTest: failed })] })
    renderApp('#/accounts')

    const drawer = await openDrawer('groq', 'Health')
    expect(within(drawer).getByText('fail: auth', { exact: false })).toBeTruthy()
  })

  // Catches a test refused as too soon shown as nothing: the editor sees why it did not run.
  test('shows why a test was refused', async () => {
    stubApi({
      '/session': EDITOR,
      '/accounts': [login('groq')],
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

    const drawer = await openDrawer('groq', 'Health')
    fireEvent.click(within(drawer).getByRole('button', { name: 'Test' }))

    const alert = await within(drawer).findByRole('alert')
    expect(alert.textContent).toContain('less than a minute ago')
  })

  // Catches a quota window shown without the time its report was read.
  test('each quota window says when it was read', async () => {
    const observedAt = Date.now() - MINUTE_MS
    stubApi({
      '/session': EDITOR,
      '/accounts': [
        login('groq', {
          quota: {
            observedAt,
            windows: [{ name: '5h', used: 0.42, resetsAt: Date.now() + 2 * MINUTE_MS }]
          }
        })
      ]
    })
    renderApp('#/accounts')

    const drawer = await openDrawer('groq', 'Usage')
    expect(within(drawer).getByText('read 1m ago', { exact: false })).toBeTruthy()
  })
})
