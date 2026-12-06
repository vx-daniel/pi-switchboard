import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { renderApp, stubApi, VIEWER } from './harness'

// uPlot draws on a canvas, which jsdom does not have: the chart is stood in for, and its data is
// checked through what it was given.
const charts = vi.hoisted(() => ({ data: [] as unknown[] }))
vi.mock('uplot', () => ({
  default: class {
    /**
     * Records the chart's data.
     *
     * @param _options - the chart's options
     * @param data - its columns
     */
    constructor(_options: unknown, data: unknown) {
      charts.data.push(data)
    }

    /** Removes the chart. */
    destroy(): void {}
  }
}))

/** The current time the pace is worked out at: 12:00 on the 18th. */
const NOW = Date.parse('2026-11-18T12:00:00.000Z')
/** One day, in milliseconds. */
const DAY = 86_400_000

/** One model's numbers, with a distinct value in each column so a swapped field shows. */
const USAGE_MODEL = {
  model: 'anthropic/claude-opus-5-5',
  requests: 40,
  failed: 2,
  average_ms: 2300,
  average_first_event_ms: 450,
  fallbacks: 3,
  input_tokens: 10_000,
  output_tokens: 2000,
  cache_read_tokens: 90_000,
  cache_write_tokens: 5000,
  cost_usd: 1.25
}

/**
 * A window's usage.
 *
 * @param window - the window
 * @param from - the window's first minute
 * @returns the answer
 */
function usage(window: string, from = '2026-11-18T00:00:00.000Z'): Record<string, unknown> {
  return {
    window,
    from,
    bucket_minutes: 60,
    aliases: [],
    models: [USAGE_MODEL],
    failures: [{ class: 'rate_limit', count: 2 }],
    rejected: [{ status: 401, count: 1 }],
    projects: [],
    timeline: [{ start: '2026-11-18T14:00:00.000Z', requests: 40, failed: 2, rejected: 1 }]
  }
}

/**
 * One alias's numbers, with the fields the table does not show filled in.
 *
 * @param name - the alias, or `null` for requests that named a model directly
 * @returns the alias's row
 */
function alias(name: string | null): Record<string, unknown> {
  return {
    alias: name,
    requests: 0,
    failed: 0,
    average_ms: null,
    average_first_event_ms: null,
    fallbacks: 0,
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    cost_usd: 0
  }
}

/**
 * Finds one of the page's tables.
 *
 * @param index - which table, in page order: the models, then the aliases, then the projects
 * @returns the table
 */
function tableAt(index: number): HTMLElement {
  const table = screen.getAllByRole('table')[index]
  if (table === undefined) throw new Error(`the page has no table ${String(index)}`)
  return table
}

/**
 * Reads one table row's cells as text.
 *
 * @param table - the table
 * @param text - a part of the row's text that picks it out
 * @returns each cell's text, in order
 */
function cellsOf(table: HTMLElement, text: string): (string | null)[] {
  const row = within(table)
    .getAllByRole('row')
    .find((candidate) => candidate.textContent.includes(text))
  if (row === undefined) throw new Error(`no row with ${text}`)
  return within(row)
    .getAllByRole('cell')
    .map((cell) => cell.textContent)
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the Stats page', () => {
  // Catches the totals adding the wrong fields, the chart given other numbers, or failures hidden.
  test("shows the window's totals, timeline, models and failures", async () => {
    charts.data.length = 0
    stubApi({ '/session': VIEWER, '/stats?window=today': usage('today') })

    renderApp('#/stats')

    expect(await screen.findByText('anthropic/claude-opus-5-5')).toBeTruthy()
    expect(screen.getByText('100K')).toBeTruthy()
    expect(screen.getAllByText('$1.25')).toHaveLength(2)
    expect(screen.getByText('2.3 s')).toBeTruthy()
    expect(screen.getByText('2 rate_limit')).toBeTruthy()
    expect(screen.getByText('1 rejected with 401')).toBeTruthy()
    expect(charts.data).toContainEqual([[Date.parse('2026-11-18T14:00:00.000Z') / 1000], [40], [3]])
  })

  // Catches a by-model column showing another field than the one its header names: each value in
  // the model's row is distinct, so a swapped or missing field changes the row.
  test('shows each by-model column from its usage-route field', async () => {
    stubApi({ '/session': VIEWER, '/stats?window=today': usage('today') })

    renderApp('#/stats')
    await screen.findByText('anthropic/claude-opus-5-5')

    const models = tableAt(0)
    expect(
      within(models)
        .getAllByRole('columnheader')
        .map((heading) => heading.textContent)
    ).toEqual([
      'Model',
      'Requests',
      'Failed',
      'Average',
      'First event',
      'Cache hit',
      'Cache writes',
      'Uncached in',
      'Tokens out',
      'Fallbacks',
      'Cost'
    ])
    expect(cellsOf(models, 'anthropic/claude-opus-5-5')).toEqual([
      'anthropic/claude-opus-5-5',
      '40',
      '2',
      '2.3 s',
      '450 ms',
      // 90K read over the 10K uncached, 90K read and 5K written: 86%
      '86%',
      '5K',
      '10K',
      '2K',
      '3',
      '$1.25 est.'
    ])
  })

  // Catches an alias's numbers missing, or a request that named a model shown under a blank name.
  test('shows each alias with its requests, failures and cost', async () => {
    const aliased = {
      ...usage('today'),
      aliases: [
        { ...alias('main'), requests: 30, failed: 1, cost_usd: 0.9 },
        { ...alias(null), requests: 10, failed: 0, cost_usd: 0.35 }
      ]
    }
    stubApi({ '/session': VIEWER, '/stats?window=today': aliased })

    renderApp('#/stats')
    await screen.findByText('By alias')

    const byAlias = tableAt(1)
    expect(cellsOf(byAlias, 'main')).toEqual(['main', '30', '1', '$0.90'])
    expect(cellsOf(byAlias, 'named a model directly')).toEqual([
      '(named a model directly)',
      '10',
      '0',
      '$0.35'
    ])
  })

  // Catches the window picker not asking the proxy for the window picked: each of the three is
  // asked for by its own name, and the one pressed is the one shown.
  test('reads each window picked', async () => {
    const calls = stubApi({
      '/session': VIEWER,
      '/stats?window=today': usage('today'),
      '/stats?window=week': usage('week'),
      '/stats?window=all': usage('all')
    })
    renderApp('#/stats')
    await screen.findByText('anthropic/claude-opus-5-5')

    fireEvent.click(screen.getByRole('button', { name: 'Week' }))
    await expect
      .poll(() => calls.some((call) => call.path === '/admin/api/stats?window=week'))
      .toBe(true)
    expect(screen.getByRole('button', { name: 'Week' }).getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: '30 days' }))
    await expect
      .poll(() => calls.some((call) => call.path === '/admin/api/stats?window=all'))
      .toBe(true)
    expect(screen.getByRole('button', { name: '30 days' }).getAttribute('aria-pressed')).toBe(
      'true'
    )
    expect(screen.getByRole('button', { name: 'Today' }).getAttribute('aria-pressed')).toBe('false')
  })

  // Catches stats turned off shown as an empty window instead of why.
  test('says why when stats are off', async () => {
    stubApi({
      '/session': VIEWER,
      '/stats?window=today': {
        status: 503,
        body: { error: { message: 'Stats are off (--no-stats): the proxy keeps no usage to read' } }
      }
    })

    renderApp('#/stats')

    expect(await screen.findByText('Stats are off', { exact: false })).toBeTruthy()
  })

  // Catches a project's spend shown without its budget, one past its budget shown as within it,
  // or a budgeted project hidden in a window without requests (#366).
  test("shows each project's spend against its budget, even in an idle window", async () => {
    const project = (name: string, costUsd: number, budgetUsd: number | null): unknown => ({
      project: name,
      requests: 3,
      failed: 0,
      cost_usd: costUsd,
      budget_usd: budgetUsd
    })
    stubApi({
      '/session': VIEWER,
      '/stats?window=today': {
        ...usage('today'),
        projects: [project('j5', 12, 10), project('loose', 1, null)]
      },
      '/stats?window=week': {
        ...usage('week'),
        models: [],
        rejected: [],
        projects: [project('idle', 0, 5)]
      }
    })

    renderApp('#/stats')

    const over = await screen.findByRole('progressbar', { name: 'j5 spent' })
    expect(over.className).toContain('progress-error')
    expect(screen.getByText('120%')).toBeTruthy()
    expect(screen.queryByRole('progressbar', { name: 'loose spent' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Week' }))
    expect(await screen.findByText('No requests in this window.')).toBeTruthy()
    expect(screen.getByRole('progressbar', { name: 'idle spent' })).toBeTruthy()
  })

  // Catches a project's pace missing, worked out from the wrong spend or period, or an over-budget
  // projection shown as within its budget (#443).
  test("shows each budgeted project's pace for the window", async () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW)
    const project = (name: string, costUsd: number, budgetUsd: number): unknown => ({
      project: name,
      requests: 3,
      failed: 0,
      cost_usd: costUsd,
      budget_usd: budgetUsd
    })
    // Six hours into today: 40 spent projects to 160 by midnight, past the 50 budget; 1 spent
    // projects to 4, within it.
    const sixHoursIn = new Date(NOW - 6 * 3_600_000).toISOString()
    stubApi({
      '/session': VIEWER,
      '/stats?window=today': {
        ...usage('today', sixHoursIn),
        projects: [project('webapp', 40, 50), project('agents', 1, 50)]
      }
    })

    renderApp('#/stats')

    const over = await screen.findByText('on pace for $160.00 of $50.00 today')
    expect(over.className).toContain('text-warning')
    expect(screen.getByText('on pace for $4.00 of $50.00 today').className).not.toContain(
      'text-warning'
    )
  })

  // Catches a week's budget line written as a projection: the week is rolling and spans its whole
  // length, so the line is what was spent (#471 review).
  test('shows a week budget as the spend over the last 7 days', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW)
    stubApi({
      '/session': VIEWER,
      '/stats?window=week': {
        ...usage('week', new Date(NOW - 7 * DAY).toISOString()),
        projects: [{ project: 'webapp', requests: 3, failed: 0, cost_usd: 62, budget_usd: 50 }]
      }
    })

    renderApp('#/stats')
    fireEvent.click(await screen.findByRole('button', { name: 'Week' }))

    expect(await screen.findByText('$62.00 of $50.00 over the last 7 days')).toBeTruthy()
  })

  // Catches a pace projected in the first hour of a period, where a few minutes' spend would project
  // a huge number.
  test('says a pace is too early in the first hour of a period', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW)
    const justStarted = new Date(NOW - 10 * 60_000).toISOString()
    stubApi({
      '/session': VIEWER,
      '/stats?window=today': {
        ...usage('today', justStarted),
        projects: [{ project: 'webapp', requests: 1, failed: 0, cost_usd: 2, budget_usd: 10 }]
      }
    })

    renderApp('#/stats')

    expect(await screen.findByText('too early to project')).toBeTruthy()
  })

  // Catches the cost shown without saying it is a list-price estimate, which a subscription bills
  // differently.
  test('marks the cost as an estimate at list prices', async () => {
    stubApi({ '/session': VIEWER, '/stats?window=today': usage('today') })

    renderApp('#/stats')

    expect(await screen.findByText(/estimated from the model catalog at list prices/)).toBeTruthy()
  })
})
