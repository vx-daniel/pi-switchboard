import { fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, test } from 'vite-plus/test'

import { renderApp, stubApi, VIEWER } from './harness'

/**
 * One entry of the record of changes, as the API sends it.
 *
 * @param id - its ID
 * @param extra - what differs from a web setting change
 * @returns the entry
 */
function entry(id: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    at: Date.UTC(2026, 11, 4, 14, 3),
    actor: 'alice',
    surface: 'web',
    action: 'setting',
    target: 'port',
    before: '4141',
    after: '8080',
    refused: null,
    ...extra
  }
}

describe('the Activity page (#444)', () => {
  // Catches a refused write shown as if it was made, a change without its values, the pi
  // extension's entries not named, or the older page never read.
  test('shows changes and refusals, and reads older pages', async () => {
    const calls = stubApi({
      '/session': VIEWER,
      '/activity?limit=50': {
        entries: [
          entry(3, {
            actor: 'bob',
            action: 'refused',
            target: 'PUT /admin/api/settings/stats',
            before: null,
            after: null,
            refused: 'editor_only'
          }),
          entry(2, { actor: 'pi', surface: 'extension' })
        ],
        next: 2
      },
      '/activity?limit=50&before=2': {
        entries: [
          entry(1, {
            actor: 'console',
            surface: 'console',
            target: 'host',
            before: null,
            after: 'changed'
          }),
          // A surface a newer proxy recorded, shown as it was recorded.
          entry(0, { actor: 'bot', surface: 'mcp', target: '*' })
        ],
        next: null
      }
    })
    renderApp('#/activity')

    const table = await screen.findByRole('table')
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('refused · editor_only'),
      expect.stringContaining('4141 → 8080')
    ])
    // What each change was on: without it, "4141 → 8080" does not say which setting.
    expect(within(rows[0] ?? table).getByText('PUT /admin/api/settings/stats')).toBeTruthy()
    expect(within(rows[1] ?? table).getByText('port')).toBeTruthy()
    // The pi extension's entry: its actor and where it was made both say pi.
    expect(within(rows[1] ?? table).getAllByText('pi')).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: 'Older changes' }))

    expect(await screen.findByText('changed')).toBeTruthy()
    expect(screen.getByText('mcp')).toBeTruthy()
    expect(screen.getByText('all')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Older changes' })).toBeNull()
    expect(calls.map((call) => call.path)).toContain('/admin/api/activity?limit=50&before=2')
  })
})
