/**
 * The admin UI's page rail (#438), drawn as the redesign mock's sidebar
 * (`docs/design/admin-ui-mock.html`): the brand, the pages in their groups, each with its tone icon
 * and the mark that says it needs looking at, and a foot with the version, the console's command
 * and the jump palette.
 *
 * @packageDocumentation
 */

import { Icon } from '@proxy/admin/web/icons'
import { ToneIcon } from '@proxy/admin/web/kit'
import { GROUPS, PAGES, type PageId, pageHash } from '@proxy/admin/web/router'
import type { ReactElement } from 'react'

/** What the rail marks beside its pages. */
export interface RailMarks {
  /** The doctor's errors and warnings. */
  readonly doctor: { readonly count: number; readonly errors: number }
  /** The logins off healthy: cooling down, below their reserve, or disabled. */
  readonly accounts: number
  /** The saved settings not running yet, which a reload applies. */
  readonly restart: number
}

/** A count beside a page: yellow, or red for something at error severity. */
const COUNT_CLASS =
  'ml-auto min-h-[17px] rounded-full px-[7px] text-[11px] leading-[17px] font-semibold'

/** A dot beside a page: something waits, with no count worth reading. */
const DOT_CLASS = 'ml-auto size-[7px] shrink-0 rounded-full bg-warning ring-3 ring-warning/15'

/**
 * Shows what a page needs looking at: Overview and Doctor the doctor's open findings (red when one
 * is an error), Accounts the logins off healthy, Settings a dot while saved settings wait for a
 * reload.
 *
 * @param mark - the page and the marks
 * @param mark.page - the page
 * @param mark.marks - what the rail marks
 * @returns the count or the dot, or nothing
 */
function Mark(mark: { readonly page: PageId; readonly marks: RailMarks }): ReactElement | null {
  const { doctor, accounts, restart } = mark.marks
  if ((mark.page === 'doctor' || mark.page === 'overview') && doctor.count > 0) {
    const tone =
      mark.page === 'doctor' && doctor.errors > 0
        ? 'bg-error text-error-content'
        : 'bg-warning text-warning-content'
    return (
      <span
        className={`${COUNT_CLASS} ${tone}`}
        title={`${String(doctor.count)} findings need looking at`}
      >
        {doctor.count}
      </span>
    )
  }
  if (mark.page === 'accounts' && accounts > 0) {
    return (
      <span
        className={`${COUNT_CLASS} bg-warning text-warning-content`}
        title={`${String(accounts)} logins off healthy`}
      >
        {accounts}
      </span>
    )
  }
  if (mark.page === 'settings' && restart > 0) {
    const waiting = `${String(restart)} saved ${restart === 1 ? 'setting waits' : 'settings wait'} for a reload`
    return <span role="status" aria-label={waiting} title={waiting} className={DOT_CLASS} />
  }
  return null
}

/**
 * Shows the rail.
 *
 * @param rail - the page shown, the marks, the version and what opens the palette
 * @param rail.current - the page shown
 * @param rail.marks - what the rail marks
 * @param rail.version - the proxy's version, once read
 * @param rail.openPalette - opens the jump palette
 * @returns the rail
 */
export function Rail(rail: {
  readonly current: PageId
  readonly marks: RailMarks
  readonly version: string | undefined
  readonly openPalette: () => void
}): ReactElement {
  return (
    // The kit's left bar is navy in both themes, so it wears the dark theme.
    <aside
      data-theme="vx-dark"
      className="flex min-h-full w-[236px] flex-col border-r border-line bg-base-100 text-base-content"
    >
      <div className="flex items-center gap-2.5 px-4 pt-[18px] pb-3.5">
        <span className="grid size-[34px] shrink-0 place-items-center rounded-[9px] border border-line-accent bg-linear-150 from-primary/20 to-info/10 text-primary">
          <Icon name="zap" className="size-[17px]" />
        </span>
        <div className="grid min-w-0 gap-px">
          <strong className="font-head text-[14.5px] font-extrabold tracking-[0.02em] whitespace-nowrap">
            pi-switchboard
          </strong>
          <span className="text-[11px] tracking-[0.12em] text-base-content/60 uppercase">
            admin console
          </span>
        </div>
      </div>
      <nav
        aria-label="Pages"
        className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-2.5 py-1.5"
      >
        {GROUPS.map((group) => (
          <div key={group} role="group" aria-label={group} className="flex flex-col gap-0.5">
            <span
              aria-hidden="true"
              className="px-2.5 pt-4 pb-1.5 text-[11px] font-semibold tracking-[0.1em] text-base-content/60 uppercase"
            >
              {group}
            </span>
            {PAGES.filter((page) => page.group === group).map((page) => {
              const shown = page.id === rail.current
              return (
                <a
                  key={page.id}
                  href={pageHash(page.id)}
                  aria-current={shown ? 'page' : undefined}
                  className={`flex items-center gap-[9px] rounded-[7px] border px-2.5 py-2 text-sm font-medium transition-colors ${
                    shown
                      ? 'border-accent/60 bg-accent/25 font-semibold text-base-content'
                      : 'border-transparent text-base-content/70 hover:bg-hover hover:text-base-content'
                  }`}
                >
                  <ToneIcon icon={page.icon} tone={page.tone} size="sm" />
                  <span className="min-w-0 truncate">{page.title}</span>
                  <Mark page={page.id} marks={rail.marks} />
                </a>
              )
            })}
          </div>
        ))}
      </nav>
      <div className="grid gap-1 border-t border-line px-4 py-3 text-xs text-base-content/60">
        {rail.version === undefined ? null : <span>v{rail.version}</span>}
        <span className="font-mono text-[11.5px]">pi-switchboard tui</span>
        <button
          type="button"
          className="flex items-center gap-1.5 text-left hover:text-base-content"
          onClick={rail.openPalette}
        >
          <kbd className="kbd kbd-xs">Ctrl K</kbd> jump to a view or setting
        </button>
      </div>
    </aside>
  )
}
