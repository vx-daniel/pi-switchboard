/**
 * The Router page's dry run per alias (#441): every target and login of an alias in routing order,
 * each marked eligible or with the reason routing would skip it. It reads the walk the route
 * preview reads (`walkRoute`, `src/server/route-preview.ts`), so it cannot drift from routing: it
 * uses the same cooldown and reserve predicates as the dispatch, calls no provider and resolves no
 * credential.
 *
 * @remarks
 * A login a target names but `routing.logins.disabled` turns off is listed after the target's
 * enabled logins, as `disabled`: routing never calls it. A target the exposure leaves out is not
 * a login at all; its diagnostic is listed in `leftOut`.
 *
 * @packageDocumentation
 */

import type { FailureClass } from '@proxy/config/schema'
import type { ModelExposureResult } from '@proxy/openai/model-exposure'
import {
  type PreviewRules,
  untilSeconds,
  type WalkStep,
  walkRoute
} from '@proxy/server/route-preview'

/** Why a login is skipped: a failure's cooldown, a pause (#432), the reserve or a disabled login. */
export type DryRunReason = FailureClass | 'paused' | 'quota' | 'disabled'

/** One login of one target, as routing would meet it. */
export interface DryRunRow {
  /** The model's canonical ID. */
  readonly model: string
  /** The login it would be called under. */
  readonly login: string
  /** Whether routing would call it when it reached it. */
  readonly eligible: boolean
  /** Why it is skipped; `null` when it is eligible. */
  readonly reason: DryRunReason | null
  /** When its cooldown ends, in Unix seconds; `null` unless a cooldown or pause skips it. */
  readonly until: number | null
}

/** One of an alias's targets, in order, with each of its logins in routing order. */
export interface DryRunTarget {
  /** The target's place in the alias, from 0, among the exposed targets. */
  readonly position: number
  /** The model it resolves to now: the canonical ID, after a family's pin or newest member. */
  readonly model: string
  /** The effort it runs at, when the target sets one (#230). */
  readonly reasoningEffort: string | null
  /** Its logins in routing order: the enabled ones, then the disabled ones. */
  readonly rows: readonly DryRunRow[]
}

/** What a request naming the alias would do now, target by target (#441). */
export interface AliasDryRun {
  /** The alias, as named. */
  readonly alias: string
  /** The first login routing would call, or `null` when the alias is left out. */
  readonly next: { readonly model: string; readonly login: string } | null
  /** The exposed targets, in the alias's order. */
  readonly targets: readonly DryRunTarget[]
  /** Why a target of the alias is left out of the exposure, as the diagnostics say. */
  readonly leftOut: readonly string[]
}

/**
 * Turns one walk step into a row: eligible, or the skip routing makes there.
 *
 * @param step - the step, from `walkRoute`
 * @returns the row
 */
function rowOf(step: WalkStep): DryRunRow {
  const { candidate, cooldown, reserve } = step
  const model = candidate.canonicalId
  const login = candidate.login
  if (cooldown !== undefined) {
    return { model, login, eligible: false, reason: cooldown.reason, until: untilSeconds(cooldown) }
  }
  if (reserve !== undefined) return { model, login, eligible: false, reason: 'quota', until: null }
  return { model, login, eligible: true, reason: null, until: null }
}

/**
 * Builds the dry run of an alias: its exposed targets in order, each with its logins as routing
 * walks them, and the first login a request would call.
 *
 * @param exposure - the exposure now
 * @param alias - the alias, as named
 * @param rules - the reserve and the logins' fallback classes, as the config sets them
 * @param now - the current time, for cooldowns and reserves
 * @returns the dry run; with no exposed target, `next` is `null` and `leftOut` says why
 */
export function aliasDryRun(
  exposure: ModelExposureResult,
  alias: string,
  rules: PreviewRules,
  now: number
): AliasDryRun {
  const leftOut = exposure.aliasDiagnostics
    .filter((diagnostic) => diagnostic.alias === alias)
    .map((diagnostic) => diagnostic.message)
  const exposed = exposure.byAlias.get(alias)
  if (exposed === undefined) return { alias, next: null, targets: [], leftOut }
  const steps = [...walkRoute(exposed, rules, now)]
  const targets: DryRunTarget[] = []
  let cursor = 0
  for (const [position, target] of (exposed.route?.candidates ?? [exposed]).entries()) {
    // A target expands into one walk step per enabled login (`perLogin`, #227), in order.
    const span = steps.slice(cursor, cursor + (target.logins?.length ?? 1))
    cursor += span.length
    const disabled = (target.disabledLogins ?? []).map((login) => ({
      model: login.canonicalId,
      login: login.login,
      eligible: false,
      reason: 'disabled' as const,
      until: null
    }))
    targets.push({
      position,
      model: target.canonicalId,
      reasoningEffort: target.reasoningEffort ?? null,
      rows: [...span.map(rowOf), ...disabled]
    })
  }
  const first = steps.find((step) => step.cooldown === undefined && step.reserve === undefined)
  const next =
    first === undefined
      ? null
      : { model: first.candidate.canonicalId, login: first.candidate.login }
  return { alias, next, targets, leftOut }
}
