/**
 * The proxy's OpenAPI description (#129): what each documented route accepts and answers, and the
 * document they are assembled into.
 *
 * @remarks
 * Two hono-openapi pieces feed the document. `describeRoute` takes the descriptions here: summary,
 * tags and each status's response schema. `validator()` takes the request schemas (here
 * `modelPathSchema`, `chatHeadersSchema`, `chatRequestBodySchema`, `credentialsQuerySchema`,
 * `usageQuerySchema` and `cooldownsQuerySchema`; the Responses body in `responses-route.ts`): it
 * checks the request and documents the parameter or body from the same schema, so neither is
 * written by hand. The bodies' 400/422 split and wording stay the proxy's: each body's validator
 * hook answers a failed body through `rejectionResponse` (`chatRequestRejection` for chat). The
 * response schemas are the ones the handlers type their bodies with, so the document cannot
 * describe a field the code does not send.
 *
 * Documented: every route the proxy serves. The OpenAI endpoints it answers with 404 are written
 * in by hand (`unsupportedPaths`), since hono-openapi leaves wildcard and `ALL` routes out.
 *
 * `openapi.json` at the repository root is this document as committed; a test fails when the
 * routes no longer produce it, so a contract change shows up in review.
 *
 * @packageDocumentation
 */

import { JobKeySchema } from '@proxy/config/jobs'
import { openAIModelListSchema, openAIModelSchema, piModelListSchema } from '@proxy/openai/models'
import { openAIChatCompletionSchema } from '@proxy/openai/responses'
import { chatCompletionRequestSchema } from '@proxy/openai/schemas'
import { sseChunkSchema } from '@proxy/openai/sse'
import { clearedCooldownsSchema } from '@proxy/server/cooldowns'
import { openAIErrorSchema } from '@proxy/server/errors'
import { jobUsageSchema } from '@proxy/server/job-usage'
import { usageSchema } from '@proxy/server/usage'
import { type DescribeRouteOptions, type GenerateSpecOptions, resolver } from 'hono-openapi'
import * as z from 'zod'

// --- What the routes read from a request, validated with hono-openapi's `validator()` ---
// The validators both check the request and put these into the document, so a parameter is
// described where it is read and nowhere else. The path, header and query schemas accept any
// value the request can carry (a path parameter and a header are always one string, a query may
// repeat), so their validators never fail and need no hook. hono-openapi's own failure answer is
// not in OpenAI's error shape. Only the chat and Responses bodies, and the job key of
// `GET /v1/switchboard/jobs/{job}/usage`, can fail, and their hooks answer in OpenAI's.

/**
 * The model detail route's path: the model ID, which may span slashes. Surrounding spaces are
 * trimmed, as the chat body's `model` is (the repo's Zod lint rule), so ` gpt-x` finds `gpt-x`
 * on both routes. The exposure config itself is never normalized (constitution, principle IV).
 */
export const modelPathSchema = z.object({
  model: z
    .string()
    .trim()
    .meta({
      description:
        'A public model ID, or a canonical `provider/model-id` of an exposed model. IDs may contain ' +
        '`/`: send it URL-encoded (`%2F`) or as is.'
    })
})

/**
 * The job usage route's path: the job key, URL-decoded by the router. Its validator's hook answers
 * a key that is not one in OpenAI's error shape.
 */
export const jobPathSchema = z.object({
  job: JobKeySchema.meta({
    description:
      'The job key the client sent in `X-Switchboard-Job`; URL-encode it (`%2F` for `/`, `%23` for `#`).'
  })
})

/**
 * The chat route's body: the request schema, with the example "Try it out" starts from. The
 * generated example lists every role and field, so sent as is it fails; this one only needs a
 * model ID from `GET /v1/models`. `meta` changes nothing the schema accepts.
 */
export const chatRequestBodySchema = chatCompletionRequestSchema.meta({
  examples: [{ model: 'MODEL_ID', messages: [{ role: 'user', content: 'Hello!' }] }]
})

/** The chat route's headers that the document names; every other header passes through. */
export const chatHeadersSchema = z.object({
  'x-switchboard-upstream-api-key': z
    .string()
    .trim()
    .min(1)
    .optional()
    .meta({
      description:
        "An API key for the model's provider, used instead of pi's stored credential for this " +
        'request. Empty or only spaces is refused with 400; leave the header out to use the ' +
        'stored credential. ' +
        'Before the rename it was `X-Pi-Upstream-Api-Key`, which is now rejected with 400.'
    }),
  // Checked by the label middleware (`src/server/request-tags.ts`) before this validator runs;
  // here only described, since with proxy auth off any value is ignored, never refused.
  'x-switchboard-project': z
    .string()
    .trim()
    .optional()
    .meta({
      description:
        'The project this request counts under in the stats and `GET /v1/switchboard/usage` ' +
        '(1 to 64 characters: a letter or digit, then letters, digits and `._:/@-`). Read only ' +
        'with proxy auth on: without a token it is ignored. With auth on, an invalid label is ' +
        'refused with 400.'
    }),
  'x-switchboard-job': z
    .string()
    .trim()
    .optional()
    .meta({
      description:
        'The job this request counts under for `GET /v1/switchboard/jobs/{job}/usage` and the ' +
        'usage export (1 to 256 characters: a letter or digit, then letters, digits and ' +
        '`._:/@#+=-`). Never sent upstream. Read only with proxy auth on: without a token it is ' +
        'ignored. With auth on, an invalid key is refused with 400.'
    })
})

/**
 * A query value a route judges itself, so a bad one is refused in OpenAI's error shape rather
 * than hono-openapi's. A repeated name reaches the validator as an array; see
 * {@link firstQueryValue}. Surrounding spaces are trimmed (the repo's Zod lint rule).
 */
const queryValueSchema = z.union([z.string().trim(), z.array(z.string().trim())])

/**
 * Reads a query value as the routes count it: a repeated name by its first value, as
 * `c.req.query()` read it before validation.
 *
 * @param value - the value the validator passed
 * @returns the value, or `undefined` when it was not sent
 */
export function firstQueryValue(value: string | readonly string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : value?.[0]
}

/** `GET /healthz/creds`'s query. Only `true` verifies; any other value is the same as none. */
export const credentialsQuerySchema = z.object({
  verify: queryValueSchema
    .optional()
    .meta({ description: '`true` asks pi to resolve each credential now.' })
})

/**
 * The query of `GET /v1/switchboard/usage`. An unknown window is refused in OpenAI's error shape
 * (`400`, `param: window`).
 */
export const usageQuerySchema = z.object({
  window: queryValueSchema.optional().meta({
    description:
      '`today` (from local midnight; the default), `week` (the last 7 days) or `all` (the ' +
      'last 30 days, all the stats file keeps).'
  })
})

/**
 * The query of `DELETE /v1/switchboard/cooldowns` (#182). A name nothing is known by is refused in
 * OpenAI's error shape (`404`).
 */
export const cooldownsQuerySchema = z.object({
  provider: queryValueSchema.optional().meta({
    description: "A login's provider ID, such as `anthropic-2`: ends its cooldown after a 429."
  }),
  model: queryValueSchema.optional().meta({
    description:
      "A model's canonical or public ID: ends the model's own cooldown after a 503 or 529, not " +
      "its logins'. A 429 cools the login, not the model: end it with `provider`, as `model` " +
      'alone then answers an empty list.'
  })
})

/** The prefix of the proxy's own routes, outside OpenAI's API (constitution, principle I). */
export const SWITCHBOARD_PREFIX = '/v1/switchboard'
/** Where the OpenAPI document is served. */
export const OPENAPI_PATH = `${SWITCHBOARD_PREFIX}/openapi.json`
/** Where the opt-in docs UI is served: outside `/v1`, at the root, for a browser. */
export const DOCS_PATH = '/docs'
/**
 * The `swagger-ui-dist` version the docs page loads from the jsDelivr CDN. Pinned, so a new
 * release is never loaded unreviewed; not bundled, because the package depends on an install-time
 * analytics script (#129).
 */
export const SWAGGER_UI_VERSION = '5.34.0'

/** Tag of the OpenAI-compatible routes. */
export const OPENAI_TAG = 'OpenAI-compatible'
/** Tag of the `/v1/switchboard/` routes. */
const SWITCHBOARD_TAG = 'Switchboard'
/** Tag of the health endpoints. */
export const OPERATIONAL_TAG = 'Operational'
/** Tag of this document and the docs page. */
const DOCUMENTATION_TAG = 'Documentation'
/** Tag of the OpenAI endpoints the proxy answers with 404. */
const NOT_SUPPORTED_TAG = 'Not supported'
/** The name the bearer scheme is registered under. */
const PROXY_AUTH_SCHEME = 'proxyAuth'
/** The shared response the unsupported endpoints reference. */
const NOT_SUPPORTED_RESPONSE = 'NotSupported'

/**
 * OpenAI endpoints the proxy does not implement; each answers 404 with a clear message, whatever
 * the method. A trailing `/*` covers the path and everything under it.
 */
export const UNSUPPORTED_ENDPOINTS = [
  '/v1/completions',
  '/v1/embeddings',
  '/v1/audio/*',
  '/v1/images/*',
  '/v1/assistants',
  '/v1/assistants/*',
  '/v1/threads',
  '/v1/threads/*',
  '/v1/files',
  '/v1/files/*',
  '/v1/batches',
  '/v1/batches/*',
  '/v1/fine_tuning/*',
  // The Responses API's stored-response operations: the proxy keeps nothing (#140).
  '/v1/responses/*'
] as const

/** A documented response: a description and a JSON body. */
export type DocumentedResponse = NonNullable<DescribeRouteOptions['responses']>[string]

/**
 * Documents a JSON response.
 *
 * @param description - when the response is sent
 * @param schema - the body's schema
 * @returns the response object
 */
export function jsonResponse(description: string, schema: z.ZodType): DocumentedResponse {
  return { description, content: { 'application/json': { schema: resolver(schema) } } }
}

/**
 * Documents an error response, whose body is always OpenAI's error shape.
 *
 * @param description - when the error is sent
 * @returns the response object
 */
export function errorResponse(description: string): DocumentedResponse {
  return jsonResponse(description, openAIErrorSchema)
}

/** The 401 every `/v1/*` route and every `/healthz/<check>` can answer. */
export const UNAUTHORIZED = errorResponse(
  'Proxy auth is on and the `Authorization: Bearer <token>` header is missing or wrong.'
)

/** `GET /v1/models`. */
export const listModelsDescription: DescribeRouteOptions = {
  operationId: 'listModels',
  tags: [OPENAI_TAG],
  summary: 'List the exposed models',
  description:
    'The models the exposure config exposes that have a credential, as standard OpenAI model ' +
    'objects with their public IDs.',
  responses: {
    200: jsonResponse('The exposed models.', openAIModelListSchema),
    401: UNAUTHORIZED
  }
}

/** `GET /v1/models/{model}`. */
export const retrieveModelDescription: DescribeRouteOptions = {
  operationId: 'retrieveModel',
  tags: [OPENAI_TAG],
  summary: 'Retrieve an exposed model',
  responses: {
    200: jsonResponse('The model.', openAIModelSchema),
    401: UNAUTHORIZED,
    404: errorResponse('No exposed model has this ID (`model_not_found`).')
  }
}

/** `POST /v1/chat/completions`. */
export const createChatCompletionDescription: DescribeRouteOptions = {
  operationId: 'createChatCompletion',
  tags: [OPENAI_TAG],
  summary: 'Create a chat completion',
  description:
    'Runs the request on the model through pi. Unsupported fields are rejected, not ignored: ' +
    '422 for a field the proxy does not accept, 400 for an invalid value.',
  responses: {
    200: {
      description:
        'With `stream` false or absent, one JSON completion. With `stream: true`, server-sent ' +
        'events: each `data:` line is a chunk; a failure after the stream started is one ' +
        '`data:` line with an error body; the stream ends with `data: [DONE]`.',
      content: {
        'application/json': { schema: resolver(openAIChatCompletionSchema) },
        'text/event-stream': { schema: resolver(sseChunkSchema) }
      }
    },
    400: errorResponse(
      'Invalid JSON, an invalid field value or message, a conversation longer than the model ' +
        'takes (`context_length_exceeded`), a request the provider refused as invalid ' +
        '(`upstream_invalid_request`), the old `X-Pi-Upstream-Api-Key` header, or an empty ' +
        '`X-Switchboard-Upstream-Api-Key`.'
    ),
    401: errorResponse(
      'Proxy auth failed, or the provider rejected the key sent in ' +
        '`X-Switchboard-Upstream-Api-Key` (`upstream_api_key_invalid`).'
    ),
    404: errorResponse(
      'No exposed model has this ID, or the provider refused the model for the login the proxy ' +
        'uses (`model_not_found`).'
    ),
    413: errorResponse('The body is over the size limit.'),
    422: errorResponse('A field the proxy does not accept (`unsupported_parameter`).'),
    429: errorResponse(
      'The provider rate-limited the request (`rate_limit`, with `retry-after` and ' +
        "`retry-after-ms` when the provider said when), or the login's usage limit is reached " +
        '(`insufficient_quota`, with `x-should-retry: false`).'
    ),
    502: errorResponse(
      "The provider refused pi's stored credential (`upstream_auth_error`), pi has no " +
        "credential for the model's provider and no `X-Switchboard-Upstream-Api-Key` was sent " +
        '(`upstream_credentials_missing`), or the provider failed.'
    ),
    503: errorResponse('The provider is unavailable or overloaded.'),
    504: errorResponse('The provider timed out, or sent nothing for the upstream timeout.')
  }
}

/** `GET /v1/switchboard/models`. */
export const listModelCapabilitiesDescription: DescribeRouteOptions = {
  operationId: 'listModelCapabilities',
  tags: [SWITCHBOARD_TAG],
  summary: "List each exposed model's pi capabilities",
  description:
    "Not OpenAI's: what pi knows about each model `GET /v1/models` lists, such as the " +
    '`reasoning_effort` values it runs at as asked.',
  responses: {
    200: jsonResponse('Each exposed model, with its capabilities.', piModelListSchema),
    401: UNAUTHORIZED
  }
}

/** `GET /v1/switchboard/usage`. */
export const usageDescription: DescribeRouteOptions = {
  operationId: 'getUsage',
  tags: [SWITCHBOARD_TAG],
  summary: 'Usage over a window, from the stats file',
  description:
    "Not OpenAI's: requests, timings, attempts, tokens and cost per served model and per alias, " +
    'failures by class, rejected requests by status, and a timeline, from the stats the proxy ' +
    'keeps. Routes and counts only: never message content, `user` or a credential.',
  responses: {
    200: jsonResponse('The usage over the window.', usageSchema),
    400: errorResponse('`window` is not `today`, `week` or `all`.'),
    401: UNAUTHORIZED,
    503: errorResponse(
      'Stats are off (`--no-stats`), or the stats file could not be read (`stats_unavailable`).'
    )
  }
}

/** `GET /v1/switchboard/jobs/{job}/usage`. */
export const jobUsageDescription: DescribeRouteOptions = {
  operationId: 'getJobUsage',
  tags: [SWITCHBOARD_TAG],
  summary: 'Usage of one job, from the stats file',
  description:
    "Not OpenAI's (#403): the upstream calls one job made, by the login that served each and the " +
    'model: attempts, failures, 429s, fallbacks, tokens and cost, over every minute the stats keep. ' +
    'A job is the key a client sent in `X-Switchboard-Job`, counted with proxy auth on; it is ' +
    'URL-encoded in the path. Counts only: never message content or a credential.',
  responses: {
    200: jsonResponse('The job usage.', jobUsageSchema),
    400: errorResponse('`job` is not a valid job key (`invalid_request_error`, `param: job`).'),
    401: UNAUTHORIZED,
    404: errorResponse('The stats hold no usage for this job (`invalid_request_error`).'),
    503: errorResponse(
      'Stats are off (`--no-stats`), or the stats file could not be read (`stats_unavailable`).'
    )
  }
}

/** `DELETE /v1/switchboard/cooldowns`. */
export const clearCooldownsDescription: DescribeRouteOptions = {
  operationId: 'clearCooldowns',
  tags: [SWITCHBOARD_TAG],
  summary: 'End cooldowns early',
  description:
    "Not OpenAI's (#182): ends the cooldowns a 429, 503 or 529 started, so a fallback chain calls " +
    "those models again at once. No query ends every one; `provider` ends a login's, `model` a " +
    "model's own, and both end both. The next failure without a time waits 60 s again. An " +
    "editor's pause (#432) is left in place: it is ended from the admin UI or the console.",
  responses: {
    200: jsonResponse('The cooldowns ended; empty when none was active.', clearedCooldownsSchema),
    401: UNAUTHORIZED,
    404: errorResponse(
      'No login by the `provider` ID serves an exposed model or is cooling down ' +
        '(`login_not_found`), or no model by the `model` ID is exposed or cooling down ' +
        '(`model_not_found`).'
    )
  }
}

/** `GET /v1/switchboard/openapi.json`. */
export const openAPIDocumentDescription: DescribeRouteOptions = {
  operationId: 'getOpenAPIDocument',
  tags: [DOCUMENTATION_TAG],
  summary: 'This document',
  description: 'Built from the routes; committed as `openapi.json`. Needs no token.',
  security: [],
  responses: {
    200: {
      description: 'The OpenAPI 3.1 document.',
      content: { 'application/json': { schema: { type: 'object' } } }
    }
  }
}

/** `GET /docs`. */
export const docsPageDescription: DescribeRouteOptions = {
  operationId: 'getDocsPage',
  tags: [DOCUMENTATION_TAG],
  summary: 'The Swagger UI page for this document',
  description:
    'Only when `docsUi` is on (`--docs-ui`, `PI_SWITCHBOARD_DOCS_UI`); it loads Swagger UI from the ' +
    'jsDelivr CDN. Needs no token: a browser cannot send one to open it.',
  security: [],
  responses: {
    200: { description: 'The page.', content: { 'text/html': { schema: { type: 'string' } } } },
    404: errorResponse('`docsUi` is off.')
  }
}

/**
 * Documents the unsupported endpoints by hand: hono-openapi leaves wildcard routes out, and an
 * `ALL` route has no method to document. Each gets `GET` and `POST`, marked deprecated, with the
 * 401 every `/v1` route answers before the 404 while proxy auth is on.
 *
 * @returns the path items, keyed by OpenAPI path (`/*` as a `{path}` parameter)
 */
function unsupportedPaths(): Record<string, Record<string, unknown>> {
  const entries = UNSUPPORTED_ENDPOINTS.map((endpoint): [string, Record<string, unknown>] => {
    const wildcard = endpoint.endsWith('/*')
    const path = wildcard ? `${endpoint.slice(0, -'/*'.length)}/{path}` : endpoint
    // `/v1/fine_tuning/{path}` → `V1FineTuningPath`, for unique operation IDs.
    const pathName = path
      .split(/[^a-z\d]+/i)
      .filter((segment) => segment.length > 0)
      .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
      .join('')
    const operations = Object.fromEntries(
      ['get', 'post'].map((method) => [
        method,
        {
          operationId: `notSupported${method === 'get' ? 'Get' : 'Post'}${pathName}`,
          tags: [NOT_SUPPORTED_TAG],
          summary: 'Not supported by this proxy',
          description:
            'Any method answers 404 `invalid_request_error`; nothing reaches a provider. ' +
            'With proxy auth on, a request without the token gets the 401 first.',
          deprecated: true,
          responses: {
            401: UNAUTHORIZED,
            404: { $ref: `#/components/responses/${NOT_SUPPORTED_RESPONSE}` }
          }
        }
      ])
    )
    const parameters = [{ name: 'path', in: 'path', required: true, schema: { type: 'string' } }]
    return [path, wildcard ? { parameters, ...operations } : operations]
  })
  return Object.fromEntries(entries)
}

/** The document-level parts of the OpenAPI document: info, tags and the proxy auth scheme. */
export const OPENAPI_OPTIONS: Partial<GenerateSpecOptions> = {
  // `openapi.json` ends in a file extension, which hono-openapi skips by default as a static file.
  excludeStaticFile: false,
  // Each validated route documents its own 400 in OpenAI's error shape; the default would add one
  // in hono-openapi's `{ success, error, data }` shape, which the proxy never sends.
  defaultValidationErrorResponse: false,
  documentation: {
    info: {
      title: 'pi-switchboard',
      // The API's version, the `/v1` in every path, not the package's: a release must not change
      // the committed document.
      version: 'v1',
      description:
        'An OpenAI-compatible API over pi: its models, logins and providers. The ' +
        `${OPENAI_TAG} routes follow OpenAI's schemas; pi-specific data on them sits under ` +
        "`x_pi`. The `/v1/switchboard/` routes are the proxy's own."
    },
    tags: [
      { name: OPENAI_TAG, description: "OpenAI's routes, as the proxy implements them." },
      { name: SWITCHBOARD_TAG, description: "The proxy's own routes." },
      {
        name: OPERATIONAL_TAG,
        description: 'Health checks, outside the OpenAI-compatible surface. Not shaped like OpenAI.'
      },
      { name: DOCUMENTATION_TAG, description: 'This document and its docs page.' },
      {
        name: NOT_SUPPORTED_TAG,
        description: 'OpenAI endpoints the proxy does not implement. Each answers 404.'
      }
    ],
    components: {
      securitySchemes: {
        [PROXY_AUTH_SCHEME]: {
          type: 'http',
          scheme: 'bearer',
          description:
            'Only when proxy auth is on (`--auth-token`, `PI_SWITCHBOARD_AUTH_TOKEN` or `authToken`); ' +
            'otherwise any or no token is accepted.'
        }
      },
      responses: {
        [NOT_SUPPORTED_RESPONSE]: errorResponse(
          'The endpoint is not supported by this proxy (`invalid_request_error`).'
        )
      }
    },
    paths: unsupportedPaths(),
    security: [{ [PROXY_AUTH_SCHEME]: [] }]
  }
}
