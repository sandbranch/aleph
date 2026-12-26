// The routes of published blocks.

import { accept } from '../services/result.js'
import type { RouteRequest, Services } from './types.js'

/** The names of a block's path. */
type BlockAddress = Record<'author' | 'id', string>

/** The body of `TreeAnswer`, made by joining the stored documents, so that each is served as the bytes it was verified as. */
function treeBytes(documents: readonly Uint8Array[], truncated: boolean): Uint8Array {
  const listed = documents.flatMap((document, at) => (at === 0 ? [document] : [Buffer.from(','), document]))
  return Buffer.concat([Buffer.from('{"blocks":['), ...listed, Buffer.from(`],"truncated":${String(truncated)}}`)])
}

export function blockHandlers({ blocks, tree, clock }: Services) {
  return {
    writeBlocks: ({ body }: RouteRequest) => blocks.write(body, clock()),
    readBlock: ({ params }: RouteRequest) => {
      const { author, id } = params as BlockAddress
      return blocks.read(author, id)
    },
    readTree: ({ params, query }: RouteRequest) => {
      const { author, id } = params as BlockAddress
      const limit = query['limit']
      const found = tree.tree(author, id, limit === undefined ? undefined : Number(limit))
      return found.ok ? accept(treeBytes(found.value.documents, found.value.truncated)) : found
    },
    listBlocks: ({ params, query }: RouteRequest) => blocks.list((params as BlockAddress).author, query),
  }
}
