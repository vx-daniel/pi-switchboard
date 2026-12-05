import { findingLink } from '@proxy/admin/web/finding-links'
import { DOCTOR_CHECKS } from '@proxy/doctor/findings'
import { describe, expect, test } from 'vite-plus/test'

describe('the doctor’s finding links', () => {
  // Catches a doctor check added without the page that fixes it: the admin UI's finding would
  // then have no way to the fix (#437).
  test('every check the doctor can report links to a page', () => {
    for (const check of DOCTOR_CHECKS) {
      expect(
        findingLink({ check, severity: 'advice', message: '', recommendation: '' }),
        check
      ).toBeDefined()
    }
  })
})
