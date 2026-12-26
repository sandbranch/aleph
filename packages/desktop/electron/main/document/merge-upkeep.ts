// The upkeep a merge needs (EA13b, docs/plans/ea13-devices-in-sync.md, §5),
// run by the computer that writes the files over what a take wrote, so two
// devices never make the same copy twice. Each gesture ran its follow-ups on
// its own device's state; the merge joins two states, and the follow-ups run
// again on the joined one, for what the take brought:
//
// - A tag given: its Template on the block, as `addTag` seeds it. A row added
//   to #book's Template on one device reaches a book tagged on the other.
// - A Template row made, or given its first text: its tag's Template
//   everywhere, as the row's first keystroke broadcasts it. A tag whose
//   lineage changed, the same, as `setTagExtends` does.
// - A Template row trashed: the trash's cascade over its copies, as
//   `trashBlock` runs it; and a copy new to this computer of a row in the
//   trash goes as the cascade would have taken it.
// - Two tags of one name, made or renamed on two devices before they met
//   (`renameTag` refuses a name in use, so none other makes them): one, the
//   first under Tags, which every device orders alike, taking the other's
//   fields, Template rows, settings and links.
// - A task box and the field it maps agree, by the box (T9), as the box's
//   gesture keeps them; a merge can keep one device's box and the other's
//   field.
// - A field bound to a tag on one device as the other put the tag in the
//   trash: the binding goes, as `deleteTag` takes a tag's bindings, which a
//   trashed tag's Fields keep for a restore.
// - A field hidden on a row (×) on one device as the other gave it a value:
//   the value shows, as a load reads a drawer that holds both.
// - The Library's filing (O7), a rule over a row's tags and places: one
//   device took a clone's second place away, unfiling it, as the other gave
//   it a third; the merge left it in two places and out of the Library.
// - A row stands somewhere (O7): one device took a row away for good, as an
//   undo takes a paste's rows, while the other made a row under it, and the
//   merge left the new row in no list, which the files can't write. The take
//   puts it in the Trash before this (`stranded.ts`, the user's answer of
//   2026-12-24, #1956); one it has no word of goes in the Library, as a row
//   that outlived its last place does (#1875).
// - A link names a node (O7): one device took a row away for good while the
//   other linked it, and the merge left the link naming a block gone. A load
//   of the files makes it again, a node named by the link's label, filed in
//   the Library, as Delete for good makes it (`compactUnwritten`), and the
//   computer that writes the files makes it so as it takes the merge
//   (`stubLinksToGone`, #1939), named by the link a load reads first (#1971).
// - A language and lines belong to a code block (C3), as a kind change
//   keeps them: a row made code in python, on lines, on one device as the
//   other made it a formula kept the formula with the language and the
//   lines, which the files can't write (#1848, #1874). The labels that follow
//   the row's name follow the line its text goes on, as they follow a kind
//   change (`relabelSince`, #1923): the take relabelled from the code's first
//   line, which a mention then kept as a label of its own.
//
// What a follow-up only adds where something is missing finds the rest done
// by the gesture itself. The load's other passes stay out: they mend what an
// edit outside Aleph leaves, and some act on a state you hold on purpose or
// while you type (a copy you removed, a row that is one link until its blur),
// which a pass at each take would undo on the other computer.

import type { Database } from 'better-sqlite3'
import { TEMPLATE_KIND } from '@aleph/org'
import { TAGS_BLOCK_ID } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { ensureTagContainers } from '../org-sync/load.js'
import { stubLinksToGone } from '../org-sync/links-to-gone.js'
import { syncTagTemplate } from '../services/tag-blocks.js'
import type { Ctx } from '../services/context.js'
import { settleNotCode } from '../services/code-blocks.js'
import { relabelSince } from '../services/labels.js'
import { blocksAtOrBelow, lineageOf } from '../services/tag-lineage.js'
import { joinTag } from '../services/tag-join.js'
import { reconcileTaskFieldsAtLoad } from '../services/tag-tasks.js'
import { fileUnplacedRows, reconcileBelow, reconcileLibraryFilingOf } from '../services/library-filing.js'
import { cascadeTrashTemplateCopies } from '../services/trash.js'
import { settleTrashHeld } from '../services/trash-held.js'

/** What a take wrote, as the follow-ups read it. */
export interface MergeTouched {
  /** The blocks whose rows it wrote, came or went. */
  blocks: Iterable<string>
  /** Those the index held no row of. */
  made: Iterable<string>
  /** Those it gave a tag. */
  tagged: Iterable<string>
  /** Those it gave a text where they had none. */
  filled: Iterable<string>
  /** Those it put in a list or took out of one. */
  placed: Iterable<string>
  /** The tags whose lineage it changed. */
  extended: Iterable<string>
  /** The blocks it put in the trash or took out. */
  trashed: Iterable<string>
  /** The tags whose bindings it wrote: each a tag's id, or `name:` and its name. */
  bound: Iterable<string>
}

/** How far up a parent chain the walks go: past it, a list placed inside itself. */
const DEPTH = 64

/** The ids a step of the follow-ups settles at most, and those it looks up, a statement each. */
const STEP_IDS = 200
const READ_IDS = 500

function* inParts<T>(all: readonly T[], size = STEP_IDS): Generator<T[], void, void> {
  for (let i = 0; i < all.length; i += size) yield all.slice(i, i + size)
}

/** `settle` over `ids` a step's part at a time, with a pause after each. */
function* inSteps(ids: readonly string[], settle: (part: string[]) => void): Generator<void, void, void> {
  for (const part of inParts(ids)) {
    settle(part)
    yield
  }
}

/** The follow-ups over what a take wrote, in one transaction. */
export function settleMerge(ctx: Ctx, now: number, touched: MergeTouched): void {
  ctx.db.transaction(() => {
    const steps = settleMergeSteps(ctx, now, touched)
    while (steps.next().done !== true) {
      // Each step, in this transaction.
    }
  })()
}

/**
 * The follow-ups as steps (EA15b part 7, docs/plans/ea15-the-budgets.md):
 * each `yield` is a place they may pause, about `STEP_IDS` ids on, in the
 * order they always ran. `settleMerge` drives them to their end in one
 * transaction; a take landing in slices drives a step a transaction, and a
 * stop between two leaves the take to apply again, whose follow-ups find
 * done what these did. A step yields with no statement's iterator open.
 */
export function* settleMergeSteps(ctx: Ctx, now: number, touched: MergeTouched): Generator<void, void, void> {
  const { db } = ctx
  const exists = statement(db, 'SELECT 1 FROM blocks WHERE id = ?', { pluck: true })
  // Each list's ids the index holds, read as the follow-ups begin.
  const kept: Record<'blocks' | 'made' | 'tagged' | 'filled' | 'placed' | 'extended' | 'trashed', string[]> = {
    blocks: [],
    made: [],
    tagged: [],
    filled: [],
    placed: [],
    extended: [],
    trashed: [],
  }
  // The blocks it wrote that the index no longer holds: those it dropped.
  const gone: string[] = []
  for (const key of Object.keys(kept) as Array<keyof typeof kept>) {
    for (const part of inParts([...new Set(touched[key])], READ_IDS)) {
      for (const id of part) if (exists.get(id) !== undefined) kept[key].push(id)
      else if (key === 'blocks') gone.push(id)
      yield
    }
  }
  const { blocks, made, tagged, filled, placed, extended, trashed } = kept
  const bound = [...new Set(touched.bound)]
  if (gone.length + blocks.length + made.length + tagged.length + filled.length + placed.length + extended.length + trashed.length + bound.length === 0) return

  // A language and lines on a code block alone, first: the Templates below
  // copy a row with its text. The labels that follow a row's name follow the
  // line its text goes on, as a kind change makes them follow (#1923).
  yield* inSteps(blocks, (part) => {
    for (const was of settleNotCode(db, part)) relabelSince(db, was.id, was, now)
  })

  const parentOf = statement(db, 'SELECT parent_id FROM placements WHERE block_id = ? ORDER BY rowid LIMIT 1', { pluck: true })
  const kindOf = statement(db, 'SELECT kind FROM blocks WHERE id = ?', { pluck: true })
  const nameOf = statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true })
  const inTrash = statement(db, 'SELECT 1 FROM trash WHERE block_id = ?', { pluck: true })
  /** The tag whose Template holds `id`, by name; null for a block under none. */
  const templateTagOf = (id: string): string | null => {
    let x: string | null = id
    let child: string | null = null
    for (let depth = 0; x !== null && depth < DEPTH; depth++) {
      const parent: string | null = (parentOf.get(x) as string | null | undefined) ?? null
      if (parent === TAGS_BLOCK_ID) return child !== null && kindOf.get(child) === TEMPLATE_KIND ? ((nameOf.get(x) as string | undefined) ?? null) : null
      child = x
      x = parent
    }
    return null
  }

  // Two tags of one name, joined first: what follows reads one tag. A tag
  // block new to this computer, or one the take renamed: one restored from
  // the trash beside a tag made since is two tags of your own, which a
  // merge didn't make, and its restore joins them (`tag-join.ts`).
  const newTags: string[] = []
  for (const part of inParts([...new Set([...made, ...blocks])], READ_IDS)) {
    for (const id of part) if (parentOf.get(id) === TAGS_BLOCK_ID) newTags.push(id)
    yield
  }
  const joined = joinTagsOfOneName(ctx, now, newTags)
  // A row the other held of its own goes into the kept tag's Template, as a load files one.
  if (joined.length > 0) ensureTagContainers(db, now, joined)

  // A binding the take wrote, or kept, for a tag no live tag block names
  // binds nothing, as a load reads the trash (EA4).
  const tagNames = new Set<string>()
  for (const owner of bound) {
    const name = owner.startsWith('name:') ? owner.slice(5) : (nameOf.get(owner) as string | undefined)
    if (name !== undefined) tagNames.add(name)
  }
  for (const part of inParts(trashed, READ_IDS)) {
    for (const id of part) {
      if (parentOf.get(id) !== TAGS_BLOCK_ID) continue
      const name = nameOf.get(id) as string | undefined
      if (name !== undefined) tagNames.add(name)
    }
    yield
  }
  const liveTag = statement(
    db,
    `SELECT 1 FROM placements p JOIN blocks b ON b.id = p.block_id
      WHERE p.parent_id = '${TAGS_BLOCK_ID}' AND b.content = ? AND b.id NOT IN (SELECT block_id FROM trash) LIMIT 1`,
    { pluck: true },
  )
  const unbind = statement(db, 'DELETE FROM tag_properties WHERE tag = ?')
  for (const name of [...tagNames].sort()) if (liveTag.get(name) === undefined) unbind.run(name)
  yield

  // The Templates. A tag whose Template gained a row with text, whose
  // lineage changed, or that a join gave the other's rows, reaches every
  // block at or below it; a block given a tag takes that tag's.
  const everywhere = new Set<string>()
  for (const part of inParts([...new Set([...made, ...filled])])) {
    for (const id of part) {
      const tag = templateTagOf(id)
      if (tag !== null) everywhere.add(tag)
    }
    yield
  }
  for (const id of [...extended, ...joined]) {
    const name = nameOf.get(id) as string | undefined
    if (name !== undefined) everywhere.add(name)
  }
  for (const tag of [...everywhere].sort()) {
    if (blocksAtOrBelow(db, tag).length > 0) syncTagTemplate(ctx, tag, now)
    yield
  }
  const given = new Set(tagged)
  const carried = statement(db, 'SELECT tag FROM block_tags WHERE block_id = ?', { pluck: true })
  const reached = new Set<string>()
  for (const part of inParts(tagged)) {
    for (const id of part) for (const tag of carried.all(id) as string[]) for (const l of lineageOf(db, tag)) reached.add(l.tag)
    yield
  }
  for (const tag of [...reached].sort()) {
    if (everywhere.has(tag)) continue
    const targets = blocksAtOrBelow(db, tag).filter(id => given.has(id))
    if (targets.length > 0) syncTagTemplate(ctx, tag, now, targets)
    yield
  }

  // A Template row the take put in the trash takes its copies with it; a
  // copy new here of a row in the trash goes, unless it holds something of yours.
  let trashes = 0
  for (const part of inParts(trashed)) {
    for (const id of part) {
      if (inTrash.get(id) === undefined || templateTagOf(id) === null) continue
      cascadeTrashTemplateCopies(ctx, id, now)
      trashes++
    }
    yield
  }
  for (const part of inParts(made, READ_IDS)) {
    trashes += strayCopies(db, now, part)
    yield
  }

  // Each task box and the field it maps.
  for (const part of inParts(blocks)) {
    reconcileTaskFieldsAtLoad(db, now, part)
    yield
  }

  // A field hidden here and given a value there shows its value.
  const shown = statement(
    db,
    `DELETE FROM block_hidden_fields WHERE block_id = @id AND property_id IN (
       SELECT bp.property_id FROM block_properties bp WHERE bp.block_id = @id
          AND EXISTS (SELECT 1 FROM block_property_values v WHERE v.property_id = bp.id))`,
  )
  for (const part of inParts(blocks, READ_IDS)) {
    for (const id of part) shown.run({ id })
    yield
  }
  if (trashes > 0) {
    settleTrashHeld(db)
    yield
  }

  // A text linking a block the take dropped, or one it wrote linking a block
  // gone: the block made again as a load makes it.
  const stubs: string[] = []
  yield* inSteps(gone, (part) => stubs.push(...stubLinksToGone(db, now, part, 'linked')))
  yield* inSteps(blocks, (part) => stubs.push(...stubLinksToGone(db, now, part, 'linking')))

  // The Library's filing, over the rows whose tags or places the take
  // changed, and what stands under a row in or out of the trash; first a row
  // the take left standing nowhere.
  const filing = [...new Set([...blocks, ...made, ...placed, ...stubs])]
  yield* inSteps(filing, (part) => {
    fileUnplacedRows(db, part)
  })
  for (const part of inParts(filing, STEP_IDS / 4)) {
    reconcileLibraryFilingOf(ctx, part)
    yield
  }
  // What stands under a row the take put in the trash, took out or moved
  // (#2001): walked once from the rows none of the others holds, so a
  // pasted tree is walked from its top alone.
  const moved = new Set([...placed, ...trashed])
  const tops: string[] = []
  const parentsOf = statement(db, 'SELECT parent_id FROM placements WHERE block_id = ?', { pluck: true })
  for (const part of inParts([...moved], READ_IDS)) {
    for (const id of part) if (!(parentsOf.all(id) as Array<string | null>).some((p) => p !== null && moved.has(p))) tops.push(id)
    yield
  }
  for (const part of inParts(tops, STEP_IDS / 4)) {
    reconcileBelow(ctx, part)
    yield
  }
}

/**
 * The copies among `made` whose Template row is in the trash: each goes as
 * the trash's cascade would have taken it (`cascadeTrashTemplateCopies`),
 * unless it is in two places, a value names it, or a row of your own stands
 * under it. The number trashed.
 */
function strayCopies(db: Database, now: number, made: readonly string[]): number {
  if (made.length === 0) return 0
  const copies = statement(
    db,
    `SELECT id FROM blocks WHERE id IN (SELECT value FROM json_each(?)) AND template_source_id IN (SELECT block_id FROM trash)
       AND id NOT IN (SELECT block_id FROM trash)`,
    { pluck: true },
  ).all(JSON.stringify(made)) as string[]
  const places = statement(db, 'SELECT COUNT(*) FROM placements WHERE block_id = ?', { pluck: true })
  const valued = statement(db, 'SELECT 1 FROM block_property_values WHERE ref_block_id = ? LIMIT 1', { pluck: true })
  const ownRows = statement(
    db,
    `SELECT 1 FROM placements p JOIN blocks b ON b.id = p.block_id
      WHERE p.parent_id = ? AND b.template_source_id IS NULL AND b.id NOT IN (SELECT block_id FROM trash) LIMIT 1`,
    { pluck: true },
  )
  const trash = statement(db, 'INSERT OR REPLACE INTO trash (block_id, trashed_at) VALUES (?, ?)')
  let n = 0
  for (const id of copies) {
    if ((places.get(id) as number) > 1 || valued.get(id) !== undefined || ownRows.get(id) !== undefined) continue
    trash.run(id, now)
    n++
  }
  return n
}

/**
 * Two live tag blocks of one name among `tagBlocks`' names, joined into the
 * first under Tags (`DocumentReader.tagId`'s pick, which the index already
 * reads the name as). The ids kept.
 */
function joinTagsOfOneName(ctx: Ctx, now: number, tagBlocks: readonly string[]): string[] {
  const { db } = ctx
  if (tagBlocks.length === 0) return []
  const names = statement(
    db,
    `SELECT DISTINCT b.content FROM blocks b JOIN placements p ON p.block_id = b.id
      WHERE p.parent_id = '${TAGS_BLOCK_ID}' AND b.id IN (SELECT value FROM json_each(?)) AND b.content != ''`,
    { pluck: true },
  ).all(JSON.stringify(tagBlocks)) as string[]
  const ofName = statement(
    db,
    `SELECT b.id FROM placements p JOIN blocks b ON b.id = p.block_id
      WHERE p.parent_id = '${TAGS_BLOCK_ID}' AND b.content = ? AND b.id NOT IN (SELECT block_id FROM trash)
      ORDER BY p.position, p.rowid`,
    { pluck: true },
  )
  const kept: string[] = []
  for (const name of names) {
    const [first, ...others] = ofName.all(name) as string[]
    if (first === undefined || others.length === 0) continue
    for (const other of others) joinTag(ctx, now, first, other, name)
    kept.push(first)
  }
  return kept
}
