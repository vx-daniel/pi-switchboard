/**
 * The admin UI's API (#367): who is signed in, the pages' data, and an editor's changes, under
 * `/admin/api/` on the admin listener. Every route needs a session; every write, an editor's.
 *
 * @remarks
 * A request without a valid session cookie is answered `401` before any route runs, so an unknown
 * path tells nobody signed out what exists. The Requests page follows `/admin/api/requests/stream`,
 * a server-sent event stream of the same snapshot `/admin/api/requests` answers, sent at most
 * twice a second while the requests change, with a comment every 15 seconds to keep proxies from
 * closing it.
 *
 * @packageDocumentation
 */

import { ServerResponse } from 'node:http'

import { addActivity, recordIfRefused, recordRefusal } from '@proxy/admin/activity-api'
import { aliasDryRun } from '@proxy/admin/alias-dry-run'
import { AliasBodySchema, changeAlias, removeAlias } from '@proxy/admin/aliases'
import { notFound, type Refusal, type ReloadAnswer } from '@proxy/admin/answers'
import { readBudgets, setBudget } from '@proxy/admin/budgets'
import {
  answerLoginAgain,
  cancelLoginAgain,
  loginNotAllowed,
  readLoginAgain,
  revokeLoginAgain,
  startLoginAgain
} from '@proxy/admin/login-again'
import { testLogin } from '@proxy/admin/login-test'
import {
  endCooldowns,
  type LoginChange,
  pauseLoginFor,
  setLoginDisabled,
  setLoginLabel,
  setLoginOrder
} from '@proxy/admin/logins'
import { addOverview } from '@proxy/admin/overview'
import { issueProxyToken, turnOffProxyAuth } from '@proxy/admin/proxy-token'
import {
  accountsSnapshot,
  type AdminServerFacts,
  doctorSnapshot,
  modelsSnapshot,
  readExposure,
  requestsSnapshot
} from '@proxy/admin/reads'
import type { AdminRole } from '@proxy/admin/roles'
import { changeSetting, settingsSnapshot } from '@proxy/admin/settings'
import { statusSnapshot } from '@proxy/admin/status'
import { BudgetSchema } from '@proxy/config/projects'
import { proxyLogger } from '@proxy/logging'
import type { ModelExposureResult } from '@proxy/openai/model-exposure'
import { onActiveRequestsChange } from '@proxy/server/active-requests'
import { onConsoleEventsChange } from '@proxy/server/console-events'
import { onHttpRequestsChange } from '@proxy/server/http-requests'
import {
  HTTP_BAD_REQUEST,
  HTTP_FORBIDDEN,
  HTTP_OK,
  HTTP_SERVICE_UNAVAILABLE,
  HTTP_UNAUTHORIZED
} from '@proxy/server/http-status'
import { fileConfigReader } from '@proxy/server/routes'
import { createUsageAnswer } from '@proxy/server/usage'
import { isStatsWindow, type StatsWindow } from '@proxy/stats/windows'
import { errorMessage, isRecord } from '@proxy/utils/guards'
import { type Context, Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import * as z from 'zod'

/** Logger for the admin UI's reads. */
const adminLogger = proxyLogger('admin')
/** Logger for the changes operators make, and those refused (#383). */
const auditLogger = proxyLogger('admin', 'audit')

/** How often a changed snapshot is sent at most, in milliseconds. */
const STREAM_FLUSH_MS = 500
/** How often an idle stream sends a comment, in milliseconds. */
const STREAM_HEARTBEAT_MS = 15_000

/** A signed-in operator. */
export interface AdminSession {
  readonly login: string
  readonly id: number
  readonly role: AdminRole
  /** The listed team that admitted the operator at sign-in; `null` when their login did. */
  readonly team: string | null
}

/** What the API reads with. */
export interface AdminApiDeps {
  /**
   * Opens the session a request's cookies carry.
   *
   * @param cookieHeader - the request's `Cookie` header, or `undefined` when it sent none
   * @returns the operator, or `undefined` when there is no valid session
   */
  readonly sessionOf: (cookieHeader: string | undefined) => AdminSession | undefined
  /** The API listener's settings, for the doctor and the stats. */
  readonly server: AdminServerFacts
  /** The time, in milliseconds since the epoch. */
  readonly now: () => number
  /**
   * Reloads the proxy in place (#429), for an editor; refused, and nothing changed, when the new
   * config can't be applied.
   *
   * @param login - the editor who asked
   * @returns the answer
   */
  readonly reload?: ((login: string) => Promise<ReloadAnswer>) | undefined
}

/** The API's Hono env: the session the middleware found. */
interface AdminApiEnv {
  readonly Variables: { readonly session: AdminSession }
}

/** The answer to a request without a session. */
const NOT_SIGNED_IN = {
  error: { code: 'not_signed_in', message: 'Sign in at /admin/auth/sign-in' }
} as const

/** The answer to a `window` that is no window. */
const BAD_WINDOW = {
  error: { code: 'invalid_window', message: '`window` must be `today`, `week` or `all`' }
} as const

/**
 * Reads the `window` query value: `today` when absent, `undefined` when it is no window.
 *
 * @param value - the query value
 * @returns the window, or `undefined` when it is not one
 */
function windowOf(value: string | undefined): StatsWindow | undefined {
  const asked = value ?? 'today'
  return isStatsWindow(asked) ? asked : undefined
}

/**
 * Adds the requests routes: the snapshot, and the stream that sends it again on each change.
 *
 * @remarks
 * A stream checks its session again on every flush (#385 review), whether anything changed or
 * only heartbeats flow: one signed out, expired or no longer admitted by the lists is closed
 * within {@link STREAM_FLUSH_MS}, as a new request would be refused.
 *
 * @param api - the API app
 * @param deps - what the API reads with: the session check
 */
function addRequests(api: Hono<AdminApiEnv>, deps: AdminApiDeps): void {
  api.get('/requests', (context) => context.json(requestsSnapshot()))
  api.get('/requests/stream', (context) =>
    streamSSE(context, async (stream) => {
      const cookie = context.req.header('cookie')
      let changed = true
      const mark = (): void => {
        changed = true
      }
      const unsubscribe = [
        onHttpRequestsChange(mark),
        onActiveRequestsChange(mark),
        onConsoleEventsChange(mark)
      ]
      let close = (): void => undefined
      // The executor form: `Promise.withResolvers` is past this project's TypeScript lib.
      const closed = new Promise<void>((resolve) => {
        close = resolve
      })
      const flush = setInterval(() => {
        if (deps.sessionOf(cookie) === undefined) {
          close()
          return
        }
        if (!changed) return
        changed = false
        stream
          .writeSSE({ event: 'requests', data: JSON.stringify(requestsSnapshot()) })
          .catch(close)
      }, STREAM_FLUSH_MS)
      const heartbeat = setInterval(() => {
        stream.write(': heartbeat\n\n').catch(close)
      }, STREAM_HEARTBEAT_MS)
      stream.onAbort(close)
      await closed
      clearInterval(flush)
      clearInterval(heartbeat)
      for (const stop of unsubscribe) stop()
    })
  )
}

/**
 * Adds the page routes: accounts, models, stats and the doctor.
 *
 * @param api - the API app
 * @param deps - what the API reads with
 */
function addPages(api: Hono<AdminApiEnv>, deps: AdminApiDeps): void {
  const usage = createUsageAnswer(deps.server.running.statsEnabled)

  api.get('/accounts', async (context) => context.json(await accountsSnapshot(deps.now())))

  api.get('/models', modelsAnswer)

  api.get('/stats', (context) => {
    const answer = usage(context.req.query('window'), deps.now())
    return context.json(answer.body, answer.status)
  })

  api.get('/status', async (context) => {
    const now = deps.now()
    const today = usage('today', now)
    const cost =
      today.status === HTTP_OK
        ? today.body.models.reduce((total, model) => total + model.cost_usd, 0)
        : null
    return context.json(await statusSnapshot(deps.server, cost, now))
  })

  api.get('/doctor', async (context) => {
    const window = windowOf(context.req.query('window'))
    if (window === undefined) return context.json(BAD_WINDOW, HTTP_BAD_REQUEST)
    return context.json(await doctorSnapshot(deps.server, window, deps.now()))
  })
}

/** What a settings write sends: the new value, and whether a confirmation was given. */
const SettingBodySchema = z.object({
  value: z.unknown(),
  confirm: z.boolean().optional()
})

/** What disabling or enabling a login sends. */
const DisabledBodySchema = z
  .object({
    disabled: z.boolean(),
    confirm: z.boolean().optional()
  })
  .strict()

/** What labelling a login sends; an empty label removes it. */
const LabelBodySchema = z.object({ label: z.string().trim() }).strict()

/** What pausing a login sends: its length in minutes, 15, 60 or 240 (#432). */
const PauseBodySchema = z.object({ minutes: z.number() }).strict()

/** What ordering a provider's logins sends: every one of its logins, first called first. */
const OrderBodySchema = z.object({ order: z.array(z.string().trim()).min(1) }).strict()

/** The most a login-again answer may be: a pasted code or redirect address is far shorter. */
const MAX_ANSWER_LENGTH = 8192

/** What answering a login-again prompt sends (#484): the flow, the prompt, and the answer. */
const LoginAgainAnswerSchema = z
  .object({
    flow: z.string().trim().min(1),
    prompt: z.int(),
    value: z.string().trim().min(1).max(MAX_ANSWER_LENGTH)
  })
  .strict()

/** The API's request context. */
type ApiContext = Context<AdminApiEnv>

/**
 * Reads a write's JSON body.
 *
 * @typeParam Body - what it must be
 * @param context - the request
 * @param schema - what it must look like
 * @returns the body, or `undefined` when it isn't JSON of that shape
 */
async function bodyOf<Body>(
  context: ApiContext,
  schema: z.ZodType<Body>
): Promise<Body | undefined> {
  const parsed = schema.safeParse(
    await context.req.json<unknown>().catch((): undefined => undefined)
  )
  return parsed.success ? parsed.data : undefined
}

/**
 * Answers a write whose body isn't what the route takes.
 *
 * @param context - the request
 * @param message - what to send instead
 * @returns the `400`
 */
function invalidBody(context: ApiContext, message: string): Response {
  return context.json({ error: { code: 'invalid_body', message } }, HTTP_BAD_REQUEST)
}

/**
 * Answers a refused write, or the page's data after it.
 *
 * @param context - the request
 * @param refusal - why it was refused, or `undefined` when it was made
 * @param fresh - reads the page's data after it
 * @returns the answer
 */
async function written(
  context: ApiContext,
  refusal: Refusal | undefined,
  fresh: () => Promise<unknown>
): Promise<Response> {
  if (refusal !== undefined) return context.json(refusal.body, refusal.status)
  return context.json(await fresh())
}

/**
 * Adds the settings routes: the page's data, and an editor's change to one setting.
 *
 * @param api - the API app
 * @param deps - what the API reads with
 */
function addSettings(api: Hono<AdminApiEnv>, deps: AdminApiDeps): void {
  api.get('/settings', async (context) => context.json(await settingsSnapshot(deps.server)))

  api.put('/settings/:key', async (context) => {
    const body = await bodyOf(context, SettingBodySchema)
    if (body === undefined) return invalidBody(context, 'Send the new value as { "value": … }.')
    const answer = await changeSetting(deps.server, {
      login: context.get('session').login,
      team: context.get('session').team,
      key: context.req.param('key'),
      value: body.value,
      confirmed: body.confirm === true
    })
    return context.json(answer.body, answer.status)
  })
}

/**
 * Answers the Models page's data, or `503` when the exposure config can't be applied.
 *
 * @param context - the request
 * @returns the answer
 */
function modelsAnswer(context: ApiContext): Promise<Response> {
  return modelsSnapshot().then((models) =>
    'unavailable' in models
      ? context.json(
          { error: { code: 'exposure_invalid', message: models.unavailable } },
          HTTP_SERVICE_UNAVAILABLE
        )
      : context.json(models)
  )
}

/**
 * Adds the alias routes: an editor saves, renames or deletes an alias, each answering with the
 * Models page's data (the Router page's, #441); any reader dry-runs an alias, which calls no
 * provider. The dry run answers with what a request naming the alias would do now.
 *
 * @param api - the API app
 * @param deps - what the API reads with
 */
function addAliases(api: Hono<AdminApiEnv>, deps: AdminApiDeps): void {
  api.put('/aliases/:name', async (context) => {
    const body = await bodyOf(context, AliasBodySchema)
    if (body === undefined) {
      return invalidBody(context, 'Send { "targets": […], "fallbackOn": […], "previousName"? }.')
    }
    const exposure = await readExposure()
    if (!exposure.ok) return modelsAnswer(context)
    const refusal = changeAlias(exposure, {
      login: context.get('session').login,
      name: context.req.param('name'),
      body
    })
    if (refusal !== undefined) return context.json(refusal.body, refusal.status)
    return modelsAnswer(context)
  })

  api.delete('/aliases/:name', async (context) => {
    const refusal = removeAlias(context.get('session').login, context.req.param('name'))
    if (refusal !== undefined) return context.json(refusal.body, refusal.status)
    return modelsAnswer(context)
  })

  api.get('/aliases/:name/dry-run', async (context) => {
    const name = context.req.param('name')
    // One read of the config file and pi's settings for both (#470 review).
    const config = await fileConfigReader()
    const exposure = await readExposure(config)
    if (!exposure.ok) return modelsAnswer(context)
    if (!exposure.byAlias.has(name) && !Object.hasOwn(config.aliases, name)) {
      const refusal = notFound('unknown_alias', `There is no alias ${name}.`)
      return context.json(refusal.body, refusal.status)
    }
    return context.json(aliasDryRun(exposure, name, config, deps.now()))
  })
}

/**
 * Adds the login routes: an editor orders a provider's logins (#433), disables or enables one,
 * labels it, pauses it (#432), tests it, or ends cooldowns. The writes answer with the Accounts
 * page's data, except ending cooldowns, which answers with the cooldowns it ended.
 *
 * @param api - the API app
 * @param deps - what the API reads with
 */
function addLogins(api: Hono<AdminApiEnv>, deps: AdminApiDeps): void {
  const accounts = (): Promise<unknown> => accountsSnapshot(deps.now())
  const changeOf = (context: ApiContext): LoginChange => ({
    operator: context.get('session').login,
    login: context.req.param('login') ?? ''
  })

  api.put('/providers/:provider/order', async (context) => {
    const body = await bodyOf(context, OrderBodySchema)
    if (body === undefined) return invalidBody(context, 'Send { "order": ["login", …] }.')
    const refusal = await setLoginOrder({
      operator: context.get('session').login,
      provider: context.req.param('provider'),
      order: body.order
    })
    return written(context, refusal, accounts)
  })

  api.put('/logins/:login/disabled', async (context) => {
    const body = await bodyOf(context, DisabledBodySchema)
    if (body === undefined) {
      return invalidBody(context, 'Send { "disabled": true|false, "confirm"? }.')
    }
    const refusal = await setLoginDisabled({
      ...changeOf(context),
      disabled: body.disabled,
      confirmed: body.confirm === true
    })
    return written(context, refusal, accounts)
  })

  api.put('/logins/:login/label', async (context) => {
    const body = await bodyOf(context, LabelBodySchema)
    if (body === undefined) return invalidBody(context, 'Send { "label": "…" }; empty removes it.')
    return written(context, await setLoginLabel(changeOf(context), body.label), accounts)
  })

  api.post('/logins/:login/pause', async (context) => {
    const body = await bodyOf(context, PauseBodySchema)
    if (body === undefined) return invalidBody(context, 'Send { "minutes": 15, 60 or 240 }.')
    const refusal = await pauseLoginFor({
      ...changeOf(context),
      minutes: body.minutes,
      now: deps.now()
    })
    return written(context, refusal, accounts)
  })

  api.post('/logins/:login/test', async (context) => {
    const outcome = await testLogin({
      operator: context.get('session').login,
      login: context.req.param('login'),
      now: deps.now(),
      upstreamTimeoutMs: deps.server.running.upstreamTimeoutMs
    })
    if (outcome.kind === 'refused') {
      if (outcome.retryAfterSeconds !== undefined) {
        context.header('retry-after', String(outcome.retryAfterSeconds))
      }
      return context.json(outcome.refusal.body, outcome.refusal.status)
    }
    return context.json(outcome.result)
  })

  api.delete('/cooldowns', async (context) => {
    const ended = await endCooldowns(
      {
        operator: context.get('session').login,
        provider: context.req.query('provider'),
        model: context.req.query('model')
      },
      readExposureOrThrow,
      deps.now()
    )
    if ('status' in ended) return context.json(ended.body, ended.status)
    return context.json({ ended })
  })
}

/**
 * Adds the login-again routes (#484): an editor starts logging an account login in again, reads
 * the flow, answers pi's prompts, or cancels it. Each reads `adminUi.allowLogin` as the proxy runs
 * at the moment it acts (the facts follow a reload once it commits), after any wait: while it is
 * off, a start or an answer is refused, and a read or an answer stops a flow that runs. The reload
 * itself stops the flow when it commits a config that turns the setting off.
 *
 * @param api - the API app
 * @param deps - what the API reads with
 */
function addLoginAgain(api: Hono<AdminApiEnv>, deps: AdminApiDeps): void {
  const allowed = (): boolean => deps.server.running.adminUi.allowLogin

  api.post('/logins/:login/login-again', async (context) => {
    const started = await startLoginAgain({
      operator: context.get('session').login,
      login: context.req.param('login'),
      allowed,
      now: deps.now()
    })
    if ('status' in started) return context.json(started.body, started.status)
    return context.json(started)
  })

  api.get('/login-again', (context) => {
    if (!allowed()) revokeLoginAgain()
    return context.json(readLoginAgain(context.get('session').login, deps.now()))
  })

  api.post('/login-again/answer', async (context) => {
    const body = await bodyOf(context, LoginAgainAnswerSchema)
    // Read after the body: a reload may have turned the setting off while it arrived.
    if (!allowed()) {
      revokeLoginAgain()
      const refusal = loginNotAllowed()
      return context.json(refusal.body, refusal.status)
    }
    if (body === undefined) {
      return invalidBody(context, 'Send { "flow": "…", "prompt": 1, "value": "…" }.')
    }
    const answered = answerLoginAgain({ operator: context.get('session').login, ...body })
    if ('status' in answered) return context.json(answered.body, answered.status)
    return context.json(answered)
  })

  api.delete('/login-again/:flow', (context) => {
    const cancelled = cancelLoginAgain(context.get('session').login, context.req.param('flow'))
    if ('status' in cancelled) return context.json(cancelled.body, cancelled.status)
    return context.json(cancelled)
  })
}

/**
 * Adds the budget routes (#366): the budgets, and an editor's change to one project's, or its
 * removal. Each write answers with the budgets after it. A project is URL-encoded in the path, as
 * a label may hold `/`.
 *
 * @param api - the API app
 */
function addBudgets(api: Hono<AdminApiEnv>): void {
  const budgets = (): Promise<unknown> => Promise.resolve({ budgets: readBudgets() })

  api.get('/budgets', async (context) => context.json(await budgets()))

  api.put('/budgets/:project', async (context) => {
    const body = await bodyOf(context, BudgetSchema)
    if (body === undefined) {
      return invalidBody(context, 'Send { "today"?, "week"?, "all"? }: US dollars above 0.')
    }
    const refusal = setBudget({
      login: context.get('session').login,
      project: context.req.param('project'),
      budget: body
    })
    return written(context, refusal, budgets)
  })

  api.delete('/budgets/:project', async (context) => {
    const refusal = setBudget({
      login: context.get('session').login,
      project: context.req.param('project'),
      budget: {}
    })
    return written(context, refusal, budgets)
  })
}

/**
 * Works out the exposure for the cooldowns check, which needs one that applies.
 *
 * @returns the exposure
 * @throws Error when the exposure config can't be applied; the API answers `503`
 */
async function readExposureOrThrow(): Promise<ModelExposureResult> {
  const exposure = await readExposure()
  if (!exposure.ok) throw new Error(exposure.message)
  return exposure
}

/** The methods that only read: any session may send them. */
const READ_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD'])

/** The answer to a viewer's write. */
const EDITOR_ONLY = {
  error: { code: 'editor_only', message: 'Only an editor may change the proxy.' }
} as const

/**
 * Runs `then` once the answer to `context` is sent: a listener a reload moved away from may only
 * be retired after its last answer, which is the reload's own (#429). A request without a socket
 * (a test calling the app directly) has nothing to wait for.
 *
 * @param context - the request
 * @param then - what to run
 */
function whenAnswered(context: ApiContext, then: (() => void) | undefined): void {
  if (then === undefined) return
  const env: unknown = context.env
  const outgoing = isRecord(env) ? env['outgoing'] : undefined
  if (outgoing instanceof ServerResponse) outgoing.once('finish', then)
  else then()
}

/**
 * Adds the reload route (#429): an editor reloads the proxy in place. The answer is the settings
 * it applied, or the reason it refused, which changes nothing.
 *
 * @param api - the API app
 * @param deps - what the API reads with
 */
function addReload(api: Hono<AdminApiEnv>, deps: AdminApiDeps): void {
  api.post('/reload', async (context) => {
    if (deps.reload === undefined) {
      return context.json(
        {
          error: {
            code: 'reload_unavailable',
            message: 'This admin app has no proxy process to reload.'
          }
        },
        HTTP_SERVICE_UNAVAILABLE
      )
    }
    const answer = await deps.reload(context.get('session').login)
    whenAnswered(context, answer.afterAnswer)
    return context.json(answer.body, answer.status)
  })
}

/**
 * Adds the proxy token routes (#430): an editor generates a new token, which the answer carries
 * once, or turns proxy auth off. Every admin answer is `no-store` (`src/admin/app.ts`).
 *
 * @param api - the API app
 * @param deps - what the API reads with
 */
function addProxyToken(api: Hono<AdminApiEnv>, deps: AdminApiDeps): void {
  api.post('/proxy-token', (context) => {
    const answer = issueProxyToken(deps.server, context.get('session').login)
    return context.json(answer.body, answer.status)
  })

  api.delete('/proxy-token', (context) => {
    const answer = turnOffProxyAuth(deps.server, context.get('session').login)
    return context.json(answer.body, answer.status)
  })
}

/**
 * Creates the API, to mount at `/admin/api`.
 *
 * @param deps - what it reads with
 * @returns the API app
 */
export function createAdminApi(deps: AdminApiDeps): Hono<AdminApiEnv> {
  const api = new Hono<AdminApiEnv>()
  api.use('*', async (context, next) => {
    const session = deps.sessionOf(context.req.header('cookie'))
    const write = !READ_METHODS.has(context.req.method)
    const request = { method: context.req.method, path: context.req.path }
    if (session === undefined) {
      // A read without a session is the page before sign-in; a write is an attempted change.
      if (write) auditLogger.warn('Refused {method} {path}: not signed in', request)
      return context.json(NOT_SIGNED_IN, HTTP_UNAUTHORIZED)
    }
    // Every write is an editor's: a viewer's is refused before it reaches any route.
    if (write && session.role !== 'editor') {
      auditLogger.warn('Refused {login} {method} {path}: only an editor may change the proxy', {
        login: session.login,
        ...request
      })
      recordRefusal(session.login, request, EDITOR_ONLY.error.code)
      return context.json(EDITOR_ONLY, HTTP_FORBIDDEN)
    }
    context.set('session', session)
    await next()
    if (write) await recordIfRefused(session.login, request, context.res)
    return undefined
  })
  api.onError((error, context) => {
    adminLogger.error('Admin request {path} failed: {error}', {
      path: context.req.path,
      error: errorMessage(error)
    })
    return context.json(
      { error: { code: 'read_failed', message: 'The proxy could not do this; see its log' } },
      HTTP_SERVICE_UNAVAILABLE
    )
  })
  api.get('/session', (context) => {
    const { login, role } = context.get('session')
    return context.json({ login, role })
  })
  addRequests(api, deps)
  addPages(api, deps)
  addSettings(api, deps)
  addProxyToken(api, deps)
  addReload(api, deps)
  addAliases(api, deps)
  addLogins(api, deps)
  addLoginAgain(api, deps)
  addBudgets(api)
  addActivity(api)
  addOverview(api, { statsEnabled: deps.server.running.statsEnabled, now: deps.now })
  return api
}
