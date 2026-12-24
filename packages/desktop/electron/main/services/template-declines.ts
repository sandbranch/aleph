// A Template row you take out of a node stays out of it
// (docs/plans/template-rows-you-delete.md). A tag's Template rows are copied
// onto every node the tag is on (`broadcastTemplate`), and each full load
// gives a node the copies it lacks. A node keeps the rows whose copies you
// deleted or moved out of it (`block_template_declines`, `:TEMPLATE_DELETED:`
// in its drawer), and the copying leaves them out.
//
// Recorded by your gestures alone: a row's delete (`deleteRendering`, and the
// rows a selection's Delete redoes), a connected app's delete, and a move
// out of the node. Aleph's own upkeep (an undo taking away what it made, a
// tag replaced, a Template row deleted at its source) records nothing.
// Undo, Restore from the Trash and a move back take the record away, and a
// tag put on afresh gives the node its rows again.

import type { Database } from 'better-sqlite3'
import { TEMPLATE_KIND, now as clockNow } from '@aleph/shared'
import { statement } from '../db/statements.js'
import type { Ctx } from './context.js'
import { lineageOf, liveTagIdOf, tagsAtOrBelow } from './tag-lineage.js'

/** The Template row a block is a copy of, and the tag it came with; null for a block that is no copy. */
function copyOf(db: Database, blockId: string): { source: string; tag: string } | null {
  const r = statement(db, 'SELECT template_tag, template_source_id FROM blocks WHERE id = ?').get(blockId) as
    | { template_tag: string | null; template_source_id: string | null }
    | undefined
  if (r === undefined || r.template_source_id === null || r.template_tag === null || r.template_tag === '') return null
  return { source: r.template_source_id, tag: r.template_tag }
}

/**
 * The node a copy of `tag`'s Template rows belongs to, from `from` up: the
 * nearest block at or above it that carries the tag or a tag that extends it,
 * as its own or from its Calendar level, whose days draw the rows and hold
 * the copies your gestures make (./drawn-template.ts).
 */
function templateTargetOf(db: Database, tag: string, from: string | null): string | null {
  if (from === null) return null
  return (
    (statement(
      db,
      'WITH RECURSIVE up(id, depth) AS (SELECT @from, 0 ' +
        'UNION ALL SELECT p.parent_id, up.depth + 1 FROM placements p JOIN up ON p.block_id = up.id ' +
        'WHERE p.parent_id IS NOT NULL AND up.depth < 64) ' +
        'SELECT up.id FROM up WHERE EXISTS (SELECT 1 FROM block_tags t WHERE t.block_id = up.id ' +
        'AND t.tag IN (SELECT value FROM json_each(@tags))) ORDER BY up.depth LIMIT 1',
      { pluck: true },
    ).get({ from, tags: JSON.stringify(tagsAtOrBelow(db, tag)) }) as string | undefined) ?? null
  )
}

function decline(db: Database, target: string, source: string): void {
  statement(
    db,
    'INSERT OR IGNORE INTO block_template_declines (block_id, source_id, created_at) ' +
      'SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM blocks WHERE id = ?)',
  ).run(target, source, clockNow(), source)
}

function undecline(db: Database, target: string, source: string): void {
  statement(db, 'DELETE FROM block_template_declines WHERE block_id = ? AND source_id = ?').run(target, source)
}

/** The parents a block stands under, before it goes. */
function parentsOf(db: Database, blockId: string): string[] {
  return statement(db, 'SELECT parent_id FROM placements WHERE block_id = ? AND parent_id IS NOT NULL', { pluck: true }).all(blockId) as string[]
}

/** A copy's source, and the node each of its parents gives it to (`templateTargetOf`); null for a block that is no copy. */
function copyTargets(db: Database, blockId: string): { source: string; targets: string[] } | null {
  const copy = copyOf(db, blockId)
  if (copy === null) return null
  const targets = parentsOf(db, blockId).flatMap((parent) => templateTargetOf(db, copy.tag, parent) ?? [])
  return { source: copy.source, targets }
}

/** A copy you delete: the node it came with keeps its row out. Before the delete, while it stands there. */
export function noteCopyTakenOut(ctx: Ctx, blockId: string): void {
  const copy = copyTargets(ctx.db, blockId)
  if (copy === null) return
  for (const target of copy.targets) decline(ctx.db, target, copy.source)
}

/** Whether a node the copy stands under keeps its row out: a copy you took out of it. */
export function isCopyDeclined(ctx: Ctx, blockId: string): boolean {
  const copy = copyTargets(ctx.db, blockId)
  if (copy === null) return false
  const declined = statement(ctx.db, 'SELECT 1 FROM block_template_declines WHERE block_id = ? AND source_id = ?')
  return copy.targets.some((target) => declined.get(target, copy.source) !== undefined)
}

/** A copy back where it stood, by an undo or a restore: the node takes its row again. */
export function noteCopyBroughtBack(ctx: Ctx, blockId: string): void {
  const copy = copyTargets(ctx.db, blockId)
  if (copy === null) return
  for (const target of copy.targets) undecline(ctx.db, target, copy.source)
}

/**
 * A copy moved from under `from` to under `to`: out of the node it came
 * with, the node keeps its row out; into a node of its tag, that node takes
 * its row again.
 */
export function noteCopyMoved(ctx: Ctx, blockId: string, from: string | null, to: string | null): void {
  const copy = copyOf(ctx.db, blockId)
  if (copy === null) return
  const was = templateTargetOf(ctx.db, copy.tag, from)
  const now = templateTargetOf(ctx.db, copy.tag, to)
  if (was !== null && was !== now) decline(ctx.db, was, copy.source)
  if (now !== null) undecline(ctx.db, now, copy.source)
}

/** The rows of the Templates `tags` bring, at every depth. */
function templateRows(db: Database, tags: Iterable<string>): string[] {
  const containers: string[] = []
  for (const tag of tags) {
    const tagId = liveTagIdOf(db, tag)
    if (tagId === null) continue
    const container = statement(
      db,
      'SELECT b.id FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? AND b.kind = ? ' +
        'AND b.id NOT IN (SELECT block_id FROM trash)',
      { pluck: true },
    ).get(tagId, TEMPLATE_KIND) as string | undefined
    if (container !== undefined) containers.push(container)
  }
  if (containers.length === 0) return []
  return statement(
    db,
    'WITH RECURSIVE under(id) AS (SELECT block_id FROM placements WHERE parent_id IN (SELECT value FROM json_each(?)) ' +
      'UNION SELECT p.block_id FROM placements p JOIN under ON p.parent_id = under.id) SELECT id FROM under',
    { pluck: true },
  ).all(JSON.stringify(containers)) as string[]
}

/**
 * A tag put on `blockId` afresh gives it every row of the Templates it
 * brings: the rows the block kept out of them come back, save those of a
 * tag it carries already, through another. `others` are the block's tags
 * before this one. Returns the rows it took off the record, for the undo.
 */
export function undeclineForTag(ctx: Ctx, blockId: string, tag: string, others: readonly string[]): string[] {
  const db = ctx.db
  const kept = new Set<string>()
  for (const other of others) for (const { tag: t } of lineageOf(db, other)) kept.add(t)
  const fresh = lineageOf(db, tag).map(l => l.tag).filter(t => !kept.has(t))
  const rows = templateRows(db, fresh)
  if (rows.length === 0) return []
  const cleared = statement(
    db,
    'SELECT source_id FROM block_template_declines WHERE block_id = ? AND source_id IN (SELECT value FROM json_each(?)) ' +
      'ORDER BY created_at, rowid',
    { pluck: true },
  ).all(blockId, JSON.stringify(rows)) as string[]
  for (const source of cleared) undecline(db, blockId, source)
  return cleared
}

/** The rows a tag's undo puts back on the record, as they were before it came on. */
export function restoreTemplateDeclines(ctx: Ctx, blockId: string, sources: readonly string[]): void {
  for (const source of sources) decline(ctx.db, blockId, source)
  ctx.requestOrgSync()
}

/** Whether `blockId` keeps out any row under the Template container `template`. */
export function declinesUnder(db: Database, blockId: string, template: string): boolean {
  return (
    statement(
      db,
      'WITH RECURSIVE under(id) AS (SELECT block_id FROM placements WHERE parent_id = ? ' +
        'UNION SELECT p.block_id FROM placements p JOIN under ON p.parent_id = under.id) ' +
        'SELECT EXISTS (SELECT 1 FROM block_template_declines WHERE block_id = ? AND source_id IN (SELECT id FROM under))',
      { pluck: true },
    ).get(template, blockId) === 1
  )
}

/** The rows each of `targets` keeps out, for the broadcast. */
export function declinedBy(db: Database, targets: readonly string[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  if (targets.length === 0) return out
  for (const r of statement(
    db,
    'SELECT block_id, source_id FROM block_template_declines WHERE block_id IN (SELECT value FROM json_each(?))',
  ).all(JSON.stringify(targets)) as Array<{ block_id: string; source_id: string }>) {
    const set = out.get(r.block_id)
    if (set) set.add(r.source_id)
    else out.set(r.block_id, new Set([r.source_id]))
  }
  return out
}
