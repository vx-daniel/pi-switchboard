/**
 * Carries an upgraded proxy's `proxy-config.json` into its own directory once (#408).
 *
 * @remarks
 * Before #408 the proxy kept its config file in pi's agent directory. It now runs from its own
 * (`switchboardAgentDir`), so on the first start there it would lose the operator's settings: the
 * token, aliases, routing. The file holds no provider credential, so it is copied once, never moved
 * (a proxy still on the old version may read it) and never over a file already there. pi's logins,
 * `models.json` and `settings.json` are not copied: a copied login rotates the refresh token under
 * the other copy (#400), and the rest is pi's setup, which no longer applies.
 *
 * The library's `config` entry re-exports it for the pi extension.
 *
 * @packageDocumentation
 */

import { constants, copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

import { piAgentDir, switchboardAgentDir } from '@proxy/config/agent-dir'
import { proxyLogger } from '@proxy/logging'
import { errorMessage } from '@proxy/utils/guards'

/** Logger for config resolution. */
const configLogger = proxyLogger('config')

/** The config file's name, in either directory; `getConfigPath` names the proxy's. */
const CONFIG_FILE = 'proxy-config.json'

/** The proxy's directory is the operator's own: read and written by them alone. */
const OWNER_ONLY_DIR = 0o700

/**
 * Copies `proxy-config.json` from pi's agent directory into the proxy's, when the proxy's has none
 * and pi's has one. Call once, after logging is configured and before the config is read.
 *
 * @remarks
 * Does nothing when the two directories are the same (`PI_SWITCHBOARD_AGENT_DIR` pointed at pi's).
 * A copy that fails is logged, and the proxy starts with its defaults, as without a file.
 */
export function adoptPiProxyConfig(): void {
  const directory = switchboardAgentDir()
  const from = resolve(piAgentDir(), CONFIG_FILE)
  const to = resolve(directory, CONFIG_FILE)
  if (from === to || existsSync(to) || !existsSync(from)) return
  try {
    mkdirSync(directory, { recursive: true, mode: OWNER_ONLY_DIR })
    copyFileSync(from, to, constants.COPYFILE_EXCL)
    configLogger.info(
      "Copied {from} into pi-switchboard's own directory, which it runs from now (#408): {to}",
      { from, to }
    )
  } catch (error) {
    configLogger.warn('Could not copy {from} to {to}; starting with the defaults: {reason}', {
      from,
      to,
      reason: errorMessage(error)
    })
  }
}
