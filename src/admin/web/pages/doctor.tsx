/**
 * The Doctor page (#367, #444): `pi-switchboard doctor`'s findings on the running proxy, over a
 * stats window. The count of each severity leads, as the order to work in; each finding links to
 * the page that acts on it. No login is verified from here; the CLI's `--verify` does that.
 *
 * @packageDocumentation
 */

import type { Doctor, Finding } from '@proxy/admin/web/api'
import { findingLink } from '@proxy/admin/web/finding-links'
import { Loaded } from '@proxy/admin/web/loaded'
import { WindowPicker } from '@proxy/admin/web/pages/stats'
import { useDoctor } from '@proxy/admin/web/queries'
import type { PageView } from '@proxy/admin/web/router'
import type { ReactElement } from 'react'

/** How each severity is shown, most serious first. */
const SEVERITIES = [
  { id: 'error', title: 'blocking', tone: 'badge-error', mark: 'text-error' },
  { id: 'warning', title: 'warnings', tone: 'badge-warning', mark: 'text-warning' },
  { id: 'advice', title: 'advice', tone: 'badge-info', mark: 'text-info' }
] as const

/**
 * Shows how many findings each severity has.
 *
 * @param counts - the findings
 * @param counts.findings - every finding
 * @returns one count per severity, dimmed at zero
 */
function SeverityCounts(counts: { readonly findings: readonly Finding[] }): ReactElement {
  return (
    <div className="flex flex-wrap gap-2" aria-label="Findings by severity">
      {SEVERITIES.map((severity) => {
        const count = counts.findings.filter((finding) => finding.severity === severity.id).length
        return (
          <span
            key={severity.id}
            className={`badge ${count === 0 ? 'badge-ghost opacity-60' : severity.tone}`}
          >
            <b>{count}</b> {severity.title}
          </span>
        )
      })}
    </div>
  )
}

/**
 * Shows one finding, with a link to the page that acts on it.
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
    <li className="flex items-start gap-3 border-b border-base-300 py-3 last:border-b-0">
      <span className={`mt-1 size-2 shrink-0 rounded-full bg-current ${severity.mark}`} />
      <div className="flex grow flex-col gap-1">
        <span className="font-semibold">
          {finding.subject === undefined ? finding.check : `${finding.check} · ${finding.subject}`}
        </span>
        <span>{finding.message}</span>
        <span className="text-sm text-base-content/60">{finding.recommendation}</span>
      </div>
      {link === undefined ? null : (
        <a
          className="btn btn-ghost btn-xs shrink-0"
          href={link}
          aria-label={`Open ${finding.check}`}
        >
          Open →
        </a>
      )}
    </li>
  )
}

/**
 * Shows the report.
 *
 * @param view - the report
 * @param view.doctor - the findings and the report's limits
 * @returns the page's content
 */
function DoctorView(view: { readonly doctor: Doctor }): ReactElement {
  const findings = [...view.doctor.general, ...view.doctor.cache]
  const ordered = SEVERITIES.flatMap((severity) =>
    findings.filter((finding) => finding.severity === severity.id)
  )
  return (
    <section className="flex flex-col gap-3 rounded-box bg-base-100 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Findings</h2>
        <SeverityCounts findings={findings} />
      </div>
      {ordered.length === 0 ? (
        <div role="alert" className="alert alert-success alert-soft">
          Nothing to report.
        </div>
      ) : (
        <ul aria-label="Findings">
          {ordered.map((finding) => (
            <FindingRow
              key={`${finding.check}-${finding.subject ?? ''}-${finding.message}`}
              finding={finding}
            />
          ))}
        </ul>
      )}
      {view.doctor.limits.length === 0 ? null : (
        <ul className="list-inside list-disc text-sm text-base-content/60">
          {view.doctor.limits.map((limit) => (
            <li key={limit}>{limit}</li>
          ))}
        </ul>
      )}
      <p className="text-sm text-base-content/60">
        The same report runs in a terminal as{' '}
        <span className="font-mono">pi-switchboard doctor</span>; add{' '}
        <span className="font-mono">--verify</span> to test the logins live.
      </p>
    </section>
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
  return (
    <div className="flex flex-col gap-4">
      <WindowPicker window={view.statsWindow} onPick={view.onPickWindow} />
      <Loaded query={query}>{(doctor) => <DoctorView doctor={doctor} />}</Loaded>
    </div>
  )
}
