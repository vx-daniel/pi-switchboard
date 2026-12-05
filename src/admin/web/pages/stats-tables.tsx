/**
 * The Stats page's by-model and by-alias tables (#443). Each column is declared with the
 * usage-route fields it reads (`GET /v1/switchboard/usage`, #378 §1), so the mapping is in the
 * code: a column with no field is left out, not shown with a guess.
 *
 * @packageDocumentation
 */

import type { Usage } from '@proxy/admin/web/api'
import { DataTable } from '@proxy/admin/web/data-table'
import { dollars, duration, percent, tokens } from '@proxy/admin/web/format'
import type { ReactElement, ReactNode } from 'react'

/** One model's numbers, as the usage route answers them. */
type ModelUsage = Usage['models'][number]

/**
 * One column of the by-model table.
 *
 * @remarks
 * `fields` is the mapping the acceptance rule asks for: the usage-route fields the cell reads,
 * typed against the route's model object so a renamed field fails the build. A derived cell
 * (cache hit) names every field it is computed from.
 */
interface ModelColumn {
  /** The column's heading. */
  readonly heading: string
  /** The usage-route fields the cell reads. */
  readonly fields: readonly (keyof ModelUsage)[]
  /** The column's content, from `model`. */
  readonly cell: (model: ModelUsage) => ReactNode
}

/**
 * Works out the share of a model's prompt that came from the provider's cache, as
 * `GET /v1/switchboard/usage` counts it: the cache reads over the uncached, read and written
 * input tokens together (the same as `cacheHitRate` in `src/stats/cache.ts`).
 *
 * @param model - the model's numbers
 * @returns the share, or `null` when the model sent no prompt tokens
 */
function cacheShare(model: ModelUsage): number | null {
  const prompt = model.input_tokens + model.cache_read_tokens + model.cache_write_tokens
  return prompt === 0 ? null : model.cache_read_tokens / prompt
}

/**
 * The by-model table's columns, in order. Each one is traced to its fields here. "Uncached in" is the
 * uncached input (`input_tokens`); the cache reads are in the cache hit column.
 */
const MODEL_COLUMNS: readonly ModelColumn[] = [
  { heading: 'Requests', fields: ['requests'], cell: (model) => model.requests },
  { heading: 'Failed', fields: ['failed'], cell: (model) => model.failed },
  {
    heading: 'Average',
    fields: ['average_ms'],
    cell: (model) => (model.average_ms === null ? '' : duration(model.average_ms))
  },
  {
    heading: 'First event',
    fields: ['average_first_event_ms'],
    cell: (model) =>
      model.average_first_event_ms === null ? '' : duration(model.average_first_event_ms)
  },
  {
    heading: 'Cache hit',
    fields: ['cache_read_tokens', 'input_tokens', 'cache_write_tokens'],
    cell: (model) => {
      const share = cacheShare(model)
      return share === null ? '' : percent(share)
    }
  },
  {
    heading: 'Cache writes',
    fields: ['cache_write_tokens'],
    cell: (model) => tokens(model.cache_write_tokens)
  },
  { heading: 'Uncached in', fields: ['input_tokens'], cell: (model) => tokens(model.input_tokens) },
  {
    heading: 'Tokens out',
    fields: ['output_tokens'],
    cell: (model) => tokens(model.output_tokens)
  },
  { heading: 'Fallbacks', fields: ['fallbacks'], cell: (model) => model.fallbacks },
  {
    heading: 'Cost',
    fields: ['cost_usd'],
    cell: (model) => (
      <>
        {dollars(model.cost_usd)} <span className="tag-est text-xs">est.</span>
      </>
    )
  }
]

/**
 * Shows each model's numbers, in the columns {@link MODEL_COLUMNS} declares.
 *
 * @param table - the usage
 * @param table.usage - the window's numbers
 * @returns the table
 */
export function ModelsTable(table: { readonly usage: Usage }): ReactElement {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">By model</h2>
      <p className="text-xs text-base-content/60">
        The model that finally served each request. Failed counts requests with no successful
        fallback.
      </p>
      <DataTable headings={['Model', ...MODEL_COLUMNS.map((column) => column.heading)]}>
        {table.usage.models.map((model) => (
          <tr key={model.model}>
            <td className="font-mono text-xs">{model.model}</td>
            {MODEL_COLUMNS.map((column) => (
              <td key={column.heading}>{column.cell(model)}</td>
            ))}
          </tr>
        ))}
      </DataTable>
    </section>
  )
}

/**
 * Shows each alias's numbers: what clients asked for. The columns are the alias's `requests`,
 * `failed` and `cost_usd` in the usage route.
 *
 * @param table - the usage
 * @param table.usage - the window's numbers
 * @returns the table
 */
export function AliasesTable(table: { readonly usage: Usage }): ReactElement {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">By alias</h2>
      <p className="text-xs text-base-content/60">What clients asked for.</p>
      <DataTable headings={['Alias', 'Requests', 'Failed', 'Cost']}>
        {table.usage.aliases.map((alias) => (
          <tr key={alias.alias ?? ''}>
            <td className="font-mono text-xs">{alias.alias ?? '(named a model directly)'}</td>
            <td>{alias.requests}</td>
            <td>{alias.failed}</td>
            <td>{dollars(alias.cost_usd)}</td>
          </tr>
        ))}
      </DataTable>
    </section>
  )
}
