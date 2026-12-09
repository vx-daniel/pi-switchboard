import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, test } from 'vite-plus/test'

import { login, MINUTE_MS } from './accounts-drawer'
import { EDITOR, renderApp, stubApi } from './harness'

/** When the failing credential first failed: five minutes ago. */
const FAILED_AT = Date.now() - 5 * MINUTE_MS

describe('the Logins table with a failing credential', () => {
  // Catches the failing chip not narrowing the table to the logins whose credential fails: the
  // healthy login must drop out when the chip is picked.
  test('filters the table to the logins whose credential fails', async () => {
    stubApi({
      '/session': EDITOR,
      '/accounts': [
        login('anthropic', {
          type: 'oauth',
          credential: {
            status: 'failing',
            lastOk: null,
            lastFailure: { at: FAILED_AT, reason: 'refresh rejected' },
            failingSince: FAILED_AT
          }
        }),
        login('groq', {
          credential: {
            status: 'working',
            lastOk: FAILED_AT,
            lastFailure: null,
            failingSince: null
          }
        })
      ]
    })
    renderApp('#/accounts')

    expect(await screen.findByRole('button', { name: 'groq' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Credential failing/u }))
    expect(screen.queryByRole('button', { name: 'groq' })).toBeNull()
    expect(screen.getByRole('button', { name: 'anthropic' })).toBeTruthy()
  })
})
