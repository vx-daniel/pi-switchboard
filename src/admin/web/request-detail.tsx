/**
 * The request detail (#440): one request's alias, then each attempt its route made (model, login,
 * how it ended and when), then the outcome, tokens, estimated cost, project and reasoning effort
 * applied. Metadata only: the proxy keeps no message content, and the detail says so.
 *
 * @packageDocumentation
 */

import type { ChatAttempt } from '@proxy/admin/web/api'
import { clock, dollars, duration, tokens } from '@proxy/admin/web/format'
import { isFallback, NO_ALIAS } from '@proxy/admin/web/request-filter'
import type { RequestRow } from '@proxy/admin/web/request-rows'
import type { ReactElement } from 'react'

/** How each chat outcome is colored. */
export const OUTCOME_BADGE = {
  ok: 'badge-success',
  failed: 'badge-error',
  left: 'badge-warning',
  rejected: 'badge-warning'
} as const

/**
 * Shows one attempt of a chat's route.
 *
 * @param attempt - the attempt, with its position
 * @param attempt.number - its position, from 1
 * @param attempt.step - the step
 * @returns the attempt's line
 */
function AttemptLine(attempt: {
  readonly number: number
  readonly step: ChatAttempt
}): ReactElement {
  const { step } = attempt
  const served = step.outcome === 'served'
  return (
    <li className="flex items-start gap-3 py-2">
      <span className="badge badge-sm badge-ghost mt-0.5 font-mono">{attempt.number}</span>
      <div className="min-w-0 flex-1">
        <div className="truncate font-mono text-xs">
          {step.model} · {step.login}
        </div>
        <div className={`text-xs ${served ? 'text-success' : 'text-error'}`}>
          {served ? 'served' : (step.failure ?? step.outcome)}
          {step.durationMs === undefined ? '' : ` · ${duration(step.durationMs)}`}
        </div>
      </div>
      <time className="font-mono text-xs text-base-content/60">{clock(step.at)}</time>
    </li>
  )
}

/**
 * Shows the facts about one row: the outcome, tokens and cost, or that no model completed.
 *
 * @param facts - the row
 * @param facts.row - the request row
 * @returns the definition list
 */
function Totals(facts: { readonly row: RequestRow }): ReactElement {
  const { chat, elapsedMs } = facts.row
  const usage = chat?.usage
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
      <dt className="text-base-content/60">outcome</dt>
      <dd>{chat?.outcome ?? 'not a chat'}</dd>
      {usage === undefined ? null : (
        <>
          <dt className="text-base-content/60">tokens</dt>
          <dd className="font-mono">
            {tokens(usage.inputTokens)} in · {tokens(usage.outputTokens)} out
          </dd>
          <dt className="text-base-content/60">cost (est)</dt>
          <dd className="font-mono">{dollars(usage.costUsd)}</dd>
        </>
      )}
      <dt className="text-base-content/60">took</dt>
      <dd className="font-mono">{duration(elapsedMs)}</dd>
    </dl>
  )
}

/**
 * Shows the request's detail in a modal, closed by its close button or Escape.
 *
 * @param detail - the row, and what closes the modal
 * @param detail.row - the request row
 * @param detail.onClose - called to close it
 * @returns the modal
 */
export function RequestDetail(detail: {
  readonly row: RequestRow
  readonly onClose: () => void
}): ReactElement {
  const { row, onClose } = detail
  const { request, chat } = row
  const served = chat?.attempts.find((step) => step.outcome === 'served')
  return (
    <div className="modal modal-open items-start pt-[10vh]">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Request ${request.requestId}`}
        className="modal-box max-w-lg"
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose()
        }}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="truncate font-mono text-sm">
              {request.method} {request.path}
            </h3>
            <p className="font-mono text-xs text-base-content/60">
              {clock(row.at)} · {request.status ?? 'in flight'}
            </p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" autoFocus onClick={onClose}>
            Close
          </button>
        </div>
        {chat === undefined ? (
          <p className="py-4 text-sm text-base-content/60">
            Not a chat request: no alias, model or attempts to show.
          </p>
        ) : (
          <>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
              <span className="badge badge-outline">
                {chat.alias === null ? NO_ALIAS : chat.alias}
              </span>
              {chat.outcome === undefined ? null : (
                <span className={`badge badge-sm ${OUTCOME_BADGE[chat.outcome]}`}>
                  {chat.outcome}
                </span>
              )}
              {isFallback(chat) ? (
                <span className="badge badge-sm badge-info">fallback</span>
              ) : null}
              {chat.project === null ? null : (
                <span className="badge badge-sm">{chat.project}</span>
              )}
              <span className="text-base-content/60">
                effort {served?.reasoningEffort ?? 'not applied'}
              </span>
            </div>
            <h4 className="mt-4 text-xs uppercase tracking-wide text-base-content/60">Attempts</h4>
            {chat.attempts.length === 0 ? (
              <p className="py-2 text-sm text-base-content/60">No model was called.</p>
            ) : (
              <ol className="divide-y divide-base-content/10">
                {chat.attempts.map((step, index) => (
                  <AttemptLine
                    key={`${String(step.at)}-${step.login}`}
                    number={index + 1}
                    step={step}
                  />
                ))}
              </ol>
            )}
            <div className="mt-4 border-t border-base-content/10 pt-3">
              <Totals row={row} />
            </div>
          </>
        )}
        <p className="mt-4 text-xs text-base-content/60">
          Message content is not recorded: the proxy keeps metadata only.
        </p>
      </div>
      <button
        type="button"
        className="modal-backdrop"
        aria-label="Close the request detail"
        onClick={onClose}
      />
    </div>
  )
}
