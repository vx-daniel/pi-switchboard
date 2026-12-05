/**
 * Retiring a listener another one replaces (#288, #429): it stops accepting, its requests in flight
 * finish, and no keep-alive connection goes on to carry new requests to it.
 *
 * @remarks
 * `server.close()` alone stops accepting and drops idle connections, but a connection busy at that
 * moment is kept alive after its answer, and a client that reuses it at once (as OpenAI's SDKs do)
 * goes on being served by the old app, with the old config, for as long as it keeps sending. So a
 * retirable listener answers a request that arrives after retirement with `Connection: close`, and
 * ends each connection after the answer it carries once retired: the client opens a new one, which
 * reaches the listener now in its place.
 *
 * @packageDocumentation
 */

import { Server } from 'node:http'

import type { ServerType } from '@hono/node-server'

/** The listeners retired: their connections end after the answer they carry. */
const retired = new WeakSet<ServerType>()

/**
 * Makes a listener retirable: once {@link retireServer} retires it, its connections end after the
 * answer they carry. Call it once the listener listens, before it serves a request.
 *
 * @param server - the listener `serve` returned
 */
export function endConnectionsOnceRetired(server: ServerType): void {
  // `serve` makes an HTTP/1.1 server unless told otherwise; only that has keep-alive connections.
  if (!(server instanceof Server)) return
  server.on('request', (request, response) => {
    if (retired.has(server)) response.setHeader('connection', 'close')
    const { socket } = request
    response.once('finish', () => {
      if (retired.has(server)) socket.end()
    })
  })
}

/**
 * Retires a listener: it stops accepting, its requests in flight finish, however long they take,
 * and its connections end after the answers they carry ({@link endConnectionsOnceRetired}).
 *
 * @param server - the listener
 */
export function retireServer(server: ServerType): void {
  retired.add(server)
  server.close()
}
