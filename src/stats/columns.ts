/**
 * Reading the stats file's query rows: a number or a text column, with SQLite's empty results
 * (`null` from a `sum` over no rows) read as nothing, and the upstream call counts a login's and a
 * job's rows both sum.
 *
 * @packageDocumentation
 */

import type { SQLOutputValue } from 'node:sqlite'

/**
 * Reads a number column, `0` when it is null (an empty `sum`).
 *
 * @param row - the row
 * @param column - the column
 * @returns the number
 */
export function numberOf(row: Readonly<Record<string, SQLOutputValue>>, column: string): number {
  const value = row[column]
  if (typeof value === 'number') return value
  return typeof value === 'bigint' ? Number(value) : 0
}

/**
 * Reads a text column, `''` when it is not text.
 *
 * @param row - the row
 * @param column - the column
 * @returns the text
 */
export function textOf(row: Readonly<Record<string, SQLOutputValue>>, column: string): string {
  const value = row[column]
  return typeof value === 'string' ? value : ''
}

/** Upstream calls with their failures, fallbacks, tokens and cost. */
export interface CallCounts {
  /** Upstream calls. */
  readonly attempts: number
  /** Of those, how many failed. */
  readonly failures: number
  /** Times a request moved on from these calls' login and model to the next in its chain. */
  readonly fallbacks: number
  /** Uncached input tokens. */
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly costUsd: number
}

/**
 * Reads a query row's call counts, summed as `attempts`, `failures`, `fallbacks`, `input`,
 * `output`, `cache_read`, `cache_write` and `cost`.
 *
 * @param row - the row
 * @returns the counts
 */
export function callCountsOf(row: Readonly<Record<string, SQLOutputValue>>): CallCounts {
  return {
    attempts: numberOf(row, 'attempts'),
    failures: numberOf(row, 'failures'),
    fallbacks: numberOf(row, 'fallbacks'),
    inputTokens: numberOf(row, 'input'),
    outputTokens: numberOf(row, 'output'),
    cacheReadTokens: numberOf(row, 'cache_read'),
    cacheWriteTokens: numberOf(row, 'cache_write'),
    costUsd: numberOf(row, 'cost')
  }
}
