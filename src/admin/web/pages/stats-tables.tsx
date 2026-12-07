/**
 * The Stats page's by-model and by-alias panels (#443). Each column is declared with the
 * usage-route fields it reads (`GET /v1/switchboard/usage`, #378 §1), so the mapping is in the
 * code: a column with no field is left out, not shown with a guess.
 *
 * @packageDocumentation
 */

import type { Usage } from '@proxy/admin/web/api'
import { DataTable } from '@proxy/admin/web/data-table'
import { dollars, duration, percent, tokens } from '@proxy/admin/web/format'
import { Panel } from '@proxy/admin/web/kit'
import type { ReactElement, ReactNode } from 'react'

/** One model's numbers, as the usage route answers them. */
type ModelUsage = Usage['models'][number]

/** The class of a figure cell, as the mock's tables set it. */
const FIGURE = 'text-right font-mono text-[12.5px] whitespace-nowrap'
/** A cache hit share under this is drawn as a warning: most of the prompt was not cached. */
const LOW_CACHE_SHARE = 0.5
/** The by-alias table's headings: the first is the alias, the rest are figures. */
const ALIAS_HEADINGS = ['Alias', 'Requests', 'Failed', 'Cost'] as const

/**
 * The orange tag that marks a cost as an estimate at list prices.
 *
 * @returns the tag
 */
function EstTag(): ReactElement {
  return (
    <span className="badge badge-xs ml-1 h-4 rounded-[4px] border border-orange/40 bg-orange/10 px-1.5 align-middle text-[10.5px] font-semibold tracking-wider text-orange uppercase">
      est
    </span>
  )
}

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
  {
    heading: 'Requests',
    fields: ['requests'],
    cell: (model) => model.requests
  },
  {
    heading: 'Failed',
    fields: ['failed'],
    cell: (model) => <span className={model.failed > 0 ? 'text-error' : ''}>{model.failed}</span>
  },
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
      if (share === null) return ''
      return <span className={share < LOW_CACHE_SHARE ? 'text-warning' : ''}>{percent(share)}</span>
    }
  },
  {
    heading: 'Cache writes',
    fields: ['cache_write_tokens'],
    cell: (model) => tokens(model.cache_write_tokens)
  },
  {
    heading: 'Uncached in',
    fields: ['input_tokens'],
    cell: (model) => tokens(model.input_tokens)
  },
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
        {dollars(model.cost_usd)} <EstTag />
      </>
    )
  }
]

/**
 * The by-model panel: each model's numbers, in the columns {@link MODEL_COLUMNS} declares.
 *
 * @param panel - the usage
 * @param panel.usage - the window's numbers
 * @returns the panel
 */
export function ModelsPanel(panel: { readonly usage: Usage }): ReactElement {
  return (
    <Panel
      icon="layers"
      tone="teal"
      title="By model"
      sub="final serving model · failed = requests with no successful fallback"
    >
      <DataTable
        headings={['Model', ...MODEL_COLUMNS.map((column) => column.heading)]}
        numeric={MODEL_COLUMNS.map((_, column) => column + 1)}
      >
        {panel.usage.models.map((model) => (
          <tr key={model.model} className="hover:bg-hover">
            <td className="font-mono text-[12.5px]">{model.model}</td>
            {MODEL_COLUMNS.map((column) => (
              <td key={column.heading} className={FIGURE}>
                {column.cell(model)}
              </td>
            ))}
          </tr>
        ))}
      </DataTable>
    </Panel>
  )
}

/**
 * The by-alias panel: each alias's requests, failures and estimated cost, as clients asked for
 * them.
 *
 * @param panel - the usage
 * @param panel.usage - the window's numbers
 * @returns the panel
 */
export function AliasesPanel(panel: { readonly usage: Usage }): ReactElement {
  return (
    <Panel icon="route" tone="teal" title="By alias" sub="what clients asked for">
      <DataTable
        headings={[...ALIAS_HEADINGS]}
        numeric={ALIAS_HEADINGS.map((_, column) => column).slice(1)}
      >
        {panel.usage.aliases.map((alias) => (
          <tr key={alias.alias ?? ''} className="hover:bg-hover">
            <td className="font-mono text-[12.5px]">{alias.alias ?? '(named a model directly)'}</td>
            <td className={FIGURE}>{alias.requests}</td>
            <td className={FIGURE}>
              <span className={alias.failed > 0 ? 'text-error' : ''}>{alias.failed}</span>
            </td>
            <td className={FIGURE}>
              {dollars(alias.cost_usd)} <EstTag />
            </td>
          </tr>
        ))}
      </DataTable>
    </Panel>
  )
}
