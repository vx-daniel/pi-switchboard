/**
 * Hono environment type for the proxy: the typed context variables `c.get()` and `c.set()` use.
 *
 * @remarks
 * `requestIdMiddleware` sets `requestId`, `clientRequestId` and `upstreamApiKey`;
 * `disconnectMiddleware` sets `abortController` (both in `server/middleware.ts`). `runChat` (the
 * chat and Responses routes) sets `chatModel` and `chatDispatched`, which `rejectedChatMiddleware`
 * reads. `unsupportedParamsMiddleware` (`server/unsupported-params.ts`) sets `droppedParams`.
 */

export interface ProxyEnv {
  Variables: {
    requestId: string
    clientRequestId: string | undefined
    abortController: AbortController
    /** Per-request upstream API key override via the X-Switchboard-Upstream-Api-Key header. */
    upstreamApiKey: string | undefined
    /** The model a chat request named, once its body is validated; unset before that. */
    chatModel?: string
    /** Set when a chat request reaches the dispatch: one answered without it was rejected. */
    chatDispatched?: true
    /** The project a chat request's usage counts under (`X-Switchboard-Project`, #366); unset for none. */
    project?: string
    /** The job a chat request's usage counts under (`X-Switchboard-Job`, #403); unset for none. */
    job?: string
    /** The request fields removed as unsupported (#507), for `x_pi.dropped_params`; unset for none. */
    droppedParams?: readonly string[]
  }
}
