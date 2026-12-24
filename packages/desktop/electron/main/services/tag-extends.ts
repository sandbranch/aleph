// Tag inheritance (T7, docs/plans/t7-tag-inheritance.md): the writes, and the
// reads the renderer makes of them.
//
// A tag's `◦ Extends` row sets the tags it extends. The change reaches every
// block carrying the tag or a tag below it at once: the new parents' fields
// as the blocks are read (./tag-fields.ts), and their Templates as copies,
// the way adding a Template row reaches every tagged block. A parent taken
// away takes its fields with it and leaves its template copies, as removing
// a tag does.

import type { InheritedTagField, SetTagExtendsResult, TagExtends } from '@aleph/shared'
import { TAGS_BLOCK_ID, TEMPLATE_KIND } from '@aleph/org'
import { AppError, type Ctx } from './context.js'
import { getTagContainer, seedLineageTemplates } from './tag-blocks.js'
import {
  blocksAtOrBelow,
  inheritedTagFields,
  lineageOf,
  liveTagIdOf,
  parentsOf,
  tagsAtOrBelow,
  wouldCycle,
} from './tag-lineage.js'
import { anyTagTask, makesTaskNow, reconcileBoxes } from './tag-tasks.js'
import { now as clockNow } from '@aleph/shared/clock'

/** The live tag block called `name`, or null. */
function liveTagId(ctx: Ctx, name: string): string | null {
  const row = ctx.db
    .prepare(
      'SELECT b.id AS id FROM placements p JOIN blocks b ON b.id = p.block_id ' +
        'WHERE p.parent_id = ? AND b.content = ? AND b.id NOT IN (SELECT block_id FROM trash)',
    )
    .get(TAGS_BLOCK_ID, name) as { id: string } | undefined
  return row?.id ?? null
}

function liveTagName(ctx: Ctx, tagId: string): string {
  const row = ctx.db
    .prepare(
      'SELECT b.content AS name FROM placements p JOIN blocks b ON b.id = p.block_id ' +
        "WHERE p.parent_id = ? AND b.id = ? AND b.content != '' AND b.id NOT IN (SELECT block_id FROM trash)",
    )
    .get(TAGS_BLOCK_ID, tagId) as { name: string } | undefined
  if (row === undefined) throw AppError.notFound(tagId)
  return row.name
}

/** Whether the live tag called `tag` has a `Template` container to seed from. */
function hasTemplate(ctx: Ctx, tag: string): boolean {
  const id = liveTagIdOf(ctx.db, tag)
  return id !== null && getTagContainer(ctx, id, TEMPLATE_KIND) !== null
}

/** The tags `tagId` extends, in its order, and the tags below it. */
export function getTagExtends(ctx: Ctx, tagId: string): TagExtends {
  const tag = liveTagName(ctx, tagId)
  return { parents: parentsOf(ctx.db, tagId), below: tagsAtOrBelow(ctx.db, tag).filter(t => t !== tag) }
}

/** The fields `tag` has through the tags it extends, in its page's order. */
export function getInheritedTagFields(ctx: Ctx, tag: string): InheritedTagField[] {
  return inheritedTagFields(ctx.db, tag)
}

/**
 * Make `tagId` extend exactly `parents`, by name, in that order. A name
 * given twice counts once. Refused: a name with no live tag, the tag itself,
 * and a tag below it, which would close a cycle; nothing changes then.
 */
export function setTagExtends(ctx: Ctx, tagId: string, parents: string[]): SetTagExtendsResult {
  const { db } = ctx
  const now = clockNow()
  const tag = liveTagName(ctx, tagId)
  const before = parentsOf(db, tagId)

  const ids: string[] = []
  const after: string[] = []
  for (const name of parents) {
    const id = liveTagId(ctx, name)
    if (id === null) throw AppError.invalidInput(`No tag called "${name}".`)
    if (ids.includes(id)) continue
    if (wouldCycle(db, tagId, id)) {
      throw AppError.invalidInput(`#${tag} can't extend #${name}: #${name} is #${tag} or extends it.`)
    }
    ids.push(id)
    after.push(name)
  }

  let seeded: string[] = []
  let tasks: SetTagExtendsResult['tasks'] = { before: null, after: null, boxes: [], fields: [] }
  db.transaction(() => {
    // Read only when some tag sets tasks: with none, the change makes and
    // unmakes no task, and nothing is asked of each block.
    const was = anyTagTask(db) ? makesTaskNow(db, blocksAtOrBelow(db, tag)) : new Map<string, boolean>()
    db.prepare('DELETE FROM tag_extends WHERE tag_id = ?').run(tagId)
    const insert = db.prepare('INSERT INTO tag_extends (tag_id, parent_id, position) VALUES (?, ?, ?)')
    ids.forEach((id, i) => insert.run(tagId, id, i))
    db.prepare('UPDATE blocks SET updated_at = ? WHERE id = ?').run(now, tagId)

    // Every block carrying the tag or a tag below it follows at once. Each
    // tag it carries from here down seeds the Templates its lineage now has;
    // a source tag already seeded on a block seeds nothing twice. Its fields
    // follow as the blocks are read (./tag-fields.ts), so with no Template
    // anywhere up those lineages nothing is asked of each block.
    const below = tagsAtOrBelow(db, tag)
    if (below.some(t => lineageOf(db, t).some(l => hasTemplate(ctx, l.tag)))) {
      const reached = new Set(below)
      const tagsOf = db.prepare('SELECT tag FROM block_tags WHERE block_id = ?').pluck()
      for (const blockId of blocksAtOrBelow(db, tag)) {
        for (const t of tagsOf.all(blockId) as string[]) {
          if (reached.has(t)) seeded.push(...seedLineageTemplates(ctx, blockId, t, now))
        }
      }
    }
    // A parent that makes tasks gives its boxes; one taken away takes them (T9).
    tasks = { before: null, after: null, ...reconcileBoxes(db, was, now) }
  })()
  seeded = [...new Set(seeded)]

  ctx.requestOrgSync()
  return { before, after, seeded, tasks }
}
