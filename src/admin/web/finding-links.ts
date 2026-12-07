/**
 * Where each doctor finding is acted on in the admin UI (#444): the page, and the setting when
 * one is named, as the console's Doctor view points each check at a view or key (#325).
 *
 * @packageDocumentation
 */

import type { Finding } from '@proxy/admin/web/api'
import { pageHash } from '@proxy/admin/web/router'

/** A check's page, or a choice of one by the finding. */
type FindingLink = string | ((finding: Finding) => string)

/** The Router page: exposure, aliases, their dry runs and login routing. */
const ROUTER = pageHash('router')
/** The Accounts page: the logins. */
const ACCOUNTS = pageHash('accounts')
/** The Stats page: traffic, cache and budgets. */
const STATS = pageHash('stats')

/** Each check's page; a check not named here has no link. */
const LINKS: Readonly<Record<string, FindingLink>> = {
  'config-file': pageHash('settings'),
  'proxy-auth': pageHash('settings', 'authToken'),
  'docs-ui': pageHash('settings', 'docsUi'),
  'stats': pageHash('settings', 'stats'),
  'exposure': ROUTER,
  'models-json': ROUTER,
  'enabled-models': ROUTER,
  'alias': ROUTER,
  'login-routing': ROUTER,
  // A disabled login is re-enabled on the Accounts page; the alias's target is left as it is.
  'alias-no-login': ACCOUNTS,
  'credentials': ACCOUNTS,
  'logins': ACCOUNTS,
  'login-untested': ACCOUNTS,
  // An alias's `fallbackOn` is edited with the alias; the logins' in Settings.
  'fallback-on': (finding) =>
    finding.subject === 'routing.logins' ? pageHash('settings', 'loginFallbackOn') : ROUTER,
  // The failed requests are listed on the Requests page, filtered to the failed outcome.
  'no-path-failures': pageHash('requests', 'outcome=failed'),
  'budget': STATS,
  'window': STATS,
  'hit-rate': STATS,
  'cache-write-cost': STATS,
  'retention': STATS,
  'fallbacks': STATS,
  'prompt-cache-key': STATS
}

/**
 * Finds where a finding is acted on.
 *
 * @param finding - the finding
 * @returns the page's hash, or `undefined` for a check with no page
 */
export function findingLink(finding: Finding): string | undefined {
  const link = LINKS[finding.check]
  if (link === undefined) return undefined
  return typeof link === 'string' ? link : link(finding)
}
