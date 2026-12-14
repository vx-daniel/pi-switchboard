/**
 * OpenAI's `reasoning_effort` values and pi's thinking levels, both ways, without loading pi.
 *
 * @remarks
 * "none" is pi's "off"; every other effort is the pi level of the same name. Model exposure, which
 * the pi extension loads inside pi's own process, needs these without a runtime import of pi
 * (#165): it is given pi's `getSupportedThinkingLevels` instead, applied to {@link effortView}.
 *
 * @packageDocumentation
 */

import type { Api, Model, ModelThinkingLevel, ThinkingLevelMap } from '@earendil-works/pi-ai'
import { REASONING_EFFORTS, type ReasoningEffort } from '@proxy/openai/schemas'

/**
 * Says whether pi's Bedrock Converse adapter sends `model` an effort only as the string its
 * `thinkingLevelMap` gives the level.
 *
 * @remarks
 * Mirrors pi-ai 1.10.0's `buildAdditionalModelRequestFields` (`api/bedrock-converse-stream.js`): a
 * reasoning model that is neither Claude (an ID or name with `anthropic.claude`,
 * `anthropic/claude`, or a name with `claude`) nor a GPT (`gpt-` in either) gets a flat
 * `reasoning_effort` only for a level its map names, and nothing otherwise. Ergo, Nova, Grok and
 * others have no map, so no effort reaches them at all (#422).
 *
 * @param model - the pi model
 * @returns whether its effort reaches the provider only through its map
 */
function effortOnlyByMap(model: Model<Api>): boolean {
  if (model.api !== 'bedrock-converse-stream' || !model.reasoning) return false
  const id = model.id.toLowerCase()
  const name = model.name.toLowerCase()
  const claude =
    id.includes('anthropic.claude') || id.includes('anthropic/claude') || name.includes('claude')
  const gpt = [id, name].some((label) => label.replace(/[\s_.:]+/gu, '-').includes('gpt-'))
  return !claude && !gpt
}

/**
 * The model as its reasoning effort reaches the provider (#422): for one whose effort pi sends only
 * through its `thinkingLevelMap`, a copy whose map leaves out (as `null`) every level pi would send
 * nothing for, so pi's `getSupportedThinkingLevels` and `clampThinkingLevel` list and pick only
 * levels that reach it. Any other model is returned as it is.
 *
 * @param model - the pi model
 * @returns the model to ask pi's level functions about; never sent to pi
 */
export function effortView(model: Model<Api>): Model<Api> {
  if (!effortOnlyByMap(model)) return model
  const map: ThinkingLevelMap = {}
  for (const level of Object.values(THINKING_LEVEL_BY_EFFORT)) {
    const sent = model.thinkingLevelMap?.[level]
    map[level] = typeof sent === 'string' ? sent : null
  }
  return { ...model, thinkingLevelMap: map }
}

/** The pi thinking level each OpenAI effort asks for. */
export const THINKING_LEVEL_BY_EFFORT: Readonly<Record<ReasoningEffort, ModelThinkingLevel>> = {
  none: 'off',
  minimal: 'minimal',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max'
}

/** The OpenAI effort each pi thinking level is reported as: the inverse of the map above. */
export const EFFORT_BY_THINKING_LEVEL: Readonly<Record<ModelThinkingLevel, ReasoningEffort>> = {
  off: 'none',
  minimal: 'minimal',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max'
}

/** pi's `getSupportedThinkingLevels`: the thinking levels a model runs at as asked. */
export type ThinkingLevelsOf = (model: Model<Api>) => readonly ModelThinkingLevel[]

/**
 * Lists the efforts a model runs at as asked, from its thinking levels.
 *
 * @param levels - the model's supported thinking levels (pi's `getSupportedThinkingLevels`)
 * @returns the efforts, lowest first
 */
export function effortsOfLevels(levels: readonly ModelThinkingLevel[]): ReasoningEffort[] {
  return REASONING_EFFORTS.filter((effort) => levels.includes(THINKING_LEVEL_BY_EFFORT[effort]))
}
