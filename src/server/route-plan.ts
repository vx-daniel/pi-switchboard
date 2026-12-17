/**
 * Plans a chat request's route (#67, #227): the candidates it may run on, in order, and the
 * failures that move between them. The dispatch (`src/server/chat-dispatch.ts`) runs them.
 *
 * @packageDocumentation
 */

import type { FailureClass, LoginStrategy } from '@proxy/config/schema'
import { proxyLogger } from '@proxy/logging'
import type { ExposedModel } from '@proxy/openai/model-exposure'
import type { ChatCompletionRequest } from '@proxy/openai/schemas'
import type { RouteHops } from '@proxy/server/route-hops'
import { tightestWindow } from '@proxy/server/route-reserve'

/** Logger for chat requests: the same category as the chat route's. */
const chatLogger = proxyLogger('server', 'chat')

/**
 * The models a request may run on, in order, and the failures that move between them: an alias's
 * between models, `routing.logins.fallbackOn` between a model's logins (#227).
 */
export interface ChatRoute extends RouteHops {
  readonly candidates: readonly ExposedModel[]
}

/** How the config moves a request between a model's logins (#227, #511). */
export interface LoginRules {
  /** `routing.logins.fallbackOn`; none when left out. */
  readonly loginFallbackOn?: readonly FailureClass[] | undefined
  /** `routing.logins.strategy`; `order` when left out. */
  readonly loginStrategy?: LoginStrategy | undefined
}

/**
 * Each model's first login at its last request under the `most-left` strategy, by canonical ID,
 * so a change is logged once (#511).
 */
const firstLogins = new Map<string, string>()

/**
 * Says whether a request carries an image.
 *
 * @param request - the validated request
 * @returns whether any message has an `image_url` part
 */
function hasImage(request: ChatCompletionRequest): boolean {
  return request.messages.some(
    (message) =>
      Array.isArray(message.content) && message.content.some((part) => part.type === 'image_url')
  )
}

/**
 * Reads the share a login has left of its tightest quota window, for the `most-left` strategy.
 *
 * @remarks
 * A login with no figure (one that never reports, as an API key; or every window reset since its
 * last answer) counts as having all of it left: one that never reports keeps its place among the
 * others like it, and one that just reset is tried, and reports a fresh figure.
 *
 * @param login - the login's provider ID
 * @param now - the current time
 * @returns the share left, from 0 to 1
 */
function shareLeft(login: string, now: number): number {
  return tightestWindow(login, now)?.left ?? 1
}

/**
 * Expands an exposed model into one candidate per login (#227), each knowing the choice it is
 * part of: in the configured order, or under `most-left` by the share each has left, most first,
 * ties keeping the configured order (#511).
 *
 * @param exposed - the exposed model, or an alias's target
 * @param strategy - `routing.logins.strategy`
 * @param now - the current time
 * @returns its logins in order, or the model alone when it has one login
 */
function perLogin(
  exposed: ExposedModel,
  strategy: LoginStrategy,
  now: number
): readonly ExposedModel[] {
  const { logins, reasoningEffort } = exposed
  if (logins === undefined) return [exposed]
  // A login's entry is the model's, not the alias target's: carry the target's effort (#230).
  const effort = reasoningEffort === undefined ? {} : { reasoningEffort }
  const ordered =
    strategy === 'most-left' ? byShareLeft(logins, (login) => login.login, now) : logins
  return ordered.map((login) => ({ ...login, logins, ...effort }))
}

/**
 * Orders logins by the share each has left, most first, as the `most-left` strategy tries them;
 * the Accounts views mark the first one with it too. `toSorted` is stable, so a tie keeps the
 * configured order.
 *
 * @typeParam Item - what is ordered: a model under a login, or a login's name
 * @param items - the logins, in the configured order
 * @param loginOf - the login's provider ID of an item
 * @param now - the current time
 * @returns the items, most left first
 */
export function byShareLeft<Item>(
  items: readonly Item[],
  loginOf: (item: Item) => string,
  now: number
): readonly Item[] {
  const left = new Map(
    items.map((candidate) => [loginOf(candidate), shareLeft(loginOf(candidate), now)])
  )
  return items.toSorted(
    (first, second) => (left.get(loginOf(second)) ?? 1) - (left.get(loginOf(first)) ?? 1)
  )
}

/**
 * Logs when the `most-left` strategy puts another login of a model first than at the model's
 * previous request (#511): once per change, not per request. Only the route's first model is
 * noted, the one the request calls unless it fails over, so the count of these lines is the
 * count of changes that took traffic.
 *
 * @param candidates - the planned candidates
 * @param now - the current time, for the shares logged
 */
function noteFirstLogin(candidates: readonly ExposedModel[], now: number): void {
  const [candidate] = candidates
  if (candidate?.logins !== undefined) {
    const previous = firstLogins.get(candidate.canonicalId)
    firstLogins.set(candidate.canonicalId, candidate.login)
    if (previous === undefined || previous === candidate.login) return
    chatLogger.info(
      'Most-left logins: {model} goes to {login} first ({left} left), not {previous} ({was} left)',
      {
        model: candidate.canonicalId,
        login: candidate.login,
        left: shareLeft(candidate.login, now),
        previous,
        was: shareLeft(previous, now)
      }
    )
  }
}

/**
 * Plans the models a request may run on: the resolved model alone, or an alias's chain, each
 * under every login that may serve it.
 *
 * @remarks
 * An image request skips the chain's text-only models when another one takes images; with none,
 * it keeps the whole chain. A per-request upstream key keeps the first target only, with no
 * fallback and no login expansion: the key is the client's own, so no login of the proxy's is
 * chosen.
 *
 * @param resolved - the exposed model or alias the request named
 * @param request - the validated request
 * @param upstreamApiKey - the `X-Switchboard-Upstream-Api-Key` value, or `undefined`
 * @param rules - `routing.logins.fallbackOn` and `routing.logins.strategy`
 * @returns the candidates, never empty, and the failures that move between them
 */
export function planRoute(
  resolved: ExposedModel,
  request: ChatCompletionRequest,
  upstreamApiKey: string | undefined,
  rules: LoginRules
): ChatRoute {
  const chain = resolved.route
  const [first] = chain === undefined ? [resolved] : chain.candidates
  if (upstreamApiKey !== undefined && first !== undefined) {
    if (chain !== undefined) {
      chatLogger.debug('No fallback for {alias}: the request carries its own upstream key', {
        alias: resolved.alias
      })
    }
    return { candidates: [first], fallbackOn: new Set(), loginFallbackOn: new Set() }
  }
  const now = Date.now()
  const route = planLogins(resolved, hasImage(request), rules, now)
  // A strategy switched away and back starts afresh, so its first line is a real change.
  if (rules.loginStrategy === 'most-left') noteFirstLogin(route.candidates, now)
  else firstLogins.clear()
  return route
}

/**
 * Plans the candidates of a request on the proxy's own logins: the resolved model or the alias's
 * chain, each under every login, with the chain's text-only models left out of an image request
 * when another model takes images. The route preview (#379) plans a text request with it.
 *
 * @param resolved - the exposed model or alias
 * @param images - whether the request carries an image
 * @param rules - `routing.logins.fallbackOn` and `routing.logins.strategy`
 * @param now - the current time, for the `most-left` strategy's shares
 * @returns the candidates, never empty, and the failures that move between them
 */
export function planLogins(
  resolved: ExposedModel,
  images: boolean,
  rules: LoginRules,
  now: number
): ChatRoute {
  const chain = resolved.route
  const targets = chain === undefined ? [resolved] : chain.candidates
  const imageCapable = targets.filter((candidate) => candidate.model.input.includes('image'))
  const skipTextOnly = images && imageCapable.length > 0
  if (skipTextOnly && imageCapable.length < targets.length) {
    chatLogger.debug('Skipping {skippedCount} text-only models of {alias} for an image request', {
      alias: resolved.alias,
      skippedCount: targets.length - imageCapable.length
    })
  }
  const strategy = rules.loginStrategy ?? 'order'
  return {
    candidates: (skipTextOnly ? imageCapable : targets).flatMap((target) =>
      perLogin(target, strategy, now)
    ),
    fallbackOn: new Set(chain?.fallbackOn ?? []),
    loginFallbackOn: new Set(rules.loginFallbackOn ?? [])
  }
}
