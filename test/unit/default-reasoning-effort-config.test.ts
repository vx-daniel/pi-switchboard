/**
 * Where the proxy's `defaultReasoningEffort` (#397) comes from: `--default-reasoning-effort` over
 * `PI_SWITCHBOARD_DEFAULT_REASONING_EFFORT` over `defaultReasoningEffort` in the config file over
 * `medium`, and what an invalid value in the file or the environment does.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resetSync } from '@logtape/logtape'
import { loadConfig } from '@proxy/config/env'
import { normalizeConfig } from '@proxy/config/schema'
import { configureLogging } from '@proxy/logging'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

import { writeProxyConfig } from '../fixtures/agent-dir'

const ENV_NAME = 'PI_SWITCHBOARD_DEFAULT_REASONING_EFFORT'

let agentDir = ''
let lines: string[] = []

beforeEach(() => {
  agentDir = mkdtempSync(join(tmpdir(), 'pi-proxy-default-effort-'))
  vi.stubEnv('PI_SWITCHBOARD_AGENT_DIR', agentDir)
  vi.stubEnv(ENV_NAME, undefined)
  lines = []
  configureLogging({ level: 'warning', format: 'json', write: (line) => lines.push(line) })
})

afterEach(() => {
  vi.unstubAllEnvs()
  resetSync()
  rmSync(agentDir, { recursive: true, force: true })
})

describe('default reasoning effort precedence', () => {
  // Catches the default ignored: a proxy with no file, env or flag must run reasoning models at
  // OpenAI's own default, medium (#397).
  test('defaults to medium with no file, env or flag', () => {
    expect(loadConfig().defaultReasoningEffort).toBe('medium')
  })

  // Catches the config file's value lost in favour of the default.
  test('the config file sets it', () => {
    writeProxyConfig(agentDir, { defaultReasoningEffort: 'none' })
    expect(loadConfig().defaultReasoningEffort).toBe('none')
  })

  // Catches the environment ignored, or read after the file.
  test(`${ENV_NAME} overrides the config file`, () => {
    writeProxyConfig(agentDir, { defaultReasoningEffort: 'low' })
    vi.stubEnv(ENV_NAME, 'high')
    expect(loadConfig().defaultReasoningEffort).toBe('high')
  })

  // Catches the flag losing to the environment, which would ignore the operator's command line.
  test('the flag overrides the environment and the config file', () => {
    writeProxyConfig(agentDir, { defaultReasoningEffort: 'low' })
    vi.stubEnv(ENV_NAME, 'high')
    expect(loadConfig({ defaultReasoningEffort: 'xhigh' }).defaultReasoningEffort).toBe('xhigh')
  })
})

describe('an invalid value', () => {
  // Catches a typo in the environment silently changing the effort, or stopping the proxy: it is
  // ignored with a warning naming the variable, and the file's value is used.
  test('an invalid env var is ignored with a warning', () => {
    writeProxyConfig(agentDir, { defaultReasoningEffort: 'low' })
    vi.stubEnv(ENV_NAME, 'extreme')

    expect(loadConfig().defaultReasoningEffort).toBe('low')
    expect(lines.join('')).toContain(ENV_NAME)
  })

  // Catches an effort the schema does not name reaching the dispatch, where it would be sent to a
  // provider: the file's value is repaired to the default.
  test('an invalid config file value is repaired to medium', () => {
    expect(normalizeConfig({ defaultReasoningEffort: 'extreme' }).defaultReasoningEffort).toBe(
      'medium'
    )
  })
})
