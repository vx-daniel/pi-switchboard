/**
 * The Doctor page (#367, #444): `pi-switchboard doctor`'s findings on the running proxy, over a
 * stats window, in one Findings panel drawn after the redesign mock. The count of each severity
 * leads, as the order to work in; each finding links to the page that acts on it. No login is
 * verified from here; the CLI's `--verify` does that.
 *
 * @packageDocumentation
 */

import type { Doctor, Finding } from '@proxy/admin/web/api'
import { findingLink } from '@proxy/admin/web/finding-links'
import { hourMinute } from '@proxy/admin/web/format'
import { Icon, type IconName } from '@proxy/admin/web/icons'
import { Hint, Panel } from '@proxy/admin/web/kit'
import { Loaded } from '@proxy/admin/web/loaded'
import { WindowPicker } from '@proxy/admin/web/pages/stats'
import { useDoctor } from '@proxy/admin/web/queries'
import type { PageView } from '@proxy/admin/web/router'
import type { ReactElement } from 'react'

/** How each severity is shown, most serious first: its count chip and its square icon. */
const SEVERITIES = [
  {
    id: 'error',
    title: 'blocking',
    icon: 'alert',
    figure: 'text-error',
    box: 'border-error/35 bg-error/15 text-error'
  },
  {
    id: 'warning',
    title: 'warnings',
    icon: 'alert-circle',
    figure: 'text-warning',
    box: 'border-warning/35 bg-warning/15 text-warning'
  },
  {
    id: 'advice',
    title: 'advice',
    icon: 'check',
    figure: 'text-teal',
    box: 'border-teal/35 bg-teal/15 text-teal'
  }
] as const satisfies readonly {
  readonly id: Finding['severity']
  readonly title: string
  readonly icon: IconName
  readonly figure: string
  readonly box: string
}[]

/** One severity's look. */
type Severity = (typeof SEVERITIES)[number]

/**
 * A finding's square severity icon.
 *
 * @param mark - the severity
 * @param mark.severity - how it is shown
 * @returns the icon
 */
function SeverityMark(mark: { readonly severity: Severity }): ReactElement {
  return (
    <span
      aria-hidden="true"
      className={`grid size-[26px] shrink-0 place-items-center rounded-lg border ${mark.severity.box}`}
    >
      <Icon name={mark.severity.icon} className="size-[15px]" />
    </span>
  )
}

/**
 * Shows how many findings each severity has, as the mock's count chips.
 *
 * @param counts - the findings
 * @param counts.findings - every finding
 * @returns one chip per severity, dimmed at zero
 */
function SeverityCounts(counts: { readonly findings: readonly Finding[] }): ReactElement {
  return (
    <span className="mt-1.5 flex flex-wrap gap-1.5" aria-label="Findings by severity">
      {SEVERITIES.map((severity) => {
        const count = counts.findings.filter((finding) => finding.severity === severity.id).length
        return (
          <span
            key={severity.id}
            className={`rounded-full border border-line px-3 py-1 text-xs ${count === 0 ? 'text-base-content/60' : 'text-base-content/80'}`}
          >
            <b className={`mr-1 font-id ${count === 0 ? '' : severity.figure}`}>{count}</b>{' '}
            {severity.title}
          </span>
        )
      })}
    </span>
  )
}

/**
 * Shows one finding: its severity, its text, its advice small and dim, and a link to the page
 * that acts on it.
 *
 * @param item - the finding
 * @param item.finding - what the doctor found
 * @returns the row
 */
function FindingRow(item: { readonly finding: Finding }): ReactElement {
  const { finding } = item
  const severity = SEVERITIES.find((each) => each.id === finding.severity) ?? SEVERITIES[2]
  const link = findingLink(finding)
  return (
    <li className="flex items-center gap-3 border-b border-line py-3 last:border-b-0">
      <SeverityMark severity={severity} />
      <div className="flex min-w-0 grow flex-col gap-0.5">
        <span className="text-sm">{finding.message}</span>
        <span className="flex flex-wrap gap-x-2 text-xs text-base-content/60">
          <span className="font-id">
            {finding.subject === undefined
              ? finding.check
              : `${finding.check} · ${finding.subject}`}
          </span>
          <span>{finding.recommendation}</span>
        </span>
      </div>
      {link === undefined ? null : (
        <a
          className="flex shrink-0 items-center gap-1 px-2 text-[13px] font-semibold text-primary hover:underline"
          href={link}
          aria-label={`Open ${finding.check}`}
        >
          Open
          <Icon name="arrow-r" className="size-[13px]" />
        </a>
      )}
    </li>
  )
}

/**
 * Shows the findings, worst first, or a clean report as one healthy row.
 *
 * @param list - the findings
 * @param list.findings - every finding, in the report's order
 * @returns the rows
 */
function FindingRows(list: { readonly findings: readonly Finding[] }): ReactElement {
  const ordered = SEVERITIES.flatMap((severity) =>
    list.findings.filter((finding) => finding.severity === severity.id)
  )
  if (ordered.length === 0) {
    return (
      <div role="status" className="flex items-center gap-3 py-3">
        <SeverityMark severity={SEVERITIES[2]} />
        <span className="text-sm">Nothing to report.</span>
      </div>
    )
  }
  return (
    <ul aria-label="Findings">
      {ordered.map((finding) => (
        <FindingRow
          key={`${finding.check}-${finding.subject ?? ''}-${finding.message}`}
          finding={finding}
        />
      ))}
    </ul>
  )
}

/**
 * Shows the report in the Findings panel.
 *
 * @param view - the report, when it was judged, and the window switch
 * @param view.doctor - the findings and the report's limits
 * @param view.judgedAt - when the report was read, in milliseconds since the epoch
 * @param view.picker - the window switch, on the panel's head
 * @returns the panel
 */
function DoctorView(view: {
  readonly doctor: Doctor
  readonly judgedAt: number
  readonly picker: ReactElement
}): ReactElement {
  const findings = [...view.doctor.general, ...view.doctor.cache]
  return (
    <Panel
      icon="shield"
      tone="orange"
      title="Findings"
      actions={view.picker}
      sub={
        <>
          judged {hourMinute(view.judgedAt)} ·{' '}
          <span className="font-mono">pi-switchboard doctor</span>
          <SeverityCounts findings={findings} />
        </>
      }
    >
      <FindingRows findings={findings} />
      {view.doctor.limits.length === 0 ? null : (
        <ul className="mt-2 list-inside list-disc text-xs text-base-content/60">
          {view.doctor.limits.map((limit) => (
            <li key={limit}>{limit}</li>
          ))}
        </ul>
      )}
      <Hint>
        Doctor checks the configuration, the logins, routing, budgets and the cache. Run it from the
        terminal with <span className="font-mono">pi-switchboard doctor</span> (add{' '}
        <span className="font-mono">--verify</span> to test logins live).
      </Hint>
    </Panel>
  )
}

/**
 * The Doctor page, over the window the shell keeps (`t`, `w`, `a`).
 *
 * @param view - the window, and how to pick another
 * @returns the page
 */
export function DoctorPage(view: PageView): ReactElement {
  const query = useDoctor(view.statsWindow)
  const picker = <WindowPicker window={view.statsWindow} onPick={view.onPickWindow} />
  return (
    <Loaded query={query}>
      {(doctor) => <DoctorView doctor={doctor} judgedAt={query.dataUpdatedAt} picker={picker} />}
    </Loaded>
  )
}
