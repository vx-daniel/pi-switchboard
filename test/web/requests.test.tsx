import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, test } from 'vite-plus/test'

import { openedSources, renderApp, stubApi, stubEventSource, VIEWER } from './harness'

const STARTED = Date.UTC(2026, 10, 18, 14, 3, 27)

/** A snapshot with one chat request and one event. */
const SNAPSHOT = {
  requests: [
    {
      kind: 'request',
      sequence: 2,
      requestId: 'req-1',
      method: 'POST',
      path: '/v1/chat/completions',
      startedAt: STARTED,
      status: 200,
      endedAt: STARTED + 1500
    }
  ],
  active: [],
  finished: [
    {
      requestId: 'req-1',
      alias: 'quick',
      model: 'anthropic/claude-haiku-5-5',
      attempt: 2,
      stream: true,
      project: null,
      startedAt: STARTED,
      attempts: [
        {
          model: 'anthropic/claude-haiku-5-5',
          login: 'anthropic',
          outcome: 'served',
          at: STARTED,
          durationMs: 1500
        }
      ],
      outcome: 'ok',
      endedAt: STARTED + 1500
    }
  ],
  events: [
    {
      kind: 'event',
      sequence: 1,
      at: STARTED - 1000,
      level: 'info',
      text: 'Listening on http://127.0.0.1:4141'
    }
  ]
}

/** A chat that fell back: its first login was rate limited, the second one answered. */
const FALLBACK_CHAT = {
  requestId: 'req-1',
  alias: 'quick',
  model: 'anthropic/claude-haiku-5-5',
  attempt: 2,
  stream: false,
  project: 'billing',
  startedAt: STARTED,
  attempts: [
    {
      model: 'anthropic/claude-haiku-5-5',
      login: 'anthropic',
      outcome: 'failed',
      failure: 'rate_limit',
      at: STARTED,
      durationMs: 120
    },
    {
      model: 'anthropic/claude-haiku-5-5',
      login: 'anthropic-2',
      outcome: 'served',
      at: STARTED + 130,
      durationMs: 900,
      reasoningEffort: 'low'
    }
  ],
  usage: {
    inputTokens: 1200,
    outputTokens: 80,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0.0021
  },
  outcome: 'ok',
  endedAt: STARTED + 1030
}

/** A chat with no alias that failed on a time-out, its only step. */
const FAILED_CHAT = {
  requestId: 'req-2',
  alias: null,
  model: 'openai/gpt-5',
  attempt: 1,
  stream: false,
  project: null,
  startedAt: STARTED + 5000,
  attempts: [
    {
      model: 'openai/gpt-5',
      login: 'openai',
      outcome: 'failed',
      failure: 'timeout',
      at: STARTED + 5000,
      durationMs: 3000
    }
  ],
  outcome: 'failed',
  endedAt: STARTED + 8000
}

/** Two chats in memory: the fallback and the time-out. */
const TWO = {
  requests: [
    {
      kind: 'request',
      sequence: 2,
      requestId: 'req-1',
      method: 'POST',
      path: '/v1/chat/completions',
      startedAt: STARTED,
      status: 200,
      endedAt: STARTED + 1030
    },
    {
      kind: 'request',
      sequence: 3,
      requestId: 'req-2',
      method: 'POST',
      path: '/v1/responses',
      startedAt: STARTED + 5000,
      status: 504,
      endedAt: STARTED + 8000
    }
  ],
  active: [],
  finished: [FALLBACK_CHAT, FAILED_CHAT],
  events: []
}

/**
 * The requests table: the page's first table, above the proxy log's.
 *
 * @param tables - the tables on the page, in order
 * @returns the requests table
 */
function requestsTable(tables: readonly HTMLElement[]): HTMLElement {
  const [table] = tables
  if (table === undefined) throw new Error('the requests table is not shown')
  return table
}

describe('the Requests page', () => {
  // Catches a request shown without the chat behind it (alias, model, fallback, outcome).
  test('shows each request with its chat, and the events among them', async () => {
    stubEventSource()
    stubApi({ '/session': VIEWER, '/requests': SNAPSHOT })

    renderApp('#/requests')

    const page = within(await screen.findByRole('main'))
    const table = within(requestsTable(await page.findAllByRole('table')))
    expect(await table.findByText('/v1/chat/completions', { exact: false })).toBeTruthy()
    expect(table.getByText('quick')).toBeTruthy()
    expect(table.getByText('anthropic/claude-haiku-5-5')).toBeTruthy()
    expect(table.getByText('attempt 2', { exact: false })).toBeTruthy()
    expect(table.getByText('1.5 s')).toBeTruthy()
    expect(page.getByText('Listening on http://127.0.0.1:4141')).toBeTruthy()
  })

  // Catches the page not following the stream, so a new request shows only after a reload.
  test('adds the requests the stream sends', async () => {
    stubEventSource()
    stubApi({ '/session': VIEWER, '/requests': SNAPSHOT })
    renderApp('#/requests')
    await within(requestsTable(await screen.findAllByRole('table'))).findByText('quick')

    await waitFor(() => {
      expect(openedSources).not.toHaveLength(0)
    })
    const [source] = openedSources
    act(() => {
      source?.emit('requests', {
        ...SNAPSHOT,
        requests: [
          ...SNAPSHOT.requests,
          {
            kind: 'request',
            sequence: 3,
            requestId: 'req-2',
            method: 'GET',
            path: '/v1/models',
            startedAt: STARTED + 2000
          }
        ]
      })
    })

    expect(source?.url).toBe('/admin/api/requests/stream')
    expect(await screen.findByText('/v1/models', { exact: false })).toBeTruthy()
    expect(screen.getByLabelText('In flight')).toBeTruthy()
  })

  // Catches the stream left open after the page is left, which keeps a connection per visit.
  test('closes the stream when the page is left', async () => {
    stubEventSource()
    stubApi({ '/session': VIEWER, '/requests': SNAPSHOT })
    const rendered = renderApp('#/requests')
    await within(requestsTable(await screen.findAllByRole('table'))).findByText('quick')

    rendered.unmount()

    expect(openedSources.every((source) => source.closed)).toBe(true)
  })

  // Catches the detail showing only the attempt that served, which hides the login that was rate
  // limited before it, and the effort the served attempt ran at.
  test('the detail of a fallback request shows both attempts', async () => {
    stubEventSource()
    stubApi({ '/session': VIEWER, '/requests': TWO })
    renderApp('#/requests')
    const page = within(await screen.findByRole('main'))

    fireEvent.click(await page.findByRole('button', { name: 'POST /v1/chat/completions' }))

    const dialog = await screen.findByRole('dialog', { name: 'Request req-1' })
    const detail = within(dialog)
    expect(detail.getByText('anthropic/claude-haiku-5-5 · anthropic')).toBeTruthy()
    expect(detail.getByText('anthropic/claude-haiku-5-5 · anthropic-2')).toBeTruthy()
    expect(detail.getByText('rate_limit', { exact: false })).toBeTruthy()
    expect(detail.getByText('served', { exact: false })).toBeTruthy()
    expect(detail.getByText('reasoning: low')).toBeTruthy()
    expect(detail.getByText('Message content is not recorded', { exact: false })).toBeTruthy()
  })

  // Catches the detail staying open after Escape, which traps the operator in it.
  test('Escape closes the detail', async () => {
    stubEventSource()
    stubApi({ '/session': VIEWER, '/requests': TWO })
    renderApp('#/requests')
    const page = within(await screen.findByRole('main'))
    fireEvent.click(await page.findByRole('button', { name: 'POST /v1/chat/completions' }))
    const dialog = await screen.findByRole('dialog', { name: 'Request req-1' })

    fireEvent.keyDown(dialog, { key: 'Escape' })

    expect(screen.queryByRole('dialog')).toBeNull()
  })

  // Catches a filter that leaves the rows it names out, or keeps the ones it does not name, for
  // each selector and for the text search.
  test.each([
    { field: 'Status', value: 'fallback', keeps: 'anthropic/claude-haiku-5-5' },
    { field: 'Status', value: 'timeout', keeps: 'openai/gpt-5' },
    { field: 'Alias', value: 'quick', keeps: 'anthropic/claude-haiku-5-5' },
    { field: 'Alias', value: '(no alias)', keeps: 'openai/gpt-5' },
    { field: 'Login', value: 'anthropic-2', keeps: 'anthropic/claude-haiku-5-5' },
    { field: 'Project', value: 'billing', keeps: 'anthropic/claude-haiku-5-5' },
    { field: 'Model', value: 'openai/gpt-5', keeps: 'openai/gpt-5' }
  ])('the $field filter set to $value keeps its rows', async ({ field, value, keeps }) => {
    stubEventSource()
    stubApi({ '/session': VIEWER, '/requests': TWO })
    renderApp('#/requests')
    const page = within(await screen.findByRole('main'))

    fireEvent.change(await screen.findByLabelText(field), { target: { value } })

    const table = within(requestsTable(page.getAllByRole('table')))
    expect(table.getByText(keeps)).toBeTruthy()
    expect(
      table.queryByText(keeps === 'openai/gpt-5' ? 'anthropic/claude-haiku-5-5' : 'openai/gpt-5')
    ).toBeNull()
    expect(page.getByText('1 of 2 in memory')).toBeTruthy()
  })

  // Catches the text search matching only one field, or case-sensitively: it looks in the model,
  // alias, project and logins.
  test('the search narrows the rows by text in any case', async () => {
    stubEventSource()
    stubApi({ '/session': VIEWER, '/requests': TWO })
    renderApp('#/requests')
    const page = within(await screen.findByRole('main'))

    fireEvent.change(await screen.findByLabelText('Search requests'), { target: { value: 'GPT' } })

    const table = within(requestsTable(page.getAllByRole('table')))
    expect(table.getByText('openai/gpt-5')).toBeTruthy()
    expect(table.queryByText('anthropic/claude-haiku-5-5')).toBeNull()
  })

  // Catches the hash filter from another page (#439) not setting the page's filter, so the link
  // from the Overview or the Doctor opens the whole log instead.
  test.each([
    {
      hash: '#/requests/outcome=failed',
      field: 'Status',
      selected: 'failed',
      keeps: 'openai/gpt-5'
    },
    {
      hash: '#/requests/alias=quick',
      field: 'Alias',
      selected: 'quick',
      keeps: 'anthropic/claude-haiku-5-5'
    },
    {
      hash: '#/requests/model=openai/gpt-5',
      field: 'Model',
      selected: 'openai/gpt-5',
      keeps: 'openai/gpt-5'
    }
  ])('the hash $hash starts the page filtered', async ({ hash, field, selected, keeps }) => {
    stubEventSource()
    stubApi({ '/session': VIEWER, '/requests': TWO })
    renderApp(hash)
    const page = within(await screen.findByRole('main'))

    expect(((await screen.findByLabelText(field)) as HTMLSelectElement).value).toBe(selected)
    expect(within(requestsTable(page.getAllByRole('table'))).getByText(keeps)).toBeTruthy()
    expect(page.getByText('1 of 2 in memory')).toBeTruthy()
  })
})
