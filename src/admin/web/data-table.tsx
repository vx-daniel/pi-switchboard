/**
 * The admin pages' tables (#367): a daisyUI `table` with its headings, drawn as the redesign
 * mock's data table (small uppercase headings, hairline rows, the outer cells flush with the
 * panel's title), scrolling sideways on a narrow screen.
 *
 * @packageDocumentation
 */

import type { ReactElement, ReactNode } from 'react'

/** The mock's table look, laid over daisyUI's `table`. */
const TABLE_CLASS =
  'table table-sm min-w-[640px] text-[13.5px] ' +
  '[&_th]:border-b [&_th]:border-line [&_th]:px-2.5 [&_th]:py-1.5 [&_th]:text-[11px] [&_th]:font-semibold [&_th]:tracking-[0.08em] [&_th]:whitespace-nowrap [&_th]:text-base-content/60 [&_th]:uppercase ' +
  '[&_td]:border-b [&_td]:border-line/55 [&_td]:px-2.5 [&_td]:py-2 ' +
  '[&_tr:last-child_td]:border-b-0 ' +
  '[&_th:first-child]:pl-0 [&_td:first-child]:pl-0 [&_th:last-child]:pr-0 [&_td:last-child]:pr-0'

/**
 * Shows a table.
 *
 * @param table - its headings and rows
 * @param table.headings - the column headings, `''` for a column without one; a heading may be a
 *   node, such as a sort button, which takes the headings' look
 * @param table.numeric - the columns that hold figures, right-aligned in mono, by index
 * @param table.sort - the column the rows are sorted by, and which way, for assistive technology
 * @param table.sort.column - the column, by index
 * @param table.sort.direction - `ascending` or `descending`
 * @param table.children - the rows (`<tr>`); a figure cell carries `text-right font-mono` itself
 * @returns the table
 */
export function DataTable(table: {
  readonly headings: readonly ReactNode[]
  readonly numeric?: readonly number[]
  readonly sort?: { readonly column: number; readonly direction: 'ascending' | 'descending' }
  readonly children: ReactNode
}): ReactElement {
  return (
    <div className="-mx-1 overflow-x-auto px-1">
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
