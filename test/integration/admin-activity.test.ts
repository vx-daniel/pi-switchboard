/**
 * The record of changes (#434) through the admin UI: an editor's change and each refused write
 * land in it, and `GET /admin/api/activity` reads it back newest first, paged.
 */

import { isRecord } from '@proxy/utils/guards'
import type { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

import { adminApp, adminRequest, type TestRole } from '../fixtures/admin-app'
import {
  type FixtureAgentDir,
  loadFixtureAgentDir,
  offlineProvider,
  writeProxyConfig
} from '../fixtures/agent-dir'

let agentDir: FixtureAgentDir
let app: Hono

beforeAll(async () => {
  agentDir = await loadFixtureAgentDir({
    modelsJson: { providers: { local: offlineProvider('alpha') } }
  })
  app = adminApp()
})

afterAll(() => {
  agentDir.remove()
  vi.unstubAllEnvs()
})

beforeEach(() => {
  writeProxyConfig(agentDir.path, { port: 4141 })
})

/**
 * Reads the newest page of the record.
 *
 * @param query - the query string, if any
 * @returns the response's body
 */
async function activity(query = ''): Promise<unknown> {
  const response = await adminRequest(app, {
    method: 'GET',
    path: `/activity${query}`,
    role: 'viewer'
  })
  return response.json()
}

/**
 * Sends a write to the admin API.
 *
 * @param role - who sends it
 * @param path - the path under `/admin/api`
 * @param body - what is sent
 * @returns the response
 */
function put(role: TestRole, path: string, body: unknown): Promise<Response> {
  return adminRequest(app, { method: 'PUT', path, role, body })
}

describe('the record of changes', () => {
  // Catches an editor's change missing from the record, or recorded without who, what, or the
  // values before and after.
  test("records an editor's change with its values", async () => {
    await put('editor', '/settings/upstreamTimeoutSec', { value: 300 })

    expect(await activity('?limit=1')).toMatchObject({
      entries: [
        {
          actor: 'alice',
          surface: 'web',
          action: 'setting',
          target: 'upstreamTimeoutSec',
          before: '120 s',
          after: '300 s',
          refused: null
        }
      ]
    })
  })

  // Catches a refused write left out: a viewer's, refused before it reaches any route, and an
  // editor's that the route refused, each with its code.
  test('records refused writes with why', async () => {
    await put('viewer', '/settings/stats', { value: false })
    await put('editor', '/settings/port', { value: 70_000 })

    expect(await activity('?limit=2')).toMatchObject({
      entries: [
        {
          actor: 'alice',
          action: 'refused',
          target: 'PUT /admin/api/settings/port',
          refused: 'invalid_value'
        },
        {
          actor: 'bob',
          action: 'refused',
          target: 'PUT /admin/api/settings/stats',
          refused: 'editor_only'
        }
      ]
    })
  })

  // Catches a page that repeats or skips an entry: the next page starts below the last one read.
  test('reads older pages from where the last one ended', async () => {
    for (const project of ['one', 'two', 'three']) {
      await put('editor', `/budgets/${project}`, { week: 1 })
    }
    const first = await activity('?limit=2')
    const next = isRecord(first) && typeof first['next'] === 'number' ? first['next'] : 0
    const second = await activity(`?limit=1&before=${String(next)}`)

    expect(first).toMatchObject({
      entries: [
        { action: 'budget', target: 'three' },
        { action: 'budget', target: 'two' }
      ]
    })
    expect(second).toMatchObject({ entries: [{ action: 'budget', target: 'one' }] })
  })

  // Catches a malformed page request answered with something other than a named refusal.
  test('refuses a limit out of range', async () => {
    expect(await activity('?limit=0')).toMatchObject({ error: { code: 'invalid_query' } })
  })
})
