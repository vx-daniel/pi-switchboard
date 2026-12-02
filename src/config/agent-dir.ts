/**
 * The agent directories: pi's own, and pi-switchboard's, which the proxy runs from (#408).
 *
 * @remarks
 * The proxy keeps pi's logins, models, settings and its own files in a directory of its own
 * ({@link switchboardAgentDir}), so the operator's pi setup never changes how it behaves. pi's
 * directory ({@link piAgentDir}) is read only to tell an operator upgrading from a proxy that
 * shared it what moved.
 *
 * Both are resolved without loading pi (#165): the pi extension loads this package's library entry
 * points inside pi's own process, and importing `getAgentDir` from `@earendil-works/pi-coding-agent`
 * there loaded this package's installed copy of pi next to the host's, a second pi runtime in pi's
 * process. {@link piAgentDir} is pi's `getAgentDir` (1.4.0), Windows shell paths included, and
 * `test/unit/agent-dir.test.ts` checks it against pi's own for each case.
 *
 * @packageDocumentation
 */

import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The home-relative prefix pi expands in a configured path. */
const HOME_PREFIX = '~/'
/** The same prefix with Windows' separator, which pi also expands on Windows. */
const WINDOWS_HOME_PREFIX = '~\\'

/** A Git Bash, MSYS, Cygwin or WSL drive path: `/c/…`, `/mnt/c/…`, `/cygdrive/c/…`. */
const SHELL_DRIVE_PATH = /^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i

/**
 * Converts a Windows shell drive path to the native form, as pi's `normalizeWindowsShellPath`
 * does: `/c/Users/me` becomes `C:\Users\me`. A UNC path (`//server`), a path with a backslash, and
 * anything else are left as they are.
 *
 * @param path - the configured path
 * @returns the native Windows path, or `path` unchanged
 */
function windowsShellPath(path: string): string {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return path
  const match = SHELL_DRIVE_PATH.exec(path)
  const drive = match?.[1]
  if (drive === undefined) return path
  return `${drive.toUpperCase()}:\\${match?.[2]?.replaceAll('/', '\\') ?? ''}`
}

/**
 * Resolves a configured directory as pi resolves `PI_CODING_AGENT_DIR`.
 *
 * @remarks
 * On Windows a shell drive path is converted first; then a configured `~` is the home directory, a
 * leading `~/` (or `~\` on Windows) is joined onto it, and a `file://` URL becomes its path. Any
 * other value is used as written.
 *
 * @param configured - the variable's value
 * @param fallback - the directory when it is unset or empty
 * @returns the directory
 */
function resolveDir(configured: string | undefined, fallback: string): string {
  if (configured === undefined || configured === '') return fallback
  const onWindows = process.platform === 'win32'
  const path = onWindows ? windowsShellPath(configured) : configured
  if (path === '~') return homedir()
  if (path.startsWith(HOME_PREFIX) || (onWindows && path.startsWith(WINDOWS_HOME_PREFIX))) {
    return join(homedir(), path.slice(HOME_PREFIX.length))
  }
  if (path.startsWith('file://')) return fileURLToPath(path)
  return path
}

/**
 * Returns pi's agent directory: `$PI_CODING_AGENT_DIR` when set and non-empty, otherwise
 * `.pi/agent` in the user's home directory, as pi's `getAgentDir` does.
 *
 * @returns pi's agent directory
 */
export function piAgentDir(): string {
  return resolveDir(process.env.PI_CODING_AGENT_DIR, join(homedir(), '.pi', 'agent'))
}

/**
 * Returns the directory the proxy runs from (#408): `$PI_SWITCHBOARD_AGENT_DIR` when set and
 * non-empty, otherwise `.pi-switchboard` in the user's home directory. pi's `PI_CODING_AGENT_DIR`
 * never changes it, so a shell set up for pi doesn't redirect the proxy.
 *
 * @remarks
 * The directory holds what pi's agent directory holds for pi (`auth.json`, `models.json`,
 * `settings.json`), which the proxy hands its pi runtime by path, and the proxy's own files:
 * `proxy-config.json`, the stats file, the console's log and the admin UI's revoked sessions.
 *
 * @returns the proxy's directory
 */
export function switchboardAgentDir(): string {
  return resolveDir(process.env.PI_SWITCHBOARD_AGENT_DIR, join(homedir(), '.pi-switchboard'))
}

/** The proxy's directory holds its logins: the operator's alone to read and write. */
const OWNER_ONLY_DIR = 0o700

/**
 * Creates the proxy's directory (#408) if it is missing, owner-only, and returns it.
 *
 * @remarks
 * Called before any of the proxy's files opens: on a first run the directory doesn't exist yet,
 * and the console's log file would fail to open, or the config file or the extension's PID file
 * would create it with the process's default mode. An existing directory keeps its mode.
 *
 * @returns the proxy's directory
 */
export function ensureSwitchboardAgentDir(): string {
  const directory = switchboardAgentDir()
  mkdirSync(directory, { recursive: true, mode: OWNER_ONLY_DIR })
  return directory
}
