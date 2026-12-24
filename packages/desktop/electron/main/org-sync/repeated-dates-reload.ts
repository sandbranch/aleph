// The files a reload by file reads for a date typed in another one (backlog #1635, `repeated-dates.ts`).
import { DAYS_BLOCK_ID } from '@aleph/org'
import type { Database } from 'better-sqlite3'
import { findCalendarChild } from '../services/calendar-blocks.js'
import type { Read, ReadScope } from './reload-types.js'
import { dateIdAt, under, type Depth } from './repeated-dates.js'

/**
 * The files a reload by file has to read besides its own, for the dates its
 * text gained: a heading typed in one file may name a date the index holds
 * in another (a month typed in `calendar.org`, whose own file is
 * `calendar/2026-05.org`), and the two can be joined only when both are read.
 * A year that `joinFolder` makes from its months stands in both versions, and
 * asks for nothing.
 */
export function datesHeldElsewhere(db: Database, reads: ReadScope, a: Read, b: Read, own: ReadonlySet<string>): string[] {
  const need: string[] = []
  /** Each date of the text read, with its depth and the block the index holds the date in, whatever its id. */
  const inIndex = new Map<string, { depth: Depth; held: string | null }>([[DAYS_BLOCK_ID, { depth: 1, held: DAYS_BLOCK_ID }]])
  for (const step of a.tree) {
    if (step.kind !== 'block' || step.parentId === null || a.trashed.has(step.id)) continue
    const above = inIndex.get(step.parentId)
    if (above?.held === undefined || above.held === null || dateIdAt(above.depth, step.heading) === null) continue
    const held = own.has(step.id) ? findCalendarChild(db, above.held, above.depth, step.heading.content) : step.id
    const next = under(above.depth)
    if (next !== null) inIndex.set(step.id, { depth: next, held })
    if (held === null || b.byId.has(held)) continue
    const file = reads.where.headingFile(held)
    if (file !== null && (!reads.files.has(file) || reads.parts?.has(file) === true)) need.push(file)
  }
  return need
}
