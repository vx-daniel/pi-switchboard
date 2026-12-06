/**
 * The Router page's active cooldowns (#441): each login that routing is passing over, why, and
 * until when, with an editor's "End now" (the same control the Accounts page uses). Cooldowns are
 * runtime state, not config: ending one changes what a request does now, and nothing is saved.
 *
 * @packageDocumentation
 */

import { type ControlView, EndNowButton } from '@proxy/admin/web/account-actions'
import type { Account } from '@proxy/admin/web/api'
import { DataTable } from '@proxy/admin/web/data-table'
import { coolingText } from '@proxy/admin/web/pages/router-dry-run'
import type { ReactElement } from 'react'

/** What the cooldowns card is given. */
interface CooldownsView {
  /** Every login, with its active cooldowns. */
  readonly accounts: readonly Account[]
  /** Whether the operator may end a cooldown. */
  readonly editor: boolean
  readonly write: ControlView['write']
  readonly busy: boolean
}

/**
 * Shows the active cooldowns, one row per login that has any, with "End now" for an editor.
 *
 * @param view - the logins, and what an editor changes
 * @returns the card
 */
export function CooldownsCard(view: CooldownsView): ReactElement {
  const cooling = view.accounts.filter((account) => account.cooldowns.length > 0)
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold">
        Cooldowns{' '}
        <span className="text-base-content/60 text-sm">
          runtime state, not config · a rate-limited login pauses until the time shown
        </span>
      </h2>
      {cooling.length === 0 ? (
        <p className="text-base-content/60 text-sm">No active cooldowns.</p>
      ) : (
        <DataTable headings={['Login', 'Cooling', '']}>
          {cooling.map((account) => (
            <tr key={account.provider}>
              <td className="font-mono text-xs">{account.provider}</td>
              <td className="text-sm">
                {account.cooldowns
                  .map((cooldown) => {
                    const model = cooldown.model === undefined ? '' : `${cooldown.model} · `
                    return `${model}${coolingText(cooldown.reason, cooldown.until)}`
                  })
                  .join('; ')}
              </td>
              <td>
                {view.editor ? (
                  <EndNowButton account={account} write={view.write} busy={view.busy} />
                ) : null}
              </td>
            </tr>
          ))}
        </DataTable>
      )}
    </section>
  )
}
