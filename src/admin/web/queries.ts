/**
 * The reads every part of the admin UI shares (#367): one query per API route, kept current as
 * the console keeps its views (the requests over their stream, the status every few seconds), so
 * the shell's strip and sidebar and the pages read the same data.
 *
 * @packageDocumentation
 */

import {
  type Account,
  AccountsSchema,
  ActivityPageSchema,
  type ActivitySlice,
  type AliasDryRun,
  AliasDryRunSchema,
  checked,
  type Doctor,
  DoctorSchema,
  type Models,
  ModelsSchema,
  type Overview,
  OverviewSchema,
  readApi,
  type Requests,
  RequestsSchema,
  type Settings,
  SettingsSchema,
  type StatsWindow,
  type Status,
  StatusSchema,
  type Usage,
  UsageSchema
} from '@proxy/admin/web/api'
import {
  type InfiniteData,
  type UseInfiniteQueryResult,
  type UseQueryResult,
  useInfiniteQuery,
  useQuery,
  useQueryClient
} from '@tanstack/react-query'
import { useEffect, useState } from 'react'

/** The requests query's key: the stream writes its snapshots here. */
const REQUESTS_KEY = ['requests'] as const
/** The settings query's key: a save writes the settings it answers with here. */
export const SETTINGS_KEY = ['settings'] as const
/** The status query's key: the status strip and the sidebar read it, and a token change refreshes it. */
export const STATUS_KEY = ['status'] as const
/** How often the status is read, in milliseconds, as the console reads its status. */
const STATUS_MS = 5000
/** How often the logins are read, in milliseconds: quotas change with each request. */
const ACCOUNTS_MS = 10_000
/** How often the Doctor page reads the doctor's report, in milliseconds. */
const DOCTOR_MS = 30_000
/** How often the clock moves on, in milliseconds, for elapsed times and times left. */
const CLOCK_MS = 1000

/**
 * Reads the requests, then follows `/admin/api/requests/stream`, which sends them again on each
 * change. The Requests page calls it while it is open; other pages read the same query.
 *
 * @returns the requests query
 */
export function useFollowedRequests(): UseQueryResult<Requests> {
  const queryClient = useQueryClient()
  useEffect(() => {
    const source = new EventSource('/admin/api/requests/stream')
    const onRequests = (message: MessageEvent<string>): void => {
      const snapshot = checked(RequestsSchema, JSON.parse(message.data), '/requests/stream')
      queryClient.setQueryData(REQUESTS_KEY, snapshot)
    }
    source.addEventListener('requests', onRequests)
    return () => {
      source.removeEventListener('requests', onRequests)
      source.close()
    }
  }, [queryClient])
  return useRequests()
}

/**
 * Reads the requests, as the stream last sent them.
 *
 * @returns the requests query
 */
function useRequests(): UseQueryResult<Requests> {
  return useQuery({ queryKey: REQUESTS_KEY, queryFn: () => readApi('/requests', RequestsSchema) })
}

/**
 * Reads the proxy's status every few seconds.
 *
 * @returns the status query
 */
export function useStatus(): UseQueryResult<Status> {
  return useQuery({
    queryKey: STATUS_KEY,
    queryFn: () => readApi('/status', StatusSchema),
    refetchInterval: STATUS_MS
  })
}

/**
 * Reads the logins every few seconds.
 *
 * @returns the accounts query
 */
export function useAccounts(): UseQueryResult<Account[]> {
  return useQuery({
    queryKey: ['accounts'],
    queryFn: () => readApi('/accounts', AccountsSchema),
    refetchInterval: ACCOUNTS_MS
  })
}

/**
 * Reads the models every so often: the Accounts drawer lists the models a login serves and the
 * aliases it is in.
 *
 * @returns the models query
 */
export function useModels(): UseQueryResult<Models> {
  return useQuery({ queryKey: ['models'], queryFn: () => readApi('/models', ModelsSchema) })
}

/** The dry runs' query key: the Router page refreshes them when the aliases or the logins change. */
export const DRY_RUN_KEY = ['dry-run'] as const

/**
 * Reads an alias's dry run (#441). The Router page reads it again when an alias changes, and when
 * the logins change in a way routing sees (`DRY_RUN_KEY`): a cooldown that starts or ends, a login
 * below its reserve or disabled. Not on its own on window focus: the logins' read covers that
 * (#470 review).
 *
 * @param name - the alias
 * @returns the dry run query
 */
export function useAliasDryRun(name: string): UseQueryResult<AliasDryRun> {
  return useQuery({
    queryKey: [...DRY_RUN_KEY, name],
    queryFn: () => readApi(`/aliases/${encodeURIComponent(name)}/dry-run`, AliasDryRunSchema),
    refetchOnWindowFocus: false
  })
}

/**
 * Reads the doctor's report over a window, again every so often: every half minute on the Doctor
 * page; the rail's mark asks less often (#450 review), and the shortest asker sets the pace.
 *
 * @param statsWindow - the window
 * @param everyMs - how often to read it again, in milliseconds
 * @returns the doctor query
 */
export function useDoctor(statsWindow: StatsWindow, everyMs = DOCTOR_MS): UseQueryResult<Doctor> {
  return useQuery({
    queryKey: ['doctor', statsWindow],
    queryFn: () => readApi(`/doctor?window=${statsWindow}`, DoctorSchema),
    refetchInterval: everyMs
  })
}

/**
 * Reads the settings: the Settings page's rows, the rail's mark for settings waiting for a
 * restart, and the jump palette's settings (#438).
 *
 * @returns the settings query
 */
export function useSettings(): UseQueryResult<Settings> {
  return useQuery({ queryKey: SETTINGS_KEY, queryFn: () => readApi('/settings', SettingsSchema) })
}

/**
 * Reads the stats over a window: the Stats page's, and the Overview's breakdowns and budgets.
 *
 * @param statsWindow - the window
 * @returns the stats query
 */
export function useUsage(statsWindow: StatsWindow): UseQueryResult<Usage> {
  return useQuery({
    queryKey: ['stats', statsWindow],
    queryFn: () => readApi(`/stats?window=${statsWindow}`, UsageSchema)
  })
}

/**
 * Reads the Overview's totals against the earlier windows, every so often as the status is.
 *
 * @param statsWindow - the window
 * @returns the overview query
 */
export function useOverview(statsWindow: StatsWindow): UseQueryResult<Overview> {
  return useQuery({
    queryKey: ['overview', statsWindow],
    queryFn: () => readApi(`/overview?window=${statsWindow}`, OverviewSchema),
    refetchInterval: DOCTOR_MS
  })
}

/** How often the record of changes is read again, in milliseconds: a change in the console shows. */
const ACTIVITY_MS = 30_000
/** How many entries a page of the record of changes reads. */
const ACTIVITY_PAGE = 50
/** The first page's start: the newest entry. */
const NEWEST: number | null = null

/**
 * Reads the record of changes a page at a time, newest first; the next page starts where the
 * last ended.
 *
 * @returns the activity query
 */
export function useActivity(): UseInfiniteQueryResult<InfiniteData<ActivitySlice>> {
  return useInfiniteQuery({
    queryKey: ['activity'],
    queryFn: ({ pageParam }) =>
      readApi(
        `/activity?limit=${String(ACTIVITY_PAGE)}${pageParam === null ? '' : `&before=${String(pageParam)}`}`,
        ActivityPageSchema
      ),
    initialPageParam: NEWEST,
    getNextPageParam: (last) => last.next,
    refetchInterval: ACTIVITY_MS
  })
}

/**
 * Follows the time, a second at a time, for elapsed times and times left.
 *
 * @returns the time now, in milliseconds since the epoch
 */
export function useNow(): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now())
    }, CLOCK_MS)
    return () => {
      clearInterval(timer)
    }
  }, [])
  return now
}
