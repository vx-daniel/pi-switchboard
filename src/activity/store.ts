/**
 * The activity store (#434): one SQLite file in the proxy's directory recording the changes people
 * make to the proxy, from the admin UI, the console and the pi extension, refused ones included,
 * kept {@link ACTIVITY_DAYS} days.
 *
 * @remarks
 * Each entry says when, who (a GitHub login, `console` or `pi`), from where, what and on what, and
 * the value before and after as the Settings view shows values, so it never holds a credential: a
 * token change records that it changed, never the token. The console and a proxy beside it may
 * share the file: it is in WAL mode, and a write waits up to {@link BUSY_TIMEOUT_MS} for the
 * other's lock. `node:sqlite` waits synchronously, on the thread that serves requests, so the wait
 * is short; a write that can't get the lock in time throws, and the caller logs it. Writes are made
 * by people, so they are few; each one prunes what is past keeping, and one actor's refused writes
 * are kept to {@link MAX_REFUSALS_PER_MINUTE} a minute, so a client retrying a refused write can't
 * fill the file.
 *
 * @packageDocumentation
 */

import { DatabaseSync, type SQLOutputValue } from 'node:sqlite'

import { numberOf, textOf } from '@proxy/stats/columns'
import { MS_PER_DAY, MS_PER_MINUTE } from '@proxy/utils/time'
import * as z from 'zod'

/** How many days an entry is kept. */
export const ACTIVITY_DAYS = 90
/** An entry's lifetime, in milliseconds. */
const KEEP_MS = ACTIVITY_DAYS * MS_PER_DAY
/** How long a write waits for another process's lock, in milliseconds. */
const BUSY_TIMEOUT_MS = 100
/** How many refused writes of one actor a minute are recorded; the rest are dropped. */
export const MAX_REFUSALS_PER_MINUTE = 20
/** The schema version, in SQLite's `user_version`. */
const SCHEMA_VERSION = 1

/** The table, and the index that pages and prunes it. */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  surface TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  before TEXT,
  after TEXT,
  refused TEXT
);
CREATE INDEX IF NOT EXISTS activity_at ON activity (at);
`

/** Where a change was made. */
export type ActivitySurface = 'web' | 'console' | 'extension'

/** One change a person made, or tried to. */
export interface ActivityChange {
  /** Who: a GitHub login, `console` for the terminal console, or `pi` for the pi extension. */
  readonly actor: string
  readonly surface: ActivitySurface
  /** What, such as `setting`, `alias.save` or `login.first`. */
  readonly action: string
  /** On what: the setting, alias, project or login; `*` for every one. */
  readonly target: string
  /** The value before, as shown; a secret is never written here. */
  readonly before?: string
  /** The value after, as shown; `changed` for a secret. */
  readonly after?: string
  /** Why it was refused, as the refusal's code; absent for a change that was made. */
  readonly refused?: string
}

/** One entry, as read back. */
export interface ActivityEntry {
  readonly id: number
  /** When, in milliseconds since the epoch. */
  readonly at: number
  readonly actor: string
  readonly surface: ActivitySurface
  readonly action: string
  readonly target: string
  readonly before: string | null
  readonly after: string | null
  readonly refused: string | null
}

/** A page of entries, newest first, and where the next page starts. */
export interface ActivityPage {
  readonly entries: readonly ActivityEntry[]
  /** The `before` that reads the next page; `null` on the last one. */
  readonly next: number | null
}

/** Which page to read. */
export interface ActivityPageQuery {
  /** Entries older than this ID; the newest when absent. */
  readonly before?: number
  readonly limit: number
}

/** The store. */
export interface ActivityStore {
  /**
   * Records a change, and prunes what is past keeping. A refused write past the actor's
   * {@link MAX_REFUSALS_PER_MINUTE} is not recorded.
   *
   * @param change - the change
   * @param now - the time, in milliseconds since the epoch
   * @returns whether it was recorded
   */
  record(change: ActivityChange, now: number): boolean
  /**
   * Reads a page of entries, newest first.
   *
   * @param query - which page
   * @returns the entries and where the next page starts
   */
  page(query: ActivityPageQuery): ActivityPage
  /** Closes the file. */
  close(): void
}

/** The places a change can be made: a row's `surface` is one of them. */
const SURFACES: readonly ActivitySurface[] = ['web', 'console', 'extension']

/**
 * Reads a column that may be empty.
 *
 * @param row - the row
 * @param column - the column
 * @returns its text, or `null` when it has none
 */
function maybeText(row: Readonly<Record<string, SQLOutputValue>>, column: string): string | null {
  return row[column] === null ? null : textOf(row, column)
}

/**
 * Reads a row as an entry. The store wrote every row itself, so a column is what it wrote.
 *
 * @param row - the row, as SQLite gives it
 * @returns the entry
 */
function entryOf(row: Readonly<Record<string, SQLOutputValue>>): ActivityEntry {
  const surface = textOf(row, 'surface')
  return {
    id: numberOf(row, 'id'),
    at: numberOf(row, 'at'),
    actor: textOf(row, 'actor'),
    surface: SURFACES.find((known) => known === surface) ?? 'web',
    action: textOf(row, 'action'),
    target: textOf(row, 'target'),
    before: maybeText(row, 'before'),
    after: maybeText(row, 'after'),
    refused: maybeText(row, 'refused')
  }
}

/** A count, as SQLite gives it. */
const CountSchema = z.object({ count: z.number() })

/**
 * Opens the activity file, creating it and its table the first time.
 *
 * @param path - the file, or `:memory:` for a store that lives until it closes
 * @returns the store
 * @throws Error when the file can't be opened or created, or was written by a newer proxy
 */
export function openActivityStore(path: string): ActivityStore {
  const db = new DatabaseSync(path)
  try {
    db.exec(`PRAGMA busy_timeout = ${String(BUSY_TIMEOUT_MS)}`)
    db.exec('PRAGMA journal_mode = WAL')
    const version = z
      .object({ user_version: z.number() })
      .parse(db.prepare('PRAGMA user_version').get()).user_version
    if (version > SCHEMA_VERSION) {
      throw new Error(
        `The activity file is schema version ${String(version)}, newer than this pi-switchboard's`
      )
    }
    db.exec(SCHEMA)
    db.exec(`PRAGMA user_version = ${String(SCHEMA_VERSION)}`)
  } catch (error) {
    db.close()
    throw error
  }
  const insert = db.prepare(
    'INSERT INTO activity (at, actor, surface, action, target, before, after, refused) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  )
  const prune = db.prepare('DELETE FROM activity WHERE at < ?')
  const newest = db.prepare('SELECT * FROM activity ORDER BY id DESC LIMIT ?')
  const older = db.prepare('SELECT * FROM activity WHERE id < ? ORDER BY id DESC LIMIT ?')
  const refusals = db.prepare(
    'SELECT count(*) AS count FROM activity WHERE actor = ? AND refused IS NOT NULL AND at > ?'
  )
  return {
    record: (change, now) => {
      if (change.refused !== undefined) {
        const { count } = CountSchema.parse(refusals.get(change.actor, now - MS_PER_MINUTE))
        if (count >= MAX_REFUSALS_PER_MINUTE) return false
      }
      insert.run(
        now,
        change.actor,
        change.surface,
        change.action,
        change.target,
        change.before ?? null,
        change.after ?? null,
        change.refused ?? null
      )
      prune.run(now - KEEP_MS)
      return true
    },
    page: (query) => {
      // One more than asked says whether there is a next page.
      const rows =
        query.before === undefined
          ? newest.all(query.limit + 1)
          : older.all(query.before, query.limit + 1)
      const entries = rows.slice(0, query.limit).map((row) => entryOf(row))
      const last = entries.at(-1)
      return { entries, next: rows.length > query.limit && last !== undefined ? last.id : null }
    },
    close: () => {
      db.close()
    }
  }
}
