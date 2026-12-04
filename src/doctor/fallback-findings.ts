/**
 * The doctor's `fallbackOn` check (#299, #366): an alias or `routing.logins` whose `fallbackOn`
 * names a broad failure class, each move starting the next model's or login's cache cold. Part of
 * the general section; `generalFindings` adds it.
 *
 * @packageDocumentation
 */

import type { FailureClass } from '@proxy/config/schema'
import type { Finding } from '@proxy/doctor/findings'

/**
 * The failure classes broad enough that a `fallbackOn` naming them moves conversations often, each
 * move starting the next model's (or login's) cache cold.
 */
const BROAD_FAILURE_CLASSES: ReadonlySet<FailureClass> = new Set(['upstream_error', 'timeout'])

/** The failures that move a request on, as the config names them. */
export interface FallbackSettings {
  /** Each alias with its chain's `fallbackOn`, empty for a single target. */
  readonly aliases: readonly {
    readonly alias: string
    readonly fallbackOn: readonly FailureClass[]
  }[]
  /** `routing.logins.fallbackOn`. */
  readonly logins: readonly FailureClass[]
}

/**
 * Finds `fallbackOn` lists that name broad failure classes: each fallback starts the next model's
 * or login's cache cold.
 *
 * @param fallback - the `fallbackOn` lists
 * @param fallbacksByAlias - the window's fallbacks per alias, when the stats were read
 * @returns the findings
 */
export function fallbackFindings(
  fallback: FallbackSettings,
  fallbacksByAlias: ReadonlyMap<string, number> | undefined
): Finding[] {
  const counted = (count: number | undefined): string =>
    fallbacksByAlias === undefined
      ? 'The stats are off or unreadable, so its fallbacks are not counted.'
      : `${String(count ?? 0)} fallbacks in the window.`
  const broad = (classes: readonly FailureClass[]): FailureClass[] =>
    classes.filter((failure) => BROAD_FAILURE_CLASSES.has(failure))
  const findings: Finding[] = []
  for (const { alias, fallbackOn } of fallback.aliases) {
    const named = broad(fallbackOn)
    if (named.length === 0) continue
    findings.push({
      check: 'fallback-on',
      severity: 'advice',
      subject: alias,
      message: `The alias falls back on ${named.join(', ')}. ${counted(fallbacksByAlias?.get(alias))}`,
      recommendation:
        "List in fallbackOn only the failures worth a cold cache on the next model (see docs/caching.md 'Routing and the cache')."
    })
  }
  const loginBroad = broad(fallback.logins)
  if (loginBroad.length > 0) {
    // No count: the stats record fallbacks by alias and model, and can't tell a move between a
    // provider's logins from a move to another model.
    findings.push({
      check: 'fallback-on',
      severity: 'advice',
      subject: 'routing.logins',
      message: `Requests move between a provider's logins on ${loginBroad.join(', ')}.`,
      recommendation:
        'Keep routing.logins.fallbackOn to ["rate_limit"] (the default) unless moving is worth a cold cache.'
    })
  }
  return findings
}
