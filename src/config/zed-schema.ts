/**
 * The config file's `zed` section: syncing the proxy's models into Zed's settings. Apart from
 * `src/config/schema.ts`, which imports it and repairs it like the other sections.
 *
 * @packageDocumentation
 */

import type { FieldReaderFactory } from '@proxy/config/field-reader'
import * as z from 'zod'

/** The `zed` section of the config: syncing the proxy's models into Zed's settings. */
export const ZedSyncConfigSchema = z.object({
  /** Provider label in Zed's `openai_compatible` section. Trimmed; never empty. */
  providerName: z.string().trim().min(1),
  /** Sync models to Zed's settings.json when the config changes. */
  autoSync: z.boolean()
})

/** The `zed` section of the config, as validated. */
export type ZedSyncConfig = z.infer<typeof ZedSyncConfigSchema>

/** The `zed` section's values when the file leaves them out. */
export const ZED_DEFAULTS: Readonly<ZedSyncConfig> = { providerName: 'Pi Proxy', autoSync: false }

/**
 * Reads the `zed` section, repairing invalid fields.
 *
 * @param raw - The section's raw value.
 * @param corrected - Collects the paths of repaired fields; appended to.
 * @param readerFor - `schema.ts`'s field reader factory
 * @returns The valid section.
 */
export function readZedSync(
  raw: unknown,
  corrected: string[],
  readerFor: FieldReaderFactory
): ZedSyncConfig {
  const field = readerFor<keyof ZedSyncConfig>(raw, corrected, 'zed')
  const fields = ZedSyncConfigSchema.shape
  return {
    providerName: field('providerName', fields.providerName, () => ZED_DEFAULTS.providerName),
    autoSync: field('autoSync', fields.autoSync, () => ZED_DEFAULTS.autoSync)
  }
}
