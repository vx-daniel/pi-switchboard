/**
 * `pi-switchboard tui`: the proxy with its console (#61). It takes the server flags the headless
 * CLI takes; logs go to the console's log view, in the pretty format's narrow console layout.
 *
 * @packageDocumentation
 */

import { join } from 'node:path'

import { switchboardAgentDir } from '@proxy/config/agent-dir'
import type { ServerConfig } from '@proxy/config/env'
import { settingOverrides } from '@proxy/config/settings'
import { configureLogging, type LoggingOptions, proxyLogger } from '@proxy/logging'
import { recordConsoleEvent } from '@proxy/server/console-events'
import { exitAfterCredentialWrites } from '@proxy/server/shutdown'
import {
  buildCliOverrides,
  type CliArgs,
  invalidFlag,
  loadConfigWithLogging,
  logEffectiveConfig,
  reloadConfig,
  SERVER_ARGS
} from '@proxy/server/startup'
import { runConsole } from '@proxy/tui/console'
import { createLogBuffer } from '@proxy/tui/log-buffer'
import { defineCommand } from 'citty'

/** The most log lines the console keeps for its log view. */
const LOG_LINES_KEPT = 5000
/** The log lines printed with a failure, for its context. */
const RECENT_LINES = 20
/** The console's log file in the proxy's directory, unless `PI_SWITCHBOARD_CONSOLE_LOG_FILE` names one. */
const LOG_FILE = 'pi-switchboard.log'

/** Logger for the console. */
const consoleLogger = proxyLogger('tui')

/**
 * Names the console's log file (#389).
 *
 * @returns `PI_SWITCHBOARD_CONSOLE_LOG_FILE` when set and not empty, else `pi-switchboard.log` in
 *   the proxy's directory
 */
function consoleLogPath(): string {
  const named = process.env.PI_SWITCHBOARD_CONSOLE_LOG_FILE
  return named === undefined || named === '' ? join(switchboardAgentDir(), LOG_FILE) : named
}

/**
 * Makes the console's logging: the buffer always, and the log file while `consoleLog` is on
 * (#389). Turning the file on or off, at the start or a restart, is one line and one event.
 *
 * @param output - the buffer's format and writer
 * @returns the function that logs as a config says
 */
function consoleLogging(output: Omit<LoggingOptions, 'level'>): (running: ServerConfig) => void {
  let writing: string | undefined
  return (running) => {
    const file = running.consoleLogEnabled ? consoleLogPath() : undefined
    configureLogging({ ...output, level: running.logLevel, file })
    if (file === writing) return
    writing = file
    if (file === undefined) {
      consoleLogger.info('Stopped writing the log file')
      recordConsoleEvent('Stopped writing the log file')
      return
    }
    consoleLogger.info('Writing the log to {path} too', { path: file })
    recordConsoleEvent(`Writing the log to ${file}`)
  }
}

/** Why the console cannot run without a terminal to draw on and read keys from. */
const NOT_INTERACTIVE =
  'pi-switchboard tui needs an interactive terminal; run pi-switchboard without tui for the headless proxy'

/**
 * Says why the console cannot start: no terminal, or an unusable flag.
 *
 * @param args - the parsed flags
 * @returns the reason, or `undefined` when it can start
 */
function startRefusal(args: CliArgs): string | undefined {
  const interactive = process.stdin.isTTY && process.stdout.isTTY
  return interactive ? invalidFlag(args) : NOT_INTERACTIVE
}

/** The `pi-switchboard tui` command. */
export const tuiCommand = defineCommand({
  meta: {
    name: 'pi-switchboard tui',
    description:
      "Run the proxy with an interactive console: live logs, pi's logins, and logging in through pi. Quitting the console stops the proxy"
  },
  args: SERVER_ARGS,
  run: async ({ args }) => {
    const refusal = startRefusal(args)
    if (refusal !== undefined) {
      process.stderr.write(`${refusal}\n`)
      process.exitCode = 1
      return
    }

    const logs = createLogBuffer(LOG_LINES_KEPT)
    const output: Omit<LoggingOptions, 'level'> = {
      format: 'console',
      write: (line) => logs.append(line)
    }
    const config = loadConfigWithLogging(args, output)
    // Proxy auth set but unusable: the reason was logged to the buffer, which nothing shows yet.
    if (config === undefined) {
      process.stderr.write(`${logs.lines().join('\n')}\n`)
      process.exitCode = 1
      return
    }
    const logAs = consoleLogging(output)
    logAs(config)
    logEffectiveConfig(config)
    // The console has restored the terminal and closed the server by the time it settles or
    // throws; open keep-alive connections and pi's timers would keep the process up, so it exits,
    // once a token refresh in flight is written (#405).
    const failure = await runConsole(config, logs, {
      overrides: settingOverrides(buildCliOverrides(args), process.env),
      reload: () => reloadConfig(args),
      logAs
    }).then(
      () => undefined,
      (error: unknown) =>
        error instanceof Error ? error : new Error('The console failed', { cause: error })
    )
    if (failure === undefined) {
      await exitAfterCredentialWrites(0)
      return
    }
    const recent = logs.lines().slice(-RECENT_LINES).join('\n')
    process.stderr.write(`${recent}\npi-switchboard tui stopped: ${failure.message}\n`)
    await exitAfterCredentialWrites(1)
  }
})
