/**
 * The Stats page's budget editor (#366): an editor sets each project's budget per window, in US
 * dollars, or removes it. The proxy saves it to `proxy-config.json` and logs who changed it;
 * budgets are reported beside each project's usage and in the doctor, never enforced.
 *
 * @packageDocumentation
 */

import { type Budgets, BudgetsSchema, readApi, sendApi } from '@proxy/admin/web/api'
import { Hint, Panel } from '@proxy/admin/web/kit'
import { Loaded } from '@proxy/admin/web/loaded'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ReactElement, useState } from 'react'

/** The stats windows a budget is set for, in the order the editor shows them. */
const WINDOWS = ['today', 'week', 'all'] as const

/** One stats window. */
type BudgetWindow = (typeof WINDOWS)[number]

/** How each window reads beside its amount. */
const WINDOW_TEXT: Readonly<Record<BudgetWindow, string>> = {
  today: 'today',
  week: 'week',
  all: '30 days'
}

/** A budget as typed: each window's amount as text, empty for none. */
type BudgetDraft = Readonly<Record<BudgetWindow, string>>

/** A change to one project's budget: its windows, or `undefined` to remove it. */
interface BudgetWrite {
  readonly project: string
  readonly draft: BudgetDraft | undefined
}

/**
 * Turns a project's budget into what its inputs show.
 *
 * @param budget - the saved budget, or `undefined` for a new project
 * @returns each window's amount as text
 */
function draftOf(budget: Budgets[string] | undefined): BudgetDraft {
  return {
    today: budget?.today?.toString() ?? '',
    week: budget?.week?.toString() ?? '',
    all: budget?.all?.toString() ?? ''
  }
}

/**
 * Turns what was typed into the body the proxy takes: the windows with an amount. The proxy
 * refuses one that isn't a number above 0 and says why.
 *
 * @param draft - each window's amount as text
 * @returns window -> amount
 */
function bodyOf(draft: BudgetDraft): Partial<Record<BudgetWindow, number>> {
  return Object.fromEntries(
    WINDOWS.filter((window) => draft[window].trim() !== '').map((window) => [
      window,
      Number(draft[window])
    ])
  )
}

/**
 * Sends a change to one project's budget.
 *
 * @param write - the project, and its windows or `undefined` to remove it
 * @returns the budgets after it
 */
function sendBudget(write: BudgetWrite): Promise<Budgets> {
  const path = `/budgets/${encodeURIComponent(write.project)}`
  const sent =
    write.draft === undefined
      ? sendApi({ method: 'DELETE', path }, BudgetsSchema)
      : sendApi({ method: 'PUT', path, body: bodyOf(write.draft) }, BudgetsSchema)
  return sent.then((answer) => answer.budgets)
}

/** What one project's row is given. */
interface BudgetRowView {
  /** The project, or `undefined` for the row that adds one. */
  readonly project: string | undefined
  readonly budget: Budgets[string] | undefined
  readonly busy: boolean
  readonly write: (change: BudgetWrite) => void
}

/**
 * One project's budget, or the row that adds a project.
 *
 * @param row - the project, its budget, and how to change it
 * @returns the row
 */
function BudgetRow(row: BudgetRowView): ReactElement {
  const [project, setProject] = useState(row.project ?? '')
  const [draft, setDraft] = useState(draftOf(row.budget))
  const name = row.project ?? 'the new project'
  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-line/55 py-2.5 last:border-b-0">
      <div className="min-w-44 flex-1">
        {row.project === undefined ? (
          <input
            className="input input-sm w-56 border-line-strong bg-base-100 font-mono"
            aria-label="New project"
            placeholder="owner/repository"
            value={project}
            onChange={(event) => {
              setProject(event.target.value)
            }}
          />
        ) : (
          <span className="font-id text-[12.5px]">{row.project}</span>
        )}
      </div>
      {WINDOWS.map((window) => (
        <label
          key={window}
          className="flex items-center gap-1.5 font-id text-[12.5px] text-base-content/60"
        >
          $
          <input
            className="input input-sm w-24 border-line-strong bg-base-100"
            inputMode="decimal"
            aria-label={`${window} budget for ${name}`}
            placeholder="none"
            value={draft[window]}
            onChange={(event) => {
              setDraft({ ...draft, [window]: event.target.value })
            }}
          />
          {WINDOW_TEXT[window]}
        </label>
      ))}
      <div className="flex gap-1.5">
        <button
          type="button"
          className="btn btn-sm btn-primary"
          disabled={row.busy || project.trim() === ''}
          onClick={() => {
            row.write({ project: project.trim(), draft })
          }}
        >
          {row.project === undefined ? 'Add' : 'Save'}
        </button>
        {row.project === undefined ? null : (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={row.busy}
            onClick={() => {
              row.write({ project: project.trim(), draft: undefined })
            }}
          >
            Remove
          </button>
        )}
      </div>
    </div>
  )
}

/**
 * The budget editor, for an editor: each project's budget, and a row to add one.
 *
 * @returns the editor
 */
export function BudgetEditor(): ReactElement {
  const client = useQueryClient()
  const query = useQuery({
    queryKey: ['budgets'],
    queryFn: () => readApi('/budgets', BudgetsSchema)
  })
  const mutation = useMutation({
    mutationFn: sendBudget,
    onSuccess: async (budgets) => {
      client.setQueryData(['budgets'], { budgets })
      // Each project's budget for the window shows in the Projects table.
      await client.invalidateQueries({ queryKey: ['stats'] })
    }
  })
  const write = (change: BudgetWrite): void => {
    mutation.mutate(change)
  }
  return (
    <Panel
      icon="wallet"
      tone="slate"
      title="Budgets"
      sub="US dollars per stats window · reported beside usage, never enforced · blank means no budget"
    >
      {mutation.error === null ? null : (
        <div role="alert" className="alert alert-error alert-soft mb-3 text-sm">
          {mutation.error.message}
        </div>
      )}
      <Loaded query={query}>
        {(answer) => (
          <>
            {Object.entries(answer.budgets).map(([project, budget]) => (
              <BudgetRow
                key={`${project} ${JSON.stringify(budget)}`}
                project={project}
                budget={budget}
                busy={mutation.isPending}
                write={write}
              />
            ))}
            <BudgetRow
              key={Object.keys(answer.budgets).join(' ')}
              project={undefined}
              budget={undefined}
              busy={mutation.isPending}
              write={write}
            />
            <Hint>
              A project is the label a client sends in X-Switchboard-Project: letters, digits and .
              _ : / @ -
            </Hint>
          </>
        )}
      </Loaded>
    </Panel>
  )
}
