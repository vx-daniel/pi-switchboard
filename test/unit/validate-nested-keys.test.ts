/**
 * Unknown keys inside the objects of a chat request other than its messages: refused through the
 * route, before any model is looked up, so no agent dir is needed.
 */

import { describe, expect, test } from 'vite-plus/test'

import { postChatBody } from '../helpers'

const HTTP_UNPROCESSABLE = 422

describe('the chat route refuses', () => {
  // Catches a key beside the ones the proxy models dropped silently from an object it accepts
  // (constitution principle I): the client would think a `cache_control` on a tool or a llama.cpp
  // `schema` on `json_object` was honored. An extra key on a named `tool_choice`, a union of a
  // string and an object, must name the key too, not read as an invalid value.
  test.each([
    [
      'a tool',
      { tools: [{ type: 'function', function: { name: 'f' }, cache_control: {} }] },
      'tools[0].cache_control'
    ],
    [
      "a tool's function",
      { tools: [{ type: 'function', function: { name: 'f', extra: 1 } }] },
      'tools[0].function.extra'
    ],
    [
      'a named tool_choice',
      { tool_choice: { type: 'function', function: { name: 'f' }, extra: 1 } },
      'tool_choice.extra'
    ],
    [
      "a named tool_choice's function",
      { tool_choice: { type: 'function', function: { name: 'f', extra: 1 } } },
      'tool_choice.function.extra'
    ],
    [
      'a text response_format',
      { response_format: { type: 'text', extra: 1 } },
      'response_format.extra'
    ],
    [
      'a json_object response_format',
      { response_format: { type: 'json_object', schema: {} } },
      'response_format.schema'
    ],
    [
      'a json_schema response_format',
      { response_format: { type: 'json_schema', json_schema: { name: 'n' }, extra: 1 } },
      'response_format.extra'
    ],
    [
      "a response_format's json_schema",
      { response_format: { type: 'json_schema', json_schema: { name: 'n', extra: 1 } } },
      'response_format.json_schema.extra'
    ],
    ['stream_options', { stream_options: { extra: 1 } }, 'stream_options.extra'],
    [
      'a prediction',
      { prediction: { type: 'content', content: 'x', extra: 1 } },
      'prediction.extra'
    ],
    [
      "a prediction's part",
      { prediction: { type: 'content', content: [{ type: 'text', text: 'x', extra: 1 }] } },
      'prediction.content[0].extra'
    ],
    [
      'include_obfuscation: true',
      { stream_options: { include_obfuscation: true } },
      'stream_options.include_obfuscation'
    ]
  ])('an unsupported key in %s with a 422 at its path', async (_label, fields, param) => {
    const messages = [{ role: 'user', content: 'hi' }]
    expect(await postChatBody({ model: 'gpt-6.1-sol', messages, ...fields })).toMatchObject({
      status: HTTP_UNPROCESSABLE,
      param
    })
  })
})
