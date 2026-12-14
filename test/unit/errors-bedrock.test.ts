/**
 * Bedrock failures as pi 1.10's adapter reports them: a message with no status ("Throttling error:
 * Too many tokens, …"), the HTTP status recorded beside it in a `bedrock_response_failure`
 * diagnostic.
 */

import type { AssistantMessage } from '@earendil-works/pi-ai'
import { mapFailedCall } from '@proxy/server/errors'
import { describe, expect, test } from 'vite-plus/test'

/**
 * Builds pi's final message for a Bedrock call that failed with this text, its status recorded
 * only beside it, as pi's Bedrock adapter does.
 *
 * @param errorMessage - the error text pi recorded, which carries no status
 * @param status - the HTTP status pi recorded beside it
 * @returns a `bedrock-converse-stream` assistant message with `stopReason: 'error'`, no content
 *   and zero usage
 */
function failedBedrockCall(errorMessage: string, status: number): AssistantMessage {
  return {
    role: 'assistant',
    content: [],
    api: 'bedrock-converse-stream',
    provider: 'amazon-bedrock',
    model: 'global.amazon.ergo-1.0',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
    },
    stopReason: 'error',
    errorMessage,
    timestamp: 0,
    diagnostics: [
      {
        type: 'bedrock_response_failure',
        timestamp: 0,
        details: { status, errorCode: 'ThrottlingException', requestId: 'req-1' }
      }
    ]
  }
}

describe('mapFailedCall on Bedrock', () => {
  // Catches the status pi's Bedrock adapter records beside its message going unread: these
  // messages report none, and their words alone map to the generic 502.
  test.each([
    ['429', 'Model stream error: please slow down', 429, { status: 429, code: 'rate_limit' }],
    [
      '503',
      'Internal server error: try again later',
      503,
      { status: 503, code: 'provider_unavailable' }
    ]
  ])('reads a %s from the status pi records', (_case, errorMessage, status, expected) => {
    const mapped = mapFailedCall(failedBedrockCall(errorMessage, status))

    expect({ status: mapped.status, code: mapped.body.error.code }).toEqual(expected)
  })
})
