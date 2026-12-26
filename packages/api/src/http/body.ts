// The body of a request, read as JSON and held to a number of bytes.

import type { IncomingMessage } from 'node:http'
import { accept, refuse, type ServiceResult } from '../services/result.js'

/** Text that isn't UTF-8 is refused, so that no character is quietly replaced in a document that is stored. */
const utf8 = new TextDecoder('utf-8', { fatal: true })

function parsed(chunks: readonly Buffer[]): ServiceResult<unknown> {
  try {
    return accept(JSON.parse(utf8.decode(Buffer.concat(chunks))))
  } catch {
    // why: the sender's own text is wrong, which `malformed` tells them. The error quotes the body, so it is not logged.
    return refuse('malformed')
  }
}

/**
 * The value `request` carries: `unsupported-media-type` unless it says it is JSON,
 * `too-large` as soon as more than `limit` bytes have arrived, after which nothing more is
 * read, and `malformed` when what arrived is not JSON.
 *
 * The connection of an oversized body is left paused for Node to close when it has been idle
 * a few seconds. Closing it with the answer would reach a sender still writing as a broken
 * pipe, before it had read why.
 */
export function readJsonBody(request: IncomingMessage, limit: number): Promise<ServiceResult<unknown>> {
  if (!(request.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
    return Promise.resolve(refuse('unsupported-media-type'))
  }
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let length = 0
    const take = (chunk: Buffer): void => {
      length += chunk.length
      if (length <= limit) {
        chunks.push(chunk)
        return
      }
      request.off('data', take)
      request.pause()
      resolve(refuse('too-large'))
    }
    request.on('data', take)
    request.once('end', () => {
      resolve(parsed(chunks))
    })
    // A sender who goes away mid-body leaves nothing to answer, and the wait has to end.
    request.once('error', () => {
      resolve(refuse('malformed'))
    })
  })
}
