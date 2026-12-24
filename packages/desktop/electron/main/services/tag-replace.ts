// Replacing a tag with another (TASKS.md, Properties & tags;
// docs/plans/tag-deletion.md, Replace with another tag): the delete's dialog
// offers it, and it merges as a rename does (Miguel's answers of 2026-10-08
// and 2026-10-18). One write, in one transaction, through the services each
// part already has; the receipt says what each part did, in the shapes the
// history's commands take, so the renderer records it as one undo step.
//
// What it does, in order:
// 1. Each block carrying `old` and lacking `next` takes `next`, its Template
//    and its fields with it, as adding a tag does.
// 2. A copy of `old`'s Template still as it was copied (its text its
//    source's, nothing of yours under it, in one place) goes to the Trash; an
//    edited one stays as the row's own, its template marks cleared.
// 3. A search node naming `old` names `next`, once.
// 4. A tag that extended `old` extends `next`, unless that is `next` itself
//    or would close a loop, which drops the link.
// 5. A link to `old`'s block, in a text or a field's value, points at
//    `next`'s, under `next`'s name.
// 6. The workspace's clippings tag, what Aleph used `old` for (its role,
//    CLAUDE.md rule 12: #place's, #page's), and a tag's default tag for its
//    children, move from `old` to `next`; `old`'s own default goes to `next`
//    unless `next` has one.
// 7. `old` is deleted as the delete does it: its block, Fields and Template
//    go, its carriers lose it, a field `next` doesn't bind keeps its values
//    as ad-hoc keys, and the boxes reconcile.

import type { Statement } from 'better-sqlite3'
import { formatOrgLink, type ClearedTemplateMark, type ReplacedTag, present, now as clockNow } from '@aleph/shared'
import { AppError, type Ctx } from './context.js'
import { rewriteFilterField } from './query-rewrite.js'
import { addTag, deleteTag } from './tag-edits.js'
import { updateBlock } from './block-edits.js'
import { getOrCreateTagBlock } from './tag-blocks.js'
import { rebindPropertyValueRef } from './block-properties.js'
import { getSearchQuery, setSearchQuery } from './search-queries.js'
import { setTagExtends } from './tag-extends.js'
import { liveTagIdOf, parentsOf, wouldCycle } from './tag-lineage.js'
import { getClippingsTag, setClippingsTag } from './tag-clippings.js'
import { setOwnTagRole } from './own-roles.js'
import { OWN_TAGS, type OwnTagRole } from '@aleph/shared'
import { getTagChildTag, setTagChildTag } from './tag-children.js'
import { trashBlock } from './trash.js'
import { fieldCount } from './node-places.js'

const live = 'id NOT IN (SELECT block_id FROM trash)'

export function replaceTag(ctx: Ctx, old: string, next: string): ReplacedTag {
  const { db } = ctx
  if (old === next) throw AppError.invalidInput('A tag can’t replace itself.')
  const oldId = liveTagIdOf(db, old)
  if (oldId === null) throw AppError.notFound(`#${old}`)

  let out = null as ReplacedTag | null
  db.transaction(() => {
    // `next` exists from here: a name typed in the picker makes the tag.
    const nextId = liveTagIdOf(db, next) ?? getOrCreateTagBlock(ctx, next)

    // 2, read first: the copies of `old`'s Template, as they stand before
    // `next`'s Template is seeded beside them.
    const copies = templateCopies(ctx, old)

    const added = carriersTakeNext(ctx, old, next)
    const { copiesTrashed, marksCleared } = settleTemplateCopies(ctx, copies)
    const queries = rewriteSearchNodes(ctx, old, next)
    const lineage = rewriteLineage(ctx, { old, oldId, next, nextId })
    const links = rewriteTextLinks(ctx, { oldId, next, nextId })
    const values = rebindValueRefs(ctx, { oldId, next, nextId })
    const { clippingsTag, ownRole, childTags } = moveMarks(ctx, oldId, nextId)

    // 7. The old tag goes.
    const deleted = deleteTag(ctx, old)
    out = { old, next, added, copiesTrashed, marksCleared, queries, lineage, links, values, clippingsTag, ownRole, childTags, deleted }
  })()
  ctx.requestOrgSync()
  return present(out)
}

interface TagPair {
  oldId: string
  next: string
  nextId: string
}

/** 1. The carriers take `next`. */
function carriersTakeNext(ctx: Ctx, old: string, next: string): ReplacedTag['added'] {
  const { db } = ctx
  const carriers = db.prepare('SELECT block_id FROM block_tags WHERE tag = ? AND implied = 0').pluck().all(old) as string[]
  const hasNext = db.prepare('SELECT 1 FROM block_tags WHERE block_id = ? AND tag = ? AND implied = 0').pluck()
  const added: ReplacedTag['added'] = []
  for (const blockId of carriers) {
    if (hasNext.get(blockId, next) !== undefined) continue
    added.push({ blockId, receipt: addTag(ctx, blockId, next) })
  }
  return added
}

/** 2. Unedited copies go; edited ones are the rows' own. */
function settleTemplateCopies(ctx: Ctx, copies: readonly TemplateCopy[]): { copiesTrashed: string[]; marksCleared: ClearedTemplateMark[] } {
  const copiesTrashed: string[] = []
  const marksCleared: ClearedTemplateMark[] = []
  for (const copy of copies) {
    if (copy.unedited) {
      trashBlock(ctx, copy.id)
      copiesTrashed.push(copy.id)
    } else {
      marksCleared.push(...clearTemplateMarks(ctx, copy.subtree))
    }
  }
  return { copiesTrashed, marksCleared }
}

/** 3. Search nodes. */
function rewriteSearchNodes(ctx: Ctx, old: string, next: string): ReplacedTag['queries'] {
  const queries: ReplacedTag['queries'] = []
  const rows = ctx.db.prepare('SELECT block_id FROM block_search_queries').pluck().all() as string[]
  for (const blockId of rows) {
    const before = getSearchQuery(ctx, blockId)
    if (before === null) continue
    const after = structuredClone(before)
    if (!rewriteFilterField(after, 'tag', 'tags', old, next)) continue
    dedupeTagLists(after)
    setSearchQuery(ctx, blockId, after)
    queries.push({ blockId, before, after })
  }
  return queries
}

/** 4. Lineage. */
function rewriteLineage(ctx: Ctx, tags: TagPair & { old: string }): ReplacedTag['lineage'] {
  const { db } = ctx
  const { old, oldId, next, nextId } = tags
  const lineage: ReplacedTag['lineage'] = []
  const extending = db.prepare('SELECT tag_id FROM tag_extends WHERE parent_id = ?').pluck().all(oldId) as string[]
  for (const tagId of extending) {
    const parents = parentsOf(db, tagId)
    const keep = tagId !== nextId && !wouldCycle(db, tagId, nextId)
    const changed = [...new Set(parents.flatMap((p) => (p === old ? (keep ? [next] : []) : [p])))]
    const r = setTagExtends(ctx, tagId, changed)
    lineage.push({ tagId, before: r.before, after: r.after, seeded: r.seeded, tasks: r.tasks })
  }
  return lineage
}

/** 5. Links in texts. */
function rewriteTextLinks(ctx: Ctx, tags: TagPair): ReplacedTag['links'] {
  const { oldId, next, nextId } = tags
  const links: ReplacedTag['links'] = []
  const linkTo = new RegExp(`\\[\\[id:${oldId}\\](?:\\[(?:[^\\]]|\\](?!\\]))*\\])?\\]`, 'g')
  const texts = ctx.db
    .prepare(
      "SELECT id, content, kind FROM blocks WHERE id IN (SELECT source_id FROM block_links WHERE target = ? AND kind = 'id' " +
        `AND source_kind = 'block') AND ${live}`,
    )
    .all(oldId) as Array<{ id: string; content: string; kind: ReplacedTag['links'][number]['kind'] }>
  for (const t of texts) {
    const after = t.content.replace(linkTo, formatOrgLink(nextId, next))
    if (after === t.content) continue
    updateBlock(ctx, t.id, after, null)
    links.push({ blockId: t.id, before: t.content, after, kind: t.kind })
  }
  return links
}

/** 5. Links in values. */
function rebindValueRefs(ctx: Ctx, tags: TagPair): ReplacedTag['values'] {
  const { oldId, next, nextId } = tags
  const values: ReplacedTag['values'] = []
  const refs = ctx.db.prepare('SELECT id, value FROM block_property_values WHERE ref_block_id = ?').all(oldId) as Array<{ id: string; value: string }>
  for (const v of refs) {
    rebindPropertyValueRef(ctx, v.id, nextId, next)
    values.push({ valueId: v.id, oldLabel: v.value, oldRefBlockId: oldId, newRefBlockId: nextId, newLabel: next })
  }
  return values
}

/** 6. Marks: the clippings tag, the own role and the default tag for children. */
function moveMarks(ctx: Ctx, oldId: string, nextId: string): Pick<ReplacedTag, 'clippingsTag' | 'ownRole' | 'childTags'> {
  const { db } = ctx
  const clippings = getClippingsTag(ctx)
  let clippingsTag: ReplacedTag['clippingsTag'] = null
  if (clippings?.tagId === oldId) {
    setClippingsTag(ctx, nextId)
    clippingsTag = { before: oldId, after: nextId }
  }
  const oldRole = db.prepare('SELECT role FROM blocks WHERE id = ?').pluck().get(oldId) as string | null | undefined
  let ownRole: ReplacedTag['ownRole'] = null
  if (oldRole != null && oldRole in OWN_TAGS) {
    const role = oldRole as OwnTagRole
    setOwnTagRole(ctx, role, nextId)
    ownRole = { role, before: oldId, after: nextId }
  }
  const childTags: ReplacedTag['childTags'] = []
  const takingOld = db.prepare('SELECT tag_id FROM tag_children WHERE child_id = ?').pluck().all(oldId) as string[]
  for (const tagId of takingOld) {
    if (tagId === oldId) continue
    setTagChildTag(ctx, tagId, nextId)
    childTags.push({ tagId, before: oldId, after: nextId })
  }
  const ownChild = getTagChildTag(ctx, oldId)
  if (ownChild !== null && ownChild.tagId !== nextId && getTagChildTag(ctx, nextId) === null) {
    setTagChildTag(ctx, nextId, ownChild.tagId)
    childTags.push({ tagId: nextId, before: null, after: ownChild.tagId })
  }
  return { clippingsTag, ownRole, childTags }
}

interface TemplateCopy {
  id: string
  /** The copy and the copies under it, for their marks. */
  subtree: string[]
  /** Still as it was copied: it may go with the tag. */
  unedited: boolean
}

interface CopyReads {
  byId: Map<string, { id: string; content: string; source: string | null }>
  parentsOfBlock: Statement
  childrenOf: Statement
  sourceText: Statement
  trashed: Statement
}

/** One copy's subtree, and whether every row in it is still as it was copied. */
function walkCopy(db: Ctx['db'], reads: CopyReads, copy: { id: string }, parents: string[]): TemplateCopy {
  const { byId, parentsOfBlock, childrenOf, sourceText, trashed } = reads
  const subtree: string[] = []
  let unedited = parents.length === 1
  const frontier = [copy.id]
  const seen = new Set<string>()
  while (frontier.length > 0) {
    const id = present(frontier.pop())
    if (seen.has(id)) continue
    seen.add(id)
    const c = byId.get(id)
    if (c === undefined) {
      // A row of yours under the copy.
      if (trashed.get(id) === undefined) unedited = false
      continue
    }
    subtree.push(id)
    if (c.source === null || sourceText.get(c.source) !== c.content) unedited = false
    if (id !== copy.id && (parentsOfBlock.all(id) as string[]).length > 1) unedited = false
    if (fieldCount(db, id) > 0) unedited = false
    frontier.push(...(childrenOf.all(id) as string[]))
  }
  return { id: copy.id, subtree, unedited }
}

/**
 * The copies of `tag`'s Template on its carriers: each copy at the top of a
 * copied subtree, with the copies under it. Unedited, as a cascade from a
 * Template treats a copy (`cascadeTrashTemplateCopies`): every copy in it
 * still holds its source's text, none holds a row of yours, and none has a
 * second place or a value pointing at it.
 */
function templateCopies(ctx: Ctx, tag: string): TemplateCopy[] {
  const { db } = ctx
  const copies = db.prepare(`SELECT id, content, template_source_id AS source FROM blocks WHERE template_tag = ? AND ${live}`).all(tag) as Array<{
    id: string
    content: string
    source: string | null
  }>
  if (copies.length === 0) return []
  const isCopy = new Set(copies.map((c) => c.id))
  const reads: CopyReads = {
    byId: new Map(copies.map((c) => [c.id, c])),
    parentsOfBlock: db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck(),
    childrenOf: db.prepare('SELECT block_id FROM placements WHERE parent_id = ?').pluck(),
    sourceText: db.prepare('SELECT content FROM blocks WHERE id = ?').pluck(),
    trashed: db.prepare('SELECT 1 FROM trash WHERE block_id = ?').pluck(),
  }

  const out: TemplateCopy[] = []
  for (const copy of copies) {
    const parents = reads.parentsOfBlock.all(copy.id) as string[]
    if (parents.some((p) => isCopy.has(p))) continue
    out.push(walkCopy(db, reads, copy, parents))
  }
  return out
}

/** Clear the template marks of `blockIds`, saying what they were. */
export function clearTemplateMarks(ctx: Ctx, blockIds: readonly string[]): ClearedTemplateMark[] {
  const read = ctx.db.prepare('SELECT template_tag AS tag, template_source_id AS sourceId FROM blocks WHERE id = ?')
  const clear = ctx.db.prepare('UPDATE blocks SET template_tag = NULL, template_source_id = NULL, updated_at = ? WHERE id = ?')
  const now = clockNow()
  const cleared: ClearedTemplateMark[] = []
  for (const blockId of blockIds) {
    const row = read.get(blockId) as { tag: string | null; sourceId: string | null } | undefined
    if (row?.tag === null || row === undefined) continue
    clear.run(now, blockId)
    cleared.push({ blockId, tag: row.tag, sourceId: row.sourceId })
  }
  ctx.requestOrgSync()
  return cleared
}

/** Put cleared template marks back: the undo of `clearTemplateMarks`. */
export function restoreTemplateMarks(ctx: Ctx, marks: readonly ClearedTemplateMark[]): void {
  const put = ctx.db.prepare('UPDATE blocks SET template_tag = ?, template_source_id = ?, updated_at = ? WHERE id = ?')
  const now = clockNow()
  for (const m of marks) put.run(m.tag, m.sourceId, now, m.blockId)
  ctx.requestOrgSync()
}

/** A tag clause that held both tags names the one left once. */
function dedupeTagLists(value: unknown): void {
  if (Array.isArray(value)) {
    for (const v of value) dedupeTagLists(v)
    return
  }
  if (typeof value !== 'object' || value === null) return
  const map = value as Record<string, unknown>
  if (map['kind'] === 'tag' && Array.isArray(map['tags'])) map['tags'] = [...new Set(map['tags'] as unknown[])]
  for (const key of Object.keys(map)) dedupeTagLists(map[key])
}
