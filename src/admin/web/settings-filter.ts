/**
 * The Settings page's filter rules (#445): the filter box matches a row's label or key, and "off
 * default only" keeps the rows whose value differs from the shipped default. A row waits for a
 * reload when a restart applies it and the proxy runs an older value (#429). Pure, so the page and
 * its tests share one rule.
 *
 * @packageDocumentation
 */

import type { Setting } from '@proxy/admin/web/api'

/** What the filter keeps: the text in the filter box, and whether only off-default rows stay. */
export interface SettingFilter {
  /** The filter box's text. */
  readonly query: string
  /** Whether only the rows changed from their default stay. */
  readonly offOnly: boolean
}

/**
 * Says whether a label or key contains the filter box's text, ignoring case and surrounding space.
 * An empty filter keeps everything.
 *
 * @param named - the label and key to match
 * @param named.label - the label
 * @param named.key - the key
 * @param query - what the filter box holds
 * @returns whether the label or key matches
 */
export function matchesQuery(
  named: { readonly label: string; readonly key: string },
  query: string
): boolean {
  const needle = query.trim().toLowerCase()
  if (needle === '') return true
  return named.label.toLowerCase().includes(needle) || named.key.toLowerCase().includes(needle)
}

/**
 * Says whether a setting's value differs from its shipped default (#436). Proxy auth is on when it
 * differs: its value (the token) is never sent, so `atDefault` can't tell (#468 review).
 *
 * @param setting - the setting
 * @returns whether it is changed from its default
 */
export function isChangedFromDefault(setting: Setting): boolean {
  return setting.key === 'authToken' ? setting.saved !== 'off' : !setting.atDefault
}

/**
 * Says whether a setting waits for a reload: a restart applies it, the proxy runs a different value,
 * and no flag or env var holds it.
 *
 * @param setting - the setting
 * @returns whether it waits for a reload
 */
export function isWaitingForReload(setting: Setting): boolean {
  return (
    setting.applies === 'restart' && setting.running !== undefined && setting.override === undefined
  )
}

/**
 * The settings the filter keeps, in their order.
 *
 * @param settings - every setting on the page
 * @param filter - the filter box's text and the off-default toggle
 * @returns the settings to show
 */
export function visibleSettings(settings: readonly Setting[], filter: SettingFilter): Setting[] {
  return settings.filter(
    (setting) =>
      (!filter.offOnly || isChangedFromDefault(setting)) && matchesQuery(setting, filter.query)
  )
}
