/**
 * A login's drawer (#442): opened by a row of the Logins table and kept in the hash
 * (`#/accounts/{login}`). Its header has the login's name, its status and, for an editor, the
 * status actions (end its cooldowns now, pause it for 15 minutes, an hour or four hours); its tabs
 * hold the rest.
 *
 * @packageDocumentation
 */

import {
  type DrawerView,
  DrawerTab,
  StatusActions,
  TABS,
  type TabId
} from '@proxy/admin/web/accounts/drawer-tabs'
import { displayName, identityLine, statusOf } from '@proxy/admin/web/accounts/rows'
import { StatusPill } from '@proxy/admin/web/accounts/table'
import { Icon } from '@proxy/admin/web/icons'
import { type ReactElement, useState } from 'react'

/** What the drawer is given: the login's view, why its last change was refused, and how to close it. */
interface AccountDrawerView extends DrawerView {
  /** Why the last change to the login was refused, if it was. */
  readonly refusal: string | undefined
  readonly onClose: () => void
}

/**
 * The drawer of one login: its header, status actions and tabs.
 *
 * @param view - the login's view, the refusal and how to close the drawer
 * @returns the drawer
 */
export function AccountDrawer(view: AccountDrawerView): ReactElement {
  const { account, onClose, refusal, write, busy } = view
  const [tab, setTab] = useState<TabId>('usage')
  const detail = statusOf(account).detail
  return (
    <aside
      role="dialog"
      aria-label={`${account.provider} account detail`}
      className="fixed inset-y-0 right-0 z-40 flex w-full max-w-[760px] flex-col gap-4 overflow-y-auto border-l border-line-strong bg-base-100 p-5 shadow-2xl"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose()
      }}
    >
      <header className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-lg font-semibold" title={displayName(account)}>
            {displayName(account)}
          </h3>
          <p className="truncate font-id text-xs text-base-content/60">{identityLine(account)}</p>
        </div>
        <StatusPill account={account} />
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
          <Icon name="x" className="size-3.5" />
          Close
        </button>
      </header>
      <div className="flex flex-wrap items-center gap-3">
        {detail === undefined ? null : (
          <span className="text-sm text-base-content/60">{detail}</span>
        )}
        <StatusActions account={account} write={write} busy={busy} />
      </div>
      {refusal === undefined ? null : (
        <div role="alert" className="alert alert-error alert-soft text-sm">
          {refusal}
        </div>
      )}
      <div role="tablist" className="tabs tabs-box w-fit">
        {TABS.map((option) => (
          <button
            key={option.id}
            type="button"
            role="tab"
            aria-selected={tab === option.id}
            className={`tab ${tab === option.id ? 'tab-active' : ''}`}
            onClick={() => {
              setTab(option.id)
            }}
          >
            {option.label}
          </button>
        ))}
      </div>
      <DrawerTab tab={tab} view={view} />
    </aside>
  )
}
