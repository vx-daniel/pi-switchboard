/**
 * The Requests page's CSV export (#440): the request rows the page shows, as metadata only, never
 * message content. A cell that a spreadsheet would read as a formula is prefixed with `'` (the
 * OWASP escape the mock's `csvCell` uses), and a cell with a comma, a quote or a line break is
 * quoted.
 *
 * @packageDocumentation
 */

import type { Chat } from '@proxy/admin/web/api'
import { failureOf, servingLogin } from '@proxy/admin/web/request-filter'
import type { RequestRow } from '@proxy/admin/web/request-rows'

/** The cell values that a spreadsheet reads as a formula, or as a field it might execute. */
const FORMULA_START = /^[=+\-@\t\r]/u
/** The characters that need a cell to be quoted. */
const NEEDS_QUOTES = /[",\n\r]/u
/** How long the download's object URL lives, so the browser can start the download first. */
const REVOKE_AFTER_MS = 4000
/** The columns of the export, in order. */
const CSV_COLUMNS = [
  'time',
  'request',
  'status',
  'took_ms',
  'outcome',
  'alias',
  'model',
  'login',
  'attempts',
  'failure',
  'project',
  'input_tokens',
  'output_tokens',
  'cost_usd',
  'reasoning_effort'
] as const

/** How many of the export's columns a chat fills: the ones after the request's four. */
const CHAT_CELL_COUNT = 11

/** A value a CSV cell can hold. */
type CellValue = string | number | null | undefined

/**
 * Escapes one cell: a formula-looking value gets a leading `'`, and a value with a comma, a quote
 * or a line break is quoted with its quotes doubled.
 *
 * @param value - the value; `null` and `undefined` are empty
 * @returns the cell's text
 */
export function csvCell(value: CellValue): string {
  const text = value === undefined || value === null ? '' : String(value)
  const safe = FORMULA_START.test(text) ? `'${text}` : text
  return NEEDS_QUOTES.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

/**
 * The cells of a request: its time, route and status, and how long it took.
 *
 * @param row - the request row
 * @returns the cells, the first four of {@link CSV_COLUMNS}
 */
function requestCells(row: RequestRow): CellValue[] {
  const { request } = row
  return [
    new Date(row.at).toISOString(),
    `${request.method} ${request.path}`,
    request.status,
    Math.round(row.elapsedMs)
  ]
}

/**
 * The cells of the chat behind a request: its outcome, route, tokens and cost, or none for a
 * request that was not a chat.
 *
 * @param chat - the chat, or `undefined`
 * @returns the cells, the rest of {@link CSV_COLUMNS}
 */
function chatCells(chat: Chat | undefined): CellValue[] {
  if (chat === undefined) return Array.from({ length: CHAT_CELL_COUNT }, () => undefined)
  const served = chat.attempts.find((attempt) => attempt.outcome === 'served')
  return [
    chat.outcome,
    chat.alias ?? undefined,
    chat.model,
    servingLogin(chat),
    chat.attempts.length,
    failureOf(chat),
    chat.project ?? undefined,
    chat.usage?.inputTokens,
    chat.usage?.outputTokens,
    chat.usage?.costUsd,
    served?.reasoningEffort ?? undefined
  ]
}

/**
 * Builds the export: a header line and one line per request row.
 *
 * @param rows - the request rows the page shows, newest first
 * @returns the CSV text, lines joined by line breaks
 */
export function requestsCsv(rows: readonly RequestRow[]): string {
  const header: CellValue[] = [...CSV_COLUMNS]
  const lines: CellValue[][] = [
    header,
    ...rows.map((row) => [...requestCells(row), ...chatCells(row.chat)])
  ]
  return lines.map((cells) => cells.map(csvCell).join(',')).join('\n')
}

/**
 * Downloads a CSV file the page built, as the mock's `downloadCSV` does.
 *
 * @param filename - the file's name
 * @param body - the CSV text
 */
export function downloadCsv(filename: string, body: string): void {
  const url = URL.createObjectURL(new Blob([body], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => {
    URL.revokeObjectURL(url)
  }, REVOKE_AFTER_MS)
}
