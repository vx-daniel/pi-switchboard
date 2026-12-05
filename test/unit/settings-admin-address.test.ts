/**
 * The admin address row (#429, #465 review): an empty address follows the listener, whatever port
 * an env var sets, so it neither waits for a restart that could never clear it nor reads as locked
 * by that env var (the file could still set an address).
 */

import { resolveAdminUi } from '@proxy/config/admin'
import { DEFAULT_CONFIG } from '@proxy/config/schema'
import { pendingRestartKeys, settingRows } from '@proxy/config/settings'
import { describe, expect, test } from 'vite-plus/test'

import { testConfig } from '../helpers'

describe('the admin address setting', () => {
  // Catches an admin address reported as waiting for a restart forever when PI_SWITCHBOARD_ADMIN_PORT
  // sets the port, or shown locked by that env var though the file can still set an address.
  test('follows the env-held port without waiting or locking when the file leaves it empty', () => {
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
    expect(address).toMatchObject({ saved: adminUi.publicUrl })
    expect(address?.override).toBeUndefined()
    expect(pendingRestartKeys(rows)).not.toContain('adminPublicUrl')
  })
})
