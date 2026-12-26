// A block gone that a text still links, made again as a load of the files
// makes it (its pass 5, `makeStub`): a node named by the label of the first
// link to it, filed in the Library (#1939). A load reads the links in the
// texts of blocks out of the trash, code blocks aside, takes only a link
// with a label, and takes the first in the order it reads the rows: the
// files' order, then the order within a row's text. The index holds its
// rows in the order they were made, and a row made after the files were read
// can stand first in them, so the session reads the files' order from the
// index (`LoadOrder`, backlog #1971), and the two name the node alike. The
// merge's follow-ups (`merge-upkeep.ts`) and Delete for good
// (`compactUnwritten`) make it so.

import type { Database } from 'better-sqlite3'
import { extractInlineLinks } from '@aleph/org'
import { CODE_KIND } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { makeStub } from './load.js'
import { LoadOrder } from './load-order.js'

/** The label of the first link to `target` a load reads, as the paragraph above says; undefined for none. */
function firstLinkLabel(db: Database, target: string): string | undefined {
  const texts = statement(
    db,
    `SELECT DISTINCT b.id, b.content FROM block_links l JOIN blocks b ON b.id = l.source_id
      WHERE l.target = ? AND l.kind = 'id' AND l.source_kind = 'block' AND (b.kind IS NULL OR b.kind != ?)
        AND b.id NOT IN (SELECT block_id FROM trash)
      ORDER BY b.rowid`,
  ).all(target, CODE_KIND) as Array<{ id: string; content: string }>
  const labels = new Map<string, string>()
  for (const { id, content } of texts) {
    const label = extractInlineLinks(content).find(([to]) => to === target)?.[1]
    if (label !== undefined) labels.set(id, label)
  }
  if (labels.size <= 1) return labels.values().next().value
  const [first] = new LoadOrder(db).sort([...labels.keys()])
  return first === undefined ? undefined : labels.get(first)
}

/**
 * The blocks gone that a text still links, made again: `ids` are blocks a
 * merge dropped or Delete for good took (`linked`: a text linking one), or
 * blocks a merge wrote (`linking`: a block gone its text links). One device
 * took a row away for good, as an undo takes a paste's rows, while the other
 * linked it; on one computer the undo sends a row a text links to the Trash
 * (`take-away.ts`). The stubs made.
 */
export function stubLinksToGone(db: Database, now: number, ids: readonly string[], as: 'linked' | 'linking'): string[] {
  const targets =
    as === 'linked'
      ? ids
      : (statement(
          db,
          `SELECT DISTINCT l.target FROM block_links l WHERE l.source_kind = 'block' AND l.kind = 'id' AND l.source_id IN (SELECT value FROM json_each(?))
             AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.id = l.target)`,
          { pluck: true },
        ).all(JSON.stringify(ids)) as string[])
  const exists = statement(db, 'SELECT 1 FROM blocks WHERE id = ?', { pluck: true })
  const made: string[] = []
  for (const id of targets) {
    if (exists.get(id) !== undefined) continue
    const label = firstLinkLabel(db, id)
    if (label !== undefined && makeStub(db, id, label, true, now)) made.push(id)
  }
  return made
}
