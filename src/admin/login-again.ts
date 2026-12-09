/**
 * Logging a login in again from the admin UI (#484), when the operator turned on
 * `adminUi.allowLogin` (constitution principle III). pi runs its own login flow
 * (`ModelRuntime.login`) in this process; this module holds the one flow that may run, relays pi's
 * events and prompts to the editor who started it, and passes their answers back to pi.
 *
 * @remarks
 * - **Off by default.** Without `allowLogin` every start is refused, with the console command that
 *   logs the login in again on the proxy's machine. Only the config file or the environment turns
 *   it on: no admin route writes it.
 * - **An existing account login only.** The login must be one pi holds as an OAuth login; the flow
 *   replaces its credential. A prompt of pi's that asks for a secret (an API key) ends the flow:
 *   the admin UI never takes one.
 * - **One flow, one editor.** A second start is refused while one runs. Only the editor who started
 *   it sees its prompts, answers them or cancels it; it ends on its own after 10 minutes.
 * - **Nothing secret kept.** pi keeps the flow's PKCE verifier; the code the editor pastes goes to
 *   pi once and is never stored, logged or echoed. The audit log and the activity record name who,
 *   which login and how it ended.
 * - After a login, the login's cooldowns end (an operator's pause stays): the credential is new.
 *
 * @packageDocumentation
 */

import { randomUUID } from 'node:crypto'

import type { AuthEvent, AuthInteraction, AuthPrompt } from '@earendil-works/pi-ai'
import { recordChange } from '@proxy/activity/trail'
import { notFound, type Refusal, refused } from '@proxy/admin/answers'
import { switchboardAgentDir } from '@proxy/config/agent-dir'
import { proxyLogger } from '@proxy/logging'
import { clearCooldownsFor } from '@proxy/pi/cooldowns'
import { runPiLogin } from '@proxy/pi/login-flow'
import {
  getCredentialStatuses,
  getLoginDeviceId,
  getRuntime,
  summarizeAuthError
} from '@proxy/pi/registry'
import { HTTP_CONFLICT, HTTP_FORBIDDEN } from '@proxy/server/http-status'
import { errorMessage } from '@proxy/utils/guards'
import { MS_PER_MINUTE } from '@proxy/utils/time'

/** Logger for the changes operators make. */
const auditLogger = proxyLogger('admin', 'audit')

/** How long a flow may run before it ends on its own, in minutes (constitution principle III). */
const FLOW_LIFETIME_MINUTES = 10
/** How long a flow may run before it ends on its own. */
const FLOW_LIFETIME_MS = FLOW_LIFETIME_MINUTES * MS_PER_MINUTE
/** How long an ended flow stays readable by its editor, so the page can say how it ended. */
const ENDED_KEPT_MS = FLOW_LIFETIME_MS
/** The most info events a flow keeps, newest last. */
const MAX_INFO = 5

/** How a flow ended, or that it still runs. */
export type LoginAgainState = 'running' | 'done' | 'failed' | 'cancelled' | 'expired'

/** What pi asks the editor now: a choice, the code the provider shows, or a line of text. */
export type LoginAgainPrompt =
  | {
      readonly id: number
      readonly kind: 'choose'
      readonly message: string
      readonly options: readonly {
        readonly id: string
        readonly label: string
        readonly description: string | null
      }[]
    }
  | {
      readonly id: number
      readonly kind: 'code' | 'text'
      readonly message: string
      readonly placeholder: string | null
    }

/** A flow as its editor sees it. */
export interface LoginAgainView {
  readonly id: string
  readonly login: string
  readonly startedAt: number
  readonly expiresAt: number
  readonly state: LoginAgainState
  /** Why it failed, as pi's first line says it; `null` unless it failed. */
  readonly reason: string | null
  /** The address to sign in at, and pi's instructions, once pi gives one. */
  readonly authUrl: { readonly url: string; readonly instructions: string | null } | null
  /** The code to enter and where, for a device-code login. */
  readonly deviceCode: { readonly userCode: string; readonly verificationUri: string } | null
  /** pi's notes, newest last. */
  readonly info: readonly {
    readonly message: string
    readonly links: readonly { readonly url: string; readonly label: string | null }[]
  }[]
  /** What pi is doing now, such as exchanging the code. */
  readonly progress: string | null
  /** What pi asks now, or `null`. */
  readonly prompt: LoginAgainPrompt | null
}

/** What a read answers: the editor's own flow, or who holds the one that runs. */
export interface LoginAgainRead {
  readonly flow: LoginAgainView | null
  /** Another editor's flow that runs, without its prompts; `null` when none does. */
  readonly busy: {
    readonly login: string
    readonly operator: string
    readonly expiresAt: number
  } | null
}

/** A prompt waiting for the editor's answer. */
interface Pending {
  readonly view: LoginAgainPrompt
  readonly resolve: (value: string) => void
  readonly reject: (error: Error) => void
}

/** The flow kept: its view's fields, its owner, and the handles that end it. */
interface Flow {
  readonly id: string
  readonly login: string
  readonly operator: string
  readonly startedAt: number
  readonly expiresAt: number
  readonly controller: AbortController
  readonly timer: NodeJS.Timeout
  state: LoginAgainState
  reason: string | null
  endedAt: number | null
  authUrl: LoginAgainView['authUrl']
  deviceCode: LoginAgainView['deviceCode']
  info: LoginAgainView['info'][number][]
  progress: string | null
  pending: Pending | undefined
  nextPromptId: number
}

/** The flow that runs or last ran; one at a time in this process. */
let current: Flow | undefined

/** How a flow's login runs: pi's login in production, a script in tests. */
export type LoginRunner = (login: string, interaction: AuthInteraction) => Promise<void>

/** What a start needs: who, which login, whether it is allowed, and the clock. */
export interface LoginAgainStart {
  readonly operator: string
  readonly login: string
  readonly allowed: boolean
  readonly now: number
  /** Runs the login; pi's own flow by default. */
  readonly run?: LoginRunner
  /** Says whether pi holds the login as an account login; pi's statuses by default. */
  readonly accountLogin?: (login: string) => Promise<boolean | undefined>
}

/**
 * Runs pi's login for a login, as the console does.
 *
 * @param login - the login
 * @param interaction - where pi's prompts and events go
 */
async function piLogin(login: string, interaction: AuthInteraction): Promise<void> {
  await runPiLogin(
    getRuntime(),
    { providerId: login, type: 'oauth', deviceId: getLoginDeviceId },
    interaction
  )
}

/**
 * Says whether pi holds a login as an account (OAuth) login.
 *
 * @param login - the login
 * @returns `true` for an account login, `false` for an API key, `undefined` when pi has none
 */
async function isAccountLogin(login: string): Promise<boolean | undefined> {
  const status = (await getCredentialStatuses(false)).find((account) => account.provider === login)
  return status === undefined ? undefined : status.type === 'oauth'
}

/** What to do once the console runs, to log a login in again. */
export const CONSOLE_LOGIN_STEPS =
  'then Accounts (2), select the login, Enter, Log in again. The running proxy reads the new credential from its directory.'

/**
 * Names the command that logs a login in again on the proxy's machine: the console, beside the
 * running proxy, on the proxy's directory and without a second admin listener.
 *
 * @returns the command
 */
export function consoleLoginCommand(): string {
  return `PI_SWITCHBOARD_AGENT_DIR=${switchboardAgentDir()} PI_SWITCHBOARD_ADMIN_UI=false pi-switchboard tui --host 127.0.0.1 --port <a free port>`
}

/**
 * Says how to log a login in again when the admin UI may not: the console command, then where in
 * the console.
 *
 * @returns the text
 */
function consoleLoginHowTo(): string {
  return `On the proxy's machine, as the user the proxy runs as, run ${consoleLoginCommand()}, ${CONSOLE_LOGIN_STEPS}`
}

/**
 * Turns pi's prompt into what the editor sees.
 *
 * @param id - the prompt's number in its flow
 * @param prompt - what pi asks; never a secret, which ends the flow before this
 * @returns the prompt's view
 */
function promptView(id: number, prompt: Exclude<AuthPrompt, { type: 'secret' }>): LoginAgainPrompt {
  if (prompt.type === 'select') {
    return {
      id,
      kind: 'choose',
      message: prompt.message,
      options: prompt.options.map((option) => ({
        id: option.id,
        label: option.label,
        description: option.description ?? null
      }))
    }
  }
  return {
    id,
    kind: prompt.type === 'manual_code' ? 'code' : 'text',
    message: prompt.message,
    placeholder: prompt.placeholder ?? null
  }
}

/**
 * Ends a flow that still runs: sets how it ended, stops pi's flow and its timer, and rejects a
 * waiting prompt. Does nothing to a flow that has ended.
 *
 * @param flow - the flow
 * @param state - how it ended
 * @param reason - why it failed; `null` otherwise
 * @param now - when
 */
function endFlow(
  flow: Flow,
  state: Exclude<LoginAgainState, 'running'>,
  reason: string | null,
  now: number
): void {
  if (flow.state !== 'running') return
  flow.state = state
  flow.reason = reason
  flow.endedAt = now
  flow.progress = null
  clearTimeout(flow.timer)
  const pending = flow.pending
  flow.pending = undefined
  pending?.reject(new Error('Login cancelled'))
  if (state !== 'done') flow.controller.abort()
  auditLogger.info('{operator} logged {login} in again from the admin UI: {outcome}', {
    operator: flow.operator,
    login: flow.login,
    outcome: reason === null ? state : `${state}: ${reason}`
  })
  recordChange({
    actor: flow.operator,
    surface: 'web',
    action: 'login.signin',
    target: flow.login,
    after: state
  })
}

/**
 * Shows one of pi's events on the flow.
 *
 * @param flow - the flow
 * @param event - what pi reports
 */
function noteEvent(flow: Flow, event: AuthEvent): void {
  switch (event.type) {
    case 'auth_url':
      flow.authUrl = { url: event.url, instructions: event.instructions ?? null }
      break
    case 'device_code':
      flow.deviceCode = { userCode: event.userCode, verificationUri: event.verificationUri }
      break
    case 'info':
      flow.info = [
        ...flow.info,
        {
          message: event.message,
          links: (event.links ?? []).map((link) => ({ url: link.url, label: link.label ?? null }))
        }
      ].slice(-MAX_INFO)
      break
    case 'progress':
      flow.progress = event.message
      break
  }
}

/**
 * Holds one of pi's prompts until the editor answers it, the flow ends, or pi withdraws it (a
 * callback that won the race against a pasted code).
 *
 * @param flow - the flow
 * @param prompt - what pi asks
 * @param now - the clock, for ending the flow on a secret
 * @returns the editor's answer
 */
function askEditor(flow: Flow, prompt: AuthPrompt, now: () => number): Promise<string> {
  if (prompt.type === 'secret') {
    endFlow(
      flow,
      'failed',
      'pi asked for a secret, which the admin UI never takes; log in from the console instead',
      now()
    )
    return Promise.reject(new Error('Login cancelled'))
  }
  if (flow.state !== 'running') return Promise.reject(new Error('Login cancelled'))
  // The executor form: Promise.withResolvers is ES2024, and the project's lib is ES2023.
  return new Promise<string>((resolve, reject) => {
    flow.nextPromptId += 1
    const pending: Pending = { view: promptView(flow.nextPromptId, prompt), resolve, reject }
    flow.pending = pending
    prompt.signal?.addEventListener(
      'abort',
      () => {
        if (flow.pending === pending) flow.pending = undefined
        reject(new Error('Login cancelled'))
      },
      { once: true }
    )
  })
}

/**
 * Reads a flow as its editor sees it.
 *
 * @param flow - the flow
 * @returns its view
 */
function viewOf(flow: Flow): LoginAgainView {
  return {
    id: flow.id,
    login: flow.login,
    startedAt: flow.startedAt,
    expiresAt: flow.expiresAt,
    state: flow.state,
    reason: flow.reason,
    authUrl: flow.authUrl,
    deviceCode: flow.deviceCode,
    info: flow.info,
    progress: flow.progress,
    prompt: flow.pending?.view ?? null
  }
}

/**
 * Waits for pi's login to end, then ends the flow: done, with the login's cooldowns ended (an
 * operator's pause stays), or failed with pi's first line. Never rejects.
 *
 * @param flow - the flow
 * @param login - pi's login, running
 * @param clock - the time now
 */
async function settleFlow(flow: Flow, login: Promise<void>, clock: () => number): Promise<void> {
  try {
    await login
  } catch (error) {
    endFlow(flow, 'failed', summarizeAuthError(errorMessage(error)), clock())
    return
  }
  clearCooldownsFor({ provider: flow.login, keepPauses: true })
  endFlow(flow, 'done', null, clock())
}

/**
 * Starts logging a login in again, unless it is not allowed, not an account login, or a flow
 * already runs.
 *
 * @param start - who, which login, whether it is allowed, and the clock
 * @returns the flow's view, or why it was refused
 */
export async function startLoginAgain(start: LoginAgainStart): Promise<LoginAgainView | Refusal> {
  if (!start.allowed) {
    return refused(
      HTTP_FORBIDDEN,
      'login_not_allowed',
      `Logging in from the admin UI is off: turn on adminUi.allowLogin in proxy-config.json (or PI_SWITCHBOARD_ADMIN_ALLOW_LOGIN) and reload. ${consoleLoginHowTo()}`
    )
  }
  const account = await (start.accountLogin ?? isAccountLogin)(start.login)
  if (account === undefined) return notFound('unknown_login', `There is no login ${start.login}.`)
  if (!account) {
    return refused(
      HTTP_CONFLICT,
      'not_an_account_login',
      `${start.login} is an API key: the admin UI logs only account (OAuth) logins in again. Enter a new key in the console.`
    )
  }
  if (current?.state === 'running') {
    return refused(
      HTTP_CONFLICT,
      'login_in_progress',
      `${current.operator} is logging ${current.login} in again; it ends by ${new Date(current.expiresAt).toISOString()}.`
    )
  }
  const controller = new AbortController()
  const flow: Flow = {
    id: randomUUID(),
    login: start.login,
    operator: start.operator,
    startedAt: start.now,
    expiresAt: start.now + FLOW_LIFETIME_MS,
    controller,
    timer: setTimeout(() => {
      endFlow(flow, 'expired', null, start.now + FLOW_LIFETIME_MS)
    }, FLOW_LIFETIME_MS).unref(),
    state: 'running',
    reason: null,
    endedAt: null,
    authUrl: null,
    deviceCode: null,
    info: [],
    progress: null,
    pending: undefined,
    nextPromptId: 0
  }
  current = flow
  auditLogger.info('{operator} started logging {login} in again from the admin UI', {
    operator: start.operator,
    login: start.login
  })
  const clock = (): number => Date.now()
  const run = start.run ?? piLogin
  void settleFlow(
    flow,
    run(start.login, {
      signal: controller.signal,
      prompt: (prompt) => askEditor(flow, prompt, clock),
      notify: (event) => {
        if (flow.state === 'running') noteEvent(flow, event)
      }
    }),
    clock
  )
  return viewOf(flow)
}

/**
 * Reads the flow for an editor: their own (running, or ended in the last 10 minutes), or who holds
 * the one that runs.
 *
 * @param operator - the editor reading
 * @param now - the current time
 * @returns the read
 */
export function readLoginAgain(operator: string, now: number): LoginAgainRead {
  const flow = current
  if (flow === undefined) return { flow: null, busy: null }
  if (flow.state !== 'running' && flow.endedAt !== null && now - flow.endedAt > ENDED_KEPT_MS) {
    return { flow: null, busy: null }
  }
  if (flow.operator === operator) return { flow: viewOf(flow), busy: null }
  return {
    flow: null,
    busy:
      flow.state === 'running'
        ? { login: flow.login, operator: flow.operator, expiresAt: flow.expiresAt }
        : null
  }
}

/** An editor's answer to the prompt pi shows them. */
export interface LoginAgainAnswer {
  readonly operator: string
  readonly flow: string
  readonly prompt: number
  readonly value: string
}

/**
 * Finds the running flow an editor may act on.
 *
 * @param operator - the editor
 * @param id - the flow they name
 * @returns the flow, or why they may not
 */
function ownFlow(operator: string, id: string): Flow | Refusal {
  const flow = current
  if (flow === undefined || flow.id !== id) {
    return notFound('unknown_flow', 'No such login flow runs: start it again.')
  }
  if (flow.operator !== operator) {
    return refused(HTTP_FORBIDDEN, 'not_your_flow', `${flow.operator} started this login flow.`)
  }
  if (flow.state !== 'running') {
    return refused(HTTP_CONFLICT, 'flow_ended', `This login flow has ended (${flow.state}).`)
  }
  return flow
}

/**
 * Passes an editor's answer to the prompt pi waits on.
 *
 * @param answer - who, which flow and prompt, and the answer; never logged
 * @returns the flow's view, or why the answer was refused
 */
export function answerLoginAgain(answer: LoginAgainAnswer): LoginAgainView | Refusal {
  const flow = ownFlow(answer.operator, answer.flow)
  if ('status' in flow) return flow
  const pending = flow.pending
  if (pending?.view.id !== answer.prompt) {
    return refused(
      HTTP_CONFLICT,
      'no_such_prompt',
      'pi is not asking that now; read the flow again.'
    )
  }
  if (
    pending.view.kind === 'choose' &&
    !pending.view.options.some((option) => option.id === answer.value)
  ) {
    return refused(HTTP_CONFLICT, 'invalid_choice', 'That is not one of the choices pi offers.')
  }
  flow.pending = undefined
  pending.resolve(answer.value)
  return viewOf(flow)
}

/**
 * Cancels the flow an editor started.
 *
 * @param operator - the editor
 * @param id - the flow
 * @param now - the current time
 * @returns the flow's view, or why it was refused
 */
export function cancelLoginAgain(
  operator: string,
  id: string,
  now: number
): LoginAgainView | Refusal {
  const flow = ownFlow(operator, id)
  if ('status' in flow) return flow
  endFlow(flow, 'cancelled', null, now)
  return viewOf(flow)
}

/** Ends and forgets the flow, for tests and a stopping proxy. */
export function resetLoginAgain(): void {
  if (current !== undefined) endFlow(current, 'cancelled', null, Date.now())
  current = undefined
}
