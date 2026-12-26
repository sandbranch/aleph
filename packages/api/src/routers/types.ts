// What the handler files share: the services they call and the request they get.

import type { makeBlockTree } from '../services/block-tree.js'
import type { makeHandles } from '../services/handles.js'
import type { makePublishedBlocks } from '../services/published-blocks.js'
import type { Signers } from '../services/signers.js'

/** What the handlers call, and the clock they read the time from, in milliseconds. */
export interface Services {
  names: ReturnType<typeof makeHandles>
  blocks: ReturnType<typeof makePublishedBlocks>
  tree: ReturnType<typeof makeBlockTree>
  signers: Signers
  clock: () => number
}

/** A request as a handler gets it: the path's names, the query and the body. */
export interface RouteRequest {
  params: Record<string, string>
  query: Record<string, string>
  body: unknown
}
