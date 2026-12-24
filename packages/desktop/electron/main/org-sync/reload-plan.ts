// A reload by heading (split of reload.ts, docs/plans/split-reload.md, seam 6; EA11, docs/plans/ea11-a-reload-that-takes-what-changed.md):
// the two reads and the comparison, and the writes as steps still to run (`planReload`), driven in one go inside a transaction
// (`reloadByHeading`) or a slice a tick (EA15b part 4, step 7). A comparison in pieces ends a task between them (part 4b, step 7b).
//
// The index holds what a load of `before` builds (P1's guarantee). A reload
// brings it to what a load of `after` builds by writing only what differs:
// both texts are read by the load's own walks (`./load.ts`), each with the
// trash file grafted in as the load reads it, and compared heading by
// heading. A heading whose own rows read differently is written again; the
// places under a parent whose list reads differently are written again,
// each keeping the id it had (the windows key rows by it); a heading gone
// takes its rows with it. The load's repair passes then run, and the
// session's triggers record every write: the next save writes back what the
// passes changed, and the windows hear a change set naming what changed.
//
// A text it can't make exactly returns a reason, and the caller rebuilds.
// `reload.test.ts` holds the result equal to a full load of `after`, over
// random edits.
//
// In slices (EA15b part 4, step 7): the comparison and the writes are apart
// (`planReload`). The writes are steps, a generator with no transaction of
// its own, which a reload in one go drives to its end inside one
// (`reloadByHeading`), and the session's write line a slice a tick when
// they are many (`reloadByFilesLong`, `services/write-line.ts`).
import type { Database } from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { ANCHOR_IDS, HOME_FILE, LIBRARY_BLOCK_ID, TAGS_BLOCK_ID, indexToKey, parsePreamble } from '@aleph/org'
import { addToSet, generateNKeysBetween, present, now as clockNow } from '@aleph/shared'
import { statement } from '../db/statements.js'
import type { PendingChildren } from '../services/tag-children.js'
import { behindNote, followBehind, listBehind, writtenName } from '../services/labels-behind.js'
import { nodeValueLabel } from '../services/value-labels.js'
import type { PendingExtends } from '../services/tag-lineage.js'
import { runSteps } from '../services/write-line.js'
import { readIndexZone } from '../org-file-state.js'
import { writeBindings, writeDefinitions, writeTagFieldSettings, writeTreeSteps, type TreeLookups, type TreeScope } from './load.js'
import { datesHeldElsewhere } from './repeated-dates-reload.js'
import { readFieldLookups } from '../services/drawer-fields.js'
import { type WorkspaceTexts, type Reloaded, type ReloadPlan, type ReloadOptions, NeedFiles, beyond, type Read } from './reload-types.js'
import { readSteps, ownOf, defOf, bindingsByTag, sameFields, keysReadDifferently, spansFiles, rowsBetween, blocksBetween } from './reload-read.js'
import { settleSteps } from './reload-settle.js'
import { trashedStamps } from './reload-trash.js'
import { recordsDiffer, trashSeed } from '../services/trash-held.js'
import { putPlacesInOrder } from './place-order.js'

/** The rows a heading owns, besides its block and its places. */
const OWN_TABLES: ReadonlyArray<[table: string, column: string]> = [
  ['block_tags', 'block_id'],
  ['block_hidden_fields', 'block_id'],
  ['block_template_declines', 'block_id'],
  ['block_views', 'block_id'],
  ['block_search_queries', 'block_id'],
  ['block_trails', 'block_id'],
  ['tag_colors', 'tag_id'],
  ['tag_extends', 'tag_id'],
  ['tag_tasks', 'tag_id'],
  ['tag_clippings', 'tag_id'],
  ['tag_children', 'tag_id'],
  ['tag_text_formulas', 'tag_id'],
  ['built_rows', 'block_id'],
  ['property_definitions', 'id'],
]

/**
 * Bring the index from what a load of `before` builds to what a load of
 * `after` builds, writing what differs. `opts` is the load's (the template
 * broadcast).
 */
export function reloadByHeading(db: Database, before: WorkspaceTexts, after: WorkspaceTexts, opts: ReloadOptions = {}): Reloaded {
  try {
    const plan = planReload(db, before, after, opts)
    return 'steps' in plan ? runPlan(db, plan) : plan
  } catch (err) {
    if (err instanceof NeedFiles) return { ok: false, reason: `the files read leave out ${err.message}`, need: err.need }
    throw err
  }
}

/**
 * A plan's writes in one go, in a transaction of their own: with the
 * foreign keys off, since a heading read anew is deleted and inserted, and
 * a cascade would take its places and its rows with it.
 */
export function runPlan(db: Database, plan: ReloadPlan): Reloaded {
  // SQLite expires every prepared statement when this flag changes, so the reload's cached ones compile again at their next step (#1980).
  db.pragma('foreign_keys = OFF')
  try {
    return db.transaction(() => runSteps(plan.steps))()
  } finally {
    db.pragma('foreign_keys = ON')
  }
}

/** The share of a plan's count its headings' own writes take; the passes after them, the rest. */
const WRITES_SHARE = 0.9

/** About how many pauses the passes take: their share of the count is spread over them. */
const PASSES = 16

/**
 * What a step holds of a long list or a long pass (EA15b part 4b): a slice
 * is as long as its longest step. A list's places dropped, and the blocks
 * whose places go in again in the file's order; the blocks the Library's
 * filing looks at; the blocks whose fields' sources and task fields are
 * settled; the stubs made.
 */
const LIST_STEP = 50

/**
 * The two reads and the comparison of a reload by heading, and its writes
 * as steps still to run (EA15b part 4, step 7): the result itself where
 * nothing differs, or the texts are ones it can't take. It writes nothing.
 * The steps are run with the foreign keys off, inside a transaction their
 * caller holds, in one go (`reloadByHeading`) or a slice a tick; they yield
 * after each heading's rows are dropped, each list placed (a long one every
 * `LIST_STEP` places), each step of the tree written, and between the passes
 * and their chunks. A file the comparison needs and the texts leave out is
 * thrown for here, before any step exists (EA15b part 4b): the lists read
 * anew are planned from the index's places, and the places of a block
 * placed again and the texts linking a heading gone are asked for. A step
 * throws only for what its own writes reveal: a field renamed, a link a
 * heading read anew gained.
 */
export function planReload(db: Database, before: WorkspaceTexts, after: WorkspaceTexts, opts: ReloadOptions = {}): Reloaded | ReloadPlan {
  return drive(planReloadSteps(db, before, after, opts))
}

/** A generator of pieces driven to its end, in one task. */
function drive<T>(steps: Generator<void, T, void>): T {
  let at = steps.next()
  while (at.done !== true) at = steps.next()
  return at.value
}

/** Every so many headings, ids, lists or blocks, a piece of the comparison ends (EA15b part 4b, step 7b). */
const PIECE_HEADINGS = 2000

const PIECE_IDS = 500

const PIECE_LISTS = 50

/**
 * `planReload` in pieces (EA15b part 4b, step 7b): the two reads, each in
 * pieces of its own, and the comparison, with a `yield` every
 * `PIECE_HEADINGS` headings compared, every `PIECE_IDS` ids looked up in
 * the index or blocks placed again, and every `PIECE_LISTS` lists planned.
 * A reload in turns ends its task at each (`readTries`, `Turn`'s `part`);
 * the line it holds keeps the index as it was between them. Returns what
 * `planReload` returns, and throws what it throws.
 */
export function* planReloadSteps(
  db: Database,
  before: WorkspaceTexts,
  after: WorkspaceTexts,
  opts: ReloadOptions = {},
): Generator<void, Reloaded | ReloadPlan, void> {
  const now = opts.now ?? clockNow()
  /** The files the texts hold, when they are some of the folder's. */
  const reads = opts.scope
  // The same texts: nothing to read. A rebuild behind the window whose
  // files nothing wrote while it built catches up so (§2).
  if (before.text === after.text && before.trash === after.trash) return { ok: true, headings: 0, lists: 0, changed: [], outside: 0, places: [] }
  // Both read in the zone the index read the files in, which the save
  // after writes them in (docs/plans/home-time-zone.md).
  const zone = readIndexZone(db)
  const b = yield* readSteps(before, now, zone)
  const a = yield* readSteps(after, now, zone)

  // A heading read with children left out is one heading, under one parent,
  // in both texts: otherwise its file is read whole (EA15b part 4).
  if (reads?.ajar !== undefined) {
    const need = new Set<string>()
    for (const [id, file] of reads.ajar) {
      const was = b.byId.get(id) ?? null
      const is = a.byId.get(id) ?? null
      if (b.defs.has(id) || a.defs.has(id)) need.add(file)
      else if (was === null || is === null || was.minted || is.minted || was.parentId !== is.parentId) need.add(file)
    }
    if (need.size > 0) throw new NeedFiles([...need])
  }

  // The index's ids are the ones `before` names: a heading there with none
  // would have one only the index knows.
  if (b.tree.some((s) => s.kind === 'block' && s.minted) || b.definitions.some((d) => d.heading.id === null)) {
    return { ok: false, reason: 'the text the index holds has a heading with no id' }
  }
  for (const id of ANCHOR_IDS) {
    if ((b.byId.has(id) || b.defs.has(id)) && !a.byId.has(id) && !a.defs.has(id)) {
      return { ok: false, reason: `an anchor's heading went (${id})` }
    }
  }

  // What differs: headings whose own rows read differently, came or went.
  const own = new Set<string>()
  const went = new Set<string>()
  let compared = 0
  for (const [id, step] of a.byId) {
    const was = b.byId.get(id)
    if (step.minted || was === undefined || ownOf(was) !== ownOf(step)) own.add(id)
    if (++compared % PIECE_HEADINGS === 0) yield
  }
  for (const [id, d] of a.defs) {
    const was = b.defs.get(id)
    if (was === undefined || defOf(was) !== defOf(d)) own.add(id)
  }
  for (const id of [...b.byId.keys(), ...b.defs.keys()]) {
    if (!a.byId.has(id) && !a.defs.has(id)) went.add(id)
  }
  // A heading that stopped or started being a definition reads anew.
  for (const id of a.byId.keys()) if (b.defs.has(id)) own.add(id)
  for (const id of a.defs.keys()) if (b.byId.has(id)) own.add(id)

  // A heading the read files gained that the index holds in a file they
  // leave out: a copy, and which of the two keeps the id reads both files.
  // One they lost that the index holds in a file they leave out is still
  // there: a year the trash's entry made from its day, which the folder
  // holds by a month the read leaves out (EA12c), reads that month.
  if (reads !== undefined) {
    const gained = [...own].filter((id) => a.byId.get(id)?.minted !== true && !b.byId.has(id) && !b.defs.has(id))
    const files: Array<string | null> = []
    let looked = 0
    for (const id of [...gained, ...went]) {
      files.push(reads.where.headingFile(id))
      if (++looked % PIECE_IDS === 0) yield
    }
    const need = beyond(reads, files)
    // One gained that the index holds in the part of a file the texts leave
    // out: a copy too, and that file is read whole (EA15b part 4).
    for (const id of gained) {
      const file = reads.where.headingFile(id)
      if (file !== null && reads.parts?.has(file) === true) need.push(file)
      if (++looked % PIECE_IDS === 0) yield
    }
    need.push(...datesHeldElsewhere(db, reads, a, b, own))
    if (need.length > 0) throw new NeedFiles([...new Set(need)])
  }

  const lists = new Set<string>()
  for (const [parent, entries] of a.lists) if (b.lists.get(parent) !== entries) lists.add(parent)
  for (const parent of b.lists.keys()) if (!a.lists.has(parent)) lists.add(parent)

  // What the text changed itself, before what a rename reaches, as the
  // toast counts it: a heading typed with no id is its parent's change.
  const outside = new Set([...[...own].filter((id) => a.byId.get(id)?.minted !== true), ...went, ...lists])

  const tagsBefore = bindingsByTag(b.bindings)
  const tagsAfter = bindingsByTag(a.bindings)
  const tags = new Set<string>()
  for (const [tag, entries] of tagsAfter) if (tagsBefore.get(tag) !== entries) tags.add(tag)
  for (const tag of tagsBefore.keys()) if (!tagsAfter.has(tag)) tags.add(tag)

  // A tag is named by its heading: one renamed, come or gone changes what
  // every `:EXTENDS:` and `:CHILDREN:` naming it reads.
  const tagNames = new Set<string>()
  for (const [id, step] of b.byId) {
    if (step.parentId === TAGS_BLOCK_ID && (own.has(id) || went.has(id))) tagNames.add(step.heading.content)
  }
  for (const [id, step] of a.byId) {
    if (step.parentId === TAGS_BLOCK_ID && own.has(id)) tagNames.add(step.heading.content)
  }
  if (tagNames.size > 0) {
    for (const [id, step] of a.byId) {
      if (step.parentId !== TAGS_BLOCK_ID) continue
      const h = step.heading
      if (h.extends.some((n) => tagNames.has(n)) || (h.tagChildren !== null && tagNames.has(h.tagChildren))) own.add(id)
    }
  }

  // An entry's time, or its records (docs/plans/restore-puts-links-back.md), read differently.
  const entryChanged = (id: string, at: number) => b.trashed.get(id) !== at || recordsDiffer(a, b, id)
  const trashChanged = [...a.trashed].some(([id, at]) => entryChanged(id, at)) || [...b.trashed.keys()].some((id) => !a.trashed.has(id))
  // The preamble is home.org's top: a read without it leaves the index's.
  const readsPreamble = reads === undefined || reads.files.has(HOME_FILE)
  const preamble = parsePreamble(after.text)

  if (own.size === 0 && went.size === 0 && lists.size === 0 && tags.size === 0 && !trashChanged && preamble === parsePreamble(before.text)) {
    return { ok: true, headings: 0, lists: 0, changed: [], outside: 0, places: [] }
  }

  // Each list read anew, planned from the index as it stands, before any
  // write (EA15b part 4b): nothing a step writes before the lists changes
  // `placements`. A list keeps its places at its start and its end that read
  // alike, and writes the ones between, each keeping its id, at keys between
  // its neighbours: a row added to a long list writes one place. A list the
  // index holds otherwise than the text is written whole. A file a list
  // needs is asked for here, so no write is rolled back for it.
  const listWrites: Array<{ parent: string; middle: Array<{ id: string; block: string }>; at: Map<number, string> }> = []
  /** Pages of a list that spans files, left out of a file read in part, that the index holds between a list write's two neighbours: asked by heading. */
  const runAsks = new Map<string, Set<string>>()
  /** Blocks placed again: a list's middle, before and after. */
  const placed = new Set<string>()
  {
    const placeOf = statement(db, 'SELECT id, position FROM placements WHERE parent_id = ? AND block_id = ?')
    const placesUnder = statement(db, 'SELECT id, block_id FROM placements WHERE parent_id = ?')
    let planned = 0
    for (const parent of lists) {
      if (planned++ > 0 && planned % PIECE_LISTS === 1) yield
      // A list the texts hold in part is never written: its file is read whole.
      if (reads?.ajar?.has(parent) === true) throw new NeedFiles([present(reads.ajar.get(parent))])
      const was = b.entries.get(parent) ?? []
      const is = a.entries.get(parent) ?? []
      let start = 0
      let end = 0
      while (start < was.length && start < is.length && present(was[start]).key === present(is[start]).key) start++
      while (end < was.length - start && end < is.length - start && present(was[was.length - 1 - end]).key === present(is[is.length - 1 - end]).key) end++
      // The rows the index holds for the text's neighbours and middle, each
      // found by its block: a block is under a parent once. A text that
      // names a block twice in the list is written whole too: a load keeps
      // the block's last place there, each place written over the one
      // before (`uq_placements_block_parent`), and a middle written alone
      // kept the place it wrote (a8355de3, a trail's row placed again).
      let between: string[] | null = null
      let middle: Array<{ id: string; block: string }> = []
      if (new Set(was.map((e) => e.block)).size === was.length && new Set(is.map((e) => e.block)).size === is.length) {
        const row = (block: string) => placeOf.get(parent, block) as { id: string; position: string } | undefined
        const lo = start > 0 ? row(present(was[start - 1]).block) : null
        const hi = end > 0 ? row(present(was[was.length - end]).block) : null
        const rows = was.slice(start, was.length - end).map((e) => ({ block: e.block, row: row(e.block) }))
        if (lo !== undefined && hi !== undefined && rows.every((r) => r.row !== undefined)) {
          try {
            between = generateNKeysBetween(lo?.position ?? null, hi?.position ?? null, is.length - start - end)
            middle = rows.map((r) => ({ id: present(r.row).id, block: r.block }))
          } catch {
            // why: neighbours out of order have no keys between them; with between null the list is written whole, or its files read whole, just below.
            between = null
          }
          // A list read by its window writes the rows between its two
          // neighbours, which have to be the text's middle and no others. A
          // Trash entry grafted into the window can stand elsewhere in the
          // whole list (after a row the window leaves out, or last, past
          // the rows after the window), and the list's start or end then
          // reads past a neighbour. A list that spans files is written
          // between neighbours whatever the other files place there.
          if (between !== null && reads?.windowed?.has(parent) === true && !spansFiles(parent, a, b)) {
            const from = lo?.position ?? null
            const to = hi?.position ?? null
            const inside = rows.every((r) => (from === null || present(r.row).position > from) && (to === null || present(r.row).position < to))
            if (!inside || rowsBetween(db, parent, from, to) !== rows.length) between = null
          }
          // A list that spans files is written between its two neighbours
          // whatever the files left out place there. A file read in part is
          // another matter: a page of it the index holds between the two
          // neighbours, that the texts leave out, is asked for by its
          // heading, so the rows written are a run of that file's pages
          // (EA15b part 4d, F15). Pages made in one minute stand in the
          // order a load makes their blocks, which the pages left out would
          // not say.
          if (between !== null && reads?.parts !== undefined && reads.parts.size > 0 && spansFiles(parent, a, b)) {
            const from = lo?.position ?? null
            const to = hi?.position ?? null
            const inMiddle = new Set(rows.map((r) => r.block))
            // Only where a row that stays is placed again: rows that come or go alone leave every other where it is.
            const stays = is.slice(start, is.length - end).some((e) => inMiddle.has(e.block))
            if (stays && rowsBetween(db, parent, from, to) !== rows.length) {
              let looked = 0
              for (const id of blocksBetween(db, parent, from, to)) {
                if (looked++ > 0 && looked % PIECE_IDS === 1) yield
                if (inMiddle.has(id) || a.order.has(id) || b.order.has(id)) continue
                const file = reads.where.headingFile(id)
                if (file !== null && reads.parts.has(file)) addToSet(runAsks, file, id)
              }
            }
          }
        }
      }
      // A list read by its window is never written whole, which would drop
      // the children the window leaves out: its file is read whole.
      if (between === null && reads?.windowed?.has(parent) === true) throw new NeedFiles([present(reads.windowed.get(parent))])
      // Otherwise, written whole: the files a read leaves out place rows
      // in Root's, the Library's, the Calendar's and a year's lists too.
      if (between === null && reads !== undefined && spansFiles(parent, a, b)) throw new NeedFiles('all')
      if (between === null) {
        start = 0
        end = 0
        middle = (placesUnder.all(parent) as Array<{ id: string; block_id: string }>).map((r) => ({ id: r.id, block: r.block_id }))
      }
      for (const r of middle) placed.add(r.block)
      const at = new Map<number, string>()
      for (let slot = start; slot < is.length - end; slot++) {
        at.set(slot, between === null ? indexToKey(slot) : present(between[slot - start]))
        placed.add(present(is[slot]).block)
      }
      listWrites.push({ parent, middle, at })
    }
  }

  // A block in several places is written in full at the one inserted
  // first, which after a load is the first in the file
  // (`serialize-data.ts`, `setCanonical`): its places go in again in the
  // file's order wherever that order changed, or one was placed again.
  const reorder = new Set<string>()
  for (const [id, parents] of a.placesOf) {
    if (parents.includes('\n') && (b.placesOf.get(id) !== parents || placed.has(id))) reorder.add(id)
  }
  /**
   * What a block placed again needs read: its other places are in files the
   * read leaves out, and its places' order says which one writes its
   * heading, unless the Library holds it, whose place does whatever their
   * order. Each such place is asked by heading (EA15b part 4c): its file is
   * cut down to the block's line there and the headings above it. So are
   * a place in the part of a file the texts leave out, and the file of its
   * heading, when it lives in a field and the texts hold no heading of it:
   * the part is cut again with the block kept, its line or its heading.
   */
  const placedNeeds = function* (): Generator<void, Map<string, Set<string>>, void> {
    const need = new Map<string, Set<string>>()
    if (reads === undefined) return need
    let looked = 0
    for (const id of new Set([...reorder, ...placed])) {
      if (looked++ > 0 && looked % PIECE_IDS === 1) yield
      // The Library holds it still: the text found places it there, or
      // the index does at a place the texts leave out. A place the text
      // Aleph wrote shows and the text found doesn't is gone (F13).
      const inLibraryNow =
        a.placesOf.get(id)?.split('\n').includes(LIBRARY_BLOCK_ID) === true ||
        (reads.where.inLibrary(id) && b.placesOf.get(id)?.split('\n').includes(LIBRARY_BLOCK_ID) !== true)
      if (inLibraryNow) continue
      for (const file of beyond(reads, reads.where.placeFiles(id))) addToSet(need, file, id)
      // A place the index holds in the part of a file the texts leave
      // out, under a parent neither text shows it under: a heading left
      // out, or a list's window that leaves the place out (`windowed`).
      if (reads.parts !== undefined) {
        const held = new Set([...(b.placesOf.get(id)?.split('\n') ?? []), ...(a.placesOf.get(id)?.split('\n') ?? [])])
        for (const place of reads.where.placeParents(id)) {
          if (place.file !== null && reads.parts.has(place.file) && !held.has(place.parent)) addToSet(need, place.file, id)
        }
      }
      // Its heading, where neither text holds it and no place of its own
      // leads to it: a value's node, written under its first holder
      // (docs/plans/fields-as-rows.md), in a file the read leaves out or in
      // the part of one the texts leave out. A place makes it a page the
      // Library may file, and pages made in one minute stand there in the
      // order a load makes their blocks, which its heading's place says.
      if (!a.order.has(id) && !b.order.has(id)) {
        const file = reads.where.headingFile(id)
        if (file !== null && (!reads.files.has(file) || reads.parts?.has(file) === true)) addToSet(need, file, id)
      }
    }
    return need
  }
  // Asked before any write, and once (EA15b part 4b): after the headings
  // gone are dropped, a page among them reads as made at no time, and a
  // place under it as one in a file of 1970, which nothing needs.
  {
    const need = yield* placedNeeds()
    for (const [file, ids] of runAsks) for (const id of ids) addToSet(need, file, id)
    // And the texts that link a heading gone, which the stub pass reads
    // once the heading's row went (`settleNamedSteps`): a text in a file
    // the read leaves out, or in one read in part, asked by its heading.
    if (reads !== undefined && went.size > 0) {
      const linkers = statement(
        db,
        "SELECT l.source_id FROM block_links l WHERE l.target = ? AND l.kind = 'id' AND l.source_kind = 'block' AND l.source_id NOT IN (SELECT block_id FROM trash)",
        { pluck: true },
      )
      let looked = 0
      for (const id of went) {
        if (looked++ > 0 && looked % PIECE_IDS === 1) yield
        for (const source of linkers.all(id) as string[]) {
          if (a.order.has(source) || went.has(source)) continue
          const file = reads.where.headingFile(source)
          if (file !== null && (!reads.files.has(file) || reads.parts?.has(file) === true)) addToSet(need, file, source)
        }
      }
    }
    if (need.size > 0) throw new NeedFiles([], need)
  }

  const size = own.size + went.size
  // How far the writes have got, in headings of `size`: one gone counts
  // once its rows are dropped, one read anew half then and half once it is
  // written, and the passes take the rest.
  const units = Math.max(1, went.size + 2 * own.size)
  let unitsDone = 0
  const done = () => Math.min(size, Math.floor((size * WRITES_SHARE * Math.min(unitsDone, units)) / units))
  const steps = (function* (): Generator<number, Reloaded, void> {
    // How each drawer key reads now, before a definition changes.
    const fieldsBefore = readFieldLookups(db)
    const preambleNow = statement(db, 'SELECT text FROM org_preamble WHERE id = 1', { pluck: true }).get() as string | undefined
    if (readsPreamble && (preambleNow ?? '') !== preamble) {
      statement(db, 'DELETE FROM org_preamble').run()
      if (preamble !== '') statement(db, 'INSERT INTO org_preamble (id, text) VALUES (1, ?)').run(preamble)
    }

    // The trash's entries, as the trash file and the org file give them.
    const unseed = statement(db, 'DELETE FROM trash WHERE block_id = ?')
    for (const id of b.trashed.keys()) if (!a.trashed.has(id)) unseed.run(id)
    const seed = trashSeed(db, a, true)
    for (const [id, at] of [...a.trashed].reverse()) if (entryChanged(id, at)) seed(id, at)
    // Two in one minute, in the file's order, once the file gained or moved one (#105).
    if (trashChanged)
      seedInFileOrder(
        db,
        [...a.trashed].filter(([id, at]) => entryChanged(id, at)),
        opts.scope?.trash ?? after.trash,
        seed,
      )

    // Each heading read anew loses the rows it had; one gone, its block too.
    const valuesOf = statement(
      db,
      'SELECT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id = ?',
      { pluck: true },
    )
    const unplaced = statement(db, 'SELECT NOT EXISTS (SELECT 1 FROM placements WHERE block_id = ?)', { pluck: true })
    const dropValues = statement(db, 'DELETE FROM block_property_values WHERE property_id IN (SELECT id FROM block_properties WHERE block_id = ?)')
    const dropFields = statement(db, 'DELETE FROM block_properties WHERE block_id = ?')
    const dropBlock = statement(db, 'DELETE FROM blocks WHERE id = ?')
    // The Library's view is the folder's settings', which no file reads anew (EA12c).
    const drops = OWN_TABLES.map(([table, column]) =>
      statement(db, `DELETE FROM ${table} WHERE ${column} = ?${table === 'block_views' ? ` AND ${column} <> '${LIBRARY_BLOCK_ID}'` : ''}`),
    )
    // A heading in a file the read leaves out is a heading too: a value's,
    // written under a holder there (FD5).
    const isHeading = (id: string) =>
      a.byId.has(id) ||
      a.defs.has(id) ||
      b.byId.has(id) ||
      b.defs.has(id) ||
      beyond(reads, [reads?.where.headingFile(id) ?? null]).length > 0 ||
      // One in the part of a file the texts leave out.
      (reads?.parts !== undefined && reads.parts.has(reads.where.headingFile(id) ?? ''))
    const dropped = new Set<string>()
    // What a heading read anew named before: the passes look at those too.
    const linksOf = statement(db, "SELECT target FROM block_links WHERE source_kind = 'block' AND source_id = ?", { pluck: true })
    const tagsOf = statement(db, 'SELECT tag FROM block_tags WHERE block_id = ?', { pluck: true })
    const namedBefore = new Set<string>()
    // The text of each value's node dropped below, which has no heading to
    // read it from again: its values' labels are stored empty since E22, so
    // the stub made again takes its name from here (F7, EA15b part 2d). And
    // the name of each heading gone, as a value's line writes it.
    const nameBefore = new Map<string, string>()
    const contentOf = statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true })
    // The name each heading read anew had, as a value shows it: a heading
    // is deleted and inserted, so the trigger that lists a renamed node
    // never fires for it (F6, EA15b part 2d).
    const nameOf = statement(db, 'SELECT content, kind FROM blocks WHERE id = ?')
    const wasNamed = new Map<string, string>()
    const carriedBefore = new Set<string>()
    const dropOwn = (id: string) => {
      if (dropped.has(id)) return
      dropped.add(id)
      for (const t of linksOf.all(id) as string[]) namedBefore.add(t)
      for (const t of tagsOf.all(id) as string[]) carriedBefore.add(t)
      // A whole-line value's block is the load's own, made again with the value.
      for (const ref of valuesOf.all(id) as Array<string | null>) {
        if (ref !== null) namedBefore.add(ref)
        if (ref !== null && !isHeading(ref) && unplaced.get(ref) === 1) {
          const content = contentOf.get(ref)
          if (typeof content === 'string' && !nameBefore.has(ref)) nameBefore.set(ref, content)
          dropBlock.run(ref)
        }
      }
      dropValues.run(id)
      dropFields.run(id)
      for (const drop of drops) drop.run(id)
      if (a.byId.has(id)) {
        const had = nameOf.get(id) as { content: string; kind: string | null } | undefined
        if (had !== undefined) wasNamed.set(id, nodeValueLabel(had.content, had.kind))
      } else if (!a.defs.has(id) && !nameBefore.has(id)) {
        // A heading gone that a value still names is made again as a load
        // makes it, from its holder's line: a value's node written under its
        // first holder, deleted there, while another holder's line names it
        // (docs/plans/fields-as-rows.md). That line holds the name Aleph
        // wrote, and its label is stored empty, so the name is kept here.
        const name = writtenName(db, id)
        if (name !== null) nameBefore.set(id, name)
      }
      dropBlock.run(id)
    }
    for (const id of went) {
      dropOwn(id)
      unitsDone++
      yield done()
    }
    for (const id of own) {
      if (!a.defs.has(id) && !b.defs.has(id)) continue
      dropOwn(id)
      unitsDone++
      yield done()
    }
    // A heading gone leaves its places to its parents' lists: one the text
    // still lists it in (a placement line) keeps it, as a load does.

    // Each list read anew loses the places between its start and its end
    // that read alike (`listWrites`, planned before any write), a few a step.
    const kept = new Map<string, string>()
    const keys = new Map<string, Map<number, string>>()
    const dropPlace = statement(db, 'DELETE FROM placements WHERE id = ?')
    for (const list of listWrites) {
      let left = 0
      for (const r of list.middle) {
        kept.set(`${r.block} ${list.parent}`, r.id)
        dropPlace.run(r.id)
        if (++left % LIST_STEP === 0) yield done()
      }
      keys.set(list.parent, list.at)
      yield done()
    }
    const scope: TreeScope = {
      own: (id) => own.has(id),
      place: (parent, slot) => keys.get(parent)?.get(slot) ?? null,
      placementId: (blockId, parentId) => {
        const key = `${blockId} ${parentId}`
        const id = opts.placementId?.(blockId, parentId) ?? kept.get(key)
        if (id === undefined) return randomUUID()
        kept.delete(key)
        return id
      },
    }

    writeDefinitions(db, a.definitions, now, scope)
    for (const id of own) if (a.defs.has(id)) unitsDone++
    if (tags.size > 0) {
      const dropTag = statement(db, 'DELETE FROM tag_properties WHERE tag = ?')
      for (const tag of tags) dropTag.run(tag)
      writeBindings(db, a.bindings, now, tags)
    }
    const fields = readFieldLookups(db)
    // A field renamed, come or gone changes what a drawer key names: each
    // heading whose keys read differently now is read anew, in every file.
    if (!sameFields(fieldsBefore, fields) && reads !== undefined) throw new NeedFiles('all')
    if (!sameFields(fieldsBefore, fields)) {
      for (const [id, step] of a.byId) {
        if (!own.has(id) && keysReadDifferently(step.heading, fieldsBefore, fields)) own.add(id)
      }
    }
    for (const id of own) {
      if (dropped.has(id)) continue
      dropOwn(id)
      unitsDone++
      yield done()
    }

    const lookups: TreeLookups = {
      ...fields,
      pendingExtends: [] as PendingExtends[],
      pendingTagTasks: [],
      pendingChildren: [] as PendingChildren[],
      pendingBuilt: new Map(),
    }
    for (const step of writeTreeSteps(db, a.tree, now, lookups, scope)) {
      if (step.kind === 'block' && own.has(step.id)) unitsDone++
      yield done()
    }
    writeTagFieldSettings(db, a.definitions, scope)

    // A node renamed outside Aleph is listed with the name it had, as the
    // trigger lists one an update renames: its holders' files catch up
    // once the writes pause (F6, EA15b part 2d).
    for (const [id, was] of wasNamed) {
      const has = nameOf.get(id) as { content: string; kind: string | null } | undefined
      if (has !== undefined && nodeValueLabel(has.content, has.kind) !== was) listBehind(db, id, was)
    }
    // A label read anew for a value naming a listed node, one of the names
    // its holders' files may still hold, follows the node (case A).
    followBehind(db, behindNote(db), now, own)

    // The places of a block in several, in the file's order.
    let looked = 0
    for (const id of reorder) {
      if (looked > 0 && looked % LIST_STEP === 0) yield done()
      looked++
      const order = present(a.placesOf.get(id)).split('\n')
      const rank = (r: { parent_id: string | null }) => {
        const i = order.indexOf(r.parent_id ?? '')
        return i === -1 ? order.length : i
      }
      putPlacesInOrder(db, id, (rows) =>
        rows
          .map((r, i) => ({ r, i }))
          .sort((x, y) => rank(x.r) - rank(y.r) || x.i - y.i)
          .map((e) => e.r),
      )
    }

    const written = Math.floor(size * WRITES_SHARE)
    let passes = 0
    for (const _ of settleSteps(db, now, opts, {
      a,
      b,
      own,
      went,
      lists,
      placed,
      tags,
      named: namedBefore,
      names: nameBefore,
      tagsBefore: carriedBefore,
      trashMoved: new Set([...a.trashed.keys(), ...b.trashed.keys()].filter((id) => a.trashed.get(id) !== b.trashed.get(id))),
      lookups,
      scope: reads,
    })) {
      passes = Math.min(passes + 1, PASSES)
      yield written + Math.floor(((size - written) * passes) / PASSES)
    }
    return {
      ok: true,
      headings: own.size + went.size,
      lists: lists.size,
      changed: [...own, ...went],
      outside: outside.size,
      places: placesOf(a, b, own, went, lists),
    }
  })()
  return { size, steps }
}

/**
 * The rows that hold what a reload changed (the toast's "Show what
 * changed", your answer of 2026-11-13): for each row that came, changed or
 * went, the nearest row above it that was there before, with how many it
 * holds; a list only reordered, one.
 */
function placesOf(a: Read, b: Read, own: ReadonlySet<string>, went: ReadonlySet<string>, lists: ReadonlySet<string>): Array<{ id: string; rows: number }> {
  const places = new Map<string, number>()
  const there = (id: string) => b.byId.has(id)
  const holder = (id: string, scan: Read): string | null => {
    let parent = scan.byId.get(id)?.parentId ?? null
    while (parent !== null && !there(parent)) parent = a.byId.get(parent)?.parentId ?? null
    return parent
  }
  for (const id of own) {
    const at = holder(id, a)
    if (at !== null) places.set(at, (places.get(at) ?? 0) + 1)
  }
  for (const id of went) {
    const at = holder(id, b)
    if (at !== null) places.set(at, (places.get(at) ?? 0) + 1)
  }
  for (const parent of lists) if (there(parent) && a.byId.has(parent) && !places.has(parent)) places.set(parent, 1)
  return [...places].map(([id, rows]) => ({ id, rows }))
}

/**
 * The trash's entries trashed in one minute, which the file can't tell
 * apart, in the file's order, as a load seeds them (`loadWorkspace`): the
 * file lists newest first and a load seeds oldest first, so along the file
 * their rowids fall, and the Trash and its file list them by them (#105).
 * One the reload `seeded`, gained or moved to another minute, would stand
 * first in its minute, the last seeded. `trash` is the whole trash file's
 * text, where a read in part holds only some of a minute's entries. A
 * minute out of order is seeded again, oldest first.
 */
function seedInFileOrder(db: Database, seeded: ReadonlyArray<readonly [string, number]>, trash: string, seed: (id: string, at: number) => void): void {
  if (seeded.length === 0) return
  const stamps = trashedStamps(trash)
  const minutes = new Map<string, number>()
  for (const [id, at] of seeded) {
    const stamp = stamps.get(id)
    if (stamp !== undefined) minutes.set(stamp, at)
  }
  const tied = [...minutes].map(([stamp, at]) => ({ at, ids: [...stamps].filter(([, s]) => s === stamp).map(([id]) => id) })).filter((m) => m.ids.length > 1)
  if (tied.length === 0) return
  const rowids = new Map(statement(db, 'SELECT block_id, rowid FROM trash WHERE root_id IS NULL', { raw: true }).all() as Array<[string, number]>)
  for (const { at, ids: all } of tied) {
    // Those the index holds as entries: one the org file holds is no entry.
    const ids = all.filter((id) => rowids.has(id))
    if (ids.every((id, i) => i === 0 || present(rowids.get(id)) < present(rowids.get(present(ids[i - 1]))))) continue
    for (const id of [...ids].reverse()) seed(id, at)
  }
}
