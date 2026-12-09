import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, test, vi } from 'vite-plus/test'

import { type Call, renderApp, STATUS, stubApi, VIEWER } from './harness'

/** How long a test lets an answer that has arrived reach the page, in milliseconds. */
const SETTLE_MS = 50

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
  logins: {
    allowLogin: false,
    howTo: 'run the console',
    command: 'pi-switchboard tui',
    failing: [],
    providersDown: []
  },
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
      expect(screen.getByRole('button', { name: 'Copy gpt-6-sol' }).getAttribute('title')).toBe(
        'Copied'
      )
    })
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('gpt-6-sol')
  })

  // Catches the proxy token showing on the page, or a snippet writing it, with proxy auth on: the page reads the status, which never carries the token, and the snippets name the variable.
  test('never shows the proxy token, and names its variable with proxy auth on', async () => {
    await openConnect({ ...STATUS, proxyAuth: 'token', token: TOKEN })
    const page = document.body.textContent
    expect(page).not.toContain(TOKEN)
    expect(page).toContain('Every request must carry the proxy token')
    expect(page).toContain('PI_SWITCHBOARD_AUTH_TOKEN')
    expect(page).toContain('os.environ["PI_SWITCHBOARD_AUTH_TOKEN"]')
  })

  // Catches the page saying a token is required while proxy auth is off, which would send a user looking for one that does not exist.
  test('says no token is needed with proxy auth off', async () => {
    await openConnect(STATUS)
    expect(screen.getByText(/Proxy auth is off: the API listener/)).toBeTruthy()
    expect(screen.queryByText(/Every request must carry the proxy token/)).toBeNull()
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

  // Catches the Logins panel missing, or a login command that points pi at another directory than
  // the proxy's own (the one its config file is in), so a user logs in where the proxy never reads.
  test('says how a login is added, in a terminal on the proxy, with the right commands', async () => {
    await openConnect(STATUS)
    expect(screen.getByRole('heading', { name: 'Logins' })).toBeTruthy()
    expect(
      await screen.findByText('PI_CODING_AGENT_DIR=/agent pi auth login <provider>')
    ).toBeTruthy()
    const page = document.body.textContent
    expect(page).toContain('pi-switchboard tui')
    expect(page).toContain('docker exec -it <container> pi auth login <provider>')
    expect(page).toContain('never here')
    expect(screen.queryByRole('textbox', { name: /password|api key|token/i })).toBeNull()
  })

  /**
   * Renders the Connect page with the proxy's config file at a path.
   *
   * @param path - where the settings answer says the config file is
   * @returns every request the page made
   */
  function openConnectWithConfigAt(path: string): Call[] {
    const calls = stubApi({
      '/session': VIEWER,
      '/status': STATUS,
      '/models': MODELS,
      '/settings': {
        path,
        fileProblem: null,
        settings: [],
        pendingRestart: 0,
        owners: [],
        adminAddress: 'http://127.0.0.1:4142',
        adminEnabled: false,
        allowLogin: false,
        githubUrl: 'https://github.com',
        configFile: null
      }
    })
    renderApp('#/connect')
    return calls
  }

  // Catches a login command a shell would split at a space in the proxy's directory (a macOS or
  // Windows home), pointing pi at the wrong place.
  test('quotes a directory with a space in the login command', async () => {
    openConnectWithConfigAt("/Users/ann o'neil/.pi-switchboard/proxy-config.json")

    expect(
      await screen.findByText(
        String.raw`PI_CODING_AGENT_DIR='/Users/ann o'\''neil/.pi-switchboard' pi auth login <provider>`
      )
    ).toBeTruthy()
  })

  // Catches a config path that names no directory (at the root, or a bare name) turned into a
  // command pointing pi at nothing, or at the file itself.
  test.each(['/proxy-config.json', 'proxy-config.json'])(
    'keeps the placeholder when %s names no directory',
    async (path) => {
      const calls = openConnectWithConfigAt(path)
      await screen.findByRole('heading', { name: 'Logins' })
      // The placeholder also shows before the settings load: wait for their answer to land.
      await waitFor(() => {
        expect(calls.some((call) => call.path === '/admin/api/settings')).toBe(true)
      })
      await act(async () => {
        // The web tests' lib predates Promise.withResolvers (es2024).
        await new Promise((resolve) => {
          setTimeout(resolve, SETTLE_MS)
        })
      })
      expect(document.body.textContent).toContain(
        "PI_CODING_AGENT_DIR=<the proxy's directory> pi auth login <provider>"
      )
    }
  )
})
