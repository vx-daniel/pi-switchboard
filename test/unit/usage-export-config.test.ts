/**
 * The config file's `usageExport` section (#403): off when absent, refused when invalid, read when
 * valid.
 */

import { normalizeConfig } from '@proxy/config/schema'
import { readUsageExport } from '@proxy/config/usage-export-schema'
import { describe, expect, test } from 'vite-plus/test'

/** A collector's address on the loopback, as an operator writes it. */
const COLLECTOR = 'http://127.0.0.1:4318'

describe('the usageExport section', () => {
  // Catches an export turned on without the operator asking: principle III says exposure is off
  // by default, so no section means nothing is sent.
  test('is off when the section is absent', () => {
    expect(normalizeConfig({}).usageExport).toBeUndefined()
    expect(readUsageExport(undefined, [])).toBeUndefined()
  })

  // Catches a section read and then dropped on the floor: the endpoint and headers reach the
  // config exactly as the operator wrote them.
  test('reads a valid OTLP endpoint and its headers', () => {
    const config = normalizeConfig({
      usageExport: { otlp: { endpoint: COLLECTOR, headers: { 'x-api-key': 'k' } } }
    })
    expect(config.usageExport).toEqual({
      otlp: { endpoint: COLLECTOR, headers: { 'x-api-key': 'k' } }
    })
  })

  // Catches an export that starts on an address it cannot post to: a non-HTTP scheme, and a
  // user name or password in the URL (which the log and the config would show) are both refused,
  // the section named as repaired.
  test('refuses a section whose endpoint is not a plain http or https URL', () => {
    for (const endpoint of ['ftp://127.0.0.1:4318', 'not a url', 'http://user:pw@127.0.0.1:4318']) {
      const corrected: string[] = []
      expect(readUsageExport({ otlp: { endpoint } }, corrected)).toBeUndefined()
      expect(corrected).toEqual(['usageExport'])
    }
  })

  // Catches a header name HTTP would reject (a space, a colon) passed on to the collector.
  test('refuses a header name that is not an HTTP token', () => {
    const corrected: string[] = []
    const section = { otlp: { endpoint: COLLECTOR, headers: { 'bad name': 'v' } } }
    expect(readUsageExport(section, corrected)).toBeUndefined()
    expect(corrected).toEqual(['usageExport'])
  })
})
