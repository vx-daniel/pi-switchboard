/**
 * Hono route handlers for the OpenAI-compatible proxy endpoints.
 *
 * @remarks
 * Endpoints:
 * - `GET  /v1/models`
 * - `GET  /v1/models/{model}` (URL-encoded IDs with slashes work)
 * - `GET  /v1/switchboard/models` (not OpenAI's: pi's capabilities for each exposed model)
 * - `GET  /v1/switchboard/usage` (not OpenAI's: usage from the stats file)
 * - `DELETE /v1/switchboard/cooldowns` (not OpenAI's: ends cooldowns early, #182)
 * - `POST /v1/chat/completions`
 * - `POST /v1/responses` (experimental, off unless `responsesApi` is on, #140;
 *   `responses-route.ts`)
 * - a fixed list of OpenAI endpoints the proxy does not implement, answered with 404
 *
 * All of them sit behind proxy auth, applied to `/v1/*` in `createApp`. Each documented one
 * carries its OpenAPI description (`@proxy/server/openapi`).
 *
 * @packageDocumentation
 */

import { getSupportedThinkingLevels } from '@earendil-works/pi-ai'
import type { ServerConfig } from '@proxy/config/env'
import { processId, readInstanceId } from '@proxy/config/instance-id'
import { loadConfigFromFile, type Reserve } from '@proxy/config/schema'
import { proxyLogger } from '@proxy/logging'
import { convertMessages } from '@proxy/openai/messages'
import {
  computeModelExposure,
  type ExposedModel,
  type ModelExposureConfig,
  type ModelExposureResult,
  resolveExposedModel
} from '@proxy/openai/model-exposure'
import { buildModelList, buildPiModelList, toOpenAIModel } from '@proxy/openai/models'
import {
  type RemoteImageFetchOptions,
  STRICT_REMOTE_IMAGE_FETCH
} from '@proxy/openai/remote-image-fetch'
import { inlineRemoteImages } from '@proxy/openai/remote-images'
import type { ChatCompletionRequest } from '@proxy/openai/schemas'
import { convertTools } from '@proxy/openai/tools'
import { CHAT_DROPS } from '@proxy/openai/unsupported-params'
import { chatRequestRejection, logValidatedChatRequest } from '@proxy/openai/validate'
import { getAvailableModels, getEnabledModels } from '@proxy/pi/registry'
import {
  type ActiveRequestHandle,
  beginActiveRequest,
  requestOutcome
} from '@proxy/server/active-requests'
import { decidedEffortField } from '@proxy/server/alias-effort'
import { type AnswerFormat, chatFormat } from '@proxy/server/answer-formats'
import {
  dispatchChat,
  findCredentialedStart,
  type PiContext,
  type ProxyContext
} from '@proxy/server/chat-dispatch'
import { clearCooldownsAnswer } from '@proxy/server/cooldowns'
import { invalidRequest, modelNotFound, unsupportedParameter } from '@proxy/server/errors'
import {
  HTTP_BAD_REQUEST,
  HTTP_NOT_FOUND,
  HTTP_UNPROCESSABLE_ENTITY
} from '@proxy/server/http-status'
import { createJobUsageAnswer } from '@proxy/server/job-usage'
import { fitJsonRoute } from '@proxy/server/json-output'
import { jsonBodyMiddleware } from '@proxy/server/middleware'
import {
  chatHeadersSchema,
  chatRequestBodySchema,
  clearCooldownsDescription,
  cooldownsQuerySchema,
  createChatCompletionDescription,
  firstQueryValue,
  jobPathSchema,
  jobUsageDescription,
  listModelCapabilitiesDescription,
  listModelsDescription,
  modelPathSchema,
  retrieveModelDescription,
  SWITCHBOARD_PREFIX,
  UNSUPPORTED_ENDPOINTS,
  usageDescription,
  usageQuerySchema
} from '@proxy/server/openapi'
import { rejectionResponse } from '@proxy/server/request-rejection'
import { registerResponsesRoute } from '@proxy/server/responses-route'
import { type ChatRoute, type LoginRules, planRoute } from '@proxy/server/route-plan'
import { previewRoute, type RoutePreview } from '@proxy/server/route-preview'
import type { ProxyEnv } from '@proxy/server/types'
import { unsupportedParamsMiddleware } from '@proxy/server/unsupported-params'
import { createUsageAnswer } from '@proxy/server/usage'
import { type Context, Hono } from 'hono'
import { describeRoute, validator } from 'hono-openapi'

/**
 * What a request reads from the config: the model exposure config, the quota reserve per login
 * that fallback chains keep (`routing.reserve`, #69; none when left out), the failures that move a
 * request between a model's logins (`routing.logins.fallbackOn`, #227; none when left out), and
 * how those logins are ordered (`routing.logins.strategy`, #511; `order` when left out).
 */
export interface RequestConfig extends ModelExposureConfig, LoginRules {
  readonly reserve?: Reserve | undefined
}

/**
 * Reads the config a request needs.
 *
 * @remarks
 * In production ({@link fileConfigReader}) this re-reads the config file and pi's settings on each
 * request (small JSON files, negligible next to upstream latency). Tests pass a reader that returns
 * fixed values.
 */
export type ExposureConfigReader = () => RequestConfig | Promise<RequestConfig>

/** Logger for chat and model requests. */
const chatLogger = proxyLogger('server', 'chat')
/** Logger for rejected endpoints. */
const httpLogger = proxyLogger('server', 'http')

/**
 * Reads the request config from the proxy's config file and pi's `enabledModels` setting.
 *
 * @returns the config; `enabledModels` is `undefined` when pi's settings set none
 */
export async function fileConfigReader(): Promise<RequestConfig> {
  const file = loadConfigFromFile()
  const enabledModels = await getEnabledModels()
  chatLogger.debug('Read exposure config: {modelExposureMode}, {publicModelIdMode}', {
    modelExposureMode: file.modelExposureMode,
    publicModelIdMode: file.publicModelIdMode,
    enabledModelCount: enabledModels?.length,
    customModelCount: file.customModels.length,
    providerPrefixCount: Object.keys(file.providerPrefixes).length,
    aliasCount: Object.keys(file.aliases).length
  })
  return {
    publicModelIdMode: file.publicModelIdMode,
    modelExposureMode: file.modelExposureMode,
    enabledModels,
    customModels: file.customModels,
    providerPrefixes: file.providerPrefixes,
    aliases: file.aliases,
    loginRouting: file.routing.logins,
    reserve: file.routing.reserve,
    loginFallbackOn: file.routing.logins.fallbackOn,
    loginStrategy: file.routing.logins.strategy
  }
}

/** The chat completions path. */
const CHAT_PATH = '/v1/chat/completions'

/** A validated chat completion request body. */
type ChatRequest = ChatCompletionRequest

/**
 * Either a successfully produced value or an early error response.
 *
 * @typeParam T - the value a successful step produces
 */
type Step<T> = { ok: true; value: T } | { ok: false; response: Response }

/**
 * Computes which models are exposed, from pi's available models and the exposure config.
 *
 * @param config - the exposure config
 * @returns the exposed models and their scope diagnostics
 * @throws Error when the exposure config is invalid; Hono answers it with 500
 */
function exposureFrom(config: ModelExposureConfig): ModelExposureResult {
  const available = getAvailableModels()
  const outcome = computeModelExposure(available, config, getSupportedThinkingLevels)
  if (!outcome.ok) {
    // Thrown to Hono, which answers 500: the exposure config cannot serve any request.
    chatLogger.error('Model exposure configuration error: {message}', {
      message: outcome.message,
      availableModelCount: available.length
    })
    throw new Error(`Model exposure configuration error: ${outcome.message}`)
  }
  chatLogger.debug('Exposing {exposedModelCount} of {availableModelCount} available models', {
    exposedModelCount: outcome.models.length,
    availableModelCount: available.length
  })
  return outcome
}

/**
 * Computes which models are exposed, reading the exposure config.
 *
 * @param configReader - where the exposure config comes from
 * @returns the exposed models and their scope diagnostics
 * @throws Error when the exposure config is invalid; Hono answers it with 500
 */
async function getExposure(configReader: ExposureConfigReader): Promise<ModelExposureResult> {
  return exposureFrom(await configReader())
}

/**
 * Answers a chat request body that failed validation, as the chat route's `validator('json')`
 * hook: a named 422 for an unsupported or unknown field, a 400 for any other invalid value.
 *
 * @remarks
 * A body that is not JSON never gets here: the validator throws for it, and `app.onError`
 * answers 400.
 *
 * @param context - the request's Hono context
 * @param body - the parsed JSON body that failed the schema
 * @returns the error response
 */
function rejectChatRequest(context: Context, body: unknown): Response {
  return rejectionResponse(
    context,
    chatRequestRejection(body),
    'Rejected chat request: invalid field {param} ({status})'
  )
}

/**
 * Downloads the request's remote images and puts them in as data URIs, when `remoteImages` is on.
 *
 * @remarks
 * With the setting off the request is unchanged, and message conversion rejects any remote URL.
 *
 * @param honoContext - the request's Hono context: the error response, and the client's disconnect
 *   signal, which cancels the fetches
 * @param request - the validated chat request
 * @param config - the server config; `remoteImagesEnabled` is read
 * @param remoteImageFetch - the address policy, resolver and limits of each fetch
 * @returns the request with data URIs, or a 400 at the first remote image refused
 */
async function inlineImages(
  honoContext: ProxyContext,
  request: ChatRequest,
  config: ServerConfig,
  remoteImageFetch: RemoteImageFetchOptions
): Promise<Step<ChatRequest>> {
  if (!config.remoteImagesEnabled) return { ok: true, value: request }
  const inlined = await inlineRemoteImages(
    request.messages,
    remoteImageFetch,
    honoContext.get('abortController').signal
  )
  if (inlined.ok) return { ok: true, value: { ...request, messages: inlined.messages } }
  chatLogger.warn('Rejected chat request: remote image refused at {param}', {
    param: inlined.param,
    messageCount: request.messages.length
  })
  return {
    ok: false,
    response: honoContext.json(invalidRequest(inlined.message, inlined.param), HTTP_BAD_REQUEST)
  }
}

/**
 * Converts the OpenAI messages and tools into a pi `Context`.
 *
 * @param honoContext - the request's Hono context, for the error response
 * @param request - the validated chat request
 * @returns the pi context, or a 400 (message conversion failed) or 422 (unsupported tool) response
 */
function buildPiContext(honoContext: ProxyContext, request: ChatRequest): Step<PiContext> {
  const conversion = convertMessages(request.messages)
  if (!conversion.ok) {
    chatLogger.warn('Rejected chat request: message conversion failed at {param}', {
      param: conversion.param,
      messageCount: request.messages.length
    })
    return {
      ok: false,
      response: honoContext.json(
        invalidRequest(conversion.message, conversion.param),
        HTTP_BAD_REQUEST
      )
    }
  }

  const context = conversion.context

  // Convert tools if provided
  if (request.tools !== undefined && request.tools.length > 0) {
    const toolConversion = convertTools(request.tools)
    if (!toolConversion.ok) {
      chatLogger.warn('Rejected chat request: tool conversion failed at {param}', {
        param: toolConversion.param,
        toolCount: request.tools.length
      })
      return {
        ok: false,
        response: honoContext.json(
          unsupportedParameter(toolConversion.param, toolConversion.message),
          HTTP_UNPROCESSABLE_ENTITY
        )
      }
    }
    context.tools = toolConversion.tools
  }

  chatLogger.debug('Built pi context: {messageCount} messages, {toolCount} tools', {
    messageCount: context.messages.length,
    toolCount: context.tools?.length ?? 0,
    hasSystemPrompt: context.systemPrompt !== undefined
  })
  return { ok: true, value: context }
}

/** What the chat handler needs from the app beyond the request: set once when routes are built. */
export interface ChatRouteSettings {
  /** The server config: `upstreamTimeoutMs`, `remoteImagesEnabled`, `responsesApiEnabled`. */
  readonly config: ServerConfig
  /** Where the exposure config comes from. */
  readonly configReader: ExposureConfigReader
  /** How remote images are fetched, when `remoteImagesEnabled` is on. */
  readonly remoteImageFetch: RemoteImageFetchOptions
}

/**
 * How a validated request is answered, beyond the chat request it runs as: the answer's format,
 * and a change to the pi context once it is built (the Responses API's replayed reasoning, #140).
 */
export interface RunShape {
  /**
   * Builds the answer's format, once the request ID is known.
   *
   * @param requestId - the proxy's request ID
   * @returns the format
   */
  format(requestId: string): AnswerFormat
  /**
   * Changes the pi context before it is sent.
   *
   * @param piContext - the context built from the chat messages
   * @returns the context to send
   */
  adjust(piContext: PiContext): PiContext
}

/**
 * The chat route's shape: chat completions, the pi context as built.
 *
 * @param request - the validated chat request
 * @returns the shape
 */
function chatShape(request: ChatRequest): RunShape {
  return {
    format: (requestId) => chatFormat(requestId, request),
    adjust: (piContext) => piContext
  }
}

/** Runs a validated chat request in a given shape: {@link runChat}, as the Responses route gets it. */
export type ChatRunner = (
  context: ProxyContext,
  request: ChatRequest,
  settings: ChatRouteSettings,
  shape: RunShape
) => Promise<Response>

/**
 * Settles a chat request's record once its dispatch returned: failed unless it answered `2xx`,
 * with the status it answered, which the stats keep for a failed one (`no-path-failures`, #462).
 *
 * @param active - the request's record
 * @param answered - the dispatch's answer, or `undefined` when it threw
 * @param signal - the client's disconnect signal
 */
function settleChat(
  active: ActiveRequestHandle,
  answered: Response | undefined,
  signal: AbortSignal
): void {
  active.settled(requestOutcome(answered?.ok !== true, signal), Date.now(), answered?.status)
}

/**
 * Resolves a request's model or alias through the exposure engine and plans its route, fitted to a
 * JSON `response_format` (#519): a format its first model cannot answer is a named 422, before
 * any call.
 *
 * @param context - the request's Hono context, for the error answers
 * @param request - the validated chat request
 * @param plan - the request's upstream key, the config read for it and the server config
 * @returns the model or alias it named and its route, or the 404 or 422 answer (logged)
 */
function routeFor(
  context: ProxyContext,
  request: ChatCompletionRequest,
  plan: {
    readonly upstreamApiKey: string | undefined
    readonly requestConfig: RequestConfig
    readonly config: ServerConfig
  }
): { readonly resolved: ExposedModel; readonly route: ChatRoute } | Response {
  const exposure = exposureFrom(plan.requestConfig)
  const resolved = resolveExposedModel(exposure, request.model)
  if (resolved === undefined) {
    chatLogger.warn('Rejected chat request: model {requestedModel} is not exposed', {
      requestedModel: request.model,
      exposedModelCount: exposure.models.length
    })
    return context.json(modelNotFound(request.model), HTTP_NOT_FOUND)
  }
  const planned = planRoute(resolved, request, plan.upstreamApiKey, plan.requestConfig)
  const fitted = fitJsonRoute(planned, request, plan.config.defaultReasoningEffort)
  if (fitted.kind === 'ready') {
    const kept = new Set(fitted.route.candidates)
    const passed = planned.candidates.filter((candidate) => !kept.has(candidate))
    if (passed.length > 0) {
      chatLogger.info('Passed over {models} for a JSON response_format they cannot answer', {
        models: passed.map((candidate) => candidate.canonicalId)
      })
    }
    return { resolved, route: fitted.route }
  }
  chatLogger.warn('Rejected chat request: {reason}', { reason: fitted.error.error.message })
  return context.json(fitted.error, HTTP_UNPROCESSABLE_ENTITY)
}

/**
 * Runs a validated chat request: resolves the model or alias, checks upstream auth, inlines remote
 * images, builds the pi context, then runs it on the model or the alias's fallback chain
 * (`chat-dispatch.ts`, #67), answering in the shape's format.
 *
 * @param context - the request's Hono context
 * @param request - the chat request: the body as the chat route validated it, or a Responses
 *   request translated into one
 * @param settings - the server config, exposure config reader and remote image policy
 * @param shape - the answer's format, and any change to the pi context
 * @returns the answer, or the first error response a step produces
 * @throws Error when the exposure config is invalid (from {@link getExposure})
 */
async function runChat(
  context: ProxyContext,
  request: ChatRequest,
  settings: ChatRouteSettings,
  shape: RunShape
): Promise<Response> {
  const { config, configReader, remoteImageFetch } = settings
  const requestId = context.get('requestId')
  const upstreamApiKey = context.get('upstreamApiKey')
  logValidatedChatRequest(request)
  context.set('chatModel', request.model)

  // Resolve model through the exposure engine. The config is read once: the reserve comes with it.
  const requestConfig = await configReader()
  const planned = routeFor(context, request, { upstreamApiKey, requestConfig, config })
  if (planned instanceof Response) return planned
  const { resolved, route } = planned
  const [first = resolved] = route.candidates

  // The request and response lines carry no model, so this one ties the call to the model that
  // serves it first, and to the alias it was asked for by. Ids only, never message content or
  // credentials.
  chatLogger.info('Chat request for {requestedModel} resolved to {model}', {
    requestedModel: request.model,
    model: first.canonicalId,
    provider: first.provider,
    login: first.login,
    stream: request.stream === true,
    ...(resolved.alias === undefined ? {} : { alias: resolved.alias }),
    ...(request.reasoning_effort === undefined
      ? {}
      : { reasoningEffort: request.reasoning_effort }),
    ...(first.reasoningEffort === undefined ? {} : { aliasEffort: first.reasoningEffort }),
    ...decidedEffortField(request, first, config.defaultReasoningEffort),
    ...(route.candidates.length > 1
      ? {
          fallbackModels: route.candidates
            .slice(1)
            .map((candidate) => `${candidate.canonicalId}@${candidate.login}`)
        }
      : {})
  })

  // Upstream credentials first: a request that cannot reach any provider must not make the proxy
  // fetch anything on its behalf (#109 review).
  const tags = { project: context.get('project'), job: context.get('job') }
  const start = await findCredentialedStart(
    { ...route, reserve: requestConfig.reserve },
    upstreamApiKey,
    resolved.alias,
    tags
  )
  if (start.kind === 'refused') return context.json(start.answer.body, start.answer.status)

  const prepared = await inlineImages(context, request, config, remoteImageFetch)
  if (!prepared.ok) return prepared.response

  const built = buildPiContext(context, prepared.value)
  if (!built.ok) return built.response

  // Listed among the requests in flight until it ends: here, or when its stream closes. Marked on
  // the context, so `rejectedChatMiddleware` leaves it to the tracker from here.
  const active = beginActiveRequest({
    requestId,
    alias: resolved.alias ?? null,
    model: start.candidates[0]?.canonicalId ?? first.canonicalId,
    stream: request.stream === true,
    // Whether a key was sent (`null` is none), for the stats' count (#299); never the key itself.
    promptCacheKey: typeof request.prompt_cache_key === 'string',
    project: tags.project,
    job: tags.job,
    attempts: start.steps
  })
  context.set('chatDispatched', true)
  // The client's disconnect only. The dispatch reads it to tell a client that left from an
  // upstream failure; the upstream timeout gets its own signal in pi/complete.ts.
  const signal = context.get('abortController').signal
  // A dispatch that throws ends the request as failed, with no status.
  let answered: Response | undefined
  try {
    const response = await dispatchChat(context, {
      requestId,
      alias: resolved.alias,
      tags,
      candidates: start.candidates,
      fallbackOn: route.fallbackOn,
      loginFallbackOn: route.loginFallbackOn,
      reserve: requestConfig.reserve ?? {},
      attempts: start.attempts,
      context: shape.adjust(built.value),
      request,
      format: shape.format(requestId),
      options: { upstreamApiKey, signal, upstreamTimeoutMs: config.upstreamTimeoutMs },
      defaultReasoningEffort: config.defaultReasoningEffort,
      droppedParams: context.get('droppedParams'),
      active
    })
    answered = response
    return response
  } finally {
    settleChat(active, answered, signal)
  }
}

/**
 * Adds the `/v1/switchboard/` routes, which are not OpenAI's (constitution, principle I): pi's
 * capabilities, usage from the stats file, and ending cooldowns.
 *
 * @param routes - the app to add them to
 * @param config - the server config, for whether stats are kept
 * @param configReader - where the exposure config comes from
 * @param instanceId - this proxy's instance ID, which `/v1/switchboard/models` reports with its
 *   process ID (Viaanix/number-5#612)
 */
function addSwitchboardRoutes(
  routes: Hono<ProxyEnv>,
  config: ServerConfig,
  configReader: ExposureConfigReader,
  instanceId: string
): void {
  // --- GET /v1/switchboard/models ---
  // pi's capabilities for each exposed model, which PLAN keeps off /v1/models.
  routes.get(
    `${SWITCHBOARD_PREFIX}/models`,
    describeRoute(listModelCapabilitiesDescription),
    async (context) => {
      const requestConfig = await configReader()
      const exposure = exposureFrom(requestConfig)
      chatLogger.debug('Listing capabilities of {modelCount} models and {aliasCount} aliases', {
        modelCount: exposure.models.length,
        aliasCount: exposure.aliases.length
      })
      const previewOf = (exposed: ExposedModel): RoutePreview =>
        previewRoute(exposed, requestConfig)
      return context.json({
        ...buildPiModelList([...exposure.models, ...exposure.aliases], previewOf),
        instance: instanceId,
        process: processId()
      })
    }
  )

  // --- GET /v1/switchboard/usage ---
  // The stats file's usage over a window, for a proxy run without the console.
  const answerUsage = createUsageAnswer(config.statsEnabled)
  routes.get(
    `${SWITCHBOARD_PREFIX}/usage`,
    describeRoute(usageDescription),
    validator('query', usageQuerySchema),
    (context) => {
      const answer = answerUsage(firstQueryValue(context.req.valid('query').window), Date.now())
      return context.json(answer.body, answer.status)
    }
  )

  // --- GET /v1/switchboard/jobs/{job}/usage ---
  // One job's upstream calls from the stats file (#403): the job is the key a client sent in
  // `X-Switchboard-Job`, URL-encoded in the path.
  const answerJobUsage = createJobUsageAnswer(config.statsEnabled)
  routes.get(
    `${SWITCHBOARD_PREFIX}/jobs/:job{.+}/usage`,
    describeRoute(jobUsageDescription),
    validator('param', jobPathSchema, (result, context) =>
      result.success
        ? undefined
        : context.json(invalidRequest('`job` is not a valid job key', 'job'), HTTP_BAD_REQUEST)
    ),
    (context) => {
      const answer = answerJobUsage(context.req.valid('param').job)
      return context.json(answer.body, answer.status)
    }
  )

  // --- DELETE /v1/switchboard/cooldowns ---
  // Ends cooldowns early (#182), for an operator who knows a limit has lifted. The only route
  // that writes state; it changes what fallback chains skip, and calls no provider.
  routes.delete(
    `${SWITCHBOARD_PREFIX}/cooldowns`,
    describeRoute(clearCooldownsDescription),
    validator('query', cooldownsQuerySchema),
    async (context) => {
      const { provider, model } = context.req.valid('query')
      const answer = await clearCooldownsAnswer(
        // An editor's pause is ended from the admin UI or the console, where it is recorded.
        { provider: firstQueryValue(provider), model: firstQueryValue(model), keepPauses: true },
        () => getExposure(configReader),
        Date.now()
      )
      return context.json(answer.body, answer.status)
    }
  )
}

/**
 * Builds the OpenAI-compatible routes.
 *
 * @param config - the server config, passed to the chat handler
 * @param configReader - where the exposure config comes from; defaults to
 *   {@link fileConfigReader}
 * @param remoteImageFetch - how remote images are fetched when `remoteImagesEnabled` is on;
 *   defaults to {@link STRICT_REMOTE_IMAGE_FETCH}. Only tests pass another, to reach a local server
 * @returns a Hono app to mount at `/`
 */
export function createRoutes(
  config: ServerConfig,
  configReader: ExposureConfigReader = fileConfigReader,
  remoteImageFetch: RemoteImageFetchOptions = STRICT_REMOTE_IMAGE_FETCH
): Hono<ProxyEnv> {
  const routes = new Hono<ProxyEnv>()
  const settings: ChatRouteSettings = { config, configReader, remoteImageFetch }

  // --- GET /v1/models ---
  routes.get('/v1/models', describeRoute(listModelsDescription), async (context) => {
    const exposure = await getExposure(configReader)
    chatLogger.debug('Listing {modelCount} models and {aliasCount} aliases', {
      modelCount: exposure.models.length,
      aliasCount: exposure.aliases.length
    })
    return context.json(buildModelList([...exposure.models, ...exposure.aliases]))
  })

  addSwitchboardRoutes(routes, config, configReader, readInstanceId())

  // --- GET /v1/models/:model ---
  // `{.+}` lets the ID span slashes (`/v1/models/org/model` as well as `org%2Fmodel`); Hono
  // decodes it once, and a malformed escape is left as is rather than thrown.
  routes.get('/v1/models/', (context) => {
    // A trailing slash and no ID: the exact /v1/models route does not match it.
    chatLogger.debug('Model detail request without a model ID: {path}', { path: context.req.path })
    return context.json(modelNotFound(''), HTTP_NOT_FOUND)
  })
  routes.get(
    '/v1/models/:model{.+}',
    describeRoute(retrieveModelDescription),
    validator('param', modelPathSchema),
    async (context) => {
      const modelId = context.req.valid('param').model

      const exposure = await getExposure(configReader)
      const resolved = resolveExposedModel(exposure, modelId)
      if (resolved === undefined) {
        chatLogger.debug('Model detail for {modelId}: not exposed', {
          modelId,
          exposedModelCount: exposure.models.length
        })
        return context.json(modelNotFound(modelId), HTTP_NOT_FOUND)
      }

      chatLogger.debug('Model detail for {modelId} resolved to {model}', {
        modelId,
        model: resolved.canonicalId
      })
      return context.json(toOpenAIModel(resolved))
    }
  )

  // --- POST /v1/chat/completions ---
  routes.post(
    CHAT_PATH,
    describeRoute(createChatCompletionDescription),
    validator('header', chatHeadersSchema),
    jsonBodyMiddleware(),
    unsupportedParamsMiddleware(settings.config.unsupportedParams, CHAT_DROPS),
    validator('json', chatRequestBodySchema, (result, context) =>
      result.success ? undefined : rejectChatRequest(context, result.data)
    ),
    (context) => {
      const request = context.req.valid('json')
      return runChat(context, request, settings, chatShape(request))
    }
  )

  // --- POST /v1/responses (experimental, opt-in: #140) ---
  registerResponsesRoute(routes, settings, runChat)

  // --- Unsupported endpoints: clear errors (documented by hand in `@proxy/server/openapi`) ---
  for (const path of UNSUPPORTED_ENDPOINTS) {
    routes.all(path, (context) => {
      httpLogger.warn('Rejected {method} {path}: endpoint not supported', {
        method: context.req.method,
        path: context.req.path
      })
      return context.json(
        invalidRequest(`Endpoint '${context.req.path}' is not supported by this proxy`, undefined),
        HTTP_NOT_FOUND
      )
    })
  }

  return routes
}
