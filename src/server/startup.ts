/**
 * What the headless CLI and the console (`pi-switchboard tui`, #61) share to start the proxy: the
 * server flags, the config with its logging, and the HTTP listener.
 *
 * @remarks
 * Config priority: CLI args > env vars > JSON config file > defaults. Logging is configured before
 * the config loads (loading logs too), and again with the resolved level.
 *
 * @packageDocumentation
 */

import type { ServerType } from '@hono/node-server'
import { serve } from '@hono/node-server'
import { getLogLevels, isLogLevel } from '@logtape/logtape'
import { ensureSwitchboardAgentDir, warnPiConfigLeftBehind } from '@proxy/config/agent-dir'
import {
  type CliOverrides,
  type InvalidAuthCause,
  loadConfig,
  type ServerConfig,
  UnusableProxyAuthError
} from '@proxy/config/env'
import { authOffRisk, isLoopbackHost } from '@proxy/config/hosts'
import { readInstanceId } from '@proxy/config/instance-id'
import {
  describeConfigFileProblem,
  getConfigPath,
  intBounds,
  isReasoningEffort,
  isUnsupportedParams,
  loadConfigFromFile,
  parseIntText,
  ProxyConfigSchema,
  ReasoningEffortSchema,
  UnsupportedParamsSchema
} from '@proxy/config/schema'
import {
  configureLogging,
  isLogFormat,
  LOG_FORMATS,
  proxyLogger,
  resolveLogLevel,
  type SinkFormat
} from '@proxy/logging'
import { getAvailableModels } from '@proxy/pi/registry'
import { createApp } from '@proxy/server/app'
import { recordConsoleEvent } from '@proxy/server/console-events'
import type { ProxyAuthSwitch } from '@proxy/server/proxy-auth'
import { endConnectionsOnceRetired } from '@proxy/server/retire'
import { startUsageExport } from '@proxy/stats/otlp-export'
import type * as z from 'zod'

import packageJson from '../../package.json' with { type: 'json' }

/** Logger for process lifecycle (`server` category). */
const lifecycleLogger = proxyLogger('server')

/**
 * Words an integer schema's bounds for a flag's help text or refusal: `1 to 65535`.
 *
 * @param schema - the integer schema
 * @returns the bounds as text
 */
function rangeText(schema: z.ZodInt): string {
  const { min, max } = intBounds(schema)
  return `${String(min)} to ${String(max)}`
}

/** The server flags, as citty declares them; the CLI and the console both take them. */
export const SERVER_ARGS = {
  'host': {
    type: 'string',
    description: 'Bind address (default: from config or 127.0.0.1)'
  },
  'port': {
    type: 'string',
    description: `Listen port, ${rangeText(ProxyConfigSchema.shape.port)} (default: from config or 4141)`
  },
  'auth-token': {
    type: 'string',
    description: 'Bearer token for proxy authentication'
  },
  'host-origin-guard': {
    type: 'boolean',
    description:
      'Refuse requests a web page could send: a Host a DNS-rebinding page would use, or another Origin (off by default)'
  },
  'remote-images': {
    type: 'boolean',
    description:
      'Fetch remote image URLs and inline them (off by default; public http/https hosts only, size, time and redirect limits)'
  },
  'docs-ui': {
    type: 'boolean',
    description:
      'Serve the Swagger UI docs page at /docs (off by default; its scripts load from a CDN)'
  },
  'responses-api': {
    type: 'boolean',
    description:
      'Answer the experimental Responses API, POST /v1/responses (off by default; stateless, function tools only)'
  },
  'stats': {
    type: 'boolean',
    description:
      'Keep per-minute traffic stats in pi-switchboard-stats.sqlite in the proxy’s directory, for the console (on by default; --no-stats turns it off)'
  },
  'max-body-size': {
    type: 'string',
    description: `Maximum request body size in MB, ${rangeText(ProxyConfigSchema.shape.maxBodySizeMb)} (default: from config or 50)`
  },
  'upstream-timeout': {
    type: 'string',
    description: `Seconds the upstream provider may send nothing before a call is aborted, ${rangeText(ProxyConfigSchema.shape.upstreamTimeoutSec)} (default: from config or 120)`
  },
  'default-reasoning-effort': {
    type: 'string',
    description: `Reasoning effort a reasoning model runs at when a request names none: ${ReasoningEffortSchema.options.join(', ')} (default: from config or medium)`
  },
  'unsupported-params': {
    type: 'string',
    description: `A request field the proxy does not support: refuse answers a named 422, drop removes it and reports it in x_pi.dropped_params (${UnsupportedParamsSchema.options.join(', ')}; default: from config or refuse)`
  },
  'log-level': {
    type: 'string',
    description: `Lowest log level written: ${getLogLevels().join(', ')} (default: from config or info)`
  }
} as const

/** The server flags as citty parses them, before validation. */
export interface CliArgs {
  'host'?: string | undefined
  'port'?: string | undefined
  'auth-token'?: string | undefined
  'host-origin-guard'?: boolean | undefined
  'remote-images'?: boolean | undefined
  'docs-ui'?: boolean | undefined
  'responses-api'?: boolean | undefined
  'stats'?: boolean | undefined
  'max-body-size'?: string | undefined
  'upstream-timeout'?: string | undefined
  'default-reasoning-effort'?: string | undefined
  'unsupported-params'?: string | undefined
  'log-level'?: string | undefined
  'log-format'?: string | undefined
}

/** An integer flag: which flag, which override it sets, and the bounds its value must satisfy. */
interface IntFlag {
  /** The flag's name without `--`. */
  readonly flag: 'port' | 'max-body-size' | 'upstream-timeout'
  /** The override the flag sets. */
  readonly key: 'port' | 'maxBodySizeMb' | 'upstreamTimeoutSec'
  /** The config file's bounds for the same setting, in the flag's unit. */
  readonly schema: z.ZodInt
}

/** The integer flags, checked by {@link invalidFlag} and read by `buildCliOverrides`. */
const INT_FLAGS: readonly IntFlag[] = [
  { flag: 'port', key: 'port', schema: ProxyConfigSchema.shape.port },
  { flag: 'max-body-size', key: 'maxBodySizeMb', schema: ProxyConfigSchema.shape.maxBodySizeMb },
  {
    flag: 'upstream-timeout',
    key: 'upstreamTimeoutSec',
    schema: ProxyConfigSchema.shape.upstreamTimeoutSec
  }
]

/**
 * Checks the flags that take a closed set or range of values, so a typo fails the start with a
 * message naming the valid values or the range (CONSTITUTION principle II), never a stack trace
 * or a proxy that quietly ignored the flag.
 *
 * @param args - The parsed CLI flags.
 * @returns The error message for the first unusable flag, or `undefined`.
 */
export function invalidFlag(args: CliArgs): string | undefined {
  for (const { flag, schema } of INT_FLAGS) {
    const value = args[flag]
    if (value !== undefined && parseIntText(value, schema) === undefined) {
      return `--${flag} must be an integer from ${rangeText(schema)}`
    }
  }
  const level = args['log-level']
  if (level !== undefined && !isLogLevel(level)) {
    return `--log-level must be one of: ${getLogLevels().join(', ')}`
  }
  const effort = args['default-reasoning-effort']
  if (effort !== undefined && !isReasoningEffort(effort)) {
    return `--default-reasoning-effort must be one of: ${ReasoningEffortSchema.options.join(', ')}`
  }
  const unsupported = args['unsupported-params']
  if (unsupported !== undefined && !isUnsupportedParams(unsupported)) {
    return `--unsupported-params must be one of: ${UnsupportedParamsSchema.options.join(', ')}`
  }
  const format = args['log-format']
  if (format !== undefined && !isLogFormat(format)) {
    return `--log-format must be one of: ${LOG_FORMATS.join(', ')}`
  }
  return undefined
}

/**
 * Copies the string and boolean flags that were given into the overrides.
 *
 * @param args - The parsed CLI flags.
 * @param cli - The overrides to fill; written to.
 */
function copyPlainFlags(args: CliArgs, cli: CliOverrides): void {
  if (args.host !== undefined) {
    cli.host = args.host
  }
  if (args['auth-token'] !== undefined) {
    cli.authToken = args['auth-token']
  }
  if (args['host-origin-guard'] !== undefined) {
    cli.hostOriginGuard = args['host-origin-guard']
  }
  if (args['remote-images'] !== undefined) {
    cli.remoteImages = args['remote-images']
  }
  if (args['docs-ui'] !== undefined) {
    cli.docsUi = args['docs-ui']
  }
  if (args['responses-api'] !== undefined) {
    cli.responsesApi = args['responses-api']
  }
  if (args.stats !== undefined) {
    cli.stats = args.stats
  }
}

/**
 * Builds CLI overrides from parsed args: the settings the flags set, which win over the
 * environment and the config file. The console reads them to say which settings a flag holds.
 *
 * @remarks
 * {@link invalidFlag} has refused any value outside its bounds before this runs, so an integer
 * flag that does not parse here is left out rather than reported again.
 *
 * @param args - The parsed CLI flags.
 * @returns The overrides for {@link loadConfig}.
 */
export function buildCliOverrides(args: CliArgs): CliOverrides {
  const cli: CliOverrides = {}
  copyPlainFlags(args, cli)
  for (const { flag, key, schema } of INT_FLAGS) {
    const value = args[flag]
    const parsed = value === undefined ? undefined : parseIntText(value, schema)
    if (parsed !== undefined) cli[key] = parsed
  }
  const logLevel = args['log-level']
  if (logLevel !== undefined && isLogLevel(logLevel)) cli.logLevel = logLevel
  const defaultEffort = args['default-reasoning-effort']
  if (defaultEffort !== undefined && isReasoningEffort(defaultEffort)) {
    cli.defaultReasoningEffort = defaultEffort
  }
  const unsupported = args['unsupported-params']
  if (unsupported !== undefined && isUnsupportedParams(unsupported)) {
    cli.unsupportedParams = unsupported
  }
  return cli
}

/**
 * Logs why the proxy refuses to start: proxy auth is set but cannot be applied.
 *
 * @remarks
 * At `fatal`, which no log level filters out, so the reason always reaches the operator. Never the
 * token: it is what the operator meant as a secret. A `switch` on the cause, so the lint's
 * exhaustiveness check flags a cause added without a message.
 *
 * @param invalid - why the configured auth cannot be applied
 */
function logUnusableProxyAuth(invalid: InvalidAuthCause): void {
  switch (invalid.cause) {
    case 'empty-override':
      lifecycleLogger.fatal(
        'Refusing to start: {source} is set but empty. Set a token, or unset it to use the config file',
        { source: invalid.source }
      )
      break
    case 'file-token-not-string':
      lifecycleLogger.fatal(
        'Refusing to start: authToken in {configPath} is not a string. Fix it, or set a token with --auth-token or PI_SWITCHBOARD_AUTH_TOKEN',
        { configPath: getConfigPath() }
      )
      break
    case 'file-unusable':
      // The file may hold a token the proxy cannot see; starting on the defaults could turn it
      // into auth off. Never the parser's message: it quotes the file.
      lifecycleLogger.fatal(
        'Refusing to start: {configPath} exists but {problem}, so a token in it cannot be applied. Fix or remove the file, or set a token with --auth-token or PI_SWITCHBOARD_AUTH_TOKEN',
        { configPath: getConfigPath(), problem: describeConfigFileProblem(invalid.file) }
      )
      break
    case 'renamed-env-var':
      lifecycleLogger.fatal(
        'Refusing to start: PI_PROXY_AUTH_TOKEN is set but no longer read; rename it PI_SWITCHBOARD_AUTH_TOKEN (#65), or unset it'
      )
      break
  }
}

/** Where log lines go, and in which format; the CLI picks them from its flags, the console its own. */
export interface LogOutput {
  /** The format: the CLI's `pretty` or `json`, or the console's narrow `console` layout. */
  readonly format: SinkFormat
  /** Where formatted lines go; `undefined` writes to stderr. */
  readonly write?: ((line: string) => void) | undefined
}

/**
 * Loads the config with the flags given, as logging already stands: the console's restart reads
 * the saved settings again this way, and applies the log level only once the new server listens.
 *
 * @param args - The parsed CLI flags.
 * @returns The config; `undefined` when proxy auth is set but cannot be applied, which is logged.
 * @throws whatever loading the config throws, other than {@link UnusableProxyAuthError}
 */
export function reloadConfig(args: CliArgs): ServerConfig | undefined {
  try {
    return loadConfig(buildCliOverrides(args))
  } catch (error) {
    if (!(error instanceof UnusableProxyAuthError)) throw error
    logUnusableProxyAuth(error.invalid)
    return undefined
  }
}

/**
 * Configures logging, then loads the config.
 *
 * @remarks
 * Config loading logs too, so logging is configured first with the level the CLI or env asks for,
 * then again with the fully resolved level (which may come from the config file). The logging
 * flags have already been checked ({@link invalidFlag}).
 *
 * @param args - The parsed CLI flags.
 * @param output - Where log lines go, and in which format.
 * @returns The config; `undefined` when proxy auth is set but cannot be applied, which is logged
 *   and must stop the proxy from starting.
 * @throws whatever loading the config throws, other than {@link UnusableProxyAuthError}
 */
export function loadConfigWithLogging(args: CliArgs, output: LogOutput): ServerConfig | undefined {
  const { format, write } = output
  const earlyLogLevel = resolveLogLevel(
    args['log-level'],
    process.env.PI_SWITCHBOARD_LOG_LEVEL,
    'info'
  )
  configureLogging({ level: earlyLogLevel, format, write })
  // A first run has no directory yet: create it owner-only before the console's log file, the
  // config file or the stats file opens there (#408).
  ensureSwitchboardAgentDir()
  warnPiConfigLeftBehind()

  const config = reloadConfig(args)
  if (config === undefined) return undefined
  configureLogging({ level: config.logLevel, format, write })
  const envFormat = process.env.PI_SWITCHBOARD_LOG_FORMAT
  if (envFormat !== undefined && !isLogFormat(envFormat)) {
    lifecycleLogger.warn('Ignoring PI_SWITCHBOARD_LOG_FORMAT={value}: not one of {formats}', {
      value: envFormat,
      formats: LOG_FORMATS
    })
  }
  lifecycleLogger.debug('Logging at {level} as {format}', { level: config.logLevel, format })
  return config
}

/**
 * Logs the effective config and how proxy auth is set, never the token itself.
 *
 * @remarks
 * Auth off is a warning wherever the proxy listens, saying who can use it ({@link authOffRisk})
 * and how to stop them; a token needs no line.
 *
 * @param config - the resolved server config
 */
export function logEffectiveConfig(config: ServerConfig): void {
  lifecycleLogger.debug('Effective config', {
    configPath: getConfigPath(),
    host: config.host,
    port: config.port,
    proxyAuthMode: config.proxyAuth.kind,
    hostOriginGuardEnabled: config.hostOriginGuardEnabled,
    remoteImagesEnabled: config.remoteImagesEnabled,
    docsUiEnabled: config.docsUiEnabled,
    responsesApiEnabled: config.responsesApiEnabled,
    statsEnabled: config.statsEnabled,
    consoleLogEnabled: config.consoleLogEnabled,
    maxBodySize: config.maxBodySize,
    upstreamTimeoutMs: config.upstreamTimeoutMs,
    publicModelIdMode: config.publicModelIdMode,
    modelExposureMode: config.modelExposureMode,
    customModelCount: config.customModels.length,
    providerPrefixCount: Object.keys(config.providerPrefixes).length,
    logLevel: config.logLevel,
    defaultReasoningEffort: config.defaultReasoningEffort,
    unsupportedParams: config.unsupportedParams
  })
  if (config.proxyAuth.kind === 'token') return
  // Auth off is a warning wherever the proxy listens (#188): on loopback too, web pages reach it.
  const advice =
    isLoopbackHost(config.host) && !config.hostOriginGuardEnabled
      ? 'Set a token (--auth-token, PI_SWITCHBOARD_AUTH_TOKEN or authToken), or at least turn on the host/origin guard (--host-origin-guard)'
      : 'Set a token (--auth-token, PI_SWITCHBOARD_AUTH_TOKEN or authToken)'
  lifecycleLogger.warn('Proxy auth is off on {host}: {risk}. {advice}', {
    host: config.host,
    risk: authOffRisk(config.host, config.hostOriginGuardEnabled),
    advice
  })
}

/**
 * Waits until a server listens, or fails to.
 *
 * @param server - the server `serve` returned
 * @throws Error when it cannot listen, such as `EADDRINUSE`
 */
export async function untilListening(server: ServerType): Promise<void> {
  // The executor form: `Promise.withResolvers` is past this project's TypeScript lib.
  await new Promise<void>((resolve, reject) => {
    const failed = (error: Error): void => {
      server.off('listening', listening)
      reject(error)
    }
    const listening = (): void => {
      server.off('error', failed)
      resolve()
    }
    server.once('error', failed)
    server.once('listening', listening)
  })
}

/**
 * The app a listener serves, held where a reload can replace it without rebinding the address
 * (#429): the listener's fetch reads `app` on every request.
 */
export interface AppHolder {
  /** The app now serving; a reload replaces it. */
  app: { fetch: (request: Request, env?: unknown) => Response | Promise<Response> }
}

/**
 * Starts the HTTP server and waits until it listens, without recording stats. The model runtime
 * must be initialized (`initRegistry`).
 *
 * @remarks
 * A port in use or an address that cannot be bound rejects here, before the caller goes on (the
 * console takes over the terminal only after this), instead of surfacing later as an uncaught
 * `error` event. The console records stats itself, so a restart can hand the recorder from one
 * server to the next without both counting the same requests (#288).
 *
 * @param config - the resolved server config
 * @param proxyAuth - the proxy auth the server applies; by default one made from
 *   `config.proxyAuth`. The console passes its own, to change auth without a restart
 * @param holder - the app the server serves, which a reload replaces; by default one built from
 *   `config`, which nothing replaces
 * @returns the listening server
 * @throws Error when the server cannot listen, such as `EADDRINUSE`
 */
export async function openServer(
  config: ServerConfig,
  proxyAuth?: ProxyAuthSwitch,
  holder: AppHolder = { app: createApp(config, undefined, undefined, proxyAuth) }
): Promise<ServerType> {
  const server = serve({
    fetch: (request, env) => holder.app.fetch(request, env),
    port: config.port,
    hostname: config.host
  })
  await untilListening(server)
  endConnectionsOnceRetired(server)
  // Opt-in (#403): usage records go to the operator's collector until this server closes.
  const usageExport = loadConfigFromFile().usageExport?.otlp
  if (usageExport !== undefined) {
    const exporting = startUsageExport(usageExport, {
      serviceVersion: packageJson.version,
      instanceId: readInstanceId()
    })
    server.once('close', () => {
      void exporting.stop()
    })
  }
  const modelCount = getAvailableModels().length
  lifecycleLogger.info('Listening on http://{host}:{port} with {modelCount} models', {
    host: config.host,
    port: config.port,
    modelCount,
    logLevel: config.logLevel
  })
  recordConsoleEvent(
    `Listening on http://${config.host}:${String(config.port)} with ${String(modelCount)} models`
  )
  return server
}
