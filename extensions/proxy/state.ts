/**
 * Shared mutable state for the /proxy extension, plus model registry access.
 *
 * @packageDocumentation
 */

import type { ChildProcess } from 'node:child_process'
import { dirname, join } from 'node:path'

import type { Api, Model } from '@earendil-works/pi-ai'
import { ModelRegistry, ModelRuntime, SettingsManager } from '@earendil-works/pi-coding-agent'
import {
  adoptPiProxyConfig,
  getConfigPath,
  loadConfigFromFile,
  type ProxyConfig
} from '@vx-daniel/pi-switchboard/config'
import type { ModelExposureConfig } from '@vx-daniel/pi-switchboard/exposure'

/** Mutable state shared by every /proxy handler for the lifetime of the extension. */
export interface ProxyState {
  config: ProxyConfig
  sessionProcess: ChildProcess | undefined
  /** The proxy's models, from its own directory (#408); set by {@link useModelRegistry}. */
  modelRegistry: ModelRegistry | undefined
  /** The proxy's pi settings (`enabledModels`), from its own directory (#408). */
  readonly settingsManager: SettingsManager
  /** Package root: the directory holding package.json, dist/, and extensions/. */
  readonly packageRoot: string
}

/**
 * The proxy's directory (#408): where its `proxy-config.json` is, and so where the proxy it starts
 * keeps its logins, `models.json` and `settings.json`. Not pi's agent directory: the extension
 * runs inside pi, but the proxy serves its own logins.
 *
 * @returns the directory
 */
function proxyDirectory(): string {
  return dirname(getConfigPath())
}

/**
 * Creates the extension state with the config loaded from disk and no session process.
 *
 * @remarks
 * An upgraded install's config file is carried into the proxy's own directory first, once
 * (`adoptPiProxyConfig`, #408).
 *
 * @param packageRoot - the package root: the directory holding package.json, dist/, and
 *   extensions/
 * @returns a fresh state; `modelRegistry` stays undefined until {@link useModelRegistry} runs
 */
export function createProxyState(packageRoot: string): ProxyState {
  adoptPiProxyConfig()
  return {
    config: loadConfigFromFile(),
    sessionProcess: undefined,
    modelRegistry: undefined,
    settingsManager: SettingsManager.create(process.cwd(), proxyDirectory()),
    packageRoot
  }
}

/**
 * Loads the proxy's models from its own directory, once, and refreshes them without network
 * access.
 *
 * @remarks
 * Not pi's session registry: the proxy runs from its own directory (#408), so pi's logins and
 * `models.json` are not what it serves. The registry is built over the proxy's `auth.json` and
 * `models.json` with the host pi's own `ModelRuntime`, so no second copy of pi loads (#165). The
 * refresh reloads both, so a model list does not miss a sign-in the proxy made since.
 *
 * @param state - the extension state to update
 */
export async function useModelRegistry(state: ProxyState): Promise<void> {
  if (state.modelRegistry === undefined) {
    const directory = proxyDirectory()
    const runtime = await ModelRuntime.create({
      authPath: join(directory, 'auth.json'),
      modelsPath: join(directory, 'models.json')
    })
    state.modelRegistry = new ModelRegistry(runtime)
  }
  await state.modelRegistry.refresh({ allowNetwork: false })
}

/**
 * Returns the models the proxy can serve now, from its own directory.
 *
 * @remarks
 * Not the standalone proxy's `getAvailableModels` (`src/pi/registry.ts`), which reads that
 * process's own runtime.
 *
 * @param state - the extension state; {@link useModelRegistry} must have run
 * @returns the available models
 * @throws Error when no model registry has been stored yet
 */
export function getSessionAvailableModels(state: ProxyState): Model<Api>[] {
  if (state.modelRegistry === undefined) {
    throw new Error('The model registry is only available once a session has started.')
  }
  return state.modelRegistry.getAvailable()
}

/**
 * Returns the proxy's `enabledModels` setting, from its own directory, reloaded from disk.
 *
 * @param state - the extension state holding the proxy's settings manager
 * @returns the enabled model patterns, or undefined when no filter is set
 */
export async function getSessionEnabledModels(
  state: ProxyState
): Promise<readonly string[] | undefined> {
  await state.settingsManager.reload()
  return state.settingsManager.getEnabledModels()
}

/**
 * Builds the model exposure config from the proxy config and its `enabledModels` setting.
 *
 * @param state - the extension state holding the current proxy config
 * @returns the exposure config for `computeModelExposure`
 */
export async function buildExposureConfig(state: ProxyState): Promise<ModelExposureConfig> {
  return {
    publicModelIdMode: state.config.publicModelIdMode,
    modelExposureMode: state.config.modelExposureMode,
    enabledModels: await getSessionEnabledModels(state),
    customModels: state.config.customModels,
    providerPrefixes: state.config.providerPrefixes,
    aliases: state.config.aliases,
    loginRouting: state.config.routing.logins
  }
}

/**
 * Returns the proxy's base URL, without the `/v1` path.
 *
 * @param config - the proxy config whose host and port are used
 * @returns `http://<host>:<port>` from the config
 */
export function proxyUrl(config: ProxyConfig): string {
  return `http://${config.host}:${String(config.port)}`
}

/** Most characters of the proxy token a preview shows; the rest stays hidden (#90). */
const TOKEN_PREVIEW_MAX = 8
/** A preview shows at most one character in this many, so a short token is not shown whole. */
const TOKEN_PREVIEW_FRACTION = 4

/**
 * Returns a preview of the proxy auth token for display: its first characters, then `...`.
 *
 * @remarks
 * At most {@link TOKEN_PREVIEW_MAX} characters, and at most a quarter of the token: a generated
 * 32-character token shows 8, and a token of 3 characters or fewer shows none.
 *
 * @param token - the token
 * @returns the preview; never the whole token
 */
export function tokenPreview(token: string): string {
  const shown = Math.min(TOKEN_PREVIEW_MAX, Math.floor(token.length / TOKEN_PREVIEW_FRACTION))
  return `${token.slice(0, shown)}...`
}
