// The routes of names and authors. The adapter has held each path to its route's shape, so a
// name or a key taken from it is one.

import type { PublicKeyHex } from '@aleph/shared'
import type { RouteRequest, Services } from './types.js'

export function handleHandlers({ names, clock }: Services) {
  return {
    resolveHandle: ({ params }: RouteRequest) => names.resolve((params as { name: string }).name),
    claimHandle: ({ params, body }: RouteRequest) => names.claim((params as { name: string }).name, body, clock()),
    readAuthor: ({ params }: RouteRequest) => names.author((params as { author: PublicKeyHex }).author),
    leave: ({ params, body }: RouteRequest) => names.leave((params as { author: PublicKeyHex }).author, body, clock()),
  }
}
