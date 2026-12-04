/**
 * `X-Switchboard-Project` (#366) and `X-Switchboard-Job` (#403) end to end: with proxy auth on, a
 * valid label reaches the finished request and the route events the stats record, and never the
 * provider; an invalid one is a 400 naming the header; with auth off the labels are ignored and
 * the request still served.
 */

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { ServerConfig } from '@proxy/config/env'
import { finishedRequests } from '@proxy/server/active-requests'
import { createApp } from '@proxy/server/app'
import { onRouteTotalsChange, type RouteEvent } from '@proxy/server/route-totals'
import { fileConfigReader } from '@proxy/server/routes'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vite-plus/test'

import { type FixtureAgentDir, loadFixtureAgentDir } from '../fixtures/agent-dir'
import {
  chunk,
  type MockProvider,
  sse,
  startMockProvider,
  textChunks
} from '../fixtures/mock-provider'
import { testConfig } from '../helpers'

const MOCK_KEY = 'notarealsecret-mock-provider-key'
const TOKEN = 'notarealsecret-proxy-token'

let mock: MockProvider
let agentDir: FixtureAgentDir

beforeAll(async () => {
  mock = await startMockProvider({ 'answer-mock': sse([...textChunks('ok'), chunk({}, 'stop')]) })
  agentDir = await loadFixtureAgentDir({
    modelsJson: {
      providers: {
        alpha: {
          baseUrl: `${mock.origin}/v1`,
          api: 'openai-completions',
          apiKey: MOCK_KEY,
          models: [{ id: 'answer-mock' }]
        }
      }
    }
  })
  writeFileSync(join(agentDir.path, 'proxy-config.json'), JSON.stringify({ port: 4141 }))
})

afterAll(async () => {
  vi.unstubAllEnvs()
  await mock.close()
  agentDir.remove()
})

/** A j5 job key: a repository, then j5's sort key with a commit hash. */
const JOB = 'Viaanix/number-5:JOB#build#build#613#0a98b1a3c2'
/** A project label. */
const PROJECT = 'vx-daniel/pi-switchboard'

/**
 * Sends one chat request, as the client with label headers.
 *
 * @param auth - whether the proxy asks for a token (the request then sends it)
 * @param labels - the label headers, by name
 * @param requestId - the client's request ID, to find the request among those finished
 * @returns the response
 */
async function chat(
  auth: boolean,
  labels: Readonly<Record<string, string>>,
  requestId: string
): Promise<Response> {
  const config: ServerConfig = {
    ...testConfig(),
    proxyAuth: auth ? { kind: 'token', token: TOKEN } : { kind: 'off' }
  }
  return createApp(config, fileConfigReader).request('/v1/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...labels,
      'x-client-request-id': requestId,
      ...(auth ? { authorization: `Bearer ${TOKEN}` } : {})
    },
    body: JSON.stringify({
      model: 'alpha/answer-mock',
      messages: [{ role: 'user', content: 'Hi' }]
    })
  })
}

/**
 * Finds a finished request's labels by the proxy's request ID the response named.
 *
 * @param response - the response
 * @returns the project and job it was counted under; `undefined` when it isn't among those
 *   finished
 */
function labelsOf(response: Response): { project: string | null; job: string | null } | undefined {
  const requestId = response.headers.get('x-request-id')
  const finished = finishedRequests().find((request) => request.requestId === requestId)
  return finished === undefined ? undefined : { project: finished.project, job: finished.job }
}

describe('the project and job headers', () => {
  // Catches a label lost before the stats see it, or sent on to the provider: the finished request
  // and every route event of its attempts carry what the client sent, and the upstream call
  // carries neither header.
  test('with proxy auth on, labels reach the request and its route events, not the provider', async () => {
    const events: RouteEvent[] = []
    const stop = onRouteTotalsChange((event) => events.push(event))
    const before = mock.requests.length

    const response = await chat(
      true,
      { 'x-switchboard-project': PROJECT, 'x-switchboard-job': JOB },
      'labelled'
    )
    await response.text()
    stop()

    const keyed = events.flatMap((event) =>
      event.kind === 'cleared' ? [] : [[event.key.project, event.key.job]]
    )
    const upstream = mock.requests.slice(before).map((request) => Object.keys(request.headers))
    expect({
      status: response.status,
      labels: labelsOf(response),
      keyed:
        keyed.length > 0 && keyed.every(([project, job]) => project === PROJECT && job === JOB),
      upstream: upstream.flat().filter((header) => header.startsWith('x-switchboard-'))
    }).toEqual({
      status: 200,
      labels: { project: PROJECT, job: JOB },
      keyed: true,
      upstream: []
    })
  })

  // Catches a label that isn't one cut, cleaned or silently dropped: it is refused, naming the
  // header, before the model is called.
  test.each([
    ['X-Switchboard-Project', ''],
    ['X-Switchboard-Project', '-leading-dash'],
    ['X-Switchboard-Project', 'has space'],
    ['X-Switchboard-Project', 'x'.repeat(65)],
    ['X-Switchboard-Job', ''],
    ['X-Switchboard-Job', '#leading-hash'],
    ['X-Switchboard-Job', 'has space'],
    ['X-Switchboard-Job', 'x'.repeat(257)]
  ])('with proxy auth on, %s refuses %j', async (header, label) => {
    const response = await chat(true, { [header]: label }, 'invalid')

    expect({ status: response.status, names: (await response.text()).includes(header) }).toEqual({
      status: 400,
      names: true
    })
  })

  // Catches a label trusted without a token, where any client could claim any project or job, or
  // the request refused for a header the proxy is ignoring.
  test('with proxy auth off, the labels are ignored and the request served', async () => {
    const response = await chat(
      false,
      { 'x-switchboard-project': 'has space', 'x-switchboard-job': JOB },
      'ignored'
    )
    await response.text()

    expect({ status: response.status, labels: labelsOf(response) }).toEqual({
      status: 200,
      labels: { project: null, job: null }
    })
  })
})
