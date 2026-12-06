/**
 * The Router page's dry run per alias (#441): what a request naming the alias would do now. Each
 * target's logins in routing order, each eligible or with why routing would pass it over, and the
 * login a request would call first. The server applies routing's own rules
 * (`src/admin/alias-dry-run.ts`); this page only shows them, inside each alias's panel.
 *
 * @packageDocumentation
 */

import type { AliasDryRun } from '@proxy/admin/web/api'
import { hourMinute } from '@proxy/admin/web/format'
import { Hint } from '@proxy/admin/web/kit'
import type { ReactElement } from 'react'

/** Milliseconds in a second: the dry run reports a skip's end in Unix seconds. */
const MS_PER_SECOND = 1000

/** The words for each reason a login is skipped: a failure's cooldown, a pause, the reserve, a disabled login. */
const REASONS: Readonly<Record<string, string>> = {
  rate_limit: 'cooling down after a rate limit',
  unavailable: 'cooling down after an outage',
  auth: 'credential refused',
  paused: 'paused by an operator',
  quota: 'below its reserve',
  disabled: 'disabled in routing'
}

/** One target of an alias, as the dry run gives it: its model, its effort and its logins. */
export type DryRunTarget = AliasDryRun['targets'][number]

/**
 * Words why a login is skipped.
 *
 * @param reason - the reason the dry run or a cooldown gives
 * @returns the words, or the reason itself for one the page does not know
 */
function reasonLabel(reason: string): string {
  return REASONS[reason] ?? reason
}

/**
 * Words a cooldown or pause: its reason, and the time it ends.
 *
 * @param reason - the reason
 * @param untilMs - when it ends, in milliseconds since the epoch
 * @returns e.g. `paused by an operator until 14:05`
 */
export function coolingText(reason: string, untilMs: number): string {
  return `${reasonLabel(reason)} until ${hourMinute(untilMs)}`
}

/**
 * Words a login's state in a dry run: eligible, or why routing passes it over and until when.
 *
 * @param row - the login, as the dry run judges it
 * @returns `eligible`, or the reason and the time it ends
 */
function stateText(row: DryRunTarget['rows'][number]): string {
  if (row.eligible) return 'eligible'
  const reason = row.reason ?? ''
  return row.until === null ? reasonLabel(reason) : coolingText(reason, row.until * MS_PER_SECOND)
}

/**
 * Shows a target's logins in routing order in a dashed box: the first is called first, the others
 * are its fallbacks, each with its state on the right.
 *
 * @param logins - the target's logins
 * @param logins.rows - the logins, as the dry run judges them
 * @returns the box
 */
export function TargetLogins(logins: { readonly rows: DryRunTarget['rows'] }): ReactElement {
  return (
    <ul className="flex flex-col rounded-field border border-dashed border-line">
      {logins.rows.map((row, place) => (
        <li
          key={row.login}
          className="flex items-center gap-2 border-b border-line px-3 py-2 text-[13px] last:border-b-0"
        >
          <span className="font-mono text-xs">{row.login}</span>
          <span className="text-xs text-base-content/60">
            {place === 0 ? '· first login' : `· login fallback #${String(place)}`}
          </span>
          <span
            className={`ml-auto text-xs font-semibold ${row.eligible ? 'text-success' : 'text-warning'}`}
          >
            {stateText(row)}
          </span>
        </li>
      ))}
    </ul>
  )
}

/**
 * Shows what a dry run says beyond the logins: the login a request would call first (or that no
 * target is exposed), the diagnostics that left a target out, and that the dry run calls no provider.
 *
 * @param view - the dry run
 * @param view.run - what a request naming the alias would do now
 * @returns the notes
 */
export function DryRunNotes(view: { readonly run: AliasDryRun }): ReactElement {
  const { run } = view
  return (
    <>
      <p className="text-[13px]">
        {run.next === null ? (
          'No target is exposed: a request would fail.'
        ) : (
          <>
            A request would call <span className="font-mono">{run.next.model}</span> on{' '}
            <span className="font-mono">{run.next.login}</span> first.
          </>
        )}
      </p>
      {run.leftOut.map((message) => (
        <div key={message} role="alert" className="alert alert-soft text-sm">
          {message}
        </div>
      ))}
      <Hint>
        Calls no provider. Assumes each login&apos;s credential resolves: a request checks it on the
        way.
      </Hint>
    </>
  )
}
