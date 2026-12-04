import type { Chat } from '@proxy/admin/web/api'
import type { RequestRow } from '@proxy/admin/web/request-rows'
import { csvCell, requestsCsv } from '@proxy/admin/web/requests-csv'
import { describe, expect, test } from 'vite-plus/test'

const STARTED = Date.UTC(2026, 11, 4, 9, 30)

/** A chat that fell back from a rate-limited login to a second one, which answered. */
const FALLBACK_CHAT: Chat = {
  requestId: 'req-1',
  alias: 'main',
  model: 'anthropic/claude-haiku-5-5',
  attempt: 2,
  stream: false,
  project: 'billing',
  startedAt: STARTED,
  attempts: [
    {
      model: 'anthropic/claude-haiku-5-5',
      login: 'anthropic',
      outcome: 'failed',
      failure: 'rate_limit',
      at: STARTED,
      durationMs: 120
    },
    {
      model: 'anthropic/claude-haiku-5-5',
      login: 'anthropic-2',
      outcome: 'served',
      at: STARTED + 130,
      durationMs: 900,
      reasoningEffort: 'low'
    }
  ],
  usage: {
    inputTokens: 1200,
    outputTokens: 80,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0.0021
  },
  outcome: 'ok',
  endedAt: STARTED + 1030
}

/**
 * A request row for a chat, as the Requests page builds it.
 *
 * @param chat - the chat, or `undefined` for a request that was not one
 * @returns the row
 */
function rowOf(chat: Chat | undefined): RequestRow {
  return {
    kind: 'request',
    key: 'request-1',
    at: STARTED,
    request: {
      sequence: 1,
      requestId: 'req-1',
      method: 'POST',
      path: '/v1/chat/completions',
      startedAt: STARTED,
      status: 200,
      endedAt: STARTED + 1030
    },
    chat,
    elapsedMs: 1030
  }
}

describe('the Requests CSV cells', () => {
  // Catches a formula-looking cell exported raw: a spreadsheet would run `=HYPERLINK(...)`.
  test('prefixes a cell that starts with a formula character', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`)
  })

  // Catches one of the other formula starters (+, -, @) passed through unescaped.
  test('prefixes a cell that starts with +, - or @', () => {
    expect(csvCell('+1')).toBe("'+1")
    expect(csvCell('-1')).toBe("'-1")
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)")
  })

  // Catches a tab or a carriage return at the start passed through, which spreadsheets also parse.
  test('prefixes a cell that starts with a tab or a carriage return', () => {
    expect(csvCell('\tcmd')).toBe("'\tcmd")
    expect(csvCell('\rcmd')).toBe(`"'\rcmd"`)
  })

  // Catches a comma, a quote or a line break in a cell splitting the row, or a quote left
  // undoubled, which ends the cell early.
  test('quotes a cell with a comma, a quote or a line break, doubling its quotes', () => {
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('one\ntwo')).toBe('"one\ntwo"')
  })

  // Catches a plain value getting quotes it does not need, which changes what a reader sees.
  test('leaves a plain value as it is, and an absent one empty', () => {
    expect(csvCell('anthropic-2')).toBe('anthropic-2')
    expect(csvCell(undefined)).toBe('')
    expect(csvCell(null)).toBe('')
    expect(csvCell(0.0021)).toBe('0.0021')
  })
})

describe('the Requests CSV export', () => {
  // Catches the export dropping the fallback's login or failure class, which the page shows.
  test('writes the request metadata of a fallback chat, one line under the header', () => {
    const [header, line, ...rest] = requestsCsv([rowOf(FALLBACK_CHAT)]).split('\n')
    expect(header).toBe(
      'time,request,status,took_ms,outcome,alias,model,login,attempts,failure,project,input_tokens,output_tokens,cost_usd,reasoning_effort'
    )
    expect(line).toBe(
      `2026-12-04T09:30:00.000Z,POST /v1/chat/completions,200,1030,ok,main,anthropic/claude-haiku-5-5,anthropic-2,2,,billing,1200,80,0.0021,low`
    )
    expect(rest).toEqual([])
  })

  // Catches an alias or project that is text the operator named (a formula) exported as a live
  // formula, and a request that was not a chat exported with a made-up chat.
  test('escapes a formula-looking alias, and leaves a non-chat request empty past its status', () => {
    const hostile = requestsCsv([rowOf({ ...FALLBACK_CHAT, alias: '=cmd|x' }), rowOf(undefined)])
    const [, chatLine, plainLine] = hostile.split('\n')
    expect(chatLine).toContain(",'=cmd|x,")
    expect(plainLine).toBe(
      `2026-12-04T09:30:00.000Z,POST /v1/chat/completions,200,1030${','.repeat(11)}`
    )
  })
})
