/**
 * Helpers for the Accounts page's tests (#442): one login as the page reads it, and opening a
 * login's drawer on a tab.
 *
 * @packageDocumentation
 */

import { fireEvent, screen, within } from '@testing-library/react'

/** One minute, in milliseconds. */
export const MINUTE_MS = 60_000

/**
 * One login as the Accounts page reads it, a `groq` login unless another provider is given.
 *
 * @param provider - the login's name
 * @param extra - what else it has: its place, cooldowns, quota, last test, traffic
 * @returns the account
 */
export function login(
  provider = 'groq',
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    provider,
    base: provider,
    type: 'api_key',
    availableModelCount: 3,
    credential: { status: 'unknown', lastOk: null, lastFailure: null, failingSince: null },
    label: null,
    quota: null,
    belowReserve: null,
    cooldowns: [],
    place: null,
    ...extra
  }
}

/**
 * Opens a login's drawer by clicking its name in the table, then one of its tabs.
 *
 * @param provider - the login
 * @param tab - the tab to open, if not the first
 * @returns the drawer
 */
export async function openDrawer(provider: string, tab?: string): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: provider }))
  const drawer = await screen.findByRole('dialog', { name: `${provider} account detail` })
  if (tab !== undefined) fireEvent.click(within(drawer).getByRole('tab', { name: tab }))
  return drawer
}
