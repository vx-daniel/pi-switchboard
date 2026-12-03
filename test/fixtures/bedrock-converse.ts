/**
 * A Bedrock `ConverseStream` answer for the mock provider: AWS's binary event stream
 * (`application/vnd.amazon.eventstream`), which pi's Bedrock adapter reads through the AWS SDK.
 * Each event is one frame: its total and header lengths, their CRC32, the headers (`:event-type`,
 * `:message-type`, `:content-type`, each a string), the JSON payload, and the frame's CRC32.
 *
 * @packageDocumentation
 */

import type { ServerResponse } from 'node:http'
import { crc32 } from 'node:zlib'

import type { MockReply } from './mock-provider'

/** Bytes in the prelude: the total length and the headers' length, each a 32-bit integer. */
const PRELUDE_BYTES = 8
/** Bytes in a CRC32. */
const CRC_BYTES = 4
/** The header value type for a string, as the event stream encodes it. */
const STRING_HEADER_TYPE = 7
/** Bytes in a header value's length. */
const VALUE_LENGTH_BYTES = 2
/** HTTP 200. */
const HTTP_OK = 200

/**
 * Encodes one string header: its name's length and name, the string type, the value's length and
 * value.
 *
 * @param name - the header's name
 * @param value - its value
 * @returns the encoded header
 */
function stringHeader(name: string, value: string): Buffer {
  const nameBytes = Buffer.from(name)
  const valueBytes = Buffer.from(value)
  const valueLength = Buffer.alloc(VALUE_LENGTH_BYTES)
  valueLength.writeUInt16BE(valueBytes.length)
  return Buffer.concat([
    Buffer.from([nameBytes.length]),
    nameBytes,
    Buffer.from([STRING_HEADER_TYPE]),
    valueLength,
    valueBytes
  ])
}

/**
 * Encodes one event frame.
 *
 * @param eventType - the event's type (`messageStart`, `contentBlockDelta`, …)
 * @param payload - its JSON body
 * @returns the frame
 */
function eventFrame(eventType: string, payload: unknown): Buffer {
  const headers = Buffer.concat([
    stringHeader(':event-type', eventType),
    stringHeader(':message-type', 'event'),
    stringHeader(':content-type', 'application/json')
  ])
  const body = Buffer.from(JSON.stringify(payload))
  const total = PRELUDE_BYTES + CRC_BYTES + headers.length + body.length + CRC_BYTES
  const prelude = Buffer.alloc(PRELUDE_BYTES)
  prelude.writeUInt32BE(total, 0)
  prelude.writeUInt32BE(headers.length, CRC_BYTES)
  const preludeCrc = Buffer.alloc(CRC_BYTES)
  preludeCrc.writeUInt32BE(crc32(prelude))
  const message = Buffer.concat([prelude, preludeCrc, headers, body])
  const messageCrc = Buffer.alloc(CRC_BYTES)
  messageCrc.writeUInt32BE(crc32(message))
  return Buffer.concat([message, messageCrc])
}

/**
 * Answers a `ConverseStream` call with one text block and its end: the events Bedrock sends for a
 * short answer.
 *
 * @param text - the answer's text
 * @returns the reply
 */
export function converseText(text: string): MockReply {
  return (response: ServerResponse) => {
    response.writeHead(HTTP_OK, { 'content-type': 'application/vnd.amazon.eventstream' })
    response.end(
      Buffer.concat([
        eventFrame('messageStart', { role: 'assistant' }),
        eventFrame('contentBlockDelta', { contentBlockIndex: 0, delta: { text } }),
        eventFrame('contentBlockStop', { contentBlockIndex: 0 }),
        eventFrame('messageStop', { stopReason: 'end_turn' }),
        eventFrame('metadata', {
          usage: { inputTokens: 3, outputTokens: 1, totalTokens: 4 },
          metrics: { latencyMs: 1 }
        })
      ])
    )
  }
}
