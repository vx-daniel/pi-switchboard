/**
 * The admin pages' tables (#367): a daisyUI `table` with its headings, drawn as the redesign
 * mock's data table (small uppercase headings, hairline rows, the outer cells flush with the
 * panel's title), scrolling sideways on a narrow screen.
 *
 * @packageDocumentation
 */

import type { ReactElement, ReactNode } from 'react'

/** The Viaanix One kit's table look (shaded headings, 44 px rows), laid over daisyUI's `table`. */
const TABLE_CLASS =
  'table table-sm min-w-[640px] text-sm ' +
  '[&_th]:h-10 [&_th]:bg-raise [&_th]:px-3 [&_th]:py-0 [&_th]:text-[11px] [&_th]:font-bold [&_th]:tracking-[0.06em] [&_th]:whitespace-nowrap [&_th]:text-base-content/60 [&_th]:uppercase ' +
  '[&_tr]:border-0 [&_td]:h-11 [&_td]:border-t [&_td]:border-line [&_td]:px-3 [&_td]:py-1.5'

/**
 * Shows a table.
 *
 * @param table - its headings and rows
 * @param table.headings - the column headings, `''` for a column without one; a heading may be a
 *   node, such as a sort button, which takes the headings' look
 * @param table.numeric - the columns that hold figures, right-aligned in tabular figures, by index
 * @param table.sort - the column the rows are sorted by, and which way, for assistive technology
 * @param table.sort.column - the column, by index
 * @param table.sort.direction - `ascending` or `descending`
 * @param table.children - the rows (`<tr>`); a figure cell carries `text-right font-id` itself
 * @returns the table
 */
export function DataTable(table: {
  readonly headings: readonly ReactNode[]
  readonly numeric?: readonly number[]
  readonly sort?: { readonly column: number; readonly direction: 'ascending' | 'descending' }
  readonly children: ReactNode
}): ReactElement {
  return (
    <div className="overflow-x-auto rounded-[10px] border border-line">
      <table className={TABLE_CLASS}>
        <thead>
          <tr>
            {table.headings.map((heading, column) => (
              <th
                // The headings are fixed for a table's life, so a column's place is its identity.
                key={column}
                aria-sort={table.sort?.column === column ? table.sort.direction : undefined}
                className={table.numeric?.includes(column) === true ? 'text-right' : undefined}
              >
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{table.children}</tbody>
      </table>
    </div>
  )
}
