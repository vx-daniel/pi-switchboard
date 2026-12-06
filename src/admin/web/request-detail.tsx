/**
 * The request detail (#440), drawn as the mock's request dialog: the request's alias, status,
 * project and reasoning effort, then each attempt its route made (model, login, how it ended and
 * when), then a result box with the tokens, estimated cost and total time. Metadata only: the
 * proxy keeps no message content, and the detail says so.
 *
 * @packageDocumentation
 */

import type { ChatAttempt } from '@proxy/admin/web/api'
import { clock, dollars, duration, tokens } from '@proxy/admin/web/format'
import { Pill, type PillKind } from '@proxy/admin/web/kit'
import { isFallback, NO_ALIAS } from '@proxy/admin/web/request-filter'
import type { RequestRow } from '@proxy/admin/web/request-rows'
import type { ReactElement } from 'react'

/** The first status that is not a success. */
const FIRST_FAILURE_STATUS = 400
/** How each chat outcome is drawn. */
const OUTCOME_PILL: Readonly<Record<string, PillKind>> = {
  ok: 'ok',
  failed: 'bad',
  left: 'warn',
  rejected: 'warn'
}

/**
 * Shows one attempt of a chat's route, as a card in the attempt chain.
 *
 * @param attempt - the attempt, with its position
 * @param attempt.number - its position, from 1
 * @param attempt.step - the step
 * @returns the attempt's card
 */
function AttemptCard(attempt: {
  readonly number: number
  readonly step: ChatAttempt
}): ReactElement {
  const { step } = attempt
  const served = step.outcome === 'served'
  return (
    <li className="flex items-start gap-3 rounded-box border border-line bg-base-200 px-3.5 py-3">
      <span className="grid size-6 shrink-0 place-items-center rounded-field border border-line bg-raise font-mono text-xs">
        {attempt.number}
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate font-mono text-[12.5px]">
          {step.model} · {step.login}
        </div>
        <div className={`mt-0.5 text-xs ${served ? 'text-success' : 'text-error'}`}>
          {served ? 'served' : (step.failure ?? step.outcome)}
          {step.durationMs === undefined ? '' : ` · ${duration(step.durationMs)}`}
        </div>
      </div>
      <time className="font-mono text-xs text-base-content/60">{clock(step.at)}</time>
    </li>
  )
}

/**
 * Shows the result box: the tokens and estimated cost, or that no model completed, and the total.
 *
 * @param result - the row and whether the request failed
 * @param result.row - the request row
 * @param result.failed - whether no model completed
 * @returns the box
 */
function ResultBox(result: { readonly row: RequestRow; readonly failed: boolean }): ReactElement {
  const { chat, elapsedMs } = result.row
  const usage = chat?.usage
  return (
    <dl
      className={`grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 rounded-box border bg-base-200 px-4 py-3 text-[13px] ${result.failed ? 'border-error/40' : 'border-line'}`}
    >
      {usage === undefined ? (
        <>
          <dt className="text-base-content/60">result</dt>
          <dd>no model completed — see attempts</dd>
        </>
      ) : (
        <>
          <dt className="text-base-content/60">tokens</dt>
          <dd className="font-mono">
            {tokens(usage.inputTokens)} in · {tokens(usage.outputTokens)} out
          </dd>
          <dt className="text-base-content/60">cost (est)</dt>
          <dd className="font-mono">{dollars(usage.costUsd)}</dd>
        </>
      )}
      <dt className="text-base-content/60">total</dt>
      <dd className="font-mono">{duration(elapsedMs)}</dd>
    </dl>
  )
}

/**
 * The head line's chips: the alias, the outcome and fallback, the project and the effort applied.
 *
 * @param chips - the row's chat and the effort the served attempt ran at
 * @param chips.row - the request row
 * @param chips.effort - the reasoning effort the served attempt ran at, if any
 * @returns the chips
 */
function HeadChips(chips: {
  readonly row: RequestRow
  readonly effort: string | null | undefined
}): ReactElement {
  const { chat } = chips.row
  if (chat === undefined) return <></>
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <span className="rounded-field border border-line bg-raise px-2 py-0.5 font-mono text-xs">
        {chat.alias === null ? NO_ALIAS : chat.alias}
      </span>
      {chat.outcome === undefined ? null : (
        <Pill kind={OUTCOME_PILL[chat.outcome] ?? 'plain'} dot>
          {chat.outcome}
        </Pill>
      )}
      {isFallback(chat) ? <Pill kind="info">fallback</Pill> : null}
      {chat.project === null ? null : (
        <span className="rounded-field border border-line bg-raise px-2 py-0.5 font-mono text-xs">
          {chat.project}
        </span>
      )}
      <span className="ml-auto text-xs text-base-content/60">
        reasoning: {chips.effort ?? 'not applied'}
      </span>
    </div>
  )
}

/**
 * Shows the request's detail in a modal, closed by its close button, the backdrop or Escape.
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
  const failed = request.status === undefined || request.status >= FIRST_FAILURE_STATUS
  return (
    <div className="modal modal-open items-start pt-[10vh]">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Request ${request.requestId}`}
        className="modal-box max-w-lg border border-line bg-base-300 p-5"
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose()
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <h3 className="min-w-0 truncate font-mono text-sm font-semibold">
            {request.requestId} · {clock(row.at)}
          </h3>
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
            <HeadChips row={row} effort={served?.reasoningEffort} />
            <h4 className="mt-5 mb-2 text-sm font-semibold">Attempt chain</h4>
            {chat.attempts.length === 0 ? (
              <p className="py-2 text-sm text-base-content/60">No model was called.</p>
            ) : (
              <ol className="grid gap-2">
                {chat.attempts.map((step, index) => (
                  <AttemptCard
                    key={`${String(index)}-${step.login}`}
                    number={index + 1}
                    step={step}
                  />
                ))}
              </ol>
            )}
            <div className="mt-4">
              <ResultBox row={row} failed={failed} />
            </div>
          </>
        )}
        <p className="mt-4 text-xs text-base-content/60">
          Message content is not recorded — the proxy stores metadata only.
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
