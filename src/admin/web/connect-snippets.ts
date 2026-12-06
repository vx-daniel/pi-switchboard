/**
 * The Connect page's client snippets (#446): the base URL a client calls, and what each client
 * takes to use the proxy. Pure, so a test can check each against its client's documented format.
 *
 * @remarks
 * A snippet never holds the proxy token. With proxy auth on it names the environment variable the
 * operator sets (`PI_SWITCHBOARD_AUTH_TOKEN`); with it off it writes a placeholder value, since
 * most clients refuse an empty key.
 *
 * @packageDocumentation
 */

/** The name of the provider a snippet adds, in Zed's settings and in pi's `models.json`. */
export const PROVIDER_NAME = 'pi-switchboard'

/**
 * The environment variable a client reads the proxy token from. The proxy reads the same name for
 * its own token (`PI_SWITCHBOARD_AUTH_TOKEN`).
 */
export const TOKEN_VARIABLE = 'PI_SWITCHBOARD_AUTH_TOKEN'

/**
 * The environment variable Zed reads the key from. Zed names it after the provider's ID as upper
 * snake case plus `_API_KEY` (https://zed.dev/docs/ai/use-api-access#api-keys).
 */
export const ZED_KEY_VARIABLE = 'PI_SWITCHBOARD_API_KEY'

/** The key to write when proxy auth is off: the proxy takes any value, and clients need one. */
const NO_TOKEN_KEY = 'unused'

/** The indent of a JSON snippet, in spaces. */
const JSON_INDENT = 2

/** A model or alias a client can name, as the Connect page lists it. */
export interface ConnectModel {
  /** The public ID a request names. */
  readonly id: string
  /** The context window, in tokens, when pi knows it. */
  readonly contextWindow?: number | undefined
  /** The most output tokens, when pi knows them. */
  readonly maxOutputTokens?: number | undefined
  /** Whether the model takes images. */
  readonly images: boolean
}

/**
 * Builds the base URL a client calls: the API listener's `host:port`, with `/v1`.
 *
 * @remarks
 * The proxy knows no public address for its API: `adminUi.publicUrl` is the admin listener's. So
 * the URL is built from the address the API listens on. A listener on every interface (`0.0.0.0`,
 * `::`) has no address a client can call, so the admin page's own host stands in for it, with the
 * API's port.
 *
 * @param address - the API listener's `host:port`, as the status gives it
 * @param pageHost - the host the admin page was opened on
 * @returns the base URL, such as `http://127.0.0.1:4141/v1`
 */
export function baseUrlOf(address: string, pageHost: string): string {
  const separator = address.lastIndexOf(':')
  const host = address.slice(0, separator)
  const port = address.slice(separator + 1)
  const reachable = host === '0.0.0.0' || host === '::' || host === '' ? pageHost : host
  const needsBrackets = reachable.includes(':') && !reachable.startsWith('[')
  return `http://${needsBrackets ? `[${reachable}]` : reachable}:${port}/v1`
}

/**
 * Writes Zed's settings for the proxy as an OpenAI-compatible provider.
 *
 * @remarks
 * The shape is the one `src/sync/zed.ts` writes (`language_models.openai_compatible.<provider>`,
 * with `api_url` and `available_models`), and the one Zed documents for `openai_compatible`:
 * https://zed.dev/docs/ai/use-api-access#openai-compatible. The key is not in the file; Zed reads
 * it from the `PI_SWITCHBOARD_API_KEY` variable or its keychain (same page, "API Keys and
 * Environment Variables"). Each entry matches `toZedModel` in `src/sync/zed.ts`, with the ID as the
 * display name; a field pi has no value for is left out, not written as `null`.
 *
 * @param baseUrl - the base URL
 * @param models - the models and aliases to list
 * @returns the settings, as JSON
 */
export function zedSnippet(baseUrl: string, models: readonly ConnectModel[]): string {
  const availableModels = models.map((model) => ({
    name: model.id,
    display_name: model.id,
    max_tokens: model.contextWindow,
    max_output_tokens: model.maxOutputTokens,
    capabilities: {
      tools: true,
      images: model.images,
      parallel_tool_calls: true,
      prompt_cache_key: true,
      chat_completions: true
    }
  }))
  const block = {
    language_models: {
      openai_compatible: {
        [PROVIDER_NAME]: { api_url: baseUrl, available_models: availableModels }
      }
    }
  }
  return JSON.stringify(block, null, JSON_INDENT)
}

/**
 * Writes a Python script that calls the proxy with the OpenAI SDK.
 *
 * @remarks
 * `base_url` and `api_key` are the `OpenAI` client's keyword arguments, and `chat.completions.create`
 * its call, as https://github.com/openai/openai-python's README shows them.
 *
 * @param baseUrl - the base URL
 * @param modelId - the model or alias to name
 * @param tokenRequired - whether proxy auth is on
 * @returns the script
 */
export function openaiPythonSnippet(
  baseUrl: string,
  modelId: string,
  tokenRequired: boolean
): string {
  const key = tokenRequired ? `os.environ["${TOKEN_VARIABLE}"]` : JSON.stringify(NO_TOKEN_KEY)
  const imports = tokenRequired
    ? 'import os\nfrom openai import OpenAI'
    : 'from openai import OpenAI'
  return [
    imports,
    '',
    'client = OpenAI(',
    `    base_url=${JSON.stringify(baseUrl)},`,
    `    api_key=${key},`,
    ')',
    '',
    'response = client.chat.completions.create(',
    `    model=${JSON.stringify(modelId)},`,
    '    messages=[{"role": "user", "content": "Hello"}],',
    ')',
    'print(response.choices[0].message.content)'
  ].join('\n')
}

/**
 * Writes a JavaScript module that calls the proxy with the OpenAI SDK.
 *
 * @remarks
 * `baseURL` and `apiKey` are the `OpenAI` client's options, and `chat.completions.create` its call,
 * as https://github.com/openai/openai-node's README shows them.
 *
 * @param baseUrl - the base URL
 * @param modelId - the model or alias to name
 * @param tokenRequired - whether proxy auth is on
 * @returns the module
 */
export function openaiJsSnippet(baseUrl: string, modelId: string, tokenRequired: boolean): string {
  const key = tokenRequired ? `process.env.${TOKEN_VARIABLE}` : JSON.stringify(NO_TOKEN_KEY)
  return [
    'import OpenAI from "openai";',
    '',
    'const client = new OpenAI({',
    `  baseURL: ${JSON.stringify(baseUrl)},`,
    `  apiKey: ${key},`,
    '});',
    '',
    'const response = await client.chat.completions.create({',
    `  model: ${JSON.stringify(modelId)},`,
    '  messages: [{ role: "user", content: "Hello" }],',
    '});',
    'console.log(response.choices[0].message.content);'
  ].join('\n')
}

/**
 * Writes pi's `models.json` entry for the proxy, as a compatible endpoint.
 *
 * @remarks
 * The entry is pi's own: `baseUrl`, `api: "openai-completions"`, an `apiKey` that `$NAME`
 * interpolates from the environment, and one `models` entry per ID
 * (https://docs.pi.dev/latest/models#configure-a-compatible-endpoint). pi lists a model only when
 * its provider has a key, hence the placeholder with auth off.
 *
 * @param baseUrl - the base URL
 * @param modelIds - the models and aliases to list
 * @param tokenRequired - whether proxy auth is on
 * @returns the file's contents, as JSON
 */
export function piModelsSnippet(
  baseUrl: string,
  modelIds: readonly string[],
  tokenRequired: boolean
): string {
  const block = {
    providers: {
      [PROVIDER_NAME]: {
        baseUrl,
        api: 'openai-completions',
        apiKey: tokenRequired ? `$${TOKEN_VARIABLE}` : NO_TOKEN_KEY,
        models: modelIds.map((modelId) => ({ id: modelId }))
      }
    }
  }
  return JSON.stringify(block, null, JSON_INDENT)
}

/**
 * Lists the steps to point Cursor at the proxy.
 *
 * @remarks
 * Cursor has no settings file for this: its Models settings take an OpenAI API key and an override
 * base URL. The steps follow Cloudflare's Cursor guide for that override
 * (https://developers.cloudflare.com/ai-gateway/integrations/coding-agents/cursor/), since Cursor's
 * own help page was not reachable when this was written. Cursor sends its requests from its own
 * servers, so the address must be reachable from the internet; the page says so.
 *
 * @param baseUrl - the base URL
 * @param modelIds - the models and aliases, for the custom model's name
 * @param tokenRequired - whether proxy auth is on
 * @returns the steps, in order
 */
export function cursorSteps(
  baseUrl: string,
  modelIds: readonly string[],
  tokenRequired: boolean
): string[] {
  const key = tokenRequired ? `your proxy token (from ${TOKEN_VARIABLE})` : 'any value'
  const model = modelIds[0] ?? 'one of the IDs above'
  return [
    'Open Cursor Settings, then Models.',
    `Under API Keys, paste ${key} into the OpenAI API Key field, then Save.`,
    `Turn on Override OpenAI Base URL, and enter ${baseUrl}`,
    `Select + Add Custom Model, enter ${model}, and turn it on.`,
    'Select that model in Cursor and send a prompt.'
  ]
}
