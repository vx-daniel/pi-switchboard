/**
 * The admin UI's write policy for its own lists (#428): changing the operator's own entry asks to
 * confirm, whether that entry is their login or the team that admitted them (#465 review).
 */

import { adminWriteRefusal } from '@proxy/admin/admin-ui-settings'
import { DEFAULT_CONFIG, type ProxyConfig } from '@proxy/config/schema'
import { describe, expect, test } from 'vite-plus/test'

/**
 * A config file with the given editors.
 *
 * @param editors - the editors list
 * @returns the file
 */
function withEditors(editors: string[]): ProxyConfig {
  return { ...DEFAULT_CONFIG, adminUi: { ...DEFAULT_CONFIG.adminUi, editors } }
}

describe("the admin UI's own-entry confirm", () => {
  // Catches an editor admitted by a team removing that team without a confirm: at the next
  // restart they could no longer sign in, though their login was never on the list.
  test('asks a team-admitted editor to confirm removing their team', () => {
    const refusal = adminWriteRefusal(
      'adminEditors',
      withEditors(['my-org/ops', 'alice']),
      withEditors(['alice']),
      { login: 'carol', team: 'my-org/ops', confirmed: false, env: {} }
    )

    expect(refusal).toMatchObject({
      status: 400,
      body: { error: { code: 'confirm_required', message: expect.stringContaining('my-org/ops') } }
    })
  })

  // Catches the confirm asked of an editor whose entry the change leaves alone, or refused once
  // confirmed.
  test('lets other changes through, and a confirmed one', () => {
    const before = withEditors(['my-org/ops', 'alice'])

    expect(
      adminWriteRefusal('adminEditors', before, withEditors(['my-org/ops']), {
        login: 'carol',
        team: 'my-org/ops',
        confirmed: false,
        env: {}
      })
    ).toBeUndefined()
    expect(
      adminWriteRefusal('adminEditors', before, withEditors(['alice']), {
        login: 'carol',
        team: 'my-org/ops',
        confirmed: true,
        env: {}
      })
    ).toBeUndefined()
  })
})
