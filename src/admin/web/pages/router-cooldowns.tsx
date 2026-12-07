/**
 * The Router page's active cooldowns (#441): each login that routing is passing over, why, and
 * until when, with an editor's "End now" (the same control the Accounts page uses). Cooldowns are
 * runtime state, not config: ending one changes what a request does now, and nothing is saved.
 *
 * @packageDocumentation
 */

import { type ControlView, EndNowButton } from '@proxy/admin/web/account-actions'
import type { Account } from '@proxy/admin/web/api'
import { Icon } from '@proxy/admin/web/icons'
import { Panel } from '@proxy/admin/web/kit'
import { coolingText } from '@proxy/admin/web/pages/router-dry-run'
import type { ReactElement } from 'react'

/** What the cooldowns panel is given. */
interface CooldownsView {
  /** Every login, with its active cooldowns. */
  readonly accounts: readonly Account[]
  /** Whether the operator may end a cooldown. */
  readonly editor: boolean
  readonly write: ControlView['write']
  readonly busy: boolean
}

/**
 * Words one cooldown: the model it holds (when it names one), its login, and why and until when.
 *
 * @param account - the login
 * @param cooldown - the cooldown on it
 * @returns e.g. `anthropic/claude-haiku-5-5 via anthropic-2 · paused by an operator until 14:05`
 */
function cooldownLine(account: Account, cooldown: Account['cooldowns'][number]): string {
  const via =
    cooldown.model === undefined ? account.provider : `${cooldown.model} via ${account.provider}`
  return `${via} · ${coolingText(cooldown.reason, cooldown.until)}`
}

/**
 * Shows the active cooldowns: one row per login that has any, with "End now" for an editor.
 *
 * @param view - the logins, and what an editor changes
 * @returns the panel
 */
export function CooldownsCard(view: CooldownsView): ReactElement {
  const cooling = view.accounts.filter((account) => account.cooldowns.length > 0)
  return (
    <Panel
      icon="clock"
      tone="violet"
      title="Cooldowns"
      sub="runtime state, not config · a rate-limited model pauses on its login until the time shown"
    >
      {cooling.length === 0 ? (
        <p className="flex items-center gap-1.5 text-[13px] text-base-content/60">
          <Icon name="check" className="size-3.5" />
          No active cooldowns.
        </p>
      ) : (
        <ul className="flex flex-col rounded-field border border-dashed border-line">
          {cooling.map((account) => (
            <li
              key={account.provider}
              className="flex items-center gap-3 border-b border-line px-3 py-2.5 text-[13px] last:border-b-0"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                {account.cooldowns.map((cooldown) => (
                  <span key={cooldownLine(account, cooldown)} className="min-w-0 truncate">
                    {cooldownLine(account, cooldown)}
                  </span>
                ))}
              </div>
              {view.editor ? (
                <EndNowButton account={account} write={view.write} busy={view.busy} />
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}
