/**
 * A login's drawer (#442): opened by a row of the Accounts table and kept in the hash
 * (`#/accounts/{login}`). Its header has the login's status and, for an editor, the status actions
 * (end its cooldowns now, pause it for 15 minutes, an hour or four hours); its tabs hold the rest.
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
import { statusOf } from '@proxy/admin/web/accounts/rows'
import type { Account } from '@proxy/admin/web/api'
import { type ReactElement, useState } from 'react'

/** What the drawer is given: the login's view, why its last change was refused, and how to close it. */
export interface AccountDrawerView extends DrawerView {
  /** Why the last change to the login was refused, if it was. */
  readonly refusal: string | undefined
  readonly onClose: () => void
}

/**
 * Says what kind of login it is, and its provider when it is one of another's logins.
 *
 * @param account - the login
 * @returns `subscription`, or `API key · anthropic` for a second login of anthropic
 */
function subtitle(account: Account): string {
  const kind = account.type === 'oauth' ? 'subscription' : 'API key'
  return account.base === account.provider ? kind : `${kind} · ${account.base}`
}

/**
 * The drawer of one login: its header, status actions and tabs.
 *
 * @param view - the login's view, the refusal and how to close the drawer
 * @returns the drawer
 */
export function AccountDrawer(view: AccountDrawerView): ReactElement {
  const { account, onClose, refusal } = view
  const [tab, setTab] = useState<TabId>('usage')
  return (
    <aside
      role="dialog"
      aria-label={`${account.provider} account detail`}
      className="fixed inset-y-0 right-0 z-40 flex w-full max-w-xl flex-col gap-4 overflow-y-auto border-l border-base-300 bg-base-100 p-4 shadow-xl"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose()
      }}
    >
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="truncate font-mono text-base">{account.provider}</h3>
          <p className="text-xs text-base-content/60">{subtitle(account)}</p>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
          Close
        </button>
      </header>
      <div className="flex flex-wrap items-center gap-2">
        <span className="badge badge-outline">{statusOf(account).text}</span>
        <StatusActions account={account} write={view.write} busy={view.busy} />
      </div>
      {refusal === undefined ? null : (
        <div role="alert" className="alert alert-error alert-soft text-sm">
          {refusal}
        </div>
      )}
      <div role="tablist" className="tabs tabs-border">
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
