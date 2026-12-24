// A row made last under a block, at the key (P4, docs/plans/p4-instant-row-move.md;
// backlog #1885): a page's + row, a letter typed on it, and a letter typed with
// nothing focused make their row from the rows the window shows, as Enter
// does (`splitEdit`), and land it in the key's commit.
import type { Block, BlockWithPlacement } from './types/block.js'
import type { CreateOp, MadeUnder } from './types/outline-edit.js'
import { isNoView } from './types/view.js'
import { keyBetween } from './outline-keys.js'
import { listKey, madeRow, takesUnder, type HiddenOf, type KeyEdit } from './outline-edits.js'

/**
 * A row made last under `parent`, at the key: an empty row after `last`, the
 * last row the window shows under it (a row a day draws from no block among
 * them, standing where its copy will), or the first row of a parent with
 * none (`last` null), dressed with what a row made under `parent` takes from
 * its tags (`under`, read ahead). Null when the window can't make it itself:
 * a parent of another kind or whose view places its rows, a last row the
 * window hasn't read (`last` undefined: a long list's end outside its
 * windows), no key after it, or a box the tags would tick.
 */
export function lastChildEdit(
  parent: Pick<Block, 'id' | 'kind' | 'view'>,
  last: BlockWithPlacement | null | undefined,
  made: { blockId: string; placementId: string; at: number },
  hidden?: HiddenOf,
  under: MadeUnder | null = null,
): KeyEdit | null {
  if (last === undefined || (parent.kind ?? null) !== null || !isNoView(parent.view)) return null
  const position = keyBetween(last?.placement.position ?? null, null, hidden?.(listKey(parent.id)))
  if (position === null) return null
  const op: CreateOp = {
    kind: 'create',
    blockId: made.blockId,
    placementId: made.placementId,
    parentId: parent.id,
    position,
    content: '',
    at: made.at,
    task: null,
  }
  if (!takesUnder(op, under)) return null
  // A parent with no rows lends its list, empty, for the row to land in.
  const lists = new Map<string, readonly BlockWithPlacement[]>(last === null ? [[listKey(parent.id), []]] : [])
  return { edit: { ops: [op] }, lists, rows: new Map([[op.placementId, madeRow(op, {}, under)]]) }
}
