/**
 * The Overview's cards (#439) besides the traffic: what needs attention, each login's quota
 * windows, the budgets, the latest changes, the proxy's facts, and the first steps for a proxy
 * with no login yet.
 *
 * @packageDocumentation
 */

import type { Finding, StatsWindow } from '@proxy/admin/web/api'
import { findingLink } from '@proxy/admin/web/finding-links'
import { compactDuration, dayTime, dollars, percent } from '@proxy/admin/web/format'
import { barColor } from '@proxy/admin/web/pages/stats-projects'
import { useAccounts, useActivity, useDoctor, useStatus, useUsage } from '@proxy/admin/web/queries'
import { pageHash } from '@proxy/admin/web/router'
import type { ReactElement, ReactNode } from 'react'

/** How many findings the card lists before pointing at the Doctor. */
const ATTENTION_SHOWN = 5
/** How many changes the card lists before pointing at Activity. */
const CHANGES_SHOWN = 5
/** A quota share used past this is a warning. */
const HIGH_USE = 0.8
/** The bars' scale. */
const FULL = 100

/**
 * One of the Overview's cards: a title, a line under it, a link to the full page, and its body.
 *
 * @param card - what it shows
 * @param card.title - its title
 * @param card.note - the line under it
 * @param card.more - the full page's link, if it has one
 * @param card.children - its body
 * @returns the card
 */
function Card(card: {
  readonly title: string
  readonly note?: string
  readonly more?: { readonly href: string; readonly label: string }
  readonly children: ReactNode
}): ReactElement {
  return (
    <section aria-label={card.title} className="flex flex-col gap-2 rounded-box bg-base-100 p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">{card.title}</h2>
          {card.note === undefined ? null : (
            <p className="text-xs text-base-content/60">{card.note}</p>
          )}
        </div>
        {card.more === undefined ? null : (
          <a className="btn btn-ghost btn-xs" href={card.more.href}>
            {card.more.label}
          </a>
        )}
      </div>
      {card.children}
    </section>
  )
}

/** Each severity's dot. */
const SEVERITY_DOTS: Readonly<Record<Finding['severity'], string>> = {
  error: 'text-error',
  warning: 'text-warning',
  advice: 'text-info'
}

/**
 * Lists the doctor's errors and warnings, worst first, each with the page that acts on it.
 *
 * @param card - the window
 * @param card.statsWindow - the window the doctor judges
 * @returns the card
 */
export function AttentionCard(card: { readonly statsWindow: StatsWindow }): ReactElement {
  const doctor = useDoctor(card.statsWindow)
  const findings = doctor.data === undefined ? [] : [...doctor.data.general, ...doctor.data.cache]
  const open = [
    ...findings.filter((finding) => finding.severity === 'error'),
    ...findings.filter((finding) => finding.severity === 'warning')
  ]
  const more = open.length - ATTENTION_SHOWN
  return (
    <Card
      title="Needs attention"
      note={`${String(open.length)} open finding${open.length === 1 ? '' : 's'} · errors and warnings`}
      more={{ href: pageHash('doctor'), label: 'Full doctor' }}
    >
      {open.length === 0 ? (
        <p className="text-sm text-base-content/60">Nothing needs attention.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {open.slice(0, ATTENTION_SHOWN).map((finding) => {
            const link = findingLink(finding)
            return (
              <li
                key={`${finding.check}-${finding.subject ?? ''}`}
                className="flex items-start gap-2"
              >
                <span
                  className={`mt-1.5 size-2 shrink-0 rounded-full bg-current ${SEVERITY_DOTS[finding.severity]}`}
                />
                <span className="grow text-sm">{finding.message}</span>
                {link === undefined ? null : (
                  <a
                    className="btn btn-ghost btn-xs"
                    href={link}
                    aria-label={`Open ${finding.check}`}
                  >
                    Open →
                  </a>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {more > 0 ? (
        <p className="text-xs text-base-content/60">{more} more on the Doctor page.</p>
      ) : null}
    </Card>
  )
}

/**
 * Shows each login's tightest quota window, with a link to its card.
 *
 * @returns the card
 */
export function WindowsCard(): ReactElement {
  const accounts = useAccounts()
  const logins = accounts.data ?? []
  return (
    <Card
      title="Windows now"
      note="each login’s fullest quota window, as its responses reported it"
      more={{ href: pageHash('accounts'), label: 'Accounts' }}
    >
      {logins.length === 0 ? (
        <p className="text-sm text-base-content/60">No login yet.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {logins.map((account) => {
            const fullest = (account.quota?.windows ?? []).toSorted(
              (left, right) => right.used - left.used
            )[0]
            return (
              <li key={account.provider} className="flex flex-col gap-1 text-sm">
                <div className="flex justify-between gap-2">
                  <span className="truncate font-mono">{account.provider}</span>
                  <span className="text-base-content/60">
                    {fullest === undefined
                      ? 'not reported yet'
                      : `${percent(fullest.used)} of ${fullest.name}`}
                  </span>
                </div>
                {fullest === undefined ? null : (
                  <progress
                    className={`progress ${fullest.used > HIGH_USE || account.belowReserve !== null ? 'progress-warning' : 'progress-success'}`}
                    value={Math.round(fullest.used * FULL)}
                    max={FULL}
                  />
                )}
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}

/**
 * Shows each project with a budget: its spend in the window against it. Report-only.
 *
 * @param card - the window
 * @param card.statsWindow - the window the spend is over
 * @returns the card
 */
export function BudgetsCard(card: { readonly statsWindow: StatsWindow }): ReactElement {
  const usage = useUsage(card.statsWindow)
  const budgeted = (usage.data?.projects ?? []).flatMap((project) =>
    project.budget_usd === null ? [] : [{ ...project, budget: project.budget_usd }]
  )
  return (
    <Card
      title="Budget watch"
      note="report-only · the proxy never refuses a request over a budget"
      more={{ href: pageHash('stats'), label: 'All projects' }}
    >
      {budgeted.length === 0 ? (
        <p className="text-sm text-base-content/60">No project has a budget for this window.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {budgeted.map((project) => {
            const spent = project.cost_usd / project.budget
            return (
              <li key={project.project} className="flex flex-col gap-1 text-sm">
                <div className="flex justify-between gap-2">
                  <span className="truncate font-mono">{project.project}</span>
                  <span className="text-base-content/60">
                    {dollars(project.cost_usd)} of {dollars(project.budget)} est
                  </span>
                </div>
                <progress
                  className={`progress ${barColor(spent)}`}
                  value={Math.min(FULL, Math.round(spent * FULL))}
                  max={FULL}
                />
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}

/**
 * Lists the latest changes from the record of changes.
 *
 * @returns the card
 */
export function RecentChangesCard(): ReactElement {
  const activity = useActivity()
  const entries = (activity.data?.pages[0]?.entries ?? []).slice(0, CHANGES_SHOWN)
  return (
    <Card
      title="Recent changes"
      note="who changed what, and when"
      more={{ href: pageHash('activity'), label: 'Full log' }}
    >
      {entries.length === 0 ? (
        <p className="text-sm text-base-content/60">No changes recorded yet.</p>
      ) : (
        <ul className="flex flex-col gap-2 text-sm">
          {entries.map((change) => (
            <li key={change.id} className="flex flex-col">
              <span>
                {change.actor}{' '}
                <span className="text-base-content/60">
                  · {change.action} {change.target} · {dayTime(change.at)}
                </span>
              </span>
              <span className="font-mono text-xs text-base-content/60">
                {change.refused === null
                  ? `${change.before ?? '—'} → ${change.after ?? '—'}`
                  : `refused · ${change.refused}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

/**
 * Shows the proxy's facts: where it listens, proxy auth, uptime and the models exposed.
 *
 * @returns the card
 */
export function ProxyCard(): ReactElement {
  const status = useStatus()
  const data = status.data
  return (
    <Card title="Proxy" note="this page never holds the proxy token">
      {data === undefined ? null : (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-base-content/60">listens on</dt>
          <dd className="font-mono">{data.address}</dd>
          <dt className="text-base-content/60">proxy auth</dt>
          <dd>{data.proxyAuth === 'token' ? 'token required' : 'off'}</dd>
          <dt className="text-base-content/60">uptime</dt>
          <dd>{compactDuration(data.uptimeMs)}</dd>
          <dt className="text-base-content/60">models</dt>
          <dd>
            {String(data.exposed)} exposed of {data.available} available
          </dd>
          <dt className="text-base-content/60">version</dt>
          <dd>{data.version}</dd>
        </dl>
      )}
    </Card>
  )
}

/** The first steps, for a proxy with no login. */
const FIRST_STEPS = [
  {
    title: 'Add a login',
    how: 'In a terminal: pi-switchboard tui, then n',
    href: pageHash('logins')
  },
  {
    title: 'Check it',
    how: 'pi-switchboard doctor --verify tests the login',
    href: pageHash('doctor')
  },
  { title: 'Expose a model', how: 'Choose what clients may name', href: pageHash('router') },
  {
    title: 'Point a client at it',
    how: 'Any OpenAI client: the base URL and a model ID',
    href: pageHash('settings')
  }
] as const

/**
 * The first steps, shown instead of the Overview while the proxy has no login.
 *
 * @returns the card
 */
export function FirstRun(): ReactElement {
  return (
    <Card title="First run" note="No login yet: four steps to a first routed request">
      <ol className="flex flex-col gap-3">
        {FIRST_STEPS.map((step, place) => (
          <li key={step.title} className="flex items-start gap-3">
            <span className="badge badge-ghost">{place + 1}</span>
            <div className="flex grow flex-col">
              <span className="font-semibold">{step.title}</span>
              <span className="text-sm text-base-content/60">{step.how}</span>
            </div>
            <a className="btn btn-ghost btn-xs" href={step.href}>
              Open →
            </a>
          </li>
        ))}
      </ol>
    </Card>
  )
}
