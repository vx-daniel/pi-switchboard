/**
 * The proxy token's making and saving, shared by the console's auth menu (`p`) and the admin UI's
 * token routes (#430), so both make it and write it the same way.
 *
 * @remarks
 * A token is 256 random bits as base64url. It is saved as `authToken` in `proxy-config.json`; ''
 * turns auth off. Neither function logs the token.
 *
 * @packageDocumentation
 */

import { randomBytes } from 'node:crypto'

import { loadConfigFromFile, saveConfigToFile } from '@proxy/config/schema'

/** Random bytes in a generated token: 256 bits, as base64url. */
const TOKEN_BYTES = 32

/**
 * Makes a new proxy token.
 *
 * @returns the token
 */
export function generateProxyToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url')
}

/**
 * Saves a token as the config file's `authToken`; '' turns auth off. The rest of the file stays
 * as it is, and an `authToken` that is not a string (#82) is replaced.
 *
 * @param token - the token, or '' for off
 * @returns whether the file was written
 */
export function saveAuthToken(token: string): boolean {
  return saveConfigToFile(
    { ...loadConfigFromFile(), authToken: token },
    {
      replaceInvalidAuthToken: true
    }
  )
}
