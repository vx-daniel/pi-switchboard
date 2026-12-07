/**
 * The Settings page's "Edited elsewhere" section (#445): the config fields that have a page of their
 * own, each with a link to that page. Zed sync is left out: it writes Zed's file on the proxy's
 * machine, which the page never shows.
 *
 * @packageDocumentation
 */

import { Panel } from '@proxy/admin/web/kit'
import { type PageId, pageHash } from '@proxy/admin/web/router'
import type { ReactElement } from 'react'

/** A config field edited on another page. */
export interface ElsewhereField {
  /** The config field, as the file names it. */
  readonly key: string
  /** The field's name on the page. */
  readonly label: string
  /** The page that edits it. */
  readonly page: PageId
  /** The page's name, for the link. */
  readonly pageName: string
  /** What the field holds, in a few words. */
  readonly what: string
}

/** The config fields with a page of their own, in the order the section shows them. */
export const ELSEWHERE_FIELDS: readonly ElsewhereField[] = [
  {
    key: 'aliases',
    label: 'Aliases',
    page: 'router',
    pageName: 'Router',
    what: 'the model ids clients name, and what each one points at'
  },
  {
    key: 'labels',
    label: 'Login labels',
    page: 'accounts',
    pageName: 'Accounts',
    what: 'the names shown for each login'
  },
  {
    key: 'routing.logins.order',
    label: 'Login order',
    page: 'accounts',
    pageName: 'Accounts',
    what: 'which login of a provider is tried first'
  },
  {
    key: 'routing.logins.disabled',
    label: 'Disabled logins',
    page: 'accounts',
    pageName: 'Accounts',
    what: 'the logins routing leaves out'
  },
  {
    key: 'budgets',
    label: 'Project budgets',
    page: 'stats',
    pageName: 'Stats',
    what: 'the spend each project may reach; reported, never enforced'
  }
]

/**
 * The "Edited elsewhere" section: one row per field, each linking to the page that edits it.
 *
 * @param section - the fields the filter keeps
 * @param section.fields - the fields to show
 * @returns the section, or `null` when it has no fields
 */
export function ElsewhereSection(section: {
  readonly fields: readonly ElsewhereField[]
}): ReactElement | null {
  const { fields } = section
  if (fields.length === 0) return null
  return (
    <div id="settings-elsewhere" className="scroll-mt-4">
      <Panel
        icon="folder"
        tone="slate"
        title="Edited elsewhere"
        sub="config fields with their own screen"
        actions={<span className="badge badge-sm font-mono">{fields.length}</span>}
      >
        {fields.map((field) => (
          <div
            key={field.key}
            role="group"
            aria-label={field.label}
            className="flex flex-wrap items-center gap-2 border-b border-line/50 py-3 last:border-b-0"
          >
            <span className="font-semibold">{field.label}</span>
            <span className="font-mono text-[11px] text-base-content/50">{field.key}</span>
            <span className="min-w-0 flex-1 text-[12.5px] text-base-content/60">{field.what}</span>
            <a className="btn btn-ghost btn-xs" href={pageHash(field.page)}>
              Edit in {field.pageName}
            </a>
          </div>
        ))}
      </Panel>
    </div>
  )
}
