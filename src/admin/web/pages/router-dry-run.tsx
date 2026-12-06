/**
 * The Router page's dry run per alias (#441): what a request naming the alias would do now. Each
 * target's logins in routing order, each eligible or with why routing would pass it over, and the
 * login a request would call first. The server applies routing's own rules (`src/admin/alias-dry-run.ts`);
 * this page only shows them.
 *
 * @packageDocumentation
 */

import type { AliasDryRun } from '@proxy/admin/web/api'
import { hourMinute } from '@proxy/admin/web/format'
import { Loaded } from '@proxy/admin/web/loaded'
import { useAliasDryRun } from '@proxy/admin/web/queries'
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

/** One login of one target, as the dry run gives it. */
type DryRunRow = AliasDryRun['targets'][number]['rows'][number]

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
 * Shows one login of a target: eligible, or why it is skipped.
 *
 * @param line - the row
 * @param line.row - the login, as the dry run judges it
 * @returns the line
 */
function RowLine(line: { readonly row: DryRunRow }): ReactElement {
  const { row } = line
  if (row.eligible) {
    return (
      <li className="flex items-center gap-2 text-sm">
        <span className="font-mono text-xs">{row.login}</span>
        <span className="badge badge-success badge-sm">eligible</span>
      </li>
    )
  }
  const reason = row.reason ?? ''
  const text =
    row.until === null ? reasonLabel(reason) : coolingText(reason, row.until * MS_PER_SECOND)
  return (
    <li className="flex items-center gap-2 text-sm">
      <span className="font-mono text-xs">{row.login}</span>
      <span className="badge badge-warning badge-sm">{text}</span>
    </li>
  )
}

/**
 * Shows an alias's dry run.
 *
 * @param view - the dry run
 * @param view.run - what a request naming the alias would do now
 * @returns the dry run
 */
function DryRunBody(view: { readonly run: AliasDryRun }): ReactElement {
  const { run } = view
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">
        {run.next === null ? (
          'No target is exposed: a request would fail.'
        ) : (
          <>
            A request would call <span className="font-mono">{run.next.model}</span> on{' '}
            <span className="font-mono">{run.next.login}</span> first.
          </>
        )}
      </p>
      {run.targets.map((target) => (
        <div key={target.position} className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-mono text-xs">{target.position + 1}</span>
            <span className="font-mono text-xs">{target.model}</span>
            {target.reasoningEffort === null ? null : (
              <span className="badge badge-ghost badge-sm">effort {target.reasoningEffort}</span>
            )}
          </div>
          <ul className="ml-6 flex flex-col gap-1">
            {target.rows.map((row) => (
              <RowLine key={row.login} row={row} />
            ))}
          </ul>
        </div>
      ))}
      {run.leftOut.map((message) => (
        <div key={message} role="alert" className="alert alert-soft text-sm">
          {message}
        </div>
      ))}
      <p className="text-base-content/60 text-xs">
        Calls no provider. Assumes each login&apos;s credential resolves: a request checks it on the
        way.
      </p>
    </div>
  )
}

/**
 * Reads and shows an alias's dry run.
 *
 * @param view - the alias
 * @param view.name - the alias, as named
 * @returns the dry run, or the proxy's reason when it can't be read
 */
export function AliasDryRunView(view: { readonly name: string }): ReactElement {
  const query = useAliasDryRun(view.name)
  return <Loaded query={query}>{(run) => <DryRunBody run={run} />}</Loaded>
}
