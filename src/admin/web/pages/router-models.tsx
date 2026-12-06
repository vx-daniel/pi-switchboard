/**
 * The Router page's model catalogue (#441): the models a client can name, with their context,
 * pi's price per million tokens, and the reasoning efforts each runs at. It is the Models page's
 * catalogue, kept reachable under the Router.
 *
 * @packageDocumentation
 */

import type { Exposed, Models } from '@proxy/admin/web/api'
import { DataTable } from '@proxy/admin/web/data-table'
import { dollars, tokens } from '@proxy/admin/web/format'
import { Panel } from '@proxy/admin/web/kit'
import type { ReactElement } from 'react'

/**
 * Writes a model's price per million tokens, input and output.
 *
 * @param model - the model
 * @returns the prices, or a dash when pi has none
 */
function priceOf(model: Exposed): string {
  return model.cost === undefined
    ? '—'
    : `${dollars(model.cost.input)} / ${dollars(model.cost.output)}`
}

/**
 * Shows the models a client can name.
 *
 * @param view - the Models page's data
 * @param view.models - the data
 * @returns the panel
 */
export function ModelsCatalogue(view: { readonly models: Models }): ReactElement {
  const { models } = view
  return (
    <Panel
      icon="layers"
      tone="slate"
      title="Models"
      sub={`${models.models.length} of ${models.available} available`}
    >
      <DataTable
        headings={[
          'Model',
          'Provider',
          'Context',
          'Price per M in / out',
          'Reasoning efforts',
          'Input'
        ]}
      >
        {models.models.map((model) => (
          <tr key={`${model.provider}/${model.id}`}>
            <td className="font-mono text-xs">{model.id}</td>
            <td>{model.provider}</td>
            <td>{model.context_window === undefined ? '' : tokens(model.context_window)}</td>
            <td className="font-mono text-xs">{priceOf(model)}</td>
            <td>
              <div className="flex flex-wrap gap-1">
                {model.reasoning_efforts.map((effort) => (
                  <span key={effort} className="badge badge-ghost badge-xs">
                    {effort}
                  </span>
                ))}
              </div>
            </td>
            <td className="text-xs">{model.input.join(', ')}</td>
          </tr>
        ))}
      </DataTable>
    </Panel>
  )
}
