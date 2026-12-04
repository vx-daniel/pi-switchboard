/**
 * The activity store (#434): one SQLite file in the proxy's directory recording the changes people
 * make to the proxy, from the admin UI and from the console, refused ones included, kept
 * {@link ACTIVITY_DAYS} days.
 *
 * @remarks
 * Each entry says when, who (a GitHub login, or `console`), from where, what and on what, and the
 * value before and after as the Settings view shows values, so it never holds a credential: a
 * token change records that it changed, never the token. The console and a proxy beside it may
 * share the file: it is in WAL mode, and a write waits up to {@link BUSY_TIMEOUT_MS} for the
 * other's lock. Writes are made by people, so they are few; each one prunes what is past keeping.
 *
 * @packageDocumentation
 */

import { DatabaseSync } from 'node:sqlite'

import { MS_PER_DAY } from '@proxy/utils/time'
import * as z from 'zod'

/** How many days an entry is kept. */
export const ACTIVITY_DAYS = 90
/** An entry's lifetime, in milliseconds. */
const KEEP_MS = ACTIVITY_DAYS * MS_PER_DAY
/** How long a write waits for another process's lock, in milliseconds. */
const BUSY_TIMEOUT_MS = 1000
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
export type ActivitySurface = 'web' | 'console'

/** One change a person made, or tried to. */
export interface ActivityChange {
  /** Who: a GitHub login, or `console` for the terminal console. */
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
   * Records a change, and prunes what is past keeping.
   *
   * @param change - the change
   * @param now - the time, in milliseconds since the epoch
   */
  record(change: ActivityChange, now: number): void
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

/** A row, as SQLite gives it. */
const RowSchema = z.object({
  id: z.number(),
  at: z.number(),
  actor: z.string().trim(),
  surface: z.enum(['web', 'console']),
  action: z.string().trim(),
  target: z.string().trim(),
  before: z.string().trim().nullable(),
  after: z.string().trim().nullable(),
  refused: z.string().trim().nullable()
})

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
  return {
    record: (change, now) => {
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
    },
    page: (query) => {
      // One more than asked says whether there is a next page.
      const rows =
        query.before === undefined
          ? newest.all(query.limit + 1)
          : older.all(query.before, query.limit + 1)
      const entries = rows.slice(0, query.limit).map((row) => RowSchema.parse(row))
      const last = entries.at(-1)
      return { entries, next: rows.length > query.limit && last !== undefined ? last.id : null }
    },
    close: () => {
      db.close()
    }
  }
}
