/**
 * The Requests page's filter bar (#440): a selector for each filter, a text search, the count of
 * rows it leaves and a way to clear them. The selectors list what is in memory.
 *
 * @packageDocumentation
 */

import { Icon } from '@proxy/admin/web/icons'
import {
  NO_ALIAS,
  type FilterKey,
  type FilterOptions,
  type RequestFilters
} from '@proxy/admin/web/request-filter'
import type { ReactElement } from 'react'

/** The labels of the statuses that are outcomes; a failure class is shown as the proxy names it. */
const STATUS_LABELS: Readonly<Record<string, string>> = {
  ok: 'Succeeded',
  fallback: 'With fallback',
  failed: 'Failed',
  left: 'Client left',
  rejected: 'Rejected'
}

/**
 * Shows one selector of the bar.
 *
 * @param field - the selector
 * @param field.label - its label
 * @param field.name - the filter it sets
 * @param field.value - the value now (`''` for all)
 * @param field.options - the values it offers, besides all
 * @param field.allLabel - the label of the option for all
 * @param field.labelOf - a value's label
 * @param field.onChange - called with the new value
 * @returns the selector
 */
function Selector(field: {
  readonly label: string
  readonly name: FilterKey
  readonly value: string
  readonly options: readonly string[]
  readonly allLabel: string
  readonly labelOf: (value: string) => string
  readonly onChange: (name: FilterKey, value: string) => void
}): ReactElement {
  return (
    <label className="form-control w-full sm:w-auto">
      <span className="label-text text-xs text-base-content/60">{field.label}</span>
      <select
        aria-label={field.label}
        className="select select-sm w-full sm:w-44"
        value={field.value}
        onChange={(event) => {
          field.onChange(field.name, event.target.value)
        }}
      >
        <option value="">{field.allLabel}</option>
        {field.options.map((option) => (
          <option key={option} value={option}>
            {field.labelOf(option)}
          </option>
        ))}
      </select>
    </label>
  )
}

/**
 * Shows the filter bar.
 *
 * @param bar - the bar
 * @param bar.filters - the filters now
 * @param bar.options - what each selector offers
 * @param bar.shown - how many rows the filters leave
 * @param bar.total - how many rows are in memory
 * @param bar.onChange - called with the filter that changed and its value (`''` to clear it)
 * @param bar.onClear - clears every filter
 * @returns the bar
 */
export function FilterBar(bar: {
  readonly filters: RequestFilters
  readonly options: FilterOptions
  readonly shown: number
  readonly total: number
  readonly activeCount: number
  readonly onChange: (name: FilterKey, value: string) => void
  readonly onClear: () => void
}): ReactElement {
  const { filters, options, onChange } = bar
  return (
    <div className="flex flex-wrap items-end gap-3 p-3">
      <Selector
        label="Status"
        name="status"
        value={filters.status ?? ''}
        options={options.statuses}
        allLabel="All statuses"
        labelOf={(status) => STATUS_LABELS[status] ?? status}
        onChange={onChange}
      />
      <Selector
        label="Alias"
        name="alias"
        value={filters.alias ?? ''}
        options={options.aliases}
        allLabel="All aliases"
        labelOf={(alias) => (alias === NO_ALIAS ? 'a model named directly' : alias)}
        onChange={onChange}
      />
      <Selector
        label="Model"
        name="model"
        value={filters.model ?? ''}
        options={options.models}
        allLabel="All models"
        labelOf={(model) => model}
        onChange={onChange}
      />
      <Selector
        label="Login"
        name="login"
        value={filters.login ?? ''}
        options={options.logins}
        allLabel="All logins"
        labelOf={(login) => login}
        onChange={onChange}
      />
      <Selector
        label="Project"
        name="project"
        value={filters.project ?? ''}
        options={options.projects}
        allLabel="All projects"
        labelOf={(project) => project}
        onChange={onChange}
      />
      <label className="input input-sm w-full sm:w-56">
        <Icon name="search" className="size-3.5 text-base-content/60" />
        <input
          type="search"
          aria-label="Search requests"
          placeholder="model, alias, project, login"
          value={filters.text ?? ''}
          onChange={(event) => {
            onChange('text', event.target.value)
          }}
        />
      </label>
      <div className="ml-auto flex items-center gap-2 text-sm text-base-content/60">
        <span>
          {bar.shown} of {bar.total} rows in memory
        </span>
        {bar.activeCount === 0 ? null : (
          <button type="button" className="btn btn-ghost btn-xs" onClick={bar.onClear}>
            Clear {bar.activeCount} filter{bar.activeCount === 1 ? '' : 's'}
          </button>
        )}
      </div>
    </div>
  )
}
