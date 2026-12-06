/**
 * The admin UI's page rail (#438), as the redesign lays it out: the pages grouped by what an
 * operator does there, each with its icon, its key and a mark for what needs looking at, and at
 * its foot the keys and the jump palette.
 *
 * @packageDocumentation
 */

import { Icon, type IconName } from '@proxy/admin/web/icons'
import { GROUPS, PAGES, type PageId, pageHash } from '@proxy/admin/web/router'
import type { ReactElement } from 'react'

/** What the rail marks on its pages: what needs looking at on each. */
export interface RailMarks {
  /** The doctor's errors and warnings. */
  readonly doctor: { readonly count: number; readonly errors: number }
  /** The logins off healthy: cooling down, below their reserve, or disabled. */
  readonly accounts: number
  /** The saved settings not running yet, which a reload applies. */
  readonly restart: number
}

/** Each page's icon, and the color its icon chip takes. */
const LOOKS: Readonly<Record<PageId, { readonly icon: IconName; readonly tone: string }>> = {
  overview: { icon: 'overview', tone: 'text-info' },
  requests: { icon: 'requests', tone: 'text-accent' },
  accounts: { icon: 'accounts', tone: 'text-success' },
  stats: { icon: 'stats', tone: 'text-info' },
  router: { icon: 'route', tone: 'text-secondary' },
  settings: { icon: 'settings', tone: 'text-base-content/70' },
  doctor: { icon: 'doctor', tone: 'text-warning' },
  activity: { icon: 'activity', tone: 'text-accent' },
  logins: { icon: 'logins', tone: 'text-primary' },
  connect: { icon: 'plug', tone: 'text-primary' }
}

/**
 * Draws a page's mark: a count in the color of the worst, or a dot.
 *
 * @param mark - the page and the marks
 * @param mark.page - the page
 * @param mark.marks - what needs looking at
 * @returns the mark, or nothing when nothing needs looking at
 */
function Mark(mark: { readonly page: PageId; readonly marks: RailMarks }): ReactElement | null {
  const { doctor, accounts, restart } = mark.marks
  if (mark.page === 'doctor' && doctor.count > 0) {
    return (
      <span
        className={`badge badge-sm ${doctor.errors > 0 ? 'badge-error' : 'badge-warning'}`}
        title={`${String(doctor.count)} findings need looking at`}
      >
        {doctor.count}
      </span>
    )
  }
  if (mark.page === 'accounts' && accounts > 0) {
    return (
      <span
        className="badge badge-sm badge-warning"
        title={`${String(accounts)} logins off healthy`}
      >
        {accounts}
      </span>
    )
  }
  if (mark.page === 'settings' && restart > 0) {
    const waiting = `${String(restart)} saved ${restart === 1 ? 'setting waits' : 'settings wait'} for a reload`
    return (
      <span role="status" aria-label={waiting} title={waiting} className="status status-warning" />
    )
  }
  return null
}

/**
 * The rail.
 *
 * @param rail - the page shown, what to mark, the proxy's version, and opening the palette
 * @param rail.current - the page shown
 * @param rail.marks - what needs looking at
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
    <aside className="flex min-h-full w-60 flex-col border-r border-base-content/10 bg-base-300">
      <div className="flex items-center gap-3 px-4 pt-5 pb-3">
        <span className="grid size-9 place-items-center rounded-box border border-primary/40 bg-primary/10 text-primary">
          <Icon name="brand" />
        </span>
        <div className="grid">
          <strong className="text-sm">pi-switchboard</strong>
          <span className="text-xs tracking-widest text-base-content/60 uppercase">admin</span>
        </div>
      </div>
      <nav aria-label="Pages" className="flex-1 overflow-y-auto">
        <ul className="menu w-full gap-0.5">
          {GROUPS.map((group) => [
            <li key={group} className="menu-title text-xs tracking-wider uppercase">
              {group}
            </li>,
            ...PAGES.filter((page) => page.group === group).map((page) => {
              const look = LOOKS[page.id]
              const shown = page.id === rail.current
              return (
                <li key={page.id}>
                  <a
                    href={pageHash(page.id)}
                    aria-current={shown ? 'page' : undefined}
                    className={shown ? 'menu-active' : ''}
                  >
                    <Icon name={look.icon} className={`size-4 ${shown ? '' : look.tone}`} />
                    <span className="flex-1">{page.title}</span>
                    <Mark page={page.id} marks={rail.marks} />
                    <kbd className="kbd kbd-xs">{page.key}</kbd>
                  </a>
                </li>
              )
            })
          ])}
        </ul>
      </nav>
      <div className="flex flex-col gap-2 border-t border-base-content/10 px-4 py-3 text-xs text-base-content/60">
        <button
          type="button"
          className="btn btn-ghost btn-sm justify-start whitespace-nowrap"
          onClick={rail.openPalette}
        >
          <Icon name="search" />
          Jump to…
          <kbd className="kbd kbd-xs ml-auto">Ctrl K</kbd>
        </button>
        <span>
          <kbd className="kbd kbd-xs">s</kbd> sidebar · <kbd className="kbd kbd-xs">t</kbd>{' '}
          <kbd className="kbd kbd-xs">w</kbd> <kbd className="kbd kbd-xs">a</kbd> window
        </span>
        {rail.version === undefined ? null : <span>pi-switchboard {rail.version}</span>}
      </div>
    </aside>
  )
}
