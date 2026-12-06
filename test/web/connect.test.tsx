import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, test, vi } from 'vite-plus/test'

import { renderApp, STATUS, stubApi, VIEWER } from './harness'

/** A stand-in for a token: the page must never show it, even with proxy auth on. */
const TOKEN = 'notarealsecret-proxy-token-446'

/**
 * One exposed model, as the models API lists it.
 *
 * @param id - its public ID
 * @returns the model, as the API answers it
 */
const model = (id: string): Record<string, unknown> => ({
  id,
  provider: 'anthropic',
  reasoning_efforts: [],
  context_window: 200_000,
  max_output_tokens: 8192,
  input: ['text', 'image']
})

/** The models the Connect page lists: two models and an alias. */
const MODELS = {
  models: [model('claude-opus-5-5'), model('gpt-6-sol')],
  aliases: [model('quick')],
  configured: {},
  latest: {},
  aliasDiagnostics: [],
  available: 3,
  modelsJsonError: null,
  options: { models: [], families: [], failures: [] }
}

/**
 * Replaces the clipboard with a stub, so a test can see what the page copied.
 */
function stubClipboard(): void {
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn(() => Promise.resolve()) },
    configurable: true
  })
}

/**
 * Renders the Connect page with the given proxy status.
 *
 * @param status - the status the proxy answers with
 */
async function openConnect(status: Record<string, unknown>): Promise<void> {
  stubApi({ '/session': VIEWER, '/status': status, '/models': MODELS })
  renderApp('#/connect')
  await screen.findByRole('heading', { name: 'Base URL' })
}

describe('the Connect page', () => {
  // Catches the base URL clients call being missing or built from another address than the API listens on.
  test('shows the API base URL the proxy listens on', async () => {
    await openConnect(STATUS)
    expect(screen.getByText('http://127.0.0.1:4141/v1')).toBeTruthy()
  })

  // Catches a model or alias the proxy exposes missing from the page, so a client cannot name it.
  test('lists every exposed model and alias, each with a copy button', async () => {
    await openConnect(STATUS)
    for (const exposedId of ['claude-opus-5-5', 'gpt-6-sol', 'quick']) {
      expect(screen.getByRole('button', { name: `Copy ${exposedId}` })).toBeTruthy()
    }
  })

  // Catches a copy button copying another ID than the one beside it.
  test('copies the ID its button is beside', async () => {
    stubClipboard()
    await openConnect(STATUS)
    fireEvent.click(screen.getByRole('button', { name: 'Copy gpt-6-sol' }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Copy gpt-6-sol' }).textContent).toBe('Copied')
    })
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('gpt-6-sol')
  })

  // Catches the proxy token showing on the page, or a snippet writing it, with proxy auth on: the page reads the status, which never carries the token, and the snippets name the variable.
  test('never shows the proxy token, and names its variable with proxy auth on', async () => {
    await openConnect({ ...STATUS, proxyAuth: 'token', token: TOKEN })
    const page = document.body.textContent
    expect(page).not.toContain(TOKEN)
    expect(page).toContain('Proxy token required')
    expect(page).toContain('$PI_SWITCHBOARD_AUTH_TOKEN')
    expect(page).toContain('os.environ["PI_SWITCHBOARD_AUTH_TOKEN"]')
  })

  // Catches the page saying a token is required while proxy auth is off, which would send a user looking for one that does not exist.
  test('says no token is needed with proxy auth off', async () => {
    await openConnect(STATUS)
    expect(screen.getByText('No token: proxy auth is off')).toBeTruthy()
    expect(screen.queryByText('Proxy token required')).toBeNull()
  })

  // Catches a snippet missing from the page, or the Cursor steps dropped.
  test('shows a snippet for each client', async () => {
    await openConnect(STATUS)
    for (const title of ['Zed', 'Cursor', 'OpenAI SDK (Python)', 'OpenAI SDK (JavaScript)', 'pi']) {
      expect(screen.getByRole('heading', { name: title })).toBeTruthy()
    }
    const zed = screen.getByRole('heading', { name: 'Zed' }).closest('section')
    expect(within(zed ?? document.body).getByText(/"available_models"/)).toBeTruthy()
    expect(screen.getByText(/Override OpenAI Base URL/)).toBeTruthy()
  })
})
