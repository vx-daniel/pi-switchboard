/**
 * The Requests page's filter bar (#440), drawn as the mock's filter row: a labelled selector for
 * each filter, a text search, the count of requests it leaves and a way to clear them. The
 * selectors list what is in memory.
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

/** What each selector sets, its label, its option for all, and how it labels a value. */
const SELECTORS: readonly {
  readonly name: Exclude<FilterKey, 'text'>
  readonly label: string
  readonly allLabel: string
  readonly options: keyof FilterOptions
  readonly labelOf: (value: string) => string
}[] = [
  {
    name: 'status',
    label: 'Status',
    allLabel: 'All statuses',
    options: 'statuses',
    labelOf: (status) => STATUS_LABELS[status] ?? status
  },
  {
    name: 'alias',
    label: 'Alias',
    allLabel: 'All aliases',
    options: 'aliases',
    labelOf: (alias) => (alias === NO_ALIAS ? 'a model named directly' : alias)
  },
  {
    name: 'model',
    label: 'Model',
    allLabel: 'All models',
    options: 'models',
    labelOf: (value) => value
  },
  {
    name: 'login',
    label: 'Login',
    allLabel: 'All logins',
    options: 'logins',
    labelOf: (value) => value
  },
  {
    name: 'project',
    label: 'Project',
    allLabel: 'All projects',
    options: 'projects',
    labelOf: (value) => value
  }
]

/**
 * Shows one selector of the bar, its label before it as in the mock.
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
    <label className="flex items-center gap-2 text-[13px] text-base-content/70">
      {field.label}
      <select
        aria-label={field.label}
        className="select select-sm w-40 border-line-strong bg-base-100 text-[13px]"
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
 * @param bar.shown - how many requests the filters leave
 * @param bar.total - how many requests are in memory
 * @param bar.activeCount - how many filters are set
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
    <div className="-mx-4 mb-1 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 pb-3">
      {SELECTORS.map((selector) => (
        <Selector
          key={selector.name}
          label={selector.label}
          name={selector.name}
          value={filters[selector.name] ?? ''}
          options={options[selector.options]}
          allLabel={selector.allLabel}
          labelOf={selector.labelOf}
          onChange={onChange}
        />
      ))}
      <label className="input input-sm w-full border-line-strong bg-base-100 sm:w-56">
        <Icon name="search" className="size-3.5 text-base-content/60" />
        <input
          type="search"
          aria-label="Search requests"
          placeholder="search model, alias, project…"
          value={filters.text ?? ''}
          onChange={(event) => {
            onChange('text', event.target.value)
          }}
        />
      </label>
      <div className="ml-auto flex items-center gap-2">
        <span className="font-id text-xs text-base-content/60">
          {bar.shown} of {bar.total} in memory
        </span>
        {bar.activeCount === 0 ? null : (
          <button type="button" className="btn btn-ghost btn-sm" onClick={bar.onClear}>
            <Icon name="x" className="size-3.5" />
            Clear {bar.activeCount} filter{bar.activeCount === 1 ? '' : 's'}
          </button>
        )}
      </div>
    </div>
  )
}
