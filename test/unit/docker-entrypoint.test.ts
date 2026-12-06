/**
 * The container image's entrypoint (`docker/entrypoint.sh`, #60). The image listens on every
 * interface and serves the pi login in its volume, so the script refuses to start the proxy
 * without a bearer token, from `PI_SWITCHBOARD_AUTH_TOKEN` or, with that unset, from `authToken`
 * in the volume's `proxy-config.json` (the file the admin UI writes, #430); with one, it hands the
 * container's arguments to the proxy unchanged. The one exception is an info flag alone
 * (`--version`, `--help`), which starts no server (#168).
 */

import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterAll, beforeEach, describe, expect, test } from 'vite-plus/test'

const ENTRYPOINT = fileURLToPath(new URL('../../docker/entrypoint.sh', import.meta.url))

/** The status the script exits with when the token is missing (EX_USAGE). */
const EXIT_NO_TOKEN = 64

/**
 * A directory holding a stand-in `node` that prints what it was asked to run, except the script's
 * own check of the config file (`node -e`), which it hands to the real node.
 */
const STUB_BIN = mkdtempSync(join(tmpdir(), 'entrypoint-test-'))
writeFileSync(
  join(STUB_BIN, 'node'),
  `#!/bin/sh\nif [ "$1" = "-e" ]; then exec "${process.execPath}" "$@"; fi\necho "node $*"\n`
)
chmodSync(join(STUB_BIN, 'node'), 0o755)

/** The volume, as `PI_SWITCHBOARD_AGENT_DIR` names it: each test writes its config file. */
const AGENT_DIR = mkdtempSync(join(tmpdir(), 'entrypoint-agent-'))

afterAll(() => {
  rmSync(STUB_BIN, { recursive: true, force: true })
  rmSync(AGENT_DIR, { recursive: true, force: true })
})

/**
 * Writes the volume's config file, or removes it.
 *
 * @param text - the file's text, or `undefined` for no file
 */
function writeConfig(text: string | undefined): void {
  const path = join(AGENT_DIR, 'proxy-config.json')
  rmSync(path, { force: true })
  if (text !== undefined) writeFileSync(path, text)
}

/**
 * Runs the entrypoint with only the variables given: nothing from the developer's environment.
 *
 * @param env - the variables to set, besides `PATH`
 * @param args - the container's arguments
 * @returns the exit status and both streams
 */
function runEntrypoint(
  env: Readonly<Record<string, string>>,
  args: readonly string[] = []
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync('sh', [ENTRYPOINT, ...args], {
    env: { PATH: `${STUB_BIN}:/usr/bin:/bin`, PI_SWITCHBOARD_AGENT_DIR: AGENT_DIR, ...env },
    encoding: 'utf8'
  })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

describe('docker/entrypoint.sh', () => {
  beforeEach(() => {
    writeConfig(undefined)
  })

  // Catches the image starting a proxy anyone on the network can use: without a token in the
  // environment or the config file, or with an empty one, it must stop before the proxy runs, and
  // say which variable to set.
  test.each([
    ['unset', {}],
    ['empty', { PI_SWITCHBOARD_AUTH_TOKEN: '' }]
  ])('refuses to start with the token %s', (_case, env) => {
    const result = runEntrypoint(env)

    expect(result.status).toBe(EXIT_NO_TOKEN)
    expect(result.stderr).toContain('PI_SWITCHBOARD_AUTH_TOKEN')
    expect(result.stdout).toBe('')
  })

  // Catches a deployment whose token the admin UI manages refused at start: with the variable
  // unset, a token in the volume's config file is enough.
  test('starts with the variable unset and a token in the config file', () => {
    writeConfig(JSON.stringify({ authToken: 'notarealsecret-file-token' }))

    const result = runEntrypoint({})

    expect(result.status).toBe(0)
    expect(result.stdout.trim()).toBe('node /app/dist/index.mjs')
    expect(`${result.stdout}${result.stderr}`).not.toContain('notarealsecret-file-token')
  })

  // Catches a config file that holds no usable token taken for one: the proxy would then start
  // with auth off on every interface.
  test.each([
    ['an empty token', JSON.stringify({ authToken: '' }), 'set PI_SWITCHBOARD_AUTH_TOKEN'],
    ['a blank token', JSON.stringify({ authToken: '   ' }), 'set PI_SWITCHBOARD_AUTH_TOKEN'],
    ['no token', JSON.stringify({ port: 4141 }), 'set PI_SWITCHBOARD_AUTH_TOKEN'],
    ['no file', undefined, 'set PI_SWITCHBOARD_AUTH_TOKEN'],
    // A broken file is named as broken, not as a missing token (#474 review).
    ['a token that is no string', JSON.stringify({ authToken: 42 }), "can't be read or parsed"],
    ['a file that is no JSON', '{ authToken: ', "can't be read or parsed"]
  ])('refuses to start with the variable unset and %s', (_case, text, says) => {
    writeConfig(text)

    const result = runEntrypoint({})

    expect(result.status).toBe(EXIT_NO_TOKEN)
    expect(result.stderr).toContain(says)
    expect(result.stdout).toBe('')
  })

  // Catches a variable set but empty passed over for the file's token: the proxy refuses an empty
  // override, so the script says so rather than starting a proxy that then exits.
  test('refuses an empty variable even with a token in the config file', () => {
    writeConfig(JSON.stringify({ authToken: 'notarealsecret-file-token' }))

    const result = runEntrypoint({ PI_SWITCHBOARD_AUTH_TOKEN: '' })

    expect(result.status).toBe(EXIT_NO_TOKEN)
    expect(result.stderr).toContain('set but empty')
  })

  // Catches the guard passing but the proxy not started as the image documents, or the container's
  // arguments (`docker run … --log-level debug`) lost on the way.
  test('starts the proxy with the container arguments when the token is set', () => {
    const result = runEntrypoint({ PI_SWITCHBOARD_AUTH_TOKEN: 'notarealsecret-token' }, [
      '--log-level',
      'debug'
    ])

    expect(result.status).toBe(0)
    expect(result.stdout.trim()).toBe('node /app/dist/index.mjs --log-level debug')
  })

  // Catches `docker run --rm <image> --version` refused for want of a token, though it serves
  // nothing (#168).
  test.each(['--version', '-v', '--help', '-h'])('runs %s alone without a token', (flag) => {
    const result = runEntrypoint({}, [flag])

    expect(result.status).toBe(0)
    expect(result.stdout.trim()).toBe(`node /app/dist/index.mjs ${flag}`)
  })

  // Catches the exception widened past an info flag alone, the only shape the CLI test pins as
  // starting no server: the flag beside other arguments (`--version --port 4141`), the flag as an
  // option's value (`--host --help`, matched by a looser check such as "any argument is --help"),
  // or a prefix match (`--versions`). Each still needs the token.
  test.each([
    ['--version beside another argument', ['--version', '--port', '4141']],
    ['an info flag as a value', ['--host', '--help']],
    ['a near miss', ['--versions']]
  ])('still refuses without a token: %s', (_case, args) => {
    const result = runEntrypoint({}, args)

    expect(result.status).toBe(EXIT_NO_TOKEN)
    expect(result.stdout).toBe('')
  })
})
