/**
 * Logging a login in again from the admin UI (#484): the Health tab's section, which starts it or
 * says why the console is needed, and the dialog that walks the editor through pi's login: the
 * choice, the sign-in address and the code the provider shows, and how it ended.
 *
 * @remarks
 * A code is typed into a field that is cleared when it is sent. It is passed to the proxy once and
 * kept nowhere on the page: not in the query cache, not in state, not in a message. The page reads
 * the flow every second while one runs, and stops when it ends.
 *
 * @packageDocumentation
 */

import { ApiError } from '@proxy/admin/web/api'
import { CopyButton, Panel } from '@proxy/admin/web/kit'
import {
  answerLoginAgain,
  cancelLoginAgain,
  type LoginAgainPrompt,
  type LoginAgainRead,
  type LoginAgainView,
  readLoginAgain,
  startLoginAgain
} from '@proxy/admin/web/login-again-api'
import { STATUS_KEY, useStatus } from '@proxy/admin/web/queries'
import {
  type QueryClient,
  type UseQueryResult,
  useMutation,
  useQuery,
  useQueryClient
} from '@tanstack/react-query'
import { type ReactElement, useEffect, useRef, useState } from 'react'

/** The query key of the editor's login-again flow, and who holds the one that runs. */
const LOGIN_AGAIN_KEY = ['login-again'] as const
/** How often the page reads a flow that runs, in milliseconds. */
const POLL_MS = 1000
/** What the dialog says when a send or a read fails without a message of its own. */
const NO_ANSWER = 'The proxy did not answer.'

/** A prompt that takes a typed value: the code the provider shows, or a line of text. */
type TypedPrompt = Extract<LoginAgainPrompt, { readonly kind: 'code' | 'text' }>

/**
 * Reads the editor's login-again flow, every second while one runs or another editor's does (#484).
 *
 * @param enabled - whether to read: editors only
 * @returns the query
 */
function useLoginAgainRead(enabled: boolean): UseQueryResult<LoginAgainRead> {
  return useQuery({
    queryKey: LOGIN_AGAIN_KEY,
    queryFn: readLoginAgain,
    enabled,
    refetchInterval: (query) => {
      const read = query.state.data
      const live = read !== undefined && (read.busy !== null || read.flow?.state === 'running')
      return live ? POLL_MS : false
    }
  })
}

/**
 * Stores a flow the proxy answered with, keeping who holds another editor's flow.
 *
 * @param queryClient - the query cache
 * @param flow - the flow as the proxy answered it
 */
function showFlow(queryClient: QueryClient, flow: LoginAgainView): void {
  queryClient.setQueryData<LoginAgainRead>(LOGIN_AGAIN_KEY, (old) => ({
    flow,
    busy: old?.busy ?? null
  }))
}

/** What a login's Health tab is given to log it in again. */
export interface LoginAgainControls {
  /** Whether an editor may log a login in again from here (`adminUi.allowLogin`). */
  readonly allowed: boolean
  /** How to log a login in again on the proxy's machine, around `command`. */
  readonly howTo: string
  /** The console command that logs a login in again on the proxy's machine. */
  readonly command: string
  /** Another editor's flow that runs now, or `null`. */
  readonly busy: LoginAgainRead['busy']
  /** Starts logging a login in again; the dialog opens when the proxy starts it. */
  readonly start: (login: string) => void
  /**
   * Why the last start was refused, for this login.
   *
   * @param login - the login
   * @returns the proxy's message, or `undefined`
   */
  readonly refusal: (login: string) => string | undefined
}

/** The Accounts page's login-again pieces: the controls for the Health tab, and the dialog. */
export interface LoginAgainPage {
  /** The controls; `undefined` for a viewer. */
  readonly controls: LoginAgainControls | undefined
  /** The dialog while a flow is open, or `null`. */
  readonly dialog: ReactElement | null
}

/**
 * Holds the login-again flow of the Accounts page: starting it, reading it, and the dialog that
 * shows it. Refreshes the logins and the status when a flow is done (#484).
 *
 * @param enabled - whether the viewer is an editor
 * @returns the controls and the dialog
 */
export function useLoginAgain(enabled: boolean): LoginAgainPage {
  const queryClient = useQueryClient()
  const status = useStatus()
  const read = useLoginAgainRead(enabled)
  const [dialogLogin, setDialogLogin] = useState<string | undefined>(undefined)
  const start = useMutation({
    mutationFn: startLoginAgain,
    onSuccess: (flow) => {
      showFlow(queryClient, flow)
      setDialogLogin(flow.login)
    }
  })
  const doneId = read.data?.flow?.state === 'done' ? read.data.flow.id : undefined
  useEffect(() => {
    if (doneId === undefined) return
    void queryClient.invalidateQueries({ queryKey: ['accounts'] })
    void queryClient.invalidateQueries({ queryKey: STATUS_KEY })
  }, [doneId, queryClient])
  if (!enabled) return { controls: undefined, dialog: null }
  const logins = status.data?.logins
  const controls: LoginAgainControls = {
    allowed: logins?.allowLogin === true,
    howTo: logins?.howTo ?? '',
    command: logins?.command ?? '',
    busy: read.data?.busy ?? null,
    start: (login) => {
      start.mutate(login)
    },
    refusal: (login) =>
      start.error instanceof ApiError && start.variables === login ? start.error.message : undefined
  }
  return {
    controls,
    dialog:
      dialogLogin === undefined ? null : (
        <LoginAgainDialog
          login={dialogLogin}
          onClose={() => {
            setDialogLogin(undefined)
          }}
        />
      )
  }
}

/**
 * The Health tab's section for logging a login in again (#484): a button when the admin UI may
 * start it, else the console command with a copy button; the refusal and another editor's flow.
 *
 * @param section - the login and its controls
 * @param section.login - the login
 * @param section.controls - the controls the Accounts page gives
 * @returns the section
 */
export function LoginAgainSection(section: {
  readonly login: string
  readonly controls: LoginAgainControls
}): ReactElement {
  const { login, controls } = section
  const { busy } = controls
  const refusal = controls.refusal(login)
  return (
    <Panel
      icon="shield"
      tone="teal"
      title="Log in again"
      sub="signs this login in again with pi's own login flow"
    >
      <div className="flex flex-col gap-3 text-sm">
        {busy === null ? null : (
          <p className="text-base-content/70">
            {`Another editor, ${busy.operator}, is logging ${busy.login} in again now.`}
          </p>
        )}
        {controls.allowed ? (
          <div>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy !== null}
              onClick={() => {
                controls.start(login)
              }}
            >
              Log in again
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-base-content/70">
              Logging in again from the admin UI is off on this proxy (adminUi.allowLogin).{' '}
              {controls.howTo}
            </p>
            <div className="flex items-start gap-2">
              <code className="block min-w-0 flex-1 rounded-field bg-base-200 p-3 font-mono text-xs break-all">
                {controls.command}
              </code>
              <CopyButton text={controls.command} label="the console command" />
            </div>
          </div>
        )}
        {refusal === undefined ? null : (
          <div role="alert" className="alert alert-error alert-soft text-sm">
            {refusal}
          </div>
        )}
      </div>
    </Panel>
  )
}

/**
 * The form that takes the code or the text pi asks for. The value is cleared when it is sent.
 *
 * @param form - the prompt, whether a send is running, and how to send the value
 * @param form.prompt - the prompt
 * @param form.sending - whether a send is running
 * @param form.onSend - sends the value once
 * @returns the form
 */
function TypedAnswer(form: {
  readonly prompt: TypedPrompt
  readonly sending: boolean
  readonly onSend: (value: string) => void
}): ReactElement {
  const { prompt, sending, onSend } = form
  const [value, setValue] = useState('')
  const submit = (event: { readonly preventDefault: () => void }): void => {
    event.preventDefault()
    const typed = value.trim()
    if (typed === '' || sending) return
    setValue('')
    onSend(typed)
  }
  return (
    <form className="flex flex-col gap-2" onSubmit={submit}>
      <label className="flex flex-col gap-1 text-sm">
        {prompt.message}
        <input
          type="text"
          className="input w-full font-mono"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder={prompt.placeholder ?? undefined}
          value={value}
          disabled={sending}
          onChange={(event) => {
            setValue(event.target.value)
          }}
        />
      </label>
      <div>
        <button
          type="submit"
          className="btn btn-primary btn-sm"
          disabled={sending || value.trim() === ''}
        >
          Send
        </button>
      </div>
    </form>
  )
}

/**
 * The question pi asks now: a choice of buttons, or the typed code or text.
 *
 * @param block - the prompt, whether a send is running, and how to answer it
 * @param block.prompt - the prompt
 * @param block.sending - whether a send is running
 * @param block.onAnswer - answers the prompt with a value
 * @returns the question
 */
function PromptBlock(block: {
  readonly prompt: LoginAgainPrompt
  readonly sending: boolean
  readonly onAnswer: (promptId: number, value: string) => void
}): ReactElement {
  const { prompt, sending, onAnswer } = block
  if (prompt.kind !== 'choose') {
    return (
      <TypedAnswer
        key={prompt.id}
        prompt={prompt}
        sending={sending}
        onSend={(value) => {
          onAnswer(prompt.id, value)
        }}
      />
    )
  }
  return (
    <div className="flex flex-col gap-2">
      <p>{prompt.message}</p>
      {prompt.options.map((option) => (
        <button
          key={option.id}
          type="button"
          className="btn h-auto justify-start py-2 text-left"
          disabled={sending}
          onClick={() => {
            onAnswer(prompt.id, option.id)
          }}
        >
          <span className="flex flex-col items-start">
            <span>{option.label}</span>
            {option.description === null ? null : (
              <span className="text-xs text-base-content/60">{option.description}</span>
            )}
          </span>
        </button>
      ))}
    </div>
  )
}

/**
 * How a flow ended, in words, or nothing while it runs.
 *
 * @param end - the flow
 * @returns the note, or nothing
 */
function EndNote(end: { readonly flow: LoginAgainView }): ReactElement | null {
  const { flow } = end
  if (flow.state === 'done') {
    return (
      <div
        role="status"
        className={`alert alert-soft ${flow.reason === null ? 'alert-success' : 'alert-warning'}`}
      >
        {flow.reason === null
          ? 'Logged in again. The login is ready to use.'
          : `Logged in again. ${flow.reason}`}
      </div>
    )
  }
  if (flow.state === 'failed') {
    return (
      <div role="alert" className="alert alert-error alert-soft">
        {`Could not log in again: ${flow.reason ?? 'unknown reason'}`}
      </div>
    )
  }
  if (flow.state === 'expired') {
    return (
      <div role="alert" className="alert alert-warning alert-soft">
        The login was not finished in time. Start again.
      </div>
    )
  }
  if (flow.state === 'cancelled') {
    return (
      <div role="status" className="alert alert-soft">
        {flow.reason === null
          ? 'Cancelled. The login was not changed.'
          : `Cancelled: ${flow.reason} The login was not changed.`}
      </div>
    )
  }
  if (flow.stopping) {
    return (
      <p role="status" className="text-base-content/70">
        Stopping: waiting for pi to end the login…
      </p>
    )
  }
  return null
}

/**
 * The sign-in address, the device code and pi's notes, each with its links.
 *
 * @param info - the flow
 * @param info.flow - the flow
 * @returns the details
 */
function SignInDetails(info: { readonly flow: LoginAgainView }): ReactElement {
  const { flow } = info
  return (
    <div className="flex flex-col gap-3 text-sm">
      {flow.authUrl === null ? null : (
        <div className="flex flex-col gap-1">
          <a
            className="link break-all"
            href={flow.authUrl.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            {flow.authUrl.url}
          </a>
          {flow.authUrl.instructions === null ? null : (
            <p className="text-base-content/70">{flow.authUrl.instructions}</p>
          )}
        </div>
      )}
      {flow.deviceCode === null ? null : (
        <p>
          Enter the code <code className="font-mono text-base">{flow.deviceCode.userCode}</code> at{' '}
          <a
            className="link break-all"
            href={flow.deviceCode.verificationUri}
            target="_blank"
            rel="noopener noreferrer"
          >
            {flow.deviceCode.verificationUri}
          </a>
        </p>
      )}
      {flow.info.map((note) => (
        <div key={note.message} className="flex flex-col gap-1">
          <p>{note.message}</p>
          {note.links.map((link) => (
            <a
              key={link.url}
              className="link break-all"
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              {link.label ?? link.url}
            </a>
          ))}
        </div>
      ))}
    </div>
  )
}

/**
 * The dialog that logs a login in again: it starts with the flow the proxy started, reads it every
 * second while it runs, and cancels a running flow when it is closed.
 *
 * @param dialog - the login and how to close the dialog
 * @param dialog.login - the login
 * @param dialog.onClose - closes the dialog
 * @returns the dialog
 */
function LoginAgainDialog(dialog: {
  readonly login: string
  readonly onClose: () => void
}): ReactElement {
  const { login, onClose } = dialog
  const queryClient = useQueryClient()
  const read = useLoginAgainRead(true)
  const flow = read.data?.flow ?? null
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const inFlight = useRef(false)

  const cancel = async (): Promise<void> => {
    if (flow === null) return
    try {
      showFlow(queryClient, await cancelLoginAgain(flow.id))
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : NO_ANSWER)
    }
  }
  const close = (): void => {
    if (flow?.cancellable === true) void cancel()
    onClose()
  }
  const answer = async (promptId: number, value: string): Promise<void> => {
    if (flow === null || inFlight.current) return
    inFlight.current = true
    setSending(true)
    setError(undefined)
    try {
      showFlow(queryClient, await answerLoginAgain(flow.id, promptId, value))
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : NO_ANSWER)
    } finally {
      inFlight.current = false
      setSending(false)
    }
  }
  const cancellable = flow?.cancellable === true
  return (
    <div className="modal modal-open items-start pt-[8vh]">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="login-again-title"
        className="modal-box max-w-lg"
        onKeyDown={(event) => {
          if (event.key === 'Escape') close()
        }}
      >
        <h3 id="login-again-title" className="text-lg font-semibold">
          {`Log in again: ${login}`}
        </h3>
        <div className="flex flex-col gap-3 pt-3 text-sm">
          {flow === null ? (
            <p className="text-base-content/70">Starting the login…</p>
          ) : (
            <>
              {flow.progress === null ? null : (
                <p className="text-base-content/70">{flow.progress}</p>
              )}
              <SignInDetails flow={flow} />
              {flow.prompt === null ? null : (
                <PromptBlock
                  prompt={flow.prompt}
                  sending={sending}
                  onAnswer={(promptId, value) => {
                    void answer(promptId, value)
                  }}
                />
              )}
              <EndNote flow={flow} />
            </>
          )}
        </div>
        {error === undefined ? null : (
          <div role="alert" className="alert alert-error alert-soft mt-3 text-sm">
            {error}
          </div>
        )}
        <div className="modal-action">
          {cancellable ? (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                void cancel()
              }}
            >
              Cancel
            </button>
          ) : null}
          <button type="button" className="btn btn-primary" autoFocus onClick={close}>
            Close
          </button>
        </div>
      </div>
    </div>
  )
}
