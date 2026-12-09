/**
 * The admin UI's client for logging a login in again (#484): the four login-again routes under
 * `/admin/api`, each answer checked against its schema.
 *
 * @packageDocumentation
 */

import { readApi, sendApi } from '@proxy/admin/web/api'
import * as z from 'zod'

/** What pi asks the editor now: a choice, the code the provider shows, or a line of text. */
const LoginAgainPromptSchema = z.discriminatedUnion('kind', [
  z.looseObject({
    id: z.int(),
    kind: z.literal('choose'),
    message: z.string().trim(),
    options: z.array(
      z.looseObject({
        id: z.string().trim(),
        label: z.string().trim(),
        description: z.string().trim().nullable()
      })
    )
  }),
  z.looseObject({
    id: z.int(),
    kind: z.enum(['code', 'text']),
    message: z.string().trim(),
    placeholder: z.string().trim().nullable()
  })
])

/** A login-again flow as its editor sees it (#484). */
const LoginAgainViewSchema = z.looseObject({
  id: z.string().trim(),
  login: z.string().trim(),
  startedAt: z.number(),
  expiresAt: z.number(),
  state: z.enum(['running', 'done', 'failed', 'cancelled', 'expired']),
  /** Why it ended other than done, in fixed words; `null` when there is nothing to say. */
  reason: z.string().trim().nullable(),
  /** Whether it was asked to stop and waits for pi to settle. */
  stopping: z.boolean(),
  /** Whether a cancel may still be asked: once pi has stored the credential, it may not. */
  cancellable: z.boolean(),
  authUrl: z.looseObject({ url: z.url(), instructions: z.string().trim().nullable() }).nullable(),
  deviceCode: z.looseObject({ userCode: z.string().trim(), verificationUri: z.url() }).nullable(),
  info: z.array(
    z.looseObject({
      message: z.string().trim(),
      links: z.array(z.looseObject({ url: z.url(), label: z.string().trim().nullable() }))
    })
  ),
  progress: z.string().trim().nullable(),
  prompt: LoginAgainPromptSchema.nullable()
})
/** A login-again flow. */
export type LoginAgainView = z.infer<typeof LoginAgainViewSchema>
/** What a login-again flow asks now. */
export type LoginAgainPrompt = z.infer<typeof LoginAgainPromptSchema>

/** `GET /admin/api/login-again`: the editor's own flow, or who holds the one that runs. */
const LoginAgainReadSchema = z.looseObject({
  flow: LoginAgainViewSchema.nullable(),
  busy: z
    .looseObject({ login: z.string().trim(), operator: z.string().trim(), expiresAt: z.number() })
    .nullable()
})
/** What a read of the login-again flow answers. */
export type LoginAgainRead = z.infer<typeof LoginAgainReadSchema>

/**
 * Starts logging a login in again from the admin UI, as an editor (#484).
 *
 * @param login - the login
 * @returns the flow, as it starts
 * @throws ApiError when the proxy refuses (`login_not_allowed`, `not_an_account_login`,
 *   `login_in_progress`, `unknown_login`)
 */
export function startLoginAgain(login: string): Promise<LoginAgainView> {
  return sendApi(
    { method: 'POST', path: `/logins/${encodeURIComponent(login)}/login-again` },
    LoginAgainViewSchema
  )
}

/**
 * Reads the editor's login-again flow, or who holds the one that runs.
 *
 * @returns the flow and the busy note
 */
export function readLoginAgain(): Promise<LoginAgainRead> {
  return readApi('/login-again', LoginAgainReadSchema)
}

/**
 * Answers the prompt a login-again flow shows.
 *
 * @param flow - the flow's ID
 * @param prompt - the prompt's ID
 * @param value - the answer: an option's ID, the code, or the text
 * @returns the flow after the answer
 */
export function answerLoginAgain(
  flow: string,
  prompt: number,
  value: string
): Promise<LoginAgainView> {
  return sendApi(
    { method: 'POST', path: '/login-again/answer', body: { flow, prompt, value } },
    LoginAgainViewSchema
  )
}

/**
 * Cancels the editor's login-again flow.
 *
 * @param flow - the flow's ID
 * @returns the flow, cancelled
 */
export function cancelLoginAgain(flow: string): Promise<LoginAgainView> {
  return sendApi(
    { method: 'DELETE', path: `/login-again/${encodeURIComponent(flow)}` },
    LoginAgainViewSchema
  )
}
