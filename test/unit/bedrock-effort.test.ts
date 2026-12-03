/**
 * Which reasoning efforts reach a model on pi's Bedrock Converse adapter (#422): a model that is
 * neither Claude nor GPT gets one only as its `thinkingLevelMap` names it. Where none reaches, the
 * proxy's default is neither applied nor reported, and a requested effort is dropped and reported
 * as not applied; a requested level that isn't mapped is clamped to one that is.
 */

import type { Api, Model } from '@earendil-works/pi-ai'
import type { ExposedModel } from '@proxy/openai/model-exposure'
import { supportedReasoningEfforts, thinkingLevelFor } from '@proxy/openai/reasoning-effort'
import type { ChatCompletionRequest } from '@proxy/openai/schemas'
import { answeredEffort, withCandidateEffort } from '@proxy/server/alias-effort'
import { describe, expect, test } from 'vite-plus/test'

import { exposed, makeModel } from '../helpers'

/**
 * Builds a reasoning model on the Converse API, exposed under its base login.
 *
 * @param id - the model ID
 * @param fields - extra fields, such as its `thinkingLevelMap` or `name`
 * @returns the exposed model
 */
function bedrock(id: string, fields: Partial<Model<Api>> = {}): ExposedModel {
  const model: Model<Api> = {
    ...makeModel('amazon-bedrock', id),
    api: 'bedrock-converse-stream',
    reasoning: true,
    ...fields
  }
  return { ...exposed('amazon-bedrock', id), model }
}

/** A request without `reasoning_effort`. */
const PLAIN: ChatCompletionRequest = { model: 'm', messages: [{ role: 'user', content: 'hi' }] }

describe('effort on Bedrock models pi sends it only through their map (#422)', () => {
  // Catches the mirror of pi's rule catching models pi does send effort to: Claude on Bedrock and
  // a GPT there take every level pi lists for them.
  test('leaves Claude and GPT on Bedrock as pi lists them', () => {
    expect({
      claude: supportedReasoningEfforts(bedrock('us.anthropic.claude-sonnet-5').model),
      gpt: supportedReasoningEfforts(bedrock('openai.gpt-oss-120b-1:0').model),
      ergo: supportedReasoningEfforts(bedrock('global.amazon.ergo-1.0').model)
    }).toEqual({
      claude: ['none', 'minimal', 'low', 'medium', 'high'],
      gpt: ['none', 'minimal', 'low', 'medium', 'high'],
      ergo: []
    })
  })

  // Catches the default reported as applied on a model it never reaches: x_pi would say medium
  // while Ergo runs at its own.
  test('applies and reports no default effort where none reaches', () => {
    const ergo = bedrock('global.amazon.ergo-1.0')
    expect({
      sent: withCandidateEffort(PLAIN, undefined, ergo, 'medium'),
      reported: answeredEffort(PLAIN, ergo, 'medium')
    }).toEqual({ sent: PLAIN, reported: undefined })
  })

  // Catches a requested effort kept on the request, or reported as applied: it is dropped
  // (constitution principle I lists it) and reported with `applied: null`.
  test('drops a requested effort where none reaches, and reports it as not applied', () => {
    const ergo = bedrock('global.amazon.ergo-1.0')
    const asked: ChatCompletionRequest = { ...PLAIN, reasoning_effort: 'high' }
    expect({
      sent: withCandidateEffort(asked, undefined, ergo, 'medium'),
      reported: answeredEffort(asked, ergo, 'medium')
    }).toEqual({ sent: PLAIN, reported: { requested: 'high', applied: null } })
  })

  // Catches a requested level pi would send nothing for being kept: GLM 5.3's map leaves `off`
  // out, so `none` must clamp up to the lowest level it names, not run unasked at its own.
  test('clamps an unmapped level to the nearest mapped one', () => {
    const glm = bedrock('global.zai.glm-5.3', {
      thinkingLevelMap: { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' }
    })
    expect({
      none: thinkingLevelFor(glm.model, 'none'),
      reported: answeredEffort({ ...PLAIN, reasoning_effort: 'none' }, glm, 'medium')
    }).toEqual({
      none: { level: 'low', clamped: true },
      reported: { requested: 'none', applied: 'low' }
    })
  })
})
