/**
 * The Admin console section's read-only facts and note (#428, #445): the listener's on or off
 * switch and the GitHub URL, which only the config file changes, and the owners, which only the
 * environment sets, with the address the console is at after a restart.
 *
 * @packageDocumentation
 */

import type { ReactElement } from 'react'

/**
 * The listener's switch and the GitHub URL, shown read-only: a changed GitHub address lets whoever
 * runs it sign in as anyone, and turning the listener off leaves no way in, so the config file
 * changes them, never the page (#428).
 *
 * @param facts - whether the listener is on, the GitHub URL, and whether editors may log a login in
 *   again here (#484)
 * @param facts.enabled - whether the admin listener is on
 * @param facts.githubUrl - the GitHub address the console signs in with
 * @param facts.allowLogin - whether logging in again from the admin UI is allowed (read only)
 * @returns the facts
 */
export function AdminFacts(facts: {
  readonly enabled: boolean
  readonly githubUrl: string
  readonly allowLogin: boolean
}): ReactElement {
  const { enabled, githubUrl, allowLogin } = facts
  return (
    <div className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">Listener</span>
        <input
          type="checkbox"
          className="toggle toggle-sm"
          aria-label="Admin console enabled"
          checked={enabled}
          disabled
          readOnly
        />
        <span className="text-xs text-base-content/60">read only</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">Log in from the admin UI</span>
        <input
          type="checkbox"
          className="toggle toggle-sm"
          aria-label="Log in from the admin UI"
          checked={allowLogin}
          disabled
          readOnly
        />
        <span className="text-xs text-base-content/60">
          read only: adminUi.allowLogin in proxy-config.json or PI_SWITCHBOARD_ADMIN_ALLOW_LOGIN
          changes it
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">GitHub URL</span>
        <span className="font-mono text-sm">{githubUrl}</span>
        <span className="text-xs text-base-content/60">read only</span>
      </div>
      <p className="text-sm text-base-content/60">
        Change them in proxy-config.json: the admin UI never changes them.
      </p>
    </div>
  )
}

/**
 * What the Admin console section says beside its rows: the owners, fixed here because only the
 * environment sets them (#428), and the address the admin UI is at after a restart.
 *
 * @param note - the owners and the address
 * @param note.owners - the owners' logins
 * @param note.address - the address after a restart
 * @returns the note
 */
export function AdminNote(note: {
  readonly owners: readonly string[]
  readonly address: string
}): ReactElement {
  return (
    <div className="flex flex-col gap-1 py-3 text-sm text-base-content/60">
      <p>
        Owners, from PI_SWITCHBOARD_ADMIN_OWNERS:{' '}
        <span className="font-mono">
          {note.owners.length === 0 ? 'none' : note.owners.join(', ')}
        </span>
        . They are always editors, and only the environment changes them.
      </p>
      <p>
        After a reload the admin UI is at <span className="font-mono">{note.address}</span>.
      </p>
    </div>
  )
}
