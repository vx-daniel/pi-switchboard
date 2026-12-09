/**
 * A login's credential health (`src/pi/login-health.ts`, #388): the latest result wins, and a
 * login logged in again starts over.
 */

import {
  clearLoginHealth,
  forgetLoginHealth,
  type LoginHealthChange,
  loginHealth,
  noteCredentialFailure,
  noteCredentialOk,
  noteCredentialReplaced,
  onLoginHealthChange
} from '@proxy/pi/login-health'
import { beforeEach, describe, expect, test } from 'vite-plus/test'

const NOW = 1_800_000_000_000

beforeEach(() => {
  clearLoginHealth()
})

describe('loginHealth', () => {
  // Catches a login stuck failing after it served again (a refresh that recovered, a key put
  // back), or one read working while its newest result is a failure.
  test('the latest result wins, and the other is kept for when it happened', () => {
    noteCredentialFailure('anthropic', 'OAuth refresh failed (HTTP 400)', NOW)
    noteCredentialOk('anthropic', NOW + 1000)

    expect(loginHealth('anthropic')).toEqual({
      status: 'working',
      lastOk: NOW + 1000,
      lastFailure: { at: NOW, reason: 'OAuth refresh failed (HTTP 400)' }
    })

    noteCredentialFailure(
      'anthropic',
      'the provider refused the credential (401 or 403)',
      NOW + 2000
    )
    expect(loginHealth('anthropic')).toMatchObject({ status: 'failing', lastOk: NOW + 1000 })
    expect(loginHealth('anthropic-2')).toEqual({
      status: 'unknown',
      lastOk: undefined,
      lastFailure: undefined
    })
  })

  // Catches a login logged in again in the console still read as failing on the old credential.
  test('a login forgotten (logged in again, or out) starts over', () => {
    noteCredentialFailure('anthropic', 'no credentials configured', NOW)

    forgetLoginHealth('anthropic')

    expect(loginHealth('anthropic').status).toBe('unknown')
  })

  // Catches "failing since" moving with every retry, which would hide how long a login has been
  // dead (#484): it is the first failure after the login last worked, and clears when it works.
  test('failingSince is the first failure since the login last worked', () => {
    noteCredentialOk('anthropic', NOW)
    noteCredentialFailure('anthropic', 'OAuth refresh failed', NOW + 1000)
    noteCredentialFailure('anthropic', 'OAuth refresh failed', NOW + 2000)

    expect(loginHealth('anthropic')).toMatchObject({
      status: 'failing',
      failingSince: NOW + 1000,
      lastFailure: { at: NOW + 2000 }
    })

    noteCredentialOk('anthropic', NOW + 3000)
    noteCredentialFailure('anthropic', 'OAuth refresh failed', NOW + 4000)
    expect(loginHealth('anthropic').failingSince).toBe(NOW + 4000)
  })

  // Catches a collector's incident never closed after a re-login (#484): the sign-in alone tells
  // nothing, the first success after it tells working once.
  test('a login logged in again while failing tells working on its first success', () => {
    const told: LoginHealthChange[] = []
    const unsubscribe = onLoginHealthChange((change) => told.push(change))
    noteCredentialFailure('anthropic-3', 'OAuth refresh failed', NOW)

    noteCredentialReplaced('anthropic-3')
    expect(loginHealth('anthropic-3').status).toBe('unknown')
    noteCredentialOk('anthropic-3', NOW + 1000)
    noteCredentialOk('anthropic-3', NOW + 2000)
    unsubscribe()

    expect(told).toEqual([
      { login: 'anthropic-3', status: 'failing', reason: 'OAuth refresh failed' },
      { login: 'anthropic-3', status: 'working' }
    ])
  })
})
