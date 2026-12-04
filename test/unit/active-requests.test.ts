import {
  type ActiveRequest,
  activeRequests,
  beginActiveRequest,
  FINISHED_KEPT,
  finishedRequests,
  loginTraffic,
  recordRejectedRequest,
  REJECTED_KEPT,
  type RequestAttempt,
  requestOutcome
} from '@proxy/server/active-requests'
import { describe, expect, test } from 'vite-plus/test'

describe('the finished requests kept for the console', () => {
  // Catches memory that grows with every request a long-running proxy serves, or the newest
  // request dropped instead of the oldest.
  test('keeps the newest, up to the limit, newest first', () => {
    for (let requestIndex = 0; requestIndex <= FINISHED_KEPT; requestIndex += 1) {
      beginActiveRequest({
        requestId: `req-${String(requestIndex)}`,
        alias: null,
        model: 'alpha/model',
        stream: false,
        promptCacheKey: false,
        project: undefined,
        job: undefined
      }).end('ok')
    }

    const kept = finishedRequests()
    expect(kept).toHaveLength(FINISHED_KEPT)
    expect(kept[0]?.requestId).toBe(`req-${String(FINISHED_KEPT)}`)
    expect(kept.at(-1)?.requestId).toBe('req-1')
  })

  // Catches a request counted twice when both its stream and the dispatch end it.
  test('records a request once, however many times it is ended', () => {
    const before = finishedRequests()[0]
    const handle = beginActiveRequest({
      requestId: 'once',
      alias: null,
      model: 'alpha/model',
      stream: true,
      promptCacheKey: false,
      project: undefined,
      job: undefined
    })
    handle.streaming()
    handle.settled('ok')
    expect(finishedRequests()[0]).toBe(before)
    handle.end('failed')
    handle.settled('ok')

    expect(finishedRequests().filter((request) => request.requestId === 'once')).toEqual([
      expect.objectContaining({ outcome: 'failed' })
    ])
  })

  // Catches a streamed request left in ACTIVE for good when its relay never started: the dispatch
  // returning must end it, as it does a plain request.
  test('ends a streamed request whose relay never started when the dispatch returns', () => {
    const handle = beginActiveRequest({
      requestId: 'never-relayed',
      alias: null,
      model: 'alpha/model',
      stream: true,
      promptCacheKey: false,
      project: undefined,
      job: undefined
    })
    handle.settled('failed')

    expect(activeRequests()).toEqual([])
    expect(finishedRequests()[0]).toEqual(
      expect.objectContaining({ requestId: 'never-relayed', outcome: 'failed' })
    )
  })

  // Catches a flood of rejected requests (anyone who can reach the port can send them, no token
  // needed) pushing out the requests that reached a model, or growing without bound.
  test('keeps rejected requests apart, up to their own limit, newest first among all', () => {
    const served = beginActiveRequest({
      requestId: 'served',
      alias: null,
      model: 'alpha/model',
      stream: false,
      promptCacheKey: false,
      project: undefined,
      job: undefined
    })
    served.end('ok')
    for (let requestIndex = 0; requestIndex <= REJECTED_KEPT * 2; requestIndex += 1) {
      recordRejectedRequest({
        requestId: `junk-${String(requestIndex)}`,
        model: undefined,
        status: 401,
        startedAt: 0
      })
    }

    const kept = finishedRequests()
    expect(kept.filter((request) => request.outcome === 'rejected')).toHaveLength(REJECTED_KEPT)
    expect(kept[0]?.requestId).toBe(`junk-${String(REJECTED_KEPT * 2)}`)
    expect(kept.some((request) => request.requestId === 'served')).toBe(true)
  })

  // Catches a client that left counted as a failure, which would make a healthy upstream look
  // broken.
  test('names a client that left whatever its answer was', () => {
    const left = AbortSignal.abort()

    expect(requestOutcome(true, left)).toBe('left')
    expect(requestOutcome(false, left)).toBe('left')
    expect(requestOutcome(true, undefined)).toBe('failed')
    expect(requestOutcome(false, new AbortController().signal)).toBe('ok')
  })
})

/**
 * A request whose route took these steps.
 *
 * @param attempts - its route's steps
 * @returns the request
 */
function routed(attempts: readonly RequestAttempt[]): ActiveRequest {
  return {
    requestId: 'r',
    alias: 'coding',
    model: 'alpha/model',
    attempt: attempts.length,
    stream: false,
    promptCacheKey: false,
    project: null,
    job: null,
    startedAt: 0,
    firstEventAt: undefined,
    attempts,
    usage: undefined
  }
}

describe("each login's traffic, from the requests in memory (#435)", () => {
  // Catches the Accounts columns counting a skip as a call (a login passed over while it cools
  // down would look busy and failing), counting only the requests a login answered, or showing an
  // older failure as the latest when requests come in any order.
  test('counts calls, not skips, and keeps the latest failure', () => {
    const traffic = loginTraffic([
      routed([
        { model: 'alpha/model', login: 'alpha', outcome: 'failed', failure: 'rate_limit', at: 300 },
        { model: 'alpha/model', login: 'alpha-2', outcome: 'served', at: 310 }
      ]),
      routed([
        {
          model: 'alpha/model',
          login: 'alpha',
          outcome: 'skipped',
          failure: 'rate_limit',
          at: 400
        },
        { model: 'alpha/model', login: 'alpha-2', outcome: 'served', at: 410 }
      ]),
      routed([
        { model: 'alpha/model', login: 'alpha', outcome: 'failed', failure: 'auth', at: 100 }
      ])
    ])

    expect(traffic.get('alpha')).toEqual({
      served: 0,
      tried: 2,
      lastUsedAt: 300,
      lastFailure: { at: 300, failure: 'rate_limit' }
    })
    expect(traffic.get('alpha-2')).toEqual({
      served: 2,
      tried: 2,
      lastUsedAt: 410,
      lastFailure: null
    })
  })

  // Catches a login only ever passed over reported as used, and a failure with no class (a 400)
  // left out of "last error".
  test('leaves out a login only passed over, and keeps a failure with no class', () => {
    const traffic = loginTraffic([
      routed([
        { model: 'alpha/model', login: 'alpha', outcome: 'skipped', failure: 'quota', at: 50 },
        { model: 'beta/model', login: 'beta', outcome: 'failed', at: 60 }
      ])
    ])

    expect(traffic.has('alpha')).toBe(false)
    expect(traffic.get('beta')?.lastFailure).toEqual({ at: 60, failure: null })
  })

  // Catches a credential check counted as a call (#449 review): nothing was sent, so it is no
  // call and no last use. A credential pi can't resolve is the login's failure; an unreachable
  // shared store is no verdict on the login, and must not mark it failing during an outage.
  test('counts a refused credential as a failure, not a call, and an unreachable store as nothing', () => {
    const traffic = loginTraffic([
      routed([
        { model: 'alpha/model', login: 'alpha', outcome: 'refused', failure: 'auth', at: 70 },
        { model: 'beta/model', login: 'beta', outcome: 'refused', failure: 'unavailable', at: 71 },
        { model: 'gamma/model', login: 'gamma', outcome: 'served', at: 72 }
      ])
    ])

    expect(traffic.get('alpha')).toEqual({
      served: 0,
      tried: 0,
      lastUsedAt: null,
      lastFailure: { at: 70, failure: 'auth' }
    })
    expect(traffic.has('beta')).toBe(false)
    expect(traffic.get('gamma')?.tried).toBe(1)
  })
})
