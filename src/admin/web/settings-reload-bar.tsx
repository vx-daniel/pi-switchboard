/**
 * The Settings page's reload bar (#429): while saved settings wait for a reload, it says how many
 * and, for an editor, reloads the proxy after a confirm; then it says what the last reload applied,
 * or why it refused.
 *
 * @packageDocumentation
 */

import type { Reloaded } from '@proxy/admin/web/api'
import type { ReactElement } from 'react'

/** What the reload bar's reload and its result show. */
export interface ReloadState {
  /** Whether a reload is under way. */
  readonly busy: boolean
  /** Why the last reload was refused, if it was. */
  readonly failed: string | undefined
  /** What the last reload applied, once it has. */
  readonly done: Reloaded | undefined
  /** Asks to reload. */
  readonly onReload: () => void
}

/**
 * The reload bar.
 *
 * @param bar - the count, whether an editor may reload, and the reload's state
 * @param bar.pending - the saved settings not running yet
 * @param bar.editor - whether the operator may reload
 * @param bar.reload - the reload's state
 * @returns the bar
 */
export function ReloadBar(bar: {
  readonly pending: number
  readonly editor: boolean
  readonly reload: ReloadState
}): ReactElement | null {
  const { pending, editor, reload } = bar
  const adminMoved =
    reload.done !== undefined && reload.done.adminAddress !== window.location.origin
  return (
    <div className="flex flex-col gap-2">
      {pending === 0 ? null : (
        <div role="alert" className="alert alert-warning alert-soft flex-wrap">
          <span>
            {pending} saved {pending === 1 ? 'setting waits' : 'settings wait'} for a reload.
          </span>
          {editor ? (
            <button
              type="button"
              className="btn btn-sm"
              disabled={reload.busy}
              onClick={reload.onReload}
            >
              Reload now
            </button>
          ) : (
            <span className="text-sm">Only an editor may reload.</span>
          )}
        </div>
      )}
      {reload.failed === undefined ? null : (
        <div role="alert" className="alert alert-error alert-soft text-sm">
          {reload.failed}
        </div>
      )}
      {reload.done === undefined || reload.failed !== undefined ? null : (
        <div role="status" className="alert alert-success alert-soft text-sm">
          <span>
            Reloaded. Applied:{' '}
            <span className="font-mono">
              {reload.done.applied.length === 0 ? 'nothing new' : reload.done.applied.join(', ')}
            </span>
            .
          </span>
          {adminMoved ? (
            <span>
              The admin UI moved: open{' '}
              <a className="link" href={reload.done.adminAddress}>
                {reload.done.adminAddress}
              </a>
              .
            </span>
          ) : null}
        </div>
      )}
    </div>
  )
}
