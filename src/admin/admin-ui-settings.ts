/**
 * The rules a write to the admin UI's own settings (#428) must meet beyond their schemas: the last
 * editor stays, a change to the operator's own entry is confirmed, and the address the listener
 * would move to passes `adminUiProblems` and is confirmed.
 *
 * @remarks
 * These settings are read at startup, so a write takes effect at the next restart; the rules check
 * the file the restart would read. Owners (`PI_SWITCHBOARD_ADMIN_OWNERS`) are editors whatever the
 * lists say, so they count against the last-editor rule and are never written here.
 *
 * @packageDocumentation
 */

import { badRequest, type Refusal } from '@proxy/admin/answers'
import { adminUiProblems, type AdminUiSettings, resolveAdminUi } from '@proxy/config/admin'
import type { ProxyConfig } from '@proxy/config/schema'
import type { WritableSetting } from '@proxy/config/setting-writes'

/** What a write needs to know about the operator and the environment. */
export interface AdminWriteContext {
  /** The operator's GitHub login, as the session carries it. */
  readonly login: string
  /** The listed team that admitted them at sign-in, or `null` when their login did (#465 review). */
  readonly team: string | null
  /** Whether the operator confirmed the change. */
  readonly confirmed: boolean
  /** The environment the proxy runs with: its owners and sign-in secrets come from it. */
  readonly env: Readonly<Record<string, string | undefined>>
  /**
   * The API port a flag or env var holds, which the next start uses whatever the file says;
   * `undefined` when the file's port is the one (#465 review).
   */
  readonly heldApiPort?: number
}

/**
 * Says whether a list names a login, as GitHub compares logins: without regard to case.
 *
 * @param list - the list's entries
 * @param login - the login
 * @returns whether the list names it
 */
function namesLogin(list: readonly string[], login: string): boolean {
  const wanted = login.toLowerCase()
  return list.some((listed) => listed.toLowerCase() === wanted)
}

/**
 * Refuses an editors list that leaves nobody to sign in with, when no owner is set.
 *
 * @param after - the config file the write would save
 * @param resolved - the admin UI's settings the file resolves to
 * @returns the refusal, or `undefined` when an editor or an owner remains
 */
function lastEditorRefusal(after: ProxyConfig, resolved: AdminUiSettings): Refusal | undefined {
  if (resolved.owners.length > 0 || after.adminUi.editors.length > 0) return undefined
  return badRequest(
    'last_editor',
    'Nobody could sign in to the admin UI after this: keep at least one editor, or set PI_SWITCHBOARD_ADMIN_OWNERS.'
  )
}

/**
 * Asks for confirmation when a list change adds or removes the operator's own entry: their login,
 * or the team that admitted them at sign-in (#465 review), either of which can lock them out.
 *
 * @param key - the setting written
 * @param before - the config file before the write
 * @param after - the config file the write would save
 * @param context - the operator, their team, and whether they confirmed
 * @returns the refusal, or `undefined` when the change needs no confirmation
 */
function ownEntryRefusal(
  key: WritableSetting,
  before: ProxyConfig,
  after: ProxyConfig,
  context: AdminWriteContext
): Refusal | undefined {
  if (key !== 'adminEditors' && key !== 'adminViewers') return undefined
  const listBefore = key === 'adminEditors' ? before.adminUi.editors : before.adminUi.viewers
  const listAfter = key === 'adminEditors' ? after.adminUi.editors : after.adminUi.viewers
  const own = context.team === null ? [context.login] : [context.login, context.team]
  const changed = own.find(
    (principal) => namesLogin(listBefore, principal) !== namesLogin(listAfter, principal)
  )
  if (changed === undefined || context.confirmed) return undefined
  return badRequest(
    'confirm_required',
    `This changes your own entry (${changed}). Confirm to save it: it applies when the server restarts, and you may then be unable to sign in.`
  )
}

/**
 * Checks the address the listener would start on: the start checks must pass, its port must not
 * be the API listener's (the admin listener would fail to bind and take the proxy down at the next
 * start, #465 review), and the operator must confirm the move, which the answer names.
 *
 * @param resolved - the admin UI's settings the file resolves to
 * @param apiPort - the port the API listener would start on: the one a flag or env var holds, else
 *   the file's
 * @param confirmed - whether the operator confirmed the change
 * @returns the refusal, or `undefined` when the address may be saved
 */
function addressRefusal(
  resolved: AdminUiSettings,
  apiPort: number,
  confirmed: boolean
): Refusal | undefined {
  const problems = adminUiProblems({ ...resolved, enabled: true })
  if (problems.length > 0) return badRequest('invalid_value', problems.join('; '))
  if (resolved.port === apiPort) {
    return badRequest(
      'invalid_value',
      `Port ${String(apiPort)} is the API listener's: the admin listener needs a port of its own.`
    )
  }
  if (confirmed) return undefined
  return badRequest(
    'confirm_required',
    `Confirm to save it: after the restart the admin UI is at ${resolved.publicUrl}. Open that address to sign in.`
  )
}

/**
 * Says what a change to the admin UI's settings must be refused for, beyond their schemas.
 *
 * @param key - the setting written
 * @param before - the config file before the write
 * @param after - the config file the write would save
 * @param context - the operator, whether they confirmed, and the environment
 * @returns the refusal, or `undefined` when the write may be saved
 */
export function adminWriteRefusal(
  key: WritableSetting,
  before: ProxyConfig,
  after: ProxyConfig,
  context: AdminWriteContext
): Refusal | undefined {
  const resolved = resolveAdminUi(after.adminUi, context.env)
  if (key === 'adminEditors') {
    const refusal = lastEditorRefusal(after, resolved)
    if (refusal !== undefined) return refusal
  }
  const ownEntry = ownEntryRefusal(key, before, after, context)
  if (ownEntry !== undefined) return ownEntry
  if (key === 'adminHost' || key === 'adminPort' || key === 'adminPublicUrl') {
    return addressRefusal(resolved, context.heldApiPort ?? after.port, context.confirmed)
  }
  return undefined
}
