import { screen, within } from '@testing-library/react'
import { describe, expect, test } from 'vite-plus/test'

import { renderApp, stubApi, VIEWER } from './harness'

describe('the Doctor page', () => {
  // Catches a finding shown without its recommendation, the severities out of order or miscounted,
  // a finding with no way to the page that fixes it, or the limits left out (#444).
  test('counts the findings by severity, worst first, each linked to its page', async () => {
    stubApi({
      '/session': VIEWER,
      '/doctor?window=today': {
        general: [
          {
            check: 'exposure',
            severity: 'error',
            message: 'No model is exposed (0 available).',
            recommendation: 'Log in to a provider.'
          }
        ],
        // The cache section's advice comes before the general section's warning in the report;
        // the page puts the warning first.
        cache: [
          {
            check: 'hit-rate',
            severity: 'advice',
            subject: 'anthropic/claude-opus-5-5',
            message: 'The cache hit rate is 20%.',
            recommendation: 'Keep the prompt prefix stable.'
          },
          {
            check: 'retention',
            severity: 'warning',
            message: 'Cache writes are mostly never read.',
            recommendation: 'Check the retention.'
          }
        ],
        window: 'today',
        statsAvailable: true,
        limits: ['No login was verified.']
      }
    })

    renderApp('#/doctor')

    const rows = within(await screen.findByRole('list', { name: 'Findings' })).getAllByRole(
      'listitem'
    )
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('No model is exposed (0 available).'),
      expect.stringContaining('Cache writes are mostly never read.'),
      expect.stringContaining('The cache hit rate is 20%.')
    ])
    expect(screen.getByText('Log in to a provider.')).toBeTruthy()
    expect(
      within(screen.getByLabelText('Findings by severity'))
        .getAllByText(/./u, { selector: 'span' })
        .map((severityCount) => severityCount.textContent)
    ).toEqual(['1 blocking', '1 warnings', '1 advice'])
    expect(screen.getByText('hit-rate · anthropic/claude-opus-5-5')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open exposure' }).getAttribute('href')).toBe(
      '#/router'
    )
    expect(screen.getByRole('link', { name: 'Open hit-rate' }).getAttribute('href')).toBe('#/stats')
    expect(screen.getByText('No login was verified.')).toBeTruthy()
  })

  // Catches a clean report shown as an empty page, which reads as not loaded.
  test('says so when there is nothing to report', async () => {
    stubApi({
      '/session': VIEWER,
      '/doctor?window=today': {
        general: [],
        cache: [],
        window: 'today',
        statsAvailable: false,
        limits: []
      }
    })

    renderApp('#/doctor')

    expect(await screen.findByText('Nothing to report.')).toBeTruthy()
  })
})
