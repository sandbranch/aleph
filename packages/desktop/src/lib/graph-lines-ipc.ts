// What the Graph's lines are (docs/plans/graph-line-names.md): their calls to
// the main process, beside the bridge's others in `ipc.ts`, through its one
// `invoke`.

import type { GraphLineFilter, GraphLines, GraphLinesWhole } from '@aleph/shared'
import { invoke } from './ipc.js'

/** The fields and links of the lines at the edge slots asked, `GRAPH_LINES_MOST` at most. */
export async function graphLines(slots: readonly number[]): Promise<GraphLines> {
  return invoke<GraphLines>('graph_lines', { slots })
}

/** The lines read whole: the fields that draw one, and those the filter hides. */
export async function graphLinesWhole(filter: GraphLineFilter): Promise<GraphLinesWhole> {
  return invoke<GraphLinesWhole>('graph_lines_whole', { filter })
}
