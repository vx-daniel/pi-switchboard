/**
 * The admin address row (#429): when the port an env var sets moves the listener, the address the
 * row shows is held by that env var, so it doesn't wait for a restart that could never clear it.
 */

import { resolveAdminUi } from '@proxy/config/admin'
import { DEFAULT_CONFIG } from '@proxy/config/schema'
import { pendingRestartKeys, settingRows } from '@proxy/config/settings'
import { describe, expect, test } from 'vite-plus/test'

import { testConfig } from '../helpers'

describe('the admin address setting', () => {
  // Catches an admin address reported as waiting for a restart forever when PI_SWITCHBOARD_ADMIN_PORT
  // sets the port: the saved address is made from the file's port, the running one from the env's, so
  // a reload could never make them match.
  test('is held by the admin port an env var sets when the file leaves the address empty', () => {
    const running = testConfig()
    const adminUi = resolveAdminUi(DEFAULT_CONFIG.adminUi, { PI_SWITCHBOARD_ADMIN_PORT: '4895' })
    const rows = settingRows({
      file: { ...DEFAULT_CONFIG, adminUi: { ...DEFAULT_CONFIG.adminUi, publicUrl: '' } },
      running: { ...running, adminUi },
      authOn: false,
      authInvalid: false,
      overrides: { adminPort: 'PI_SWITCHBOARD_ADMIN_PORT' }
    })

    const address = rows.find((row) => row.key === 'adminPublicUrl')
    expect(address?.override).toBe('PI_SWITCHBOARD_ADMIN_PORT')
    expect(pendingRestartKeys(rows)).not.toContain('adminPublicUrl')
  })
})
