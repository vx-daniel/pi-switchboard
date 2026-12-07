/**
 * The activity trail (#434): where the admin UI, the console and the pi extension record the
 * changes people make, and where the admin UI reads them back. The store is
 * `pi-switchboard-activity.sqlite` in the proxy's directory (`src/activity/store.ts`). The pi
 * extension imports it as `@vx-daniel/pi-switchboard/activity`.
 *
 * @remarks
 * Recording never stops a change: a file that can't be opened or written is a warning in the log,
 * and the change stands. The admin UI's audit log lines stay as they were; this is the record the
 * pages can read. The store is opened on first use, and again when the proxy's directory changes
 * (tests point it elsewhere).
 *
 * @packageDocumentation
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'

import {
  type ActivityChange,
  type ActivityPage,
  type ActivityPageQuery,
  type ActivityStore,
  openActivityStore
} from '@proxy/activity/store'
import { switchboardAgentDir } from '@proxy/config/agent-dir'
import { proxyLogger } from '@proxy/logging'
import { errorMessage } from '@proxy/utils/guards'

/** Logger for the record of changes. */
const auditLogger = proxyLogger('admin', 'audit')

/** The file's name in the proxy's directory. */
const ACTIVITY_FILE = 'pi-switchboard-activity.sqlite'

/** The store open now, and the file it is. */
let opened: { readonly path: string; readonly store: ActivityStore } | undefined

/**
 * Names the activity file: in the proxy's directory.
 *
 * @returns its path
 */
function activityFilePath(): string {
  return join(switchboardAgentDir(), ACTIVITY_FILE)
}

/**
 * Opens the store for the proxy's directory now, closing one opened for another.
 *
 * @returns the store
 * @throws Error when the file can't be opened
 */
function activityStore(): ActivityStore {
  const path = activityFilePath()
  if (opened?.path === path) return opened.store
  opened?.store.close()
  opened = undefined
  const store = openActivityStore(path)
  opened = { path, store }
  return store
}

/**
 * Records a change a person made, or tried to. Never throws: a failure is logged, and the change
 * stands.
 *
 * @param change - the change
 * @param now - the time, in milliseconds since the epoch
 */
export function recordChange(change: ActivityChange, now = Date.now()): void {
  try {
    activityStore().record(change, now)
  } catch (error) {
    auditLogger.warn('Could not record {action} of {target} in {path}: {reason}', {
      action: change.action,
      target: change.target,
      path: activityFilePath(),
      reason: errorMessage(error)
    })
  }
}

/**
 * Records a change made in the terminal console: its actor is `console`, as the console has no
 * signed-in person.
 *
 * @param change - what, on what, and the values before and after
 */
export function recordConsoleChange(change: Omit<ActivityChange, 'actor' | 'surface'>): void {
  recordChange({ ...change, actor: 'console', surface: 'console' })
}

/**
 * Records a change made from the pi extension (`/proxy`): its actor is `pi`, as pi names no person.
 *
 * @param change - what, on what, and the values before and after
 */
export function recordExtensionChange(change: Omit<ActivityChange, 'actor' | 'surface'>): void {
  recordChange({ ...change, actor: 'pi', surface: 'extension' })
}

/**
 * Reads a page of the recorded changes, newest first.
 *
 * @param query - which page
 * @returns the entries and where the next page starts
 * @throws Error when the file can't be opened or read
 */
export function readActivity(query: ActivityPageQuery): ActivityPage {
  return activityStore().page(query)
}

/**
 * Reads when each login's latest test was made (`login.test`), for the doctor's "not tested
 * lately" check (#437). Read-only: the doctor writes nothing, and the file need not exist yet.
 *
 * @returns each login's latest test, in milliseconds since the epoch; empty when none is recorded
 *   or there is no file; `undefined` when the file can't be read
 */
export function readLoginTestTimes(): ReadonlyMap<string, number> | undefined {
  const path = activityFilePath()
  if (!existsSync(path)) return new Map()
  try {
    const store = openActivityStore(path, { readOnly: true })
    try {
      return store.lastRecorded('login.test')
    } finally {
      store.close()
    }
  } catch (error) {
    auditLogger.warn('Could not read the login tests in {path}: {reason}', {
      path,
      reason: errorMessage(error)
    })
    return undefined
  }
}
