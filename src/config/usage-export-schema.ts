/**
 * The config file's `usageExport` section (#403): the opt-in export of usage records to an
 * OpenTelemetry collector the operator runs, apart from `src/config/schema.ts`, which imports it and
 * repairs it like the other sections.
 *
 * @remarks
 * Absent means off: nothing leaves the proxy (constitution principle III). The section is read once,
 * at startup. Its header values may be secrets (a collector's API key): they are read from the config
 * file alone, which only its owner reads and which already holds the proxy token, and are never
 * logged. An endpoint with a user name or password in it is refused, so a secret can't sit in the
 * URL the log names.
 *
 * @packageDocumentation
 */

import * as z from 'zod'

/** An `http:` or `https:` URL without a user name or password: an OTLP/HTTP collector's base. */
const CollectorUrlSchema = z
  .string()
  .trim()
  .refine((text) => {
    if (!URL.canParse(text)) return false
    const url = new URL(text)
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      url.username === '' &&
      url.password === ''
    )
  }, 'an http or https URL without a user name or password')

/** A header's name, as HTTP allows (a token). */
const HeaderNameSchema = z
  .string()
  .trim()
  .regex(/^[!#$%&'*+.^`|~\w-]+$/u)

/** Where usage records go by OTLP/HTTP, as JSON. */
const OtlpExportConfigSchema = z.object({
  /**
   * The collector's base URL, such as `http://127.0.0.1:4318`: the records are posted to
   * `{endpoint}/v1/logs`.
   */
  endpoint: CollectorUrlSchema,
  /** Headers sent with each post, such as a collector's API key. Never logged. */
  headers: z.record(HeaderNameSchema, z.string().trim()).optional()
})

/** The `otlp` section: see {@link OtlpExportConfigSchema}. */
export type OtlpExportConfig = z.infer<typeof OtlpExportConfigSchema>

/** The `usageExport` section: one exporter today, OTLP. */
export const UsageExportConfigSchema = z.object({
  otlp: OtlpExportConfigSchema
})

/** The `usageExport` section: see {@link UsageExportConfigSchema}. */
type UsageExportConfig = z.infer<typeof UsageExportConfigSchema>

/**
 * Reads the `usageExport` section. An invalid one turns the export off and is named among the
 * repaired fields, as any field is: nothing is sent to a collector the proxy can't read the address
 * of.
 *
 * @param raw - the section's raw value
 * @param corrected - collects the paths of repaired fields; appended to
 * @returns the section, or `undefined` when it is absent or invalid
 */
export function readUsageExport(raw: unknown, corrected: string[]): UsageExportConfig | undefined {
  if (raw === undefined) return undefined
  const parsed = UsageExportConfigSchema.safeParse(raw)
  if (parsed.success) return parsed.data
  corrected.push('usageExport')
  return undefined
}
