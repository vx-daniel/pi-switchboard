/**
 * The signed-in admin UI's layout (#367), drawn as the redesign mock
 * (`docs/design/admin-ui-mock.html`): the page rail on the left (a drawer on a narrow screen), and
 * beside it the top bar (the page's tone icon, title and line; that the proxy is up and on which
 * port, whether proxy auth is on, the time, and who is signed in) over the page, in one column
 * the width of the mock's. The keys: `1`–`9` pick a page, `t`, `w` and `a` the window the Stats
 * and Doctor pages share, and Ctrl K (⌘K) opens the jump palette.
 *
 * @packageDocumentation
 */

import {
  type Account,
  type Session,
  signOut,
  type Status,
  type StatsWindow
} from '@proxy/admin/web/api'
import { hourMinute } from '@proxy/admin/web/format'
import { Icon } from '@proxy/admin/web/icons'
import { Pill, ToneIcon } from '@proxy/admin/web/kit'
import { AccountsPage } from '@proxy/admin/web/pages/accounts'
import { ActivityPage } from '@proxy/admin/web/pages/activity'
import { ConnectPage } from '@proxy/admin/web/pages/connect'
import { DoctorPage } from '@proxy/admin/web/pages/doctor'
import { OverviewPage } from '@proxy/admin/web/pages/overview'
import { RequestsPage } from '@proxy/admin/web/pages/requests'
import { RouterPage } from '@proxy/admin/web/pages/router'
import { SettingsPage } from '@proxy/admin/web/pages/settings'
import { StatsPage } from '@proxy/admin/web/pages/stats'
import { JumpPalette } from '@proxy/admin/web/palette'
import { useAccounts, useDoctor, useNow, useSettings, useStatus } from '@proxy/admin/web/queries'
import { Rail, type RailMarks } from '@proxy/admin/web/rail'
import {
  PAGES,
  type PageId,
  type PageView,
  pageHash,
  useCurrentPage
} from '@proxy/admin/web/router'
import { StatusAlerts } from '@proxy/admin/web/status-alerts'
import { type ReactElement, useCallback, useEffect, useRef, useState } from 'react'

/** Each page's component. */
const PAGE_VIEWS: Readonly<Record<PageId, (view: PageView) => ReactElement>> = {
  overview: OverviewPage,
  requests: RequestsPage,
  router: RouterPage,
  accounts: AccountsPage,
  stats: StatsPage,
  doctor: DoctorPage,
  connect: ConnectPage,
  activity: ActivityPage,
  settings: SettingsPage
}

/** The window keys, as the console's. */
const WINDOW_KEYS: readonly { readonly key: string; readonly statsWindow: StatsWindow }[] = [
  { key: 't', statsWindow: 'today' },
  { key: 'w', statsWindow: 'week' },
  { key: 'a', statsWindow: 'all' }
]

/** The narrow screen's drawer toggle, which the rail's links and the menu button share. */
const DRAWER_ID = 'admin-rail'
/**
 * How often the rail's mark reads the doctor's report, in milliseconds: five minutes, as the
 * Doctor page itself reads it every half minute while it is open.
 */
const RAIL_DOCTOR_MS = 300_000

/** The mock's one column: the top bar's text and every panel's edge share it. */
const COLUMN_CLASS = 'mx-auto w-full max-w-[1240px]'

/**
 * Follows the keys, unless one is typed into a field or pressed with a modifier, and Ctrl K or
 * ⌘K, which opens the palette from anywhere.
 *
 * @param keys - what the keys do
 * @param keys.pickWindow - `t`, `w` and `a`
 * @param keys.openPalette - Ctrl K, ⌘K
 */
function useConsoleKeys(keys: {
  readonly pickWindow: (statsWindow: StatsWindow) => void
  readonly openPalette: () => void
}): void {
  const { pickWindow, openPalette } = keys
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        openPalette()
        return
      }
      const typing =
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement ||
        event.target instanceof HTMLSelectElement
      if (typing || event.altKey || event.ctrlKey || event.metaKey) return
      const page = PAGES.find((candidate) => candidate.key === event.key)
      if (page !== undefined) {
        window.location.hash = pageHash(page.id)
        return
      }
      const picked = WINDOW_KEYS.find((windowKey) => windowKey.key === event.key)
      if (picked !== undefined) pickWindow(picked.statsWindow)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [pickWindow, openPalette])
}

/**
 * Says whether a login is off healthy: cooling down, below its reserve, or disabled.
 *
 * @param account - the login
 * @returns whether the rail counts it
 */
function offHealthy(account: Account): boolean {
  return (
    account.cooldowns.length > 0 ||
    account.belowReserve !== null ||
    account.place?.disabled === true
  )
}

/**
 * Reads what the rail marks: the doctor's errors and warnings, the logins off healthy, and the
 * settings waiting for a reload.
 *
 * @param statsWindow - the window the Doctor reads
 * @returns the marks, none for what is not read yet
 */
function useRailMarks(statsWindow: StatsWindow): RailMarks {
  // Judging the stats file for every open tab on every page is the cost of this mark: it needs
  // the doctor less often than the Doctor page does.
  const doctor = useDoctor(statsWindow, RAIL_DOCTOR_MS)
  const accounts = useAccounts()
  const settings = useSettings()
  const findings = doctor.data === undefined ? [] : [...doctor.data.general, ...doctor.data.cache]
  const errors = findings.filter((finding) => finding.severity === 'error').length
  return {
    doctor: {
      count: errors + findings.filter((finding) => finding.severity === 'warning').length,
      errors
    },
    accounts: accounts.data?.filter(offHealthy).length ?? 0,
    restart: settings.data?.pendingRestart ?? 0
  }
}

/**
 * Reads the port from the API listener's address: `4141` from `127.0.0.1:4141` or `[::1]:4141`.
 *
 * @param address - the address
 * @returns the port, or the whole address when it names none
 */
function portOf(address: string): string {
  const colon = address.lastIndexOf(':')
  return colon === -1 ? address : address.slice(colon + 1)
}

/**
 * The top bar's right side: that the proxy is up and on which port, whether proxy auth is on (a
 * warning when off, an error beyond this machine), and the time.
 *
 * @param facts - the proxy's status
 * @param facts.status - the status
 * @returns the facts
 */
function ProxyFacts(facts: { readonly status: Status }): ReactElement {
  const { status } = facts
  const now = useNow()
  const authOff = status.beyondLoopback ? 'bad' : 'warn'
  return (
    <>
      <span className="flex items-center gap-2 text-[13px] text-base-content/80">
        <span
          aria-hidden="true"
          className="size-2 rounded-full bg-success shadow-[0_0_8px_rgba(158,206,106,0.7)]"
        />
        proxy up · :{portOf(status.address)}
      </span>
      <Pill kind={status.proxyAuth === 'token' ? 'info' : authOff}>
        {status.proxyAuth === 'token' ? 'auth on' : 'auth off'}
      </Pill>
      <span
        aria-hidden="true"
        className="hidden min-w-[66px] text-right font-mono text-[12.5px] text-base-content/60 sm:inline"
      >
        {hourMinute(now)}
      </span>
    </>
  )
}

/**
 * The top bar: the menu button on a narrow screen, the page's tone icon, title and line, the
 * proxy's facts, and who is signed in, with their role and sign-out.
 *
 * @param bar - the page and who is signed in
 * @param bar.page - the page shown
 * @param bar.session - their login and role
 * @returns the bar
 */
function TopBar(bar: { readonly page: PageId; readonly session: Session }): ReactElement {
  const page = PAGES.find((candidate) => candidate.id === bar.page) ?? PAGES[0]
  const status = useStatus()
  return (
    <header className="border-b border-line bg-base-100 px-6 py-3.5">
      <div className={`${COLUMN_CLASS} flex flex-wrap items-center gap-4`}>
        <label
          htmlFor={DRAWER_ID}
          aria-label="Open the pages"
          className="btn btn-square btn-ghost btn-sm drawer-button lg:hidden"
        >
          <Icon name="menu" />
        </label>
        <div className="grid min-w-48 flex-1 gap-1.5">
          <ToneIcon icon={page.icon} tone={page.tone} size="lg" />
          <div className="min-w-0">
            <h1 className="text-[17px] font-semibold tracking-tight">{page.title}</h1>
            <p className="mt-px truncate text-[13px] text-base-content/60">{page.subtitle}</p>
          </div>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2.5">
          {status.data === undefined ? null : <ProxyFacts status={status.data} />}
          <span className="text-[13px] text-base-content/80">{bar.session.login}</span>
          <Pill kind="mute">{bar.session.role}</Pill>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              void signOut()
            }}
          >
            Sign out
          </button>
        </div>
      </div>
    </header>
  )
}

/**
 * The page, in the mock's column, under the alerts that say something is wrong with the proxy.
 *
 * @param body - the page and what it is given
 * @param body.page - the page shown
 * @param body.view - what the page is given
 * @returns the page
 */
function PageBody(body: { readonly page: PageId; readonly view: PageView }): ReactElement {
  const status = useStatus()
  const View = PAGE_VIEWS[body.page]
  return (
    <main className="min-h-0 flex-1 overflow-y-auto px-6 pt-[22px] pb-10 [scrollbar-gutter:stable]">
      <div className={`${COLUMN_CLASS} grid content-start gap-4`}>
        {status.data === undefined ? null : <StatusAlerts status={status.data} />}
        <View {...body.view} />
      </div>
    </main>
  )
}

/**
 * The signed-in operator's screen.
 *
 * @param shell - who is signed in
 * @param shell.session - their login and role
 * @returns the screen
 */
export function Shell(shell: { readonly session: Session }): ReactElement {
  const current = useCurrentPage()
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [statsWindow, setStatsWindow] = useState<StatsWindow>('today')
  const openPalette = useCallback(() => {
    setPaletteOpen(true)
  }, [])
  useConsoleKeys({ pickWindow: setStatsWindow, openPalette })
  const status = useStatus()
  const marks = useRailMarks(statsWindow)
  const drawer = useRef<HTMLInputElement>(null)
  // On a narrow screen the rail is a drawer over the page: a page picked closes it.
  useEffect(() => {
    if (drawer.current !== null) drawer.current.checked = false
  }, [current])
  const view: PageView = {
    statsWindow,
    onPickWindow: setStatsWindow,
    editor: shell.session.role === 'editor'
  }
  return (
    <div className="drawer h-screen bg-base-100 lg:drawer-open">
      <input
        ref={drawer}
        id={DRAWER_ID}
        type="checkbox"
        className="drawer-toggle"
        aria-label="Show the pages"
      />
      <div className="drawer-content flex h-screen min-w-0 flex-col">
        <TopBar page={current} session={shell.session} />
        <PageBody page={current} view={view} />
      </div>
      <div className="drawer-side z-20">
        <label htmlFor={DRAWER_ID} aria-label="Close the pages" className="drawer-overlay" />
        <Rail
          current={current}
          marks={marks}
          version={status.data?.version}
          openPalette={openPalette}
        />
      </div>
      {paletteOpen ? (
        <JumpPalette
          close={() => {
            setPaletteOpen(false)
          }}
        />
      ) : null}
    </div>
  )
}
