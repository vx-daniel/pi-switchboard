import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { login, MINUTE_MS, openDrawer } from './accounts-drawer'
import { EDITOR, renderApp, stubApi, VIEWER, writesTo } from './harness'

/** The page's logins: `groq` first and cooling down, `groq-2` second. */
const ACCOUNTS = [
  login('groq', {
    place: { position: 1, count: 2, first: true, disabled: false },
    cooldowns: [{ reason: 'rate_limit', until: Date.now() + 5 * MINUTE_MS }]
  }),
  login('groq-2', { base: 'groq', place: { position: 2, count: 2, first: false, disabled: false } })
]

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("an editor's login actions", () => {
  // Catches a viewer offered changes the API would refuse: the drawer has no controls for one.
  test('a viewer sees no actions', async () => {
    stubApi({ '/session': VIEWER, '/accounts': ACCOUNTS })
    renderApp('#/accounts')

    const drawer = await openDrawer('groq')
    expect(within(drawer).queryByRole('button', { name: 'End now' })).toBeNull()
    expect(within(drawer).queryByRole('button', { name: /^Pause / })).toBeNull()
    await openDrawer('groq', 'Routing')
    expect(within(drawer).queryByRole('checkbox', { name: 'Route through groq' })).toBeNull()
    expect(within(drawer).queryByRole('button', { name: 'Call groq later' })).toBeNull()
    expect(within(drawer).queryByRole('button', { name: 'Save' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'End all cooldowns' })).toBeNull()
  })

  // Catches an arrow offered where the login can't move, or an order sent that isn't the
  // provider's logins with the two swapped (#433).
  test('moves the first login later', async () => {
    const calls = stubApi({
      '/session': EDITOR,
      '/accounts': ACCOUNTS,
      '/providers/groq/order': ACCOUNTS
    })
    renderApp('#/accounts')

    const first = await openDrawer('groq', 'Routing')
    expect(
      within(first).getByRole<HTMLButtonElement>('button', { name: 'Call groq earlier' }).disabled
    ).toBe(true)
    fireEvent.click(within(first).getByRole('button', { name: 'Call groq later' }))

    await waitFor(() => {
      expect(writesTo(calls, 'PUT', '/providers/groq/order')).toEqual([
        { order: ['groq-2', 'groq'] }
      ])
    })
  })

  // Catches a provider's last enabled login disabled without asking, or asked again and again:
  // one question, one confirmed resend, and the refusal shown when the proxy still refuses.
  test('asks once before disabling the last enabled login', async () => {
    const confirm = vi.fn(() => true)
    vi.stubGlobal('confirm', confirm)
    const calls = stubApi({
      '/session': EDITOR,
      '/accounts': ACCOUNTS,
      '/logins/groq/disabled': {
        status: 400,
        body: {
          error: { code: 'confirm_required', message: "groq is its provider's only enabled login" }
        }
      }
    })
    renderApp('#/accounts')

    const drawer = await openDrawer('groq', 'Routing')
    fireEvent.click(within(drawer).getByRole('checkbox', { name: 'Route through groq' }))

    expect(
      await within(drawer).findByText("groq is its provider's only enabled login")
    ).toBeTruthy()
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(writesTo(calls, 'PUT', '/logins/groq/disabled')).toEqual([
      { disabled: true, confirm: false },
      { disabled: true, confirm: true }
    ])
  })

  // Catches a label sent for another login, or a label not sent when it is saved.
  test('labels a login', async () => {
    const calls = stubApi({
      '/session': EDITOR,
      '/accounts': ACCOUNTS,
      '/logins/groq-2/label': ACCOUNTS
    })
    renderApp('#/accounts')

    const drawer = await openDrawer('groq-2', 'Routing')
    fireEvent.change(within(drawer).getByRole('textbox', { name: 'Label for groq-2' }), {
      target: { value: 'work' }
    })
    fireEvent.click(within(drawer).getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(writesTo(calls, 'PUT', '/logins/groq-2/label')).toEqual([{ label: 'work' }])
    })
  })

  // Catches a pause sent for another login or another length, or one of the three lengths not
  // offered (#432): the button names the login and its length, and sends the minutes it names.
  test('pauses a login for 15 minutes, an hour or four hours', async () => {
    const calls = stubApi({
      '/session': EDITOR,
      '/accounts': ACCOUNTS,
      '/logins/groq-2/pause': ACCOUNTS
    })
    renderApp('#/accounts')

    const drawer = await openDrawer('groq-2')
    expect(within(drawer).getByRole('button', { name: 'Pause groq-2 for 15 min' })).toBeTruthy()
    expect(within(drawer).getByRole('button', { name: 'Pause groq-2 for 4 h' })).toBeTruthy()
    fireEvent.click(within(drawer).getByRole('button', { name: 'Pause groq-2 for 1 h' }))

    await waitFor(() => {
      expect(writesTo(calls, 'POST', '/logins/groq-2/pause')).toEqual([{ minutes: 60 }])
    })
  })

  // Catches cooldowns ended for every login when one login's was asked, or the other way round.
  test("ends one login's cooldowns with End now, or every one from the page", async () => {
    const ended = { ended: [{ provider: 'groq' }] }
    const calls = stubApi({
      '/session': EDITOR,
      '/accounts': ACCOUNTS,
      '/cooldowns?provider=groq': ended,
      '/cooldowns': ended
    })
    renderApp('#/accounts')

    const drawer = await openDrawer('groq')
    fireEvent.click(within(drawer).getByRole('button', { name: 'End now' }))
    await waitFor(() => {
      expect(writesTo(calls, 'DELETE', '/cooldowns?provider=groq')).toHaveLength(1)
    })
    fireEvent.click(screen.getByRole('button', { name: 'End all cooldowns' }))
    await waitFor(() => {
      expect(writesTo(calls, 'DELETE', '/cooldowns')).toHaveLength(1)
    })
  })
})
