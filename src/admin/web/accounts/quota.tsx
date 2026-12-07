/**
 * A login's quota windows (#442): the compact cell the table shows, and the bars the drawer
 * shows. Each window has a bar, its share and when it resets; each says when its report was read.
 * A pay-as-you-go login (an API key) has no usage window to show.
 *
 * @packageDocumentation
 */

import type { Account } from '@proxy/admin/web/api'
import { compactDuration, percent, until } from '@proxy/admin/web/format'
import type { ReactElement } from 'react'

/** A quota share used past this is a warning. */
const HIGH_USE = 0.8
/** The progress bars' scale. */
const PROGRESS_MAX = 100
/** What a pay-as-you-go login shows instead of a usage window. */
export const PAY_AS_YOU_GO = 'pay as you go, no usage window'

/**
 * Picks a window's bar color: an error once it reaches the login's reserve floor, a warning past
 * 80%, else success.
 *
 * @param used - the share of the window used
 * @param reserve - the share of each window the login keeps free
 * @returns the daisyUI progress class
 */
function barClass(used: number, reserve: number): string {
  if (used >= 1 - reserve) return 'progress-error'
  return used > HIGH_USE ? 'progress-warning' : 'progress-success'
}

/**
 * Shows a login's quota windows in one table cell: each window's name, bar, share and reset, and
 * when the report was read.
 *
 * @param cell - the login and the time now
 * @param cell.account - the login
 * @param cell.now - the time now
 * @returns the cell's content
 */
export function QuotaCell(cell: { readonly account: Account; readonly now: number }): ReactElement {
  const { account, now } = cell
  const report = account.quota
  if (report === null || report.windows.length === 0) {
    const text = account.type === 'api_key' ? PAY_AS_YOU_GO : 'no quota reported'
    return <span className="text-xs text-base-content/60">{text}</span>
  }
  const reserve = account.reserve ?? 0
  return (
    <div className="flex min-w-[190px] flex-col gap-1">
      {report.windows.map((window) => (
        <div key={window.name} className="flex items-center gap-2 text-xs">
          <span className="shrink-0 font-mono whitespace-nowrap text-base-content/60">
            {window.name}
          </span>
          <progress
            className={`progress h-1.5 w-20 shrink-0 ${barClass(window.used, reserve)}`}
            value={Math.round(window.used * PROGRESS_MAX)}
            max={PROGRESS_MAX}
          />
          <span className="font-mono whitespace-nowrap">{percent(window.used)}</span>
          {window.resetsAt === undefined ? null : (
            <span
              className="font-mono whitespace-nowrap text-base-content/60"
              title={`resets ${until(window.resetsAt, now)}`}
            >
              {compactDuration(window.resetsAt - now)}
            </span>
          )}
        </div>
      ))}
      <span className="text-[11px] text-base-content/50">
        read {compactDuration(now - report.observedAt)} ago
      </span>
    </div>
  )
}

/**
 * Shows a login's quota windows in full, as bars with their resets, for the drawer.
 *
 * @param bars - the login and the time now
 * @param bars.account - the login
 * @param bars.now - the time now
 * @returns one bar per window, or what the login has instead
 */
export function QuotaBars(bars: { readonly account: Account; readonly now: number }): ReactElement {
  const { account, now } = bars
  const report = account.quota
  if (report === null || report.windows.length === 0) {
    const text = account.type === 'api_key' ? PAY_AS_YOU_GO : 'no quota reported'
    return <p className="text-sm text-base-content/60">{text}</p>
  }
  const reserve = account.reserve ?? 0
  return (
    <div className="flex flex-col gap-3">
      {report.windows.map((window) => (
        <div key={window.name} className="flex flex-col gap-1.5 text-sm">
          <div className="flex justify-between gap-2">
            <span className="font-medium">{window.name}</span>
            <span className="text-right text-xs text-base-content/60">
              {percent(window.used)} used
              {window.resetsAt === undefined ? '' : ` · resets ${until(window.resetsAt, now)}`}
              {` · read ${compactDuration(now - report.observedAt)} ago`}
            </span>
          </div>
          <progress
            className={`progress w-full ${barClass(window.used, reserve)}`}
            value={Math.round(window.used * PROGRESS_MAX)}
            max={PROGRESS_MAX}
          />
        </div>
      ))}
    </div>
  )
}
