/**
 * The signed-in admin UI's layout (#367, redesigned in #438): the page rail on the left (a drawer
 * on a narrow screen), and beside it the page's title, the status strip and its alerts, the page
 * and the sidebar. The keys work as the console's: `1`–`7` pick a page, `s` hides or shows the
 * sidebar, and `t`, `w` and `a` pick the window the Stats and Doctor pages share; Ctrl K (⌘K)
 * opens the jump palette.
 *
 * @packageDocumentation
 */

import { type Account, type Session, signOut, type StatsWindow } from '@proxy/admin/web/api'
import { Icon } from '@proxy/admin/web/icons'
import { AccountsPage } from '@proxy/admin/web/pages/accounts'
import { ActivityPage } from '@proxy/admin/web/pages/activity'
import { ConnectPage } from '@proxy/admin/web/pages/connect'
import { DoctorPage } from '@proxy/admin/web/pages/doctor'
import { LoginsPage } from '@proxy/admin/web/pages/logins'
import { OverviewPage } from '@proxy/admin/web/pages/overview'
import { RequestsPage } from '@proxy/admin/web/pages/requests'
import { RouterPage } from '@proxy/admin/web/pages/router'
import { SettingsPage } from '@proxy/admin/web/pages/settings'
import { StatsPage } from '@proxy/admin/web/pages/stats'
import { JumpPalette } from '@proxy/admin/web/palette'
import {
  useAccounts,
  useDoctor,
  useFollowedRequests,
  useNow,
  useSettings,
  useStatus
} from '@proxy/admin/web/queries'
import { Rail, type RailMarks } from '@proxy/admin/web/rail'
import {
  PAGES,
  type PageId,
  type PageView,
  pageHash,
  useCurrentPage
} from '@proxy/admin/web/router'
import { Sidebar } from '@proxy/admin/web/sidebar'
import { StatusAlerts, StatusStrip } from '@proxy/admin/web/status-strip'
import { type ReactElement, useCallback, useEffect, useRef, useState } from 'react'

/** Each page's component. */
const PAGE_VIEWS: Readonly<Record<PageId, (view: PageView) => ReactElement>> = {
  overview: OverviewPage,
  requests: RequestsPage,
  accounts: AccountsPage,
  stats: StatsPage,
  router: RouterPage,
  settings: SettingsPage,
  doctor: DoctorPage,
  activity: ActivityPage,
  logins: LoginsPage,
  connect: ConnectPage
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

/**
 * Follows the console's keys, unless one is typed into a field or pressed with a modifier, and
 * Ctrl K or ⌘K, which opens the palette from anywhere.
 *
 * @param keys - what the keys do
 * @param keys.toggleSidebar - `s`
 * @param keys.pickWindow - `t`, `w` and `a`
 * @param keys.openPalette - Ctrl K, ⌘K
 */
function useConsoleKeys(keys: {
  readonly toggleSidebar: () => void
  readonly pickWindow: (statsWindow: StatsWindow) => void
  readonly openPalette: () => void
}): void {
  const { toggleSidebar, pickWindow, openPalette } = keys
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        openPalette()
        return
      }
      const typing =
        event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement
      if (typing || event.altKey || event.ctrlKey || event.metaKey) return
      const page = PAGES.find((candidate) => candidate.key === event.key)
      if (page !== undefined) window.location.hash = pageHash(page.id)
      else if (event.key === 's') toggleSidebar()
      else {
        const picked = WINDOW_KEYS.find((windowKey) => windowKey.key === event.key)
        if (picked !== undefined) pickWindow(picked.statsWindow)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [toggleSidebar, pickWindow, openPalette])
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
 * The page's title bar: the menu button on a narrow screen, the page's title and what it shows,
 * and who is signed in, with their role and sign-out.
 *
 * @param bar - the page and who is signed in
 * @param bar.page - the page shown
 * @param bar.session - their login and role
 * @returns the bar
 */
function TitleBar(bar: { readonly page: PageId; readonly session: Session }): ReactElement {
  const page = PAGES.find((candidate) => candidate.id === bar.page) ?? PAGES[0]
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <label
        htmlFor={DRAWER_ID}
        aria-label="Open the pages"
        className="btn btn-square btn-ghost btn-sm drawer-button lg:hidden"
      >
        <Icon name="menu" />
      </label>
      <div className="min-w-48 flex-1">
        <h1 className="text-lg font-semibold">{page.title}</h1>
        <p className="truncate text-sm text-base-content/60">{page.subtitle}</p>
      </div>
      <span className="text-sm">Signed in as {bar.session.login}</span>
      <span className="badge badge-ghost badge-sm">{bar.session.role}</span>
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
  )
}

/**
 * The page's header: its title bar, the status strip and the status's alerts.
 *
 * @param header - the page and who is signed in
 * @param header.page - the page shown
 * @param header.session - their login and role
 * @returns the header
 */
function PageHeader(header: { readonly page: PageId; readonly session: Session }): ReactElement {
  const status = useStatus()
  return (
    <header className="flex flex-col gap-2 border-b border-base-content/10 bg-base-100 px-4 py-3">
      <TitleBar page={header.page} session={header.session} />
      {status.data === undefined ? null : (
        <>
          <StatusStrip status={status.data} />
          <StatusAlerts status={status.data} />
        </>
      )}
    </header>
  )
}

/**
 * The page and, unless hidden, the sidebar beside it. It follows the requests' stream, which the
 * sidebar and the Requests page read.
 *
 * @param body - the page, what it is given, and whether the sidebar shows
 * @param body.page - the page shown
 * @param body.view - what the page is given
 * @param body.sidebarShown - whether the sidebar shows
 * @returns the page and the sidebar
 */
function PageBody(body: {
  readonly page: PageId
  readonly view: PageView
  readonly sidebarShown: boolean
}): ReactElement {
  const status = useStatus()
  const requests = useFollowedRequests()
  const accounts = useAccounts()
  const now = useNow()
  const View = PAGE_VIEWS[body.page]
  const columns = body.sidebarShown ? 'xl:grid-cols-[minmax(0,1fr)_22rem]' : ''
  return (
    <div className={`grid flex-1 grid-cols-1 gap-4 p-4 ${columns}`}>
      <main className="min-w-0">
        <View {...body.view} />
      </main>
      {body.sidebarShown ? (
        <Sidebar accounts={accounts.data} requests={requests.data} status={status.data} now={now} />
      ) : null}
    </div>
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
  const [sidebarShown, setSidebarShown] = useState(true)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [statsWindow, setStatsWindow] = useState<StatsWindow>('today')
  const toggleSidebar = useCallback(() => {
    setSidebarShown((shown) => !shown)
  }, [])
  const openPalette = useCallback(() => {
    setPaletteOpen(true)
  }, [])
  useConsoleKeys({ toggleSidebar, pickWindow: setStatsWindow, openPalette })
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
    <div className="drawer min-h-screen bg-base-200 lg:drawer-open">
      <input
        ref={drawer}
        id={DRAWER_ID}
        type="checkbox"
        className="drawer-toggle"
        aria-label="Show the pages"
      />
      <div className="drawer-content flex min-w-0 flex-col">
        <PageHeader page={current} session={shell.session} />
        <PageBody page={current} view={view} sidebarShown={sidebarShown} />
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
