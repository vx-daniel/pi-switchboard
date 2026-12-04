/**
 * What an editor does to a login on the Accounts page (#367, phase 2), as the console's account
 * menu does: move it earlier or later in its provider's order (#433), disable or enable it, label
 * it, pause it for a while (#432), and end its cooldowns. Logging in and out stay in a terminal; nothing here touches a
 * credential.
 *
 * @packageDocumentation
 */

import {
  type Account,
  AccountsSchema,
  ApiError,
  EndedCooldownsSchema,
  sendApi
} from '@proxy/admin/web/api'
import { type UseMutationResult, useMutation, useQueryClient } from '@tanstack/react-query'
import { type ReactElement, useState } from 'react'

/** A change to the logins. */
export type LoginWrite =
  | {
      readonly kind: 'order'
      /** The login moved, whose card shows a refusal. */
      readonly login: string
      readonly provider: string
      /** Every login of the provider, first called first. */
      readonly order: readonly string[]
    }
  | {
      readonly kind: 'disabled'
      readonly login: string
      readonly disabled: boolean
      readonly confirm: boolean
    }
  | { readonly kind: 'label'; readonly login: string; readonly label: string }
  | { readonly kind: 'pause'; readonly login: string; readonly minutes: number }
  | { readonly kind: 'cooldowns'; readonly login: string | undefined }

/**
 * Sends a change to the logins.
 *
 * @param write - the change
 * @returns the Accounts page's data after it, or `undefined` after ending cooldowns
 */
async function sendLogin(write: LoginWrite): Promise<Account[] | undefined> {
  if (write.kind === 'cooldowns') {
    const query = write.login === undefined ? '' : `?provider=${encodeURIComponent(write.login)}`
    await sendApi({ method: 'DELETE', path: `/cooldowns${query}` }, EndedCooldownsSchema)
    return undefined
  }
  if (write.kind === 'pause') {
    return sendApi(
      {
        method: 'POST',
        path: `/logins/${encodeURIComponent(write.login)}/pause`,
        body: { minutes: write.minutes }
      },
      AccountsSchema
    )
  }
  if (write.kind === 'order') {
    return sendApi(
      {
        method: 'PUT',
        path: `/providers/${encodeURIComponent(write.provider)}/order`,
        body: { order: write.order }
      },
      AccountsSchema
    )
  }
  const path = `/logins/${encodeURIComponent(write.login)}`
  switch (write.kind) {
    case 'disabled':
      return sendApi(
        {
          method: 'PUT',
          path: `${path}/disabled`,
          body: { disabled: write.disabled, confirm: write.confirm }
        },
        AccountsSchema
      )
    case 'label':
    default:
      return sendApi(
        { method: 'PUT', path: `${path}/label`, body: { label: write.label } },
        AccountsSchema
      )
  }
}

/**
 * Says whether a refusal asks the operator to confirm the change: only an unconfirmed one does.
 *
 * @param error - why the change failed
 * @param write - the change
 * @returns whether to ask them
 */
function asksToConfirm(error: Error, write: LoginWrite): boolean {
  return (
    error instanceof ApiError &&
    error.code === 'confirm_required' &&
    write.kind === 'disabled' &&
    !write.confirm
  )
}

/**
 * The Accounts page's writes: each answers with the page's data, or for cooldowns has the
 * accounts and the status strip read again. Disabling a provider's last enabled login asks once.
 *
 * @returns the mutation
 */
export function useLoginWrites(): UseMutationResult<Account[] | undefined, Error, LoginWrite> {
  const queryClient = useQueryClient()
  const mutation = useMutation({
    mutationFn: sendLogin,
    onSuccess: async (accounts) => {
      if (accounts === undefined) {
        await queryClient.invalidateQueries({ queryKey: ['accounts'] })
        await queryClient.invalidateQueries({ queryKey: ['status'] })
      } else {
        queryClient.setQueryData(['accounts'], accounts)
      }
    },
    onError: (error, write) => {
      if (
        write.kind === 'disabled' &&
        asksToConfirm(error, write) &&
        window.confirm(error.message)
      ) {
        mutation.mutate({ ...write, confirm: true })
      }
    }
  })
  return mutation
}

/**
 * Says why the last change to a login was refused, unless it only asked for a confirmation.
 *
 * @param mutation - the writes
 * @param login - the login
 * @returns the message, or `undefined`
 */
export function refusalFor(
  mutation: UseMutationResult<Account[] | undefined, Error, LoginWrite>,
  login: string
): string | undefined {
  const { error, variables } = mutation
  if (!(error instanceof ApiError) || variables === undefined || variables.login !== login) {
    return undefined
  }
  return asksToConfirm(error, variables) ? undefined : error.message
}

/** What a login's actions are given. */
interface AccountActionsView {
  readonly account: Account
  /** Its provider's logins, first called first. */
  readonly order: readonly string[]
  readonly write: (write: LoginWrite) => void
  readonly busy: boolean
}

/**
 * Moves a login one place in its provider's order.
 *
 * @param order - the provider's logins, first called first
 * @param login - the login to move
 * @param step - `-1` to call it earlier, `1` later
 * @returns the new order
 */
function moved(order: readonly string[], login: string, step: -1 | 1): string[] {
  const from = order.indexOf(login)
  const next = [...order]
  const swapped = next[from + step]
  if (from < 0 || swapped === undefined) return next
  next[from + step] = login
  next[from] = swapped
  return next
}

/**
 * The arrows that move a login earlier or later in its provider's order (#433).
 *
 * @param arrows - the login, its provider's order, and how to change it
 * @returns the two buttons, or nothing for a provider's only login
 */
function OrderArrows(arrows: AccountActionsView): ReactElement | null {
  const { account, order, write, busy } = arrows
  if (order.length <= 1) return null
  const position = order.indexOf(account.provider)
  const move = (step: -1 | 1): void => {
    write({
      kind: 'order',
      login: account.provider,
      provider: account.base,
      order: moved(order, account.provider, step)
    })
  }
  return (
    <div className="join">
      <button
        type="button"
        className="btn btn-xs join-item"
        aria-label={`Call ${account.provider} earlier`}
        disabled={busy || position <= 0}
        onClick={() => {
          move(-1)
        }}
      >
        ↑
      </button>
      <button
        type="button"
        className="btn btn-xs join-item"
        aria-label={`Call ${account.provider} later`}
        disabled={busy || position >= order.length - 1}
        onClick={() => {
          move(1)
        }}
      >
        ↓
      </button>
    </div>
  )
}

/** The pauses the Accounts page offers: the length in minutes, and its label (#432). */
const PAUSES: readonly { readonly minutes: number; readonly label: string }[] = [
  { minutes: 15, label: '15 min' },
  { minutes: 60, label: '1 h' },
  { minutes: 240, label: '4 h' }
]

/**
 * The buttons that pause a login for 15 minutes, an hour or four hours (#432).
 *
 * @param pause - the login, how to change it, and whether a change is running
 * @returns the buttons
 */
function PauseButtons(pause: {
  readonly login: string
  readonly write: (write: LoginWrite) => void
  readonly busy: boolean
}): ReactElement {
  const { login, write, busy } = pause
  return (
    <div className="join">
      <span className="join-item flex items-center px-2 text-xs text-base-content/60">Pause</span>
      {PAUSES.map((choice) => (
        <button
          key={choice.minutes}
          type="button"
          className="btn btn-xs join-item"
          aria-label={`Pause ${login} for ${choice.label}`}
          disabled={busy}
          onClick={() => {
            write({ kind: 'pause', login, minutes: choice.minutes })
          }}
        >
          {choice.label}
        </button>
      ))}
    </div>
  )
}

/**
 * An editor's actions on one login.
 *
 * @param actions - the login, and how to change it
 * @returns the buttons, and the label field while it is open
 */
export function AccountActions(actions: AccountActionsView): ReactElement {
  const { account, write } = actions
  const { place } = account
  const [labelling, setLabelling] = useState(false)
  const [label, setLabel] = useState(account.label ?? '')
  const disabled = place?.disabled === true
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-1">
        <OrderArrows {...actions} />
        <PauseButtons login={account.provider} write={write} busy={actions.busy} />
        <button
          type="button"
          className="btn btn-xs"
          disabled={actions.busy}
          onClick={() => {
            write({
              kind: 'disabled',
              login: account.provider,
              disabled: !disabled,
              confirm: false
            })
          }}
        >
          {disabled ? 'Enable' : 'Disable'}
        </button>
        <button
          type="button"
          className="btn btn-xs"
          onClick={() => {
            setLabelling(!labelling)
          }}
        >
          Label…
        </button>
        {account.cooldowns.length === 0 ? null : (
          <button
            type="button"
            className="btn btn-xs"
            disabled={actions.busy}
            onClick={() => {
              write({ kind: 'cooldowns', login: account.provider })
            }}
          >
            End cooldowns
          </button>
        )}
      </div>
      {labelling ? (
        <div className="flex gap-2">
          <input
            className="input input-xs w-48"
            aria-label={`Label for ${account.provider}`}
            placeholder="work, personal…"
            value={label}
            onChange={(event) => {
              setLabel(event.target.value)
            }}
          />
          <button
            type="button"
            className="btn btn-xs"
            disabled={actions.busy}
            onClick={() => {
              write({ kind: 'label', login: account.provider, label })
              setLabelling(false)
            }}
          >
            Save
          </button>
        </div>
      ) : null}
    </div>
  )
}
