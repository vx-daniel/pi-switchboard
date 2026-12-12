/**
 * What an editor does to a login on the Accounts page (#367, phase 2), as the console's account
 * menu does: move it earlier or later in its provider's order (#433), disable or enable it, label
 * it, pause it for a while (#432), and end its cooldowns. Logging in and out stay in a terminal;
 * nothing here touches a credential. Each control is an editor's only; the drawer leaves them out
 * for a viewer.
 *
 * @packageDocumentation
 */

import { isDisabled } from '@proxy/admin/web/accounts/rows'
import {
  type Account,
  AccountsSchema,
  ApiError,
  EndedCooldownsSchema,
  sendApi
} from '@proxy/admin/web/api'
import { type UseMutationResult, useMutation, useQueryClient } from '@tanstack/react-query'
import { type ReactElement, useId, useState } from 'react'

/** A change to the logins. */
export type LoginWrite =
  | {
      readonly kind: 'order'
      /** The login moved, whose row shows a refusal. */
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

/** What a login's controls are given. */
export interface ControlView {
  readonly account: Account
  readonly write: (write: LoginWrite) => void
  readonly busy: boolean
}

/** What the order arrows are given: the control's view, and its provider's logins in order. */
export interface OrderView extends ControlView {
  /** Its provider's logins, first called first. */
  readonly order: readonly string[]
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
export function OrderArrows(arrows: OrderView): ReactElement | null {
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
        className="btn btn-sm join-item"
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
        className="btn btn-sm join-item"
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
export function PauseButtons(pause: ControlView): ReactElement {
  const { account, write, busy } = pause
  return (
    <div className="join">
      <span className="join-item flex items-center px-2 text-xs text-base-content/60">Pause</span>
      {PAUSES.map((choice) => (
        <button
          key={choice.minutes}
          type="button"
          className="btn btn-sm join-item"
          aria-label={`Pause ${account.provider} for ${choice.label}`}
          disabled={busy}
          onClick={() => {
            write({ kind: 'pause', login: account.provider, minutes: choice.minutes })
          }}
        >
          {choice.label}
        </button>
      ))}
    </div>
  )
}

/**
 * The button that ends a login's cooldowns now, whatever the reason.
 *
 * @param end - the login, and how to change it
 * @returns the button
 */
export function EndNowButton(end: ControlView): ReactElement {
  const { account, write, busy } = end
  return (
    <button
      type="button"
      className="btn btn-sm"
      disabled={busy}
      onClick={() => {
        write({ kind: 'cooldowns', login: account.provider })
      }}
    >
      End now
    </button>
  )
}

/**
 * The switch that routes through a login, or turns routing away from it: the one way to take a
 * login out of routing (`routing.logins.disabled`).
 *
 * @param routing - the login, and how to change it
 * @returns the switch, with what it does
 */
export function RoutingSwitch(routing: ControlView): ReactElement {
  const { account, write, busy } = routing
  const routed = !isDisabled(account)
  return (
    <label className="label cursor-pointer justify-start gap-3">
      <input
        type="checkbox"
        className="toggle toggle-primary toggle-sm"
        checked={routed}
        disabled={busy}
        aria-label={`Route through ${account.provider}`}
        onChange={() => {
          write({ kind: 'disabled', login: account.provider, disabled: routed, confirm: false })
        }}
      />
      <span className="text-sm">
        {routed ? 'Routed through this login' : 'Off: routing never calls this login'}
      </span>
    </label>
  )
}

/**
 * The field that labels a login: what the operator calls it, shown here and in the TUI.
 *
 * @param field - the login, and how to change it
 * @returns the field and its Save button
 */
export function LabelField(field: ControlView): ReactElement {
  const { account, write, busy } = field
  const [label, setLabel] = useState(account.label ?? '')
  return (
    <form
      className="flex flex-wrap gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        write({ kind: 'label', login: account.provider, label })
      }}
    >
      <input
        className="input input-sm w-48 border-line-strong bg-base-100"
        aria-label={`Label for ${account.provider}`}
        placeholder="work, personal…"
        value={label}
        onChange={(event) => {
          setLabel(event.target.value)
        }}
      />
      <button type="submit" className="btn btn-sm" disabled={busy}>
        Save
      </button>
    </form>
  )
}

/** What a row's actions can do: an editor's writes and the test, and each provider's order. */
export interface RowActions {
  /** How an editor changes a login; absent for a viewer. */
  readonly write: ((write: LoginWrite) => void) | undefined
  /** Whether a change is running. */
  readonly busy: boolean
  /** Tests a login; absent for a viewer (#431). */
  readonly onTest: ((login: string) => void) | undefined
  /** The logins of a provider, first called first. */
  readonly orderOf: (base: string) => readonly string[]
}

/** What a row's menu is given: the login, how to open its drawer, and what its actions can do. */
interface RowMenuView {
  readonly account: Account
  readonly onOpen: () => void
  readonly actions: RowActions
}

/** One item of a row's menu: its label, and what it does. */
interface MenuItem {
  readonly key: string
  readonly label: string
  readonly disabled: boolean
  readonly run: () => void
}

/**
 * Lists a login's order item: moves it one place earlier or later in its provider's order.
 *
 * @param move - the login, its provider, the order, the step, and how to change it
 * @param move.login - the login
 * @param move.base - its provider
 * @param move.order - its provider's logins, first called first
 * @param move.step - `-1` to call it earlier, `1` later
 * @param move.write - how an editor changes it
 * @param move.busy - whether a change is running
 * @returns the menu item
 */
function moveItem(move: {
  readonly login: string
  readonly base: string
  readonly order: readonly string[]
  readonly step: -1 | 1
  readonly write: (write: LoginWrite) => void
  readonly busy: boolean
}): MenuItem {
  const { login, base, order, step, write, busy } = move
  return {
    key: step < 0 ? 'earlier' : 'later',
    label: step < 0 ? 'Move earlier in order' : 'Move later in order',
    disabled: busy,
    run: () => {
      write({ kind: 'order', login, provider: base, order: moved(order, login, step) })
    }
  }
}

/**
 * Lists a row's menu items: opening its drawer, then for an editor the test, the pauses, the end
 * of its cooldowns, its order and its routing, as far as the login allows each.
 *
 * @param view - the login, how to open its drawer, and its actions
 * @returns the items, in order
 */
function menuItems(view: RowMenuView): MenuItem[] {
  const { account, onOpen, actions } = view
  const open: MenuItem = { key: 'open', label: 'Open details', disabled: false, run: onOpen }
  const test = testItems(account.provider, actions.onTest)
  if (actions.write === undefined) return [open, ...test]
  const order = actions.orderOf(account.base)
  return [
    open,
    ...test,
    ...pauseItems(account.provider, actions.write, actions.busy),
    ...cooldownItems(account, actions.write, actions.busy),
    ...orderItems(account, order, actions.write, actions.busy),
    routingItem(account, actions.write, actions.busy)
  ]
}

/**
 * The test item, when the login can be tested (an editor's only).
 *
 * @param login - the login
 * @param onTest - tests a login; absent for a viewer
 * @returns the item, or nothing
 */
function testItems(login: string, onTest: ((login: string) => void) | undefined): MenuItem[] {
  if (onTest === undefined) return []
  return [
    {
      key: 'test',
      label: 'Test credential',
      disabled: false,
      run: () => {
        onTest(login)
      }
    }
  ]
}

/**
 * The pause items: one per length in PAUSES.
 *
 * @param login - the login
 * @param write - how an editor changes it
 * @param busy - whether a change is running
 * @returns one item per pause length
 */
function pauseItems(login: string, write: (write: LoginWrite) => void, busy: boolean): MenuItem[] {
  return PAUSES.map((choice) => ({
    key: `pause-${String(choice.minutes)}`,
    label: `Pause for ${choice.label}`,
    disabled: busy,
    run: () => {
      write({ kind: 'pause', login, minutes: choice.minutes })
    }
  }))
}

/**
 * The end-cooldown item, when the login is under a cooldown.
 *
 * @param account - the login
 * @param write - how an editor changes it
 * @param busy - whether a change is running
 * @returns the item, or nothing
 */
function cooldownItems(
  account: Account,
  write: (write: LoginWrite) => void,
  busy: boolean
): MenuItem[] {
  if (account.cooldowns.length === 0) return []
  return [
    {
      key: 'end-cooldowns',
      label: 'End cooldown now',
      disabled: busy,
      run: () => {
        write({ kind: 'cooldowns', login: account.provider })
      }
    }
  ]
}

/**
 * The order items: move earlier, when it is not first, and later, when it is not last.
 *
 * @param account - the login
 * @param order - its provider's logins, first called first
 * @param write - how an editor changes it
 * @param busy - whether a change is running
 * @returns the items the login can take
 */
function orderItems(
  account: Account,
  order: readonly string[],
  write: (write: LoginWrite) => void,
  busy: boolean
): MenuItem[] {
  const position = order.indexOf(account.provider)
  const items: MenuItem[] = []
  if (position > 0) {
    items.push(
      moveItem({ login: account.provider, base: account.base, order, step: -1, write, busy })
    )
  }
  if (position >= 0 && position < order.length - 1) {
    items.push(
      moveItem({ login: account.provider, base: account.base, order, step: 1, write, busy })
    )
  }
  return items
}

/**
 * The routing item: turns routing through the login off, or on.
 *
 * @param account - the login
 * @param write - how an editor changes it
 * @param busy - whether a change is running
 * @returns the item
 */
function routingItem(
  account: Account,
  write: (write: LoginWrite) => void,
  busy: boolean
): MenuItem {
  const disabled = isDisabled(account)
  return {
    key: 'routing',
    label: disabled ? 'Enable for routing' : 'Disable for routing',
    disabled: busy,
    run: () => {
      write({ kind: 'disabled', login: account.provider, disabled: !disabled, confirm: false })
    }
  }
}

/**
 * The row's actions menu: the login's drawer, and for an editor its tests, pauses, cooldown, order
 * and routing. The menu is a popover in the top layer, so the table's scroll box never clips it;
 * it closes on a choice, on an outside click or on Escape.
 *
 * @param view - the login, how to open its drawer, and its actions
 * @returns the trigger and the menu
 */
export function RowMenu(view: RowMenuView): ReactElement {
  const { account } = view
  const token = useId().replace(/\W/gu, '')
  const popoverId = `row-menu-${token}`
  const anchorName = `--${popoverId}`
  return (
    <>
      <button
        type="button"
        popoverTarget={popoverId}
        className="btn btn-ghost btn-xs btn-square text-base"
        style={{ anchorName }}
        aria-label={`Actions for ${account.provider}`}
        aria-haspopup="menu"
      >
        …
      </button>
      <ul
        id={popoverId}
        popover="auto"
        role="menu"
        aria-label={`Actions for ${account.provider}`}
        className="menu dropdown z-30 w-60 rounded-box border border-line-strong bg-base-100 p-1.5 shadow-xl"
        style={{ positionAnchor: anchorName, positionArea: 'bottom span-left' }}
      >
        <li className="menu-title font-id text-xs">{account.provider}</li>
        {menuItems(view).map((menuItem) => (
          <li key={menuItem.key}>
            <button
              type="button"
              role="menuitem"
              popoverTarget={popoverId}
              popoverTargetAction="hide"
              disabled={menuItem.disabled}
              onClick={() => {
                menuItem.run()
              }}
            >
              {menuItem.label}
            </button>
          </li>
        ))}
      </ul>
    </>
  )
}
