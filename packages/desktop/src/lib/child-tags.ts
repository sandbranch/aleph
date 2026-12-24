// What a row made under a block takes (P4, docs/plans/p4-instant-row-move.md):
// the child tags of the block's tags (./tag-children.ts in the main
// process), with the box, fields and Template rows they give, as a row made
// there reads back (`made_under`), read ahead as the caret settles, beside
// its rows, and as the pointer or the caret comes to a page's + row. Enter, a
// paste, a Duplicate and the + row make their rows there at the key, dressed
// with it (`madeRow`); before its read, the main process's way.

import type { MadeUnder } from '@aleph/shared'
import type { Changes } from './land-changes.js'
import { localDataService } from '../services/local-data-service.js'

const known = new Map<string, MadeUnder | null>()

/** What a row made under `blockId` takes, as read; null for nothing, undefined before its read. */
export function madeUnderKnown(blockId: string): MadeUnder | null | undefined {
  return known.get(blockId)
}

/**
 * Read what a row made under each of `ids` takes, those not read yet: as the
 * caret settles (`caretSettledIn`), and as the pointer or the caret comes to
 * a page's + row, for the row it makes (`usePageAdd`, backlog #1885).
 */
export function readMadeUnder(ids: readonly string[]): void {
  const asked = [...new Set(ids)].filter((id) => !known.has(id))
  if (asked.length === 0) return
  localDataService.madeUnder(asked).then(
    (m) => { for (const id of asked) known.set(id, m[id] ?? null) },
    () => {},
  )
}

/** The caret's last settled row: its block and the block it is under, read again first when a tag change forgets the reads. */
let caretRow: readonly string[] = []

/** The caret settled in a row: what a row made under it, or beside it, takes is read, and the two are kept for the reread. */
export function caretSettledIn(ids: readonly string[]): void {
  caretRow = ids
  readMadeUnder(ids)
}

/** How many blocks a tag change reads again at once: the caret's row and the block it is under, then the latest others. */
const REREAD = 16

/**
 * A landing's changes: a tag added or taken off, or a tag's settings
 * changed, may change what a row made anywhere takes, and the reads go;
 * the caret's row and the block it is under are read again at once, then
 * the latest others, sixteen blocks in all, so the next Enter beside the
 * caret still paints at the key, where it would wait for the caret to settle
 * anew (the probe's paste after a tag, 2026-10-26). A change to the
 * block's fields, or to a tag or a Template's rows the read read, forgets
 * that read alone.
 */
export function forgetMadeUnder(changes: Pick<Changes, 'all' | 'tags' | 'tagNames' | 'globals' | 'lists' | 'blocks' | 'fields'>): void {
  if (changes.all || changes.tags.size > 0 || changes.tagNames.size > 0 || changes.globals.size > 0) {
    // The caret's row and the block it is under first, then the latest
    // others, newest first, as many as before: an Enter where the caret
    // stands stays at the key however many rows it has settled in (backlog #86).
    const latest = [...new Set([...caretRow, ...[...known.keys()].reverse()])].slice(0, REREAD)
    known.clear()
    readMadeUnder(latest)
    return
  }
  const stale: string[] = []
  for (const [id, under] of known) {
    if (under === null) continue
    if (changes.fields.has(id) || under.reads.some((r) => changes.lists.has(r) || changes.blocks.has(r) || changes.fields.has(r))) stale.push(id)
  }
  if (stale.length === 0) return
  for (const id of stale) known.delete(id)
  readMadeUnder(stale)
}
