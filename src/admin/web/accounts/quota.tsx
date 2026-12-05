/**
 * A login's quota windows (#442): the compact cell the table shows, and the bars the drawer
 * shows. Each window says when its report was read; a pay-as-you-go login (an API key) has no
 * usage window to show.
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
 * Says how long ago a quota report was read.
 *
 * @param observedAt - when it was read, in milliseconds since the epoch
 * @param now - the time now
 * @returns `read 3m ago`
 */
function readAgo(observedAt: number, now: number): string {
  return `read ${compactDuration(now - observedAt)} ago`
}

/**
 * Says what a login with no usage windows shows: pay-as-you-go for an API key, else nothing is
 * reported.
 *
 * @param account - the login
 * @returns the text
 */
function noWindowsText(account: Account): string {
  return account.type === 'api_key' ? PAY_AS_YOU_GO : 'no quota reported'
}

/**
 * Shows a login's quota windows in one table cell: each window's name and share, and when it was
 * read.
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
    return <span className="text-base-content/60">{noWindowsText(account)}</span>
  }
  return (
    <div className="flex min-w-40 flex-col gap-1">
      {report.windows.map((window) => (
        <div key={window.name} className="text-xs">
          <span className="font-mono">{window.name}</span> {percent(window.used)}
          <span className="text-base-content/60"> · {readAgo(report.observedAt, now)}</span>
        </div>
      ))}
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
    return <p className="text-sm text-base-content/60">{noWindowsText(account)}</p>
  }
  return (
    <div className="flex flex-col gap-2">
      {report.windows.map((window) => (
        <div key={window.name} className="text-sm">
          <div className="flex justify-between gap-2">
            <span>{window.name}</span>
            <span className="text-right text-base-content/60">
              {percent(window.used)} used
              {window.resetsAt === undefined ? '' : ` · resets ${until(window.resetsAt, now)}`}
              {` · ${readAgo(report.observedAt, now)}`}
            </span>
          </div>
          <progress
            className={`progress w-full ${window.used > HIGH_USE ? 'progress-warning' : 'progress-success'}`}
            value={Math.round(window.used * PROGRESS_MAX)}
            max={PROGRESS_MAX}
          />
        </div>
      ))}
    </div>
  )
}
