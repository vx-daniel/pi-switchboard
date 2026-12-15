import { fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, test, vi } from 'vite-plus/test'

import { renderApp, stubApi, VIEWER } from './harness'

// uPlot draws on a canvas, which jsdom does not have: the timeline's chart is stood in for.
vi.mock('uplot', () => ({
  default: class {
    /** Removes the chart. */
    destroy(): void {}
  }
}))

/** One window's figures, as `/overview` sends them. */
const FIGURES = {
  requests: 200,
  failed: 4,
  fallbacks: 10,
  inputTokens: 1000,
  outputTokens: 500,
  cacheReadTokens: 3000,
  costUsd: 1.25,
  averageMs: 1200,
  averageFirstEventMs: 300,
  successRate: 0.98,
  fallbackRate: 0.05,
  cacheHitRate: 0.75
}

/** `/overview?window=today`: today against two earlier days. */
const OVERVIEW = {
  window: 'today',
  stats: 'ok',
  now: FIGURES,
  earlier: { ...FIGURES, requests: 100, fallbacks: 20, successRate: 0.99 },
  earlierWindows: 2,
  outcomes: [
    { outcome: 'ok', requests: 196 },
    { outcome: 'failed', requests: 4 }
  ],
  logins: [
    { login: 'groq-2', attempts: 120, failures: 3, costUsd: 0.75 },
    { login: 'groq', attempts: 90, failures: 1, costUsd: 0.5 }
  ],
  latency: { p50Ms: 800, p95Ms: 4000, count: 50 }
}

/** `/stats?window=today`, with one alias. */
const USAGE = {
  window: 'today',
  from: '2026-11-18T00:00:00.000Z',
  bucket_minutes: 60,
  aliases: [
    {
      alias: 'main',
      requests: 150,
      failed: 1,
      average_ms: 1000,
      average_first_event_ms: null,
      fallbacks: 2,
      input_tokens: 100,
      output_tokens: 50,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      cost_usd: 0.9
    }
  ],
  models: [],
  failures: [],
  rejected: [],
  projects: [],
  timeline: []
}

/** One login, so the page is not the first run. */
const LOGIN = {
  provider: 'groq',
  base: 'groq',
  type: 'api_key',
  availableModelCount: 3,
  credential: { status: 'unknown', lastOk: null, lastFailure: null, failingSince: null },
  label: null,
  quota: null,
  belowReserve: null,
  cooldowns: [],
  place: null,
  traffic: { served: 7, tried: 8, lastUsedAt: null, lastFailure: null }
}

describe('the Overview (#439)', () => {
  // Catches a change worded the wrong way round, judged as good when it is bad, or a comparison
  // shown with nothing to compare with.
  test('shows each tile with its change against the earlier days', async () => {
    stubApi({
      '/session': VIEWER,
      '/accounts': [LOGIN],
      '/overview?window=today': OVERVIEW,
      '/stats?window=today': USAGE
    })
    renderApp('#/overview')

    const requests = await screen.findByRole('link', { name: /^requests/u })
    expect(requests.textContent).toContain('▲ 100.0%')
    const success = screen.getByRole('link', { name: /^success/u })
    expect(within(success).getByText('▼ 1.0 pp').className).toContain('text-error')
    expect(success.getAttribute('href')).toBe('#/requests/outcome%3Dfailed')
    const fallbacks = screen.getByRole('link', { name: /^fallbacks used/u })
    expect(within(fallbacks).getByText('▼ 50.0%').className).toContain('text-success')
    expect(screen.getByText('Changes compare with the average of 2 earlier days.')).toBeTruthy()
    expect(
      screen.getByText(
        /request duration p50 800 ms · p95 4\.0 s \(over the 50 requests still in memory\)/u
      )
    ).toBeTruthy()
  })

  // Catches a breakdown row that goes nowhere, or the logins' rows read from somewhere other than
  // the window's per-login stats (#459): the in-memory calls would show 8 for `groq`, not 90.
  test('breaks the traffic down, each row a link with its filter', async () => {
    stubApi({
      '/session': VIEWER,
      '/accounts': [LOGIN],
      '/overview?window=today': OVERVIEW,
      '/stats?window=today': USAGE
    })
    renderApp('#/overview')

    const rows = within(await screen.findByRole('list', { name: 'Where traffic went' }))
    expect(rows.getByRole('link', { name: 'failed' }).getAttribute('href')).toBe(
      '#/requests/outcome%3Dfailed'
    )
    fireEvent.click(screen.getByRole('button', { name: 'alias' }))
    expect(
      within(screen.getByRole('list', { name: 'Where traffic went' }))
        .getByRole('link', { name: 'main' })
        .getAttribute('href')
    ).toBe('#/requests/alias%3Dmain')
    fireEvent.click(screen.getByRole('button', { name: 'login' }))
    const logins = within(screen.getByRole('list', { name: 'Where traffic went' }))
    expect(logins.getByRole('link', { name: 'groq-2' }).getAttribute('href')).toBe(
      '#/accounts/groq-2'
    )
    expect(logins.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      'groq-2120 · $0.75 est',
      'groq90 · $0.50 est'
    ])
  })

  // Catches an empty Overview for a proxy with no login, which has no figure to show.
  test('shows the first steps while there is no login', async () => {
    stubApi({ '/session': VIEWER, '/accounts': [] })
    renderApp('#/overview')

    expect(await screen.findByText('First run')).toBeTruthy()
    expect(screen.getByText('Add a login')).toBeTruthy()
  })
})

describe('a filter carried into the Requests page (#439)', () => {
  // Catches the filter ignored, or rows of another alias left in.
  test('shows only the chats the filter names', async () => {
    const chat = (requestId: string, alias: string | null): Record<string, unknown> => ({
      requestId,
      alias,
      model: 'groq/qwen',
      attempt: 1,
      stream: false,
      project: null,
      startedAt: 1000,
      attempts: [{ model: 'groq/qwen', login: 'groq', outcome: 'served', at: 1000 }],
      outcome: 'ok',
      endedAt: 2000
    })
    const request = (sequence: number, requestId: string): Record<string, unknown> => ({
      sequence,
      requestId,
      method: 'POST',
      path: '/v1/chat/completions',
      startedAt: 1000,
      endedAt: 2000,
      status: 200
    })
    stubApi({
      '/session': VIEWER,
      '/requests': {
        requests: [request(1, 'a'), request(2, 'b')],
        active: [],
        finished: [chat('a', 'main'), chat('b', 'fast')],
        events: []
      }
    })
    renderApp('#/requests/alias=main')

    expect(((await screen.findByLabelText('Alias')) as HTMLSelectElement).value).toBe('main')
    expect(screen.getByText('1 of 2 in memory')).toBeTruthy()
  })
})
