/**
 * The Proxy auth row's actions for an editor (#430): generate a new token, which the proxy shows
 * once in a dialog with a copy button, or turn proxy auth off. A viewer never sees them.
 *
 * @remarks
 * The token is held only in this component's state while the dialog is open: it is not in the
 * query cache, and closing the dialog forgets it. Turning auth off is refused by the proxy while
 * its API listens beyond this machine; the button says why and is disabled then.
 *
 * @packageDocumentation
 */

import { issueProxyToken, turnOffProxyAuth } from '@proxy/admin/web/api'
import { SETTINGS_KEY, STATUS_KEY } from '@proxy/admin/web/queries'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type ReactElement, useState } from 'react'

/** Why turning proxy auth off is refused while the API listens beyond this machine. */
const OFF_REASON =
  "Proxy auth can't be turned off while the API listens, or is saved to listen, beyond this machine. Bind it to localhost first."
/** Asked before a new token replaces the one in use. */
const REPLACE_QUESTION = 'Generate a new proxy token? The old one stops working at once.'
/** Asked before proxy auth is turned off. */
const OFF_QUESTION = 'Turn proxy auth off? Clients will no longer need a token.'
/** What the dialog says after its copy button was pressed. */
const COPY_NOTE = {
  idle: '',
  copied: 'Copied.',
  failed: 'Could not copy: select the token and copy it by hand.'
} as const

/**
 * Copies text to the clipboard.
 *
 * @param text - what to copy
 * @returns whether the browser let it be copied
 */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

/**
 * The dialog that shows a new token: once, with a copy button and a warning that it won't be shown
 * again. Escape or Done closes it, and the token with it.
 *
 * @param dialog - the token, and what closes the dialog
 * @param dialog.token - the new token
 * @param dialog.onClose - closes the dialog
 * @returns the dialog
 */
function TokenDialog(dialog: {
  readonly token: string
  readonly onClose: () => void
}): ReactElement {
  const { token, onClose } = dialog
  const [copied, setCopied] = useState<keyof typeof COPY_NOTE>('idle')
  const copy = async (): Promise<void> => {
    const ok = await copyText(token)
    setCopied(ok ? 'copied' : 'failed')
  }
  return (
    <div className="modal modal-open items-start pt-[10vh]">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-proxy-token"
        className="modal-box max-w-lg"
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose()
        }}
      >
        <h3 id="new-proxy-token" className="text-lg font-semibold">
          New proxy token
        </h3>
        <p className="py-2 text-sm text-base-content/70">
          Clients send it as <span className="font-mono">Authorization: Bearer &lt;token&gt;</span>.
          The old token no longer works.
        </p>
        <div role="alert" className="alert alert-warning alert-soft text-sm">
          This token is shown once. Copy it now: it won't be shown again.
        </div>
        <code className="mt-3 block break-all rounded-field bg-base-300 p-3 font-mono text-sm">
          {token}
        </code>
        <p className="pt-2 text-sm" aria-live="polite">
          {COPY_NOTE[copied]}
        </p>
        <div className="modal-action">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              void copy()
            }}
          >
            Copy it
          </button>
          <button type="button" className="btn btn-primary" autoFocus onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * The Proxy auth row's actions: generate a new token, and turn auth off when it is on.
 *
 * @param props - whether auth is on, and whether the API listens beyond this machine
 * @param props.on - whether proxy auth is on now
 * @param props.beyondLoopback - whether the API listens beyond this machine
 * @returns the buttons, the reason turning off is refused, and the token's dialog once one is made
 */
export function ProxyAuthActions(props: {
  readonly on: boolean
  readonly beyondLoopback: boolean
}): ReactElement {
  const { on, beyondLoopback } = props
  const queryClient = useQueryClient()
  const [issued, setIssued] = useState<string | undefined>(undefined)
  const refresh = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: SETTINGS_KEY })
    await queryClient.invalidateQueries({ queryKey: STATUS_KEY })
  }
  // The token goes to state, not the mutation's data: the query cache must not keep it.
  const generate = useMutation({
    mutationFn: async () => {
      setIssued((await issueProxyToken()).token)
    },
    onSuccess: refresh
  })
  const turnOff = useMutation({ mutationFn: turnOffProxyAuth, onSuccess: refresh })
  const busy = generate.isPending || turnOff.isPending
  const failure = generate.error ?? turnOff.error
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        className="btn btn-sm"
        disabled={busy}
        onClick={() => {
          if (!on || window.confirm(REPLACE_QUESTION)) {
            turnOff.reset()
            generate.mutate()
          }
        }}
      >
        {on ? 'Generate new token' : 'Turn on'}
      </button>
      {on ? (
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={busy || beyondLoopback}
          onClick={() => {
            if (window.confirm(OFF_QUESTION)) {
              generate.reset()
              turnOff.mutate()
            }
          }}
        >
          Turn off
        </button>
      ) : null}
      {on && beyondLoopback ? (
        <span className="text-sm text-base-content/60">{OFF_REASON}</span>
      ) : null}
      {failure === null ? null : (
        <div role="alert" className="alert alert-error alert-soft text-sm">
          {failure.message}
        </div>
      )}
      {issued === undefined ? null : (
        <TokenDialog
          token={issued}
          onClose={() => {
            setIssued(undefined)
          }}
        />
      )}
    </div>
  )
}
