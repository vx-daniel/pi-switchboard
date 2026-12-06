/**
 * The Overview's panels (#439) besides the traffic: what needs attention, each login's quota
 * windows, the budgets, the latest changes, the proxy's facts, and the first steps for a proxy
 * with no login yet.
 *
 * @packageDocumentation
 */

import type { Account, Finding, StatsWindow, Status } from '@proxy/admin/web/api'
import { baseUrlOf } from '@proxy/admin/web/connect-snippets'
import { findingLink } from '@proxy/admin/web/finding-links'
import { compactDuration, dayTime, dollars, percent } from '@proxy/admin/web/format'
import { Icon, type IconName } from '@proxy/admin/web/icons'
import { CopyButton, Hint, Panel, Pill } from '@proxy/admin/web/kit'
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
 * A panel head's link button, to the page that holds the full list.
 *
 * @param link - where it leads and what it says
 * @param link.href - the page's hash
 * @param link.label - the button's words
 * @returns the button
 */
function ActionLink(link: { readonly href: string; readonly label: string }): ReactElement {
  return (
    <a className="btn btn-sm border-line bg-raise" href={link.href}>
      {link.label}
    </a>
  )
}

/** Each finding's severity: its icon and color. */
const SEVERITY: Readonly<Record<Finding['severity'], { icon: IconName; className: string }>> = {
  error: { icon: 'alert', className: 'text-error' },
  warning: { icon: 'alert-circle', className: 'text-warning' },
  advice: { icon: 'info', className: 'text-info' }
}

/**
 * One finding row: its severity, its words, and the page that acts on it.
 *
 * @param row - the finding
 * @param row.finding - the finding
 * @returns the row
 */
function AttentionRow(row: { readonly finding: Finding }): ReactElement {
  const { finding } = row
  const link = findingLink(finding)
  const severity = SEVERITY[finding.severity]
  return (
    <li className="flex items-start gap-3 border-b border-line py-2.5 last:border-b-0">
      <span
        className={`grid size-7 shrink-0 place-items-center rounded-lg bg-raise ${severity.className}`}
      >
        <Icon name={severity.icon} className="size-4" />
      </span>
      <span className="grow pt-1 text-sm">{finding.message}</span>
      {link === undefined ? null : (
        <a
          className="btn btn-ghost btn-sm text-primary"
          href={link}
          aria-label={`Open ${finding.check}`}
        >
          Open
          <Icon name="arrow-r" className="size-3.5" />
        </a>
      )}
    </li>
  )
}

/**
 * Lists the doctor's errors and warnings, worst first, each with the page that acts on it.
 *
 * @param card - the window
 * @param card.statsWindow - the window the doctor judges
 * @returns the panel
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
    <Panel
      icon="alert"
      tone="red"
      title="Needs attention"
      sub={`${String(open.length)} open finding${open.length === 1 ? '' : 's'} · errors and warnings`}
      actions={
        <a className="btn btn-sm border-line bg-raise" href={pageHash('doctor')}>
          <Icon name="shield" className="size-3.5" />
          Full doctor
        </a>
      }
    >
      {open.length === 0 ? (
        <p className="text-sm text-base-content/60">Nothing needs attention.</p>
      ) : (
        <ul>
          {open.slice(0, ATTENTION_SHOWN).map((finding) => (
            <AttentionRow key={`${finding.check}-${finding.subject ?? ''}`} finding={finding} />
          ))}
        </ul>
      )}
      {more > 0 ? <Hint>{`${String(more)} more on the Doctor page.`}</Hint> : null}
    </Panel>
  )
}

/**
 * One quota window's bar: its name, how much of it is used, and the bar.
 *
 * @param bar - the window
 * @param bar.name - the window's name
 * @param bar.used - the share of it used
 * @param bar.warn - whether the bar is a warning
 * @returns the bar
 */
function WindowBar(bar: {
  readonly name: string
  readonly used: number
  readonly warn: boolean
}): ReactElement {
  return (
    <div className="grid gap-0.5">
      <div className="flex justify-between gap-2 text-xs text-base-content/60">
        <span>{bar.name}</span>
        <span className="font-mono">{percent(bar.used)} used</span>
      </div>
      <progress
        className={`progress h-1.5 ${bar.warn ? 'progress-warning' : 'progress-success'}`}
        value={Math.round(Math.min(bar.used, 1) * FULL)}
        max={FULL}
      />
    </div>
  )
}

/**
 * One login's quota: its name, its tightest window's free share, and a bar per window.
 *
 * @param row - the login
 * @param row.account - the login
 * @returns the row
 */
function LoginWindows(row: { readonly account: Account }): ReactElement {
  const { account } = row
  const windows = account.quota?.windows ?? []
  const fullest = windows.toSorted((left, right) => right.used - left.used)[0]
  return (
    <li className="grid gap-1.5 text-sm">
      <div className="flex items-baseline justify-between gap-2">
        <a
          className="truncate font-mono text-[12.5px] font-medium hover:text-primary hover:underline"
          href={pageHash('accounts', account.provider)}
        >
          {account.provider}
        </a>
        <span className="font-mono text-xs whitespace-nowrap text-base-content/60">
          {fullest === undefined
            ? 'not reported yet'
            : `${percent(Math.max(0, 1 - fullest.used))} free`}
        </span>
      </div>
      {windows.map((window) => (
        <WindowBar
          key={window.name}
          name={window.name}
          used={window.used}
          warn={window.used > HIGH_USE || account.belowReserve !== null}
        />
      ))}
    </li>
  )
}

/**
 * Shows each login's quota windows, with a link to its card.
 *
 * @returns the panel
 */
export function WindowsCard(): ReactElement {
  const accounts = useAccounts()
  const logins = accounts.data ?? []
  return (
    <Panel
      icon="clock"
      tone="blue"
      title="Windows now"
      sub="each login’s quota windows, as its responses reported them"
      actions={<ActionLink href={pageHash('accounts')} label="Accounts" />}
    >
      {logins.length === 0 ? (
        <p className="text-sm text-base-content/60">No login yet.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {logins.map((account) => (
            <LoginWindows key={account.provider} account={account} />
          ))}
        </ul>
      )}
      <Hint>
        Bars are the provider’s own window fill, read from its usage endpoint. Open a login to test
        or reconfigure it.
      </Hint>
    </Panel>
  )
}

/**
 * Shows each project with a budget: its spend in the window against it. Report-only.
 *
 * @param card - the window
 * @param card.statsWindow - the window the spend is over
 * @returns the panel
 */
export function BudgetsCard(card: { readonly statsWindow: StatsWindow }): ReactElement {
  const usage = useUsage(card.statsWindow)
  const budgeted = (usage.data?.projects ?? []).flatMap((project) =>
    project.budget_usd === null ? [] : [{ ...project, budget: project.budget_usd }]
  )
  return (
    <Panel
      icon="wallet"
      tone="teal"
      title="Budget watch"
      sub="report-only · the proxy never refuses a request over a budget"
      actions={<ActionLink href={pageHash('stats')} label="All projects" />}
    >
      {budgeted.length === 0 ? (
        <p className="text-sm text-base-content/60">No project has a budget for this window.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {budgeted.map((project) => {
            const spent = project.cost_usd / project.budget
            return (
              <li key={project.project} className="grid gap-1.5 text-sm">
                <div className="flex justify-between gap-2">
                  <span className="truncate font-mono text-[12.5px] font-medium">
                    {project.project}
                  </span>
                  <span className="font-mono text-xs whitespace-nowrap text-base-content/60">
                    {dollars(project.cost_usd)} of {dollars(project.budget)} est
                  </span>
                </div>
                <progress
                  className={`progress h-1.5 ${barColor(spent)}`}
                  value={Math.min(FULL, Math.round(spent * FULL))}
                  max={FULL}
                />
              </li>
            )
          })}
        </ul>
      )}
    </Panel>
  )
}

/**
 * Lists the latest changes from the record of changes.
 *
 * @returns the panel
 */
export function RecentChangesCard(): ReactElement {
  const activity = useActivity()
  const entries = (activity.data?.pages[0]?.entries ?? []).slice(0, CHANGES_SHOWN)
  return (
    <Panel
      icon="history"
      tone="slate"
      title="Recent changes"
      sub="who changed routing, and when"
      actions={<ActionLink href={pageHash('activity')} label="Full log" />}
    >
      {entries.length === 0 ? (
        <p className="text-sm text-base-content/60">No changes recorded yet.</p>
      ) : (
        <ul className="flex flex-col text-sm">
          {entries.map((change) => (
            <li key={change.id} className="grid gap-0.5 border-b border-line py-2 last:border-b-0">
              <span>
                {change.actor}
                <span className="text-base-content/60">
                  {' '}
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
    </Panel>
  )
}

/**
 * One proxy fact: its name, and its value with a copy button when it has one.
 *
 * @param fact - the name, the value and what to copy
 * @param fact.label - the fact's name
 * @param fact.copy - the text the copy button copies, if any
 * @param fact.children - the value
 * @returns the row
 */
function Fact(fact: {
  readonly label: string
  readonly copy?: string
  readonly children: ReactNode
}): ReactElement {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-line py-2 text-[12.5px] last:border-b-0">
      <dt className="text-base-content/60">{fact.label}</dt>
      <dd className="flex min-w-0 items-center gap-1.5 text-right font-mono text-xs">
        {fact.children}
        {fact.copy === undefined ? null : (
          <CopyButton text={fact.copy} label={fact.label} compact />
        )}
      </dd>
    </div>
  )
}

/**
 * The proxy's facts: its base URL, where it listens, proxy auth, uptime and the models exposed.
 *
 * @param card - the proxy's status
 * @param card.status - the status
 * @returns the facts
 */
function ProxyFacts(card: { readonly status: Status }): ReactElement {
  const { status } = card
  const base = baseUrlOf(status.address, window.location.hostname)
  return (
    <>
      <dl>
        <Fact label="base URL" copy={base}>
          {base}
        </Fact>
        <Fact label="listens on">{status.address}</Fact>
        <Fact label="uptime">{compactDuration(status.uptimeMs)}</Fact>
        <Fact label="proxy auth">
          {status.proxyAuth === 'token' ? (
            <Pill kind="info" dot>
              token required
            </Pill>
          ) : (
            <Pill kind="warn" dot>
              off
            </Pill>
          )}
        </Fact>
        <Fact label="models exposed">{`${String(status.exposed)} of ${String(status.available)}`}</Fact>
        <Fact label="version">{status.version}</Fact>
      </dl>
      <Hint>
        Client configs, model IDs and the token flow are on{' '}
        <a className="link link-hover text-primary" href={pageHash('connect')}>
          Connect
        </a>
        .
      </Hint>
    </>
  )
}

/**
 * Shows the proxy's facts. The admin listener's page never holds the proxy token.
 *
 * @returns the panel
 */
export function ProxyCard(): ReactElement {
  const status = useStatus()
  return (
    <Panel
      icon="server"
      tone="blue"
      title="Proxy"
      sub="admin listener · this page never holds the proxy token"
    >
      {status.data === undefined ? null : <ProxyFacts status={status.data} />}
    </Panel>
  )
}

/** One first step: its title, how to do it, and the page that does it. */
interface FirstStep {
  readonly title: string
  readonly how: string
  readonly href: string
}

/** The first steps, for a proxy with no login. */
const FIRST_STEPS: readonly FirstStep[] = [
  {
    title: 'Add a login',
    how: 'In a terminal: pi-switchboard tui, then n',
    href: pageHash('connect')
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
]

/**
 * The first steps, shown instead of the Overview while the proxy has no login.
 *
 * @returns the panel
 */
export function FirstRun(): ReactElement {
  return (
    <Panel
      icon="globe"
      tone="blue"
      title="First run"
      sub="No login yet: four steps to a first routed request"
    >
      <ol className="flex flex-col gap-3">
        {FIRST_STEPS.map((step, place) => (
          <li key={step.title} className="flex items-start gap-3">
            <span className="badge badge-ghost">{place + 1}</span>
            <div className="flex grow flex-col">
              <span className="font-semibold">{step.title}</span>
              <span className="text-sm text-base-content/60">{step.how}</span>
            </div>
            <a className="btn btn-ghost btn-sm text-primary" href={step.href}>
              Open
              <Icon name="arrow-r" className="size-3.5" />
            </a>
          </li>
        ))}
      </ol>
    </Panel>
  )
}
