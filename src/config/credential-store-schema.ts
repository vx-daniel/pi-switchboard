/**
 * The config file's `credentialStore` section (#401): the opt-in shared credential store, apart
 * from `src/config/schema.ts`, which imports it and repairs it like the other sections.
 *
 * @remarks
 * Absent means off: pi's `auth.json` is the only store (constitution principle III). The section
 * is read once, at startup. The store's AWS credentials are never in it: they come from the AWS
 * SDK's usual chain (environment, profile, instance role).
 *
 * @packageDocumentation
 */

import * as z from 'zod'

/** Longest instance label, as the console's login labels. */
const MAX_INSTANCE_LABEL_LENGTH = 40

/** The pool a table holds when the section names none. */
const DEFAULT_CREDENTIAL_POOL = 'default'

/** A DynamoDB table holding the pool's logins, one item per login. */
export const DynamoDbStoreConfigSchema = z.object({
  backend: z.literal('dynamodb'),
  /** The table's name or ARN. */
  table: z.string().trim().min(1),
  /** The AWS region; the SDK's usual chain (`AWS_REGION`, the profile) when left out. */
  region: z.string().trim().min(1).optional(),
  /** The pool: the table's partition key, so one table can hold several pools. */
  pool: z.string().trim().min(1).default(DEFAULT_CREDENTIAL_POOL),
  /**
   * What this instance is called where its leases are shown, instead of its random ID. Never a
   * host name or address (constitution principle III).
   */
  label: z.string().trim().min(1).max(MAX_INSTANCE_LABEL_LENGTH).optional()
})

/** The `credentialStore` section: see {@link DynamoDbStoreConfigSchema}. */
export type DynamoDbStoreConfig = z.infer<typeof DynamoDbStoreConfigSchema>

/**
 * Reads the `credentialStore` section. An invalid one turns the store off and is named among the
 * repaired fields, as any field is: the proxy then serves its own `auth.json`, which holds no copy
 * of a login the store took.
 *
 * @param raw - the section's raw value
 * @param corrected - collects the paths of repaired fields; appended to
 * @returns the section, or `undefined` when it is absent or invalid
 */
export function readCredentialStore(
  raw: unknown,
  corrected: string[]
): DynamoDbStoreConfig | undefined {
  if (raw === undefined) return undefined
  const parsed = DynamoDbStoreConfigSchema.safeParse(raw)
  if (parsed.success) return parsed.data
  corrected.push('credentialStore')
  return undefined
}
