/**
 * The Logins panel's toolbar (#442): the status chips, each with its count, and on the right the
 * hide-disabled switch, the provider select and the search box. The chips pick one status; the
 * page filters its table by what the toolbar says.
 *
 * @packageDocumentation
 */

import { type RowFilter, STATUS_FILTERS, type StatusFilter } from '@proxy/admin/web/accounts/rows'
import { Icon } from '@proxy/admin/web/icons'
import type { ReactElement } from 'react'

/** What the toolbar is given: the filter, how many logins each chip counts, and the providers. */
interface ToolbarView {
  readonly filter: RowFilter
  readonly counts: Readonly<Record<StatusFilter, number>>
  readonly providers: readonly string[]
  readonly onFilter: (filter: RowFilter) => void
}

/**
 * The chips, the switch, the provider select and the search box.
 *
 * @param view - the filter, the counts, the providers and how to change the filter
 * @returns the toolbar
 */
export function LoginsToolbar(view: ToolbarView): ReactElement {
  const { filter, counts, providers, onFilter } = view
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <div role="group" aria-label="Filter by status" className="flex flex-wrap gap-1.5">
        {STATUS_FILTERS.map((chip) => {
          const picked = filter.status === chip.id
          return (
            <button
              key={chip.id}
              type="button"
              aria-pressed={picked}
              className={`btn btn-xs rounded-full font-medium ${picked ? 'btn-active' : 'btn-ghost border-line'}`}
              onClick={() => {
                onFilter({ ...filter, status: chip.id })
              }}
            >
              {chip.label}
              <span className="badge badge-xs badge-ghost font-id">{counts[chip.id]}</span>
            </button>
          )
        })}
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <label className="label cursor-pointer gap-1.5 text-xs">
          <input
            type="checkbox"
            className="checkbox checkbox-xs"
            checked={filter.hideDisabled}
            onChange={(event) => {
              onFilter({ ...filter, hideDisabled: event.target.checked })
            }}
          />
          Hide disabled
        </label>
        <select
          className="select select-sm w-40 border-line-strong bg-base-100"
          aria-label="Filter by provider"
          value={filter.provider}
          onChange={(event) => {
            onFilter({ ...filter, provider: event.target.value })
          }}
        >
          <option value="all">All providers</option>
          {providers.map((provider) => (
            <option key={provider} value={provider}>
              {provider}
            </option>
          ))}
        </select>
        <label className="input input-sm w-64 border-line-strong bg-base-100">
          <Icon name="search" className="size-3.5 text-base-content/50" />
          <input
            type="search"
            aria-label="Search logins"
            placeholder="Search name, id, provider…"
            value={filter.text}
            onChange={(event) => {
              onFilter({ ...filter, text: event.target.value })
            }}
          />
        </label>
      </div>
    </div>
  )
}
