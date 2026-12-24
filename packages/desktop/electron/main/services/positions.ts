// Sibling position keys for the main process.
//
// Placements are ordered by a fractional-index TEXT key compared
// byte-wise. Several creators computed the next key with
// `MAX(CAST(position AS INTEGER))`, which reads every such key as 0 — so
// each new tag, container, option set and definition got the same key as
// the one before it, and their order was whatever SQLite returned.

import type { Database } from 'better-sqlite3'
import { indexToKey } from '@aleph/org'
import { generateKeyBetween } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { AppError } from './context.js'

function siblingCount(db: Database, parentId: string): number {
  return statement(db, 'SELECT COUNT(*) FROM placements WHERE parent_id = ?', { pluck: true }).get(parentId) as number
}

/** A key after every sibling under `parentId`. */
export function positionAfterLast(db: Database, parentId: string): string {
  const last = statement(db, 'SELECT MAX(position) FROM placements WHERE parent_id = ?', { pluck: true }).get(
    parentId,
  ) as string | null
  try {
    return generateKeyBetween(last, null)
  } catch {
    // why: a key fractional-indexing refuses to parse. Counting siblings still
    // lands after the loader's own keys, which are the common case.
    return indexToKey(siblingCount(db, parentId))
  }
}

/** A key before every sibling under `parentId`. */
export function positionBeforeFirst(db: Database, parentId: string): string {
  const first = statement(db, 'SELECT MIN(position) FROM placements WHERE parent_id = ?', { pluck: true })
    .get(parentId) as string | null
  try {
    return generateKeyBetween(null, first)
  } catch {
    // why: a key fractional-indexing refuses to parse; the row goes first.
    return indexToKey(0)
  }
}

/**
 * A key right after the sibling at `after` under `parentId`, before the next one the
 * index holds: the window's own key for the row can tie with a sibling its list
 * doesn't hold (backlog #1945). After the last row when none follows.
 */
function positionAfter(db: Database, parentId: string, after: string): string {
  const next = statement(db, 'SELECT MIN(position) FROM placements WHERE parent_id = ? AND position > ?', { pluck: true }).get(
    parentId,
    after,
  ) as string | null
  try {
    return generateKeyBetween(after, next)
  } catch {
    // why: a key fractional-indexing refuses to parse; the row goes last.
    return positionAfterLast(db, parentId)
  }
}

/**
 * A key right before the sibling at `before` under `parentId`, after the previous one the
 * index holds: the mirror of `positionAfter` (backlog #1945). Before the first row when none precedes.
 */
function positionBefore(db: Database, parentId: string, before: string): string {
  const prev = statement(db, 'SELECT MAX(position) FROM placements WHERE parent_id = ? AND position < ?', { pluck: true }).get(
    parentId,
    before,
  ) as string | null
  try {
    return generateKeyBetween(prev, before)
  } catch {
    // why: a key fractional-indexing refuses to parse; the row goes first.
    return positionBeforeFirst(db, parentId)
  }
}

/**
 * Refuses a position the key library can't read. A row placed at one breaks the
 * next key asked for under its parent: a phone's capture filed on that day threw,
 * and stayed unfiled (backlog #1982).
 */
export function assertOrderKey(position: string): void {
  try {
    generateKeyBetween(position, null)
  } catch {
    // why: the library throws exactly when `position` is not a key it reads; the caller hears that as bad input.
    throw AppError.invalidInput(`a row's position is not an order key: ${JSON.stringify(position)}`)
  }
}

/**
 * The position a new row takes: the one asked for, or, when the caller names the row it goes
 * after (`after`) or before (`before`) because its window holds no neighbour on that side, the key
 * between that row and the real neighbour (backlog #1945).
 */
export function neighbourPosition(db: Database, parentId: string | null, requested: string, named: { after?: string; before?: string }): string {
  if (parentId === null) return requested
  if (named.after !== undefined) return positionAfter(db, parentId, named.after)
  if (named.before !== undefined) return positionBefore(db, parentId, named.before)
  return requested
}
