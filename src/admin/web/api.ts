/**
 * The admin pages' client for `/admin/api/` (#367): one `fetch` per read, its answer checked
 * against a schema of the fields the pages show, so a changed answer fails loudly instead of
 * showing nonsense.
 *
 * @remarks
 * The schemas are loose: an answer may carry more than a page reads. A `401` is
 * {@link NotSignedInError}, which the app answers with the sign-in screen; any other failure is an
 * {@link ApiError} with the proxy's message.
 *
 * @packageDocumentation
 */

import * as z from 'zod'

/** The session expired, or there never was one. */
export class NotSignedInError extends Error {
  /** Names the error. */
  override readonly name = 'NotSignedInError'
}

/** The proxy answered with an error other than a missing session. */
export class ApiError extends Error {
  /** Names the error. */
  override readonly name = 'ApiError'

  /**
   * Makes the error.
   *
   * @param message - the proxy's message, or a description of the failure
   * @param status - the HTTP status
   * @param code - the proxy's error code (`confirm_required`, …), or `''` when it sent none
   */
  constructor(
    message: string,
    readonly status: number,
    readonly code = ''
  ) {
    super(message)
  }
}

/** The HTTP status of a request without a session. */
const UNAUTHORIZED = 401

/** An error body, as the proxy sends one. */
const ErrorBodySchema = z.looseObject({
  error: z.looseObject({ message: z.string().trim(), code: z.string().trim().optional() })
})

/** `GET /admin/api/session`. */
export const SessionSchema = z.looseObject({
  login: z.string().trim(),
  role: z.enum(['editor', 'viewer'])
})
/** Who is signed in. */
export type Session = z.infer<typeof SessionSchema>

/** One HTTP request the proxy keeps. */
const HttpRequestSchema = z.looseObject({
  sequence: z.int(),
  requestId: z.string().trim(),
  method: z.string().trim(),
  path: z.string().trim(),
  startedAt: z.number(),
  status: z.int().optional(),
  endedAt: z.number().optional()
})

/** One step of a chat's route (#435): the model and login it went to, and how it ended there. */
const AttemptSchema = z.looseObject({
  model: z.string().trim(),
  login: z.string().trim(),
  outcome: z.enum(['served', 'failed', 'refused', 'skipped', 'ended']),
  /** The failure class it moved on for, or `quota`; absent when served. */
  failure: z.string().trim().optional(),
  at: z.number(),
  durationMs: z.number().optional(),
  /** The effort the served model ran at; `null` when it takes none. */
  reasoningEffort: z.string().trim().nullable().optional()
})

/** A chat's upstream calls' tokens and estimated cost, added up. */
const ChatUsageSchema = z.looseObject({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheReadTokens: z.number(),
  cacheWriteTokens: z.number(),
  costUsd: z.number()
})

/** One chat request, in flight or finished. */
const ChatSchema = z.looseObject({
  requestId: z.string().trim(),
  alias: z.string().trim().nullable(),
  model: z.string().trim(),
  attempt: z.int(),
  stream: z.boolean(),
  project: z.string().trim().nullable(),
  startedAt: z.number(),
  attempts: z.array(AttemptSchema),
  usage: ChatUsageSchema.optional(),
  outcome: z.enum(['ok', 'failed', 'left', 'rejected']).optional(),
  endedAt: z.number().optional()
})

/** One lifecycle event. */
const EventSchema = z.looseObject({
  sequence: z.int(),
  at: z.number(),
  level: z.enum(['info', 'warning', 'error']),
  text: z.string().trim()
})

/** `GET /admin/api/requests`, and each event of its stream. */
export const RequestsSchema = z.looseObject({
  requests: z.array(HttpRequestSchema),
  active: z.array(ChatSchema),
  finished: z.array(ChatSchema),
  events: z.array(EventSchema)
})
/** The Requests page's data. */
export type Requests = z.infer<typeof RequestsSchema>
/** One HTTP request. */
export type HttpRequest = z.infer<typeof HttpRequestSchema>
/** One chat request. */
export type Chat = z.infer<typeof ChatSchema>
/** One step of a chat's route. */
export type ChatAttempt = z.infer<typeof AttemptSchema>
/** One lifecycle event. */
export type ProxyEvent = z.infer<typeof EventSchema>

/** One window of a login's quota. */
const QuotaWindowSchema = z.looseObject({
  name: z.string().trim(),
  used: z.number(),
  resetsAt: z.number().optional()
})

/** A login's latest test (#431): when, whether it passed, the failure class and time taken. */
export const LoginTestSchema = z.looseObject({
  testedAt: z.number(),
  ok: z.boolean(),
  failure: z.string().trim().nullable(),
  code: z.string().trim().nullable(),
  durationMs: z.number(),
  model: z.string().trim(),
  /** Whether a client could name the model; `false` when the login exposes none (#461 review). */
  exposed: z.boolean().optional()
})

/** A login's test, as `POST /admin/api/logins/{login}/test` answers it. */
export type LoginTest = z.infer<typeof LoginTestSchema>

/** Whether a login's credential works (#388, #484): `null` for what is not known. */
const CredentialHealthSchema = z.looseObject({
  status: z.enum(['working', 'failing', 'unknown']),
  lastOk: z.number().nullable(),
  lastFailure: z.looseObject({ at: z.number(), reason: z.string().trim() }).nullable(),
  /** While failing, its first failure since it last worked. */
  failingSince: z.number().nullable()
})

/** One login. */
const AccountSchema = z.looseObject({
  provider: z.string().trim(),
  base: z.string().trim(),
  type: z.enum(['oauth', 'api_key']),
  source: z.string().trim().optional(),
  availableModelCount: z.int(),
  label: z.string().trim().nullable(),
  quota: z.looseObject({ observedAt: z.number(), windows: z.array(QuotaWindowSchema) }).nullable(),
  belowReserve: z
    .looseObject({ window: z.string().trim(), left: z.number(), reserve: z.number() })
    .nullable(),
  /** The share of each window it keeps free (`routing.reserve`), or `null` when it keeps none. */
  reserve: z.number().nullable().optional(),
  cooldowns: z.array(
    z.looseObject({
      model: z.string().trim().optional(),
      reason: z.string().trim(),
      until: z.number(),
      /** The operator who paused the login, for a `paused` cooldown (#432). */
      by: z.string().trim().optional()
    })
  ),
  place: z
    .looseObject({ position: z.int(), count: z.int(), first: z.boolean(), disabled: z.boolean() })
    .nullable(),
  /** Its calls among the requests held in memory (#435); `null` before its first. */
  traffic: z
    .looseObject({
      served: z.int(),
      tried: z.int(),
      lastUsedAt: z.number().nullable(),
      lastFailure: z
        .looseObject({ at: z.number(), failure: z.string().trim().nullable() })
        .nullable()
    })
    .nullable()
    .optional(),
  /** Its latest test from the admin UI (#431); absent or `null` before one since the start. */
  lastTest: LoginTestSchema.nullable().optional(),
  /** Whether its credential works, from the last request, verification or test (#388, #484). */
  credential: CredentialHealthSchema
})

/** `GET /admin/api/accounts`. */
export const AccountsSchema = z.array(AccountSchema)
/** One login, as the Accounts page shows it. */
export type Account = z.infer<typeof AccountSchema>

/** One exposed model or alias. */
const ExposedSchema = z.looseObject({
  id: z.string().trim(),
  provider: z.string().trim(),
  reasoning_efforts: z.array(z.string().trim()),
  context_window: z.int().optional(),
  max_output_tokens: z.int().optional(),
  input: z.array(z.string().trim()),
  /** pi's price per million tokens, in USD: what the Router page's catalogue shows (#441). */
  cost: z
    .looseObject({
      input: z.number(),
      output: z.number(),
      cache_read: z.number(),
      cache_write: z.number()
    })
    .optional()
})

/** A model an alias may name, with the efforts it runs at. */
const ModelOptionSchema = z.looseObject({
  id: z.string().trim(),
  efforts: z.array(z.string().trim())
})

/** A family an alias may follow. */
const FamilyOptionSchema = z.looseObject({
  family: z.string().trim(),
  members: z.array(z.string().trim()),
  newest: z.string().trim().nullable()
})

/** `GET /admin/api/models`. */
export const ModelsSchema = z.looseObject({
  models: z.array(ExposedSchema),
  aliases: z.array(ExposedSchema),
  configured: z.record(z.string().trim(), z.unknown()),
  latest: z.record(z.string().trim(), z.unknown()),
  aliasDiagnostics: z.array(
    z.looseObject({ alias: z.string().trim().optional(), message: z.string().trim() })
  ),
  available: z.int(),
  modelsJsonError: z.string().trim().nullable(),
  options: z.looseObject({
    models: z.array(ModelOptionSchema),
    families: z.array(FamilyOptionSchema),
    failures: z.array(z.string().trim())
  })
})
/** What the alias editor offers. */
export type AliasOptions = Models['options']
/** The Models page's data. */
export type Models = z.infer<typeof ModelsSchema>
/** One exposed model or alias. */
export type Exposed = z.infer<typeof ExposedSchema>

/** One login of one target, as the dry run judges it (#441). */
const DryRunRowSchema = z.looseObject({
  model: z.string().trim(),
  login: z.string().trim(),
  eligible: z.boolean(),
  reason: z.string().trim().nullable(),
  until: z.int().nullable()
})

/** `GET /admin/api/aliases/{name}/dry-run`: what a request naming the alias would do now (#441). */
export const AliasDryRunSchema = z.looseObject({
  alias: z.string().trim(),
  next: z.looseObject({ model: z.string().trim(), login: z.string().trim() }).nullable(),
  targets: z.array(
    z.looseObject({
      position: z.int(),
      model: z.string().trim(),
      reasoningEffort: z.string().trim().nullable(),
      rows: z.array(DryRunRowSchema)
    })
  ),
  leftOut: z.array(z.string().trim())
})
/** An alias's dry run, as the Router page shows it. */
export type AliasDryRun = z.infer<typeof AliasDryRunSchema>

/** One model's or alias's numbers. */
const UsageFieldsSchema = z.looseObject({
  requests: z.int(),
  failed: z.int(),
  average_ms: z.number().nullable(),
  average_first_event_ms: z.number().nullable(),
  fallbacks: z.int(),
  input_tokens: z.int(),
  output_tokens: z.int(),
  cache_read_tokens: z.int(),
  cache_write_tokens: z.int(),
  cost_usd: z.number()
})

/** `GET /admin/api/stats`: the usage route's body (`GET /v1/switchboard/usage`, #224). */
export const UsageSchema = z.looseObject({
  window: z.enum(['today', 'week', 'all']),
  from: z.string().trim(),
  bucket_minutes: z.int(),
  models: z.array(UsageFieldsSchema.extend({ model: z.string().trim() })),
  aliases: z.array(UsageFieldsSchema.extend({ alias: z.string().trim().nullable() })),
  failures: z.array(z.looseObject({ class: z.string().trim(), count: z.int() })),
  rejected: z.array(z.looseObject({ status: z.int(), count: z.int() })),
  projects: z.array(
    z.looseObject({
      project: z.string().trim(),
      requests: z.int(),
      failed: z.int(),
      cost_usd: z.number(),
      budget_usd: z.number().nullable()
    })
  ),
  timeline: z.array(
    z.looseObject({
      start: z.string().trim(),
      requests: z.int(),
      failed: z.int(),
      rejected: z.int()
    })
  )
})
/** The Stats page's data. */
export type Usage = z.infer<typeof UsageSchema>

/** A window's totals and the rates the Overview shows (#439). */
const OverviewFiguresSchema = z.looseObject({
  requests: z.number(),
  failed: z.number(),
  fallbacks: z.number(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheReadTokens: z.number(),
  costUsd: z.number(),
  averageMs: z.number().nullable(),
  averageFirstEventMs: z.number().nullable(),
  successRate: z.number().nullable(),
  fallbackRate: z.number().nullable(),
  cacheHitRate: z.number().nullable()
})

/** `GET /admin/api/overview`. */
export const OverviewSchema = z.looseObject({
  window: z.enum(['today', 'week', 'all']),
  stats: z.enum(['ok', 'off', 'missing', 'unreadable']),
  now: OverviewFiguresSchema.nullable(),
  earlier: OverviewFiguresSchema.nullable(),
  earlierWindows: z.int(),
  outcomes: z.array(z.looseObject({ outcome: z.string().trim(), requests: z.int() })),
  logins: z.array(
    z.looseObject({
      login: z.string().trim(),
      attempts: z.int(),
      failures: z.int(),
      costUsd: z.number()
    })
  ),
  latency: z.looseObject({ p50Ms: z.number(), p95Ms: z.number(), count: z.int() }).nullable()
})
/** The Overview's data. */
export type Overview = z.infer<typeof OverviewSchema>
/** A window's figures. */
export type OverviewFigures = z.infer<typeof OverviewFiguresSchema>

/** One project's budget per window, in US dollars. */
const BudgetSchema = z.looseObject({
  today: z.number().optional(),
  week: z.number().optional(),
  all: z.number().optional()
})

/** `GET /admin/api/budgets`, and what a budget write answers. */
export const BudgetsSchema = z.looseObject({
  budgets: z.record(z.string().trim(), BudgetSchema)
})

/** Project -> its budget per window. */
export type Budgets = z.infer<typeof BudgetsSchema>['budgets']

/** One doctor finding. */
const FindingSchema = z.looseObject({
  check: z.string().trim(),
  severity: z.enum(['error', 'warning', 'advice']),
  subject: z.string().trim().optional(),
  message: z.string().trim(),
  recommendation: z.string().trim()
})

/** `GET /admin/api/doctor`. */
export const DoctorSchema = z.looseObject({
  general: z.array(FindingSchema),
  cache: z.array(FindingSchema),
  window: z.enum(['today', 'week', 'all']),
  statsAvailable: z.boolean(),
  limits: z.array(z.string().trim())
})
/** The Doctor page's data. */
export type Doctor = z.infer<typeof DoctorSchema>
/** One doctor finding. */
export type Finding = z.infer<typeof FindingSchema>

/** One entry of the record of changes (#434). */
const ActivityEntrySchema = z.looseObject({
  id: z.int(),
  at: z.number(),
  actor: z.string().trim(),
  surface: z.string().trim(),
  action: z.string().trim(),
  target: z.string().trim(),
  before: z.string().trim().nullable(),
  after: z.string().trim().nullable(),
  refused: z.string().trim().nullable()
})

/** `GET /admin/api/activity`: a page of the record, newest first. */
export const ActivityPageSchema = z.looseObject({
  entries: z.array(ActivityEntrySchema),
  next: z.int().nullable()
})
/** A page of the record of changes. */
export type ActivitySlice = z.infer<typeof ActivityPageSchema>
/** One entry of the record of changes. */
export type ActivityEntry = z.infer<typeof ActivityEntrySchema>

/** One route's traffic since the proxy started. */
const RouteTotalsSchema = z.looseObject({
  alias: z.string().trim().nullable(),
  model: z.string().trim(),
  requests: z.int(),
  failures: z.int(),
  fallbacks: z.int(),
  inputTokens: z.int(),
  outputTokens: z.int(),
  cacheReadTokens: z.int()
})

/** The alerts about logins (#484): what fails, what is down, and how to log in again. */
const LoginAlertsSchema = z.looseObject({
  /** Whether an editor may log a login in again here (`adminUi.allowLogin`). */
  allowLogin: z.boolean(),
  /** How to log a login in again on the proxy's machine, around `command`. */
  howTo: z.string().trim(),
  /** The console command that logs a login in again on the proxy's machine. */
  command: z.string().trim(),
  /** Every login whose credential fails, enabled ones first. */
  failing: z.array(
    z.looseObject({
      login: z.string().trim(),
      label: z.string().trim().nullable(),
      disabled: z.boolean(),
      since: z.number(),
      reason: z.string().trim()
    })
  ),
  /** Providers whose every enabled login fails, so their models fail. */
  providersDown: z.array(z.string().trim())
})

/** `GET /admin/api/status`: the status strip's and the sidebar's data. */
export const StatusSchema = z.looseObject({
  version: z.string().trim(),
  address: z.string().trim(),
  proxyAuth: z.enum(['token', 'off']),
  beyondLoopback: z.boolean(),
  uptimeMs: z.number(),
  available: z.int(),
  exposed: z.union([z.int(), z.string().trim()]),
  modelsJsonError: z.string().trim().nullable(),
  cooldowns: z.int(),
  perMinute: z.array(z.int()),
  saturated: z.boolean(),
  todayCostUsd: z.number().nullable(),
  session: z.looseObject({ since: z.number(), totals: z.array(RouteTotalsSchema) }),
  /** Logins whose credential fails, and how to log in again (#484). */
  logins: LoginAlertsSchema
})

/** The proxy's status. */
export type Status = z.infer<typeof StatusSchema>

/** A stats window. */
export type StatsWindow = Doctor['window']

/** The input a setting takes on the page. */
const SettingInputSchema = z.discriminatedUnion('kind', [
  z.looseObject({ kind: z.literal('text') }),
  z.looseObject({ kind: z.literal('int'), min: z.int(), max: z.int() }),
  z.looseObject({ kind: z.literal('switch') }),
  z.looseObject({ kind: z.literal('choice'), options: z.array(z.string().trim()) }),
  z.looseObject({ kind: z.literal('many'), options: z.array(z.string().trim()) }),
  z.looseObject({ kind: z.literal('prefixes'), options: z.array(z.string().trim()) }),
  z.looseObject({ kind: z.literal('shares'), options: z.array(z.string().trim()) }),
  z.looseObject({ kind: z.literal('logins') }),
  z.looseObject({ kind: z.literal('token'), beyondLoopback: z.boolean() })
])

/** One setting. */
const SettingSchema = z.looseObject({
  key: z.string().trim(),
  label: z.string().trim(),
  section: z.enum(['server', 'features', 'auth', 'models', 'routing', 'admin']),
  help: z.string().trim(),
  saved: z.string().trim(),
  running: z.string().trim().optional(),
  override: z.string().trim().optional(),
  applies: z.enum(['live', 'restart']),
  value: z.unknown(),
  source: z.enum(['flag', 'env', 'file', 'default']),
  defaultValue: z.unknown(),
  atDefault: z.boolean(),
  input: SettingInputSchema,
  /** The env var that sets it, named beside a locked row; `null` when none does. */
  env: z.string().trim().nullable(),
  /** The command-line flag that sets it, named in the row's provenance; `null` when none does. */
  flag: z.string().trim().nullable().default(null)
})

/** `GET /admin/api/settings`. */
export const SettingsSchema = z.looseObject({
  path: z.string().trim(),
  fileProblem: z.string().trim().nullable(),
  settings: z.array(SettingSchema),
  pendingRestart: z.int(),
  owners: z.array(z.string().trim()),
  adminAddress: z.string().trim(),
  adminEnabled: z.boolean(),
  githubUrl: z.string().trim(),
  /** Whether editors may log a login in again here (#484): read-only, as the proxy runs. */
  allowLogin: z.boolean(),
  configFile: z.record(z.string(), z.unknown()).nullable()
})
/** The Settings page's data. */
export type Settings = z.infer<typeof SettingsSchema>
/** One setting. */
export type Setting = z.infer<typeof SettingSchema>
/** The input a setting takes. */
export type SettingInput = z.infer<typeof SettingInputSchema>

/**
 * Reads why a failed answer failed: the proxy's error, or its status.
 *
 * @param response - the failed answer
 * @returns the error to throw
 */
async function failure(response: Response): Promise<ApiError> {
  const body = ErrorBodySchema.safeParse(await response.json().catch(() => undefined))
  return body.success
    ? new ApiError(body.data.error.message, response.status, body.data.error.code)
    : new ApiError(`The proxy answered ${String(response.status)}`, response.status)
}

/**
 * Checks a value against a schema.
 *
 * @typeParam T - the value's type
 * @param schema - the schema
 * @param value - the value
 * @param path - where it came from, for the error
 * @returns the value, checked
 * @throws ApiError when it does not fit the schema
 */
export function checked<T>(schema: z.ZodType<T>, value: unknown, path: string): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new ApiError(`Unexpected answer from ${path}`, 0)
  return parsed.data
}

/**
 * Reads one API path.
 *
 * @typeParam T - the answer's type
 * @param path - the path under `/admin/api`, with its query
 * @param schema - what the answer must look like
 * @returns the answer
 * @throws NotSignedInError when there is no session; ApiError for any other failure
 */
export async function readApi<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  const response = await fetch(`/admin/api${path}`, { headers: { Accept: 'application/json' } })
  if (response.status === UNAUTHORIZED) throw new NotSignedInError('Not signed in')
  if (!response.ok) throw await failure(response)
  return checked(schema, await response.json(), path)
}

/** One write to the API. */
export interface ApiWrite {
  readonly method: 'PUT' | 'POST' | 'DELETE'
  /** The path under `/admin/api`, with its query. */
  readonly path: string
  /** The JSON body, for a write that sends one. */
  readonly body?: unknown
}

/**
 * Sends one write, as an editor. The browser adds the page's `Origin`, which the proxy requires.
 *
 * @typeParam T - the answer's type
 * @param write - the method, path and body
 * @param schema - what the answer must look like
 * @returns the answer: the page's data after the change
 * @throws NotSignedInError when there is no session; ApiError when the proxy refused it, with its
 *   code (`confirm_required` asks for a confirmation)
 */
export async function sendApi<T>(write: ApiWrite, schema: z.ZodType<T>): Promise<T> {
  const response = await fetch(`/admin/api${write.path}`, {
    method: write.method,
    headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
    ...(write.body === undefined ? {} : { body: JSON.stringify(write.body) })
  })
  if (response.status === UNAUTHORIZED) throw new NotSignedInError('Not signed in')
  if (!response.ok) throw await failure(response)
  return checked(schema, await response.json(), write.path)
}

/**
 * Changes one setting, as an editor.
 *
 * @param key - the setting
 * @param value - its new value
 * @param confirm - whether the operator confirmed what the proxy asked them to
 * @returns the settings after the change
 */
export function putSetting(key: string, value: unknown, confirm = false): Promise<Settings> {
  return sendApi(
    { method: 'PUT', path: `/settings/${encodeURIComponent(key)}`, body: { value, confirm } },
    SettingsSchema
  )
}

/** The answer to a new proxy token: the token, which the page shows once and keeps nowhere. */
const ProxyTokenSchema = z.looseObject({ token: z.string().trim().min(1) })

/**
 * Generates a new proxy token, as an editor. The old token stops working at once; the new one is
 * in the answer, once.
 *
 * @returns the new token
 */
export function issueProxyToken(): Promise<z.infer<typeof ProxyTokenSchema>> {
  return sendApi({ method: 'POST', path: '/proxy-token' }, ProxyTokenSchema)
}

/**
 * Turns proxy auth off, as an editor. The proxy refuses while its API listens beyond this machine.
 */
export async function turnOffProxyAuth(): Promise<void> {
  await sendApi(
    { method: 'DELETE', path: '/proxy-token' },
    z.looseObject({ proxyAuth: z.string().trim() })
  )
}

/** The answer to a reload (#429): the settings it applied, and where the admin UI is now. */
const ReloadedSchema = z.looseObject({
  reloaded: z.literal(true),
  applied: z.array(z.string().trim()),
  adminAddress: z.string().trim()
})

/** What a reload applied. */
export type Reloaded = z.infer<typeof ReloadedSchema>

/**
 * Reloads the proxy in place, as an editor (#429): it applies every saved setting, or answers why
 * it refused and changed nothing.
 *
 * @returns what the reload applied
 */
export function reloadProxy(): Promise<Reloaded> {
  return sendApi({ method: 'POST', path: '/reload' }, ReloadedSchema)
}

/** The answer to ending cooldowns: those it ended. */
export const EndedCooldownsSchema = z.looseObject({
  ended: z.array(z.looseObject({ provider: z.string().trim() }))
})

/**
 * Signs out: clears the session cookie, then reloads the page, which shows the sign-in screen.
 * When the proxy could not save the sign-out, it says so first (#385 review): the session would
 * work again after a restart.
 */
export async function signOut(): Promise<void> {
  const response = await fetch('/admin/auth/sign-out', { method: 'POST' })
  if (!response.ok) window.alert(await response.text())
  window.location.reload()
}
