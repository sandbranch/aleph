// What the Graph's lines are (docs/plans/graph-line-names.md), read from the
// kept graph for the lines a window lights or shows close up, and whole for
// the card's filter. Reads alone, so nothing here goes on the undo history.

import type { GraphLineFilter, GraphLines, GraphLinesWhole } from '@aleph/shared'
import * as ipc from '../lib/graph-lines-ipc.js'

export const graphLineService = {
  /** The fields and links of the lines at the edge slots asked, `GRAPH_LINES_MOST` at most. */
  lines: (slots: readonly number[]): Promise<GraphLines> => ipc.graphLines(slots),
  /** The lines read whole: the fields that draw one, and those the filter hides. */
  whole: (filter: GraphLineFilter): Promise<GraphLinesWhole> => ipc.graphLinesWhole(filter),
}
