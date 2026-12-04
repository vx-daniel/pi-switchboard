/**
 * The stats file's jobs (#403): per minute, each job's upstream calls by the login that served
 * them and the model, with failures, 429s, fallbacks, tokens and cost, for
 * `GET /v1/switchboard/jobs/{job}/usage`.
 *
 * @remarks
 * A job is the key a request sent in `X-Switchboard-Job`, read only with proxy auth on; a request
 * without one is in no job row. The recorder bounds how many distinct jobs a minute adds
 * ({@link OTHER_JOB}), so a client can't grow the table without limit. Every count comes from the
 * route events, one per upstream call, so a job's retries across logins show as rows of their own.
 *
 * @packageDocumentation
 */

import type { DatabaseSync, StatementSync } from 'node:sqlite'

import { numberOf, textOf } from '@proxy/stats/columns'

/** What requests past the recorder's cap of distinct jobs a minute are filed under. */
export const OTHER_JOB = '(other)'

/** The jobs table, as a new file gets it and as migration 3 → 4 adds it. */
export const JOB_TABLE = `
CREATE TABLE IF NOT EXISTS job_minutes (
  minute INTEGER NOT NULL,
  job TEXT NOT NULL,
  login TEXT NOT NULL,
  model TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  failures INTEGER NOT NULL,
  rate_limited INTEGER NOT NULL,
  fallbacks INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL,
  cost_usd REAL NOT NULL,
  PRIMARY KEY (minute, job, login, model)
) WITHOUT ROWID;
`

/** Adds a batch row to `job_minutes`, or to the row already there. */
export const UPSERT_JOB = `
INSERT INTO job_minutes (minute, job, login, model, attempts, failures, rate_limited, fallbacks,
  input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (minute, job, login, model) DO UPDATE SET
  attempts = attempts + excluded.attempts,
  failures = failures + excluded.failures,
  rate_limited = rate_limited + excluded.rate_limited,
  fallbacks = fallbacks + excluded.fallbacks,
  input_tokens = input_tokens + excluded.input_tokens,
  output_tokens = output_tokens + excluded.output_tokens,
  cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
  cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens,
  cost_usd = cost_usd + excluded.cost_usd`

/** A job's numbers on one login and model. */
export interface JobLoginStats {
  /** The login that served the calls: the served model's provider ID, such as `anthropic-2`. */
  readonly login: string
  /** The served model's canonical `provider/model-id`. */
  readonly model: string
  /** Upstream calls. */
  readonly attempts: number
  /** Of those, how many failed. */
  readonly failures: number
  /** Of the failures, how many were rate limits (`rate_limit`: a 429 or a usage limit). */
  readonly rateLimited: number
  /** Times a request moved on from this login and model to the next in its chain. */
  readonly fallbacks: number
  /** Uncached input tokens. */
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly costUsd: number
}

/** One minute of one job on one login and model. */
export interface JobMinute extends JobLoginStats {
  readonly minute: number
  readonly job: string
}

/** One job's numbers over everything the stats keep. */
export interface JobUsage {
  readonly job: string
  /** The first minute the job has a row in. */
  readonly firstMinute: number
  /** The last minute the job has a row in. */
  readonly lastMinute: number
  /** Its numbers by login, then model. */
  readonly logins: readonly JobLoginStats[]
}

/**
 * Writes a batch's job rows.
 *
 * @param upsert - the prepared statement
 * @param rows - the rows
 */
export function writeJobRows(upsert: StatementSync, rows: readonly JobMinute[]): void {
  for (const row of rows) {
    upsert.run(
      row.minute,
      row.job,
      row.login,
      row.model,
      row.attempts,
      row.failures,
      row.rateLimited,
      row.fallbacks,
      row.inputTokens,
      row.outputTokens,
      row.cacheReadTokens,
      row.cacheWriteTokens,
      row.costUsd
    )
  }
}

/**
 * Adds up one job's numbers by login and model, over every minute kept.
 *
 * @param db - the database
 * @param job - the job key
 * @returns the job's usage, or `undefined` when it has no rows
 */
export function jobUsageOf(db: DatabaseSync, job: string): JobUsage | undefined {
  const rows = db
    .prepare(
      `SELECT login, model, min(minute) AS first_minute, max(minute) AS last_minute,
        sum(attempts) AS attempts, sum(failures) AS failures, sum(rate_limited) AS rate_limited,
        sum(fallbacks) AS fallbacks, sum(input_tokens) AS input, sum(output_tokens) AS output,
        sum(cache_read_tokens) AS cache_read, sum(cache_write_tokens) AS cache_write,
        sum(cost_usd) AS cost
      FROM job_minutes WHERE job = ?
      GROUP BY login, model ORDER BY login, model`
    )
    .all(job)
  if (rows.length === 0) return undefined
  return {
    job,
    firstMinute: Math.min(...rows.map((row) => numberOf(row, 'first_minute'))),
    lastMinute: Math.max(...rows.map((row) => numberOf(row, 'last_minute'))),
    logins: rows.map((row) => ({
      login: textOf(row, 'login'),
      model: textOf(row, 'model'),
      attempts: numberOf(row, 'attempts'),
      failures: numberOf(row, 'failures'),
      rateLimited: numberOf(row, 'rate_limited'),
      fallbacks: numberOf(row, 'fallbacks'),
      inputTokens: numberOf(row, 'input'),
      outputTokens: numberOf(row, 'output'),
      cacheReadTokens: numberOf(row, 'cache_read'),
      cacheWriteTokens: numberOf(row, 'cache_write'),
      costUsd: numberOf(row, 'cost')
    }))
  }
}
