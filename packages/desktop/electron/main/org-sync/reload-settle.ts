// The load's repair passes over what a reload wrote (split of reload.ts, docs/plans/split-reload.md, seam 5): each pass over the blocks the
// reload touched, in the order a load makes its rows, as steps that yield between passes and between the chunks of a long one (EA15b part 4b).
import type { Database } from 'better-sqlite3'
import { DAYS_BLOCK_ID, LIBRARY_BLOCK_ID, PROPERTIES_BLOCK_ID, TAGS_BLOCK_ID, TEMPLATE_KIND, extractInlineLinks } from '@aleph/org'
import { CODE_KIND, addToSet, present } from '@aleph/shared'
import { seedIfNeeded } from '../db/seed.js'
import { statement } from '../db/statements.js'
import { syncTagTemplate } from '../services/tag-blocks.js'
import { dropCalendarBlocksFromLibrary, sortCalendar } from '../services/calendar-blocks.js'
import { isCalendarTag, settleCalendarTags, settleCalendarTagsOf } from '../services/calendar-tags.js'
import { reconcileFilingInOrderSteps, refileInLibrarySteps, valueTargets } from '../services/library-filing.js'
import { dropSchemaBlocksFromLibrary } from '../services/schema-blocks.js'
import { loadTagChildren } from '../services/tag-children.js'
import { ensureTagColors } from '../services/tag-colors.js'
import { settleStoredSources } from '../services/tag-fields.js'
import { blocksAtOrBelow, lineageOf, loadTagExtends } from '../services/tag-lineage.js'
import { reconcileTaskFieldsAtLoad, writeTagTasks } from '../services/tag-tasks.js'
import { settleTrashHeld } from '../services/trash-held.js'
import { settleBuiltRows } from '../services/built-rows.js'
import { keepBareValueAsText } from './bare-value-links.js'
import { convertDayClonesToLinks, convertSoleLinkWrappers } from './clone-repairs.js'
import { settleDateValues } from './date-stamps.js'
import {
  clearOrphanTemplateMarks,
  collapseDuplicatePlacements,
  ensureTagContainers,
  makeStub,
  trashTemplateGhosts,
  type LoadOptions,
  type TreeLookups,
} from './load.js'
import { type ReadScope, NeedFiles, type Read } from './reload-types.js'

/**
 * What a step holds of a long pass (EA15b part 4b): a slice is as long as its
 * longest step. The blocks the Library's filing looks at (`PASS_STEP`); the
 * blocks whose fields' sources and task fields are settled (`SOURCES_STEP`);
 * the stubs made (`STUBS_STEP`).
 */
const PASS_STEP = 100
const SOURCES_STEP = 200
const STUBS_STEP = 50

/** What a reload wrote, for the passes after it. */
interface Touched {
  a: Read
  b: Read
  /** Headings whose own rows were written. */
  own: ReadonlySet<string>
  went: ReadonlySet<string>
  /** Parents whose lists were written. */
  lists: ReadonlySet<string>
  /** Blocks placed again, before and after. */
  placed: ReadonlySet<string>
  /** Tags whose bindings were written, by name. */
  tags: ReadonlySet<string>
  /** What the headings read anew linked to or held as values before. */
  named: ReadonlySet<string>
  /** The text of each value's node the reload dropped with a holder read anew, which no heading gives back (F7), and the name of each heading gone. */
  names: ReadonlyMap<string, string>
  /** The tags they carried before. */
  tagsBefore: ReadonlySet<string>
  /** Trash entries that came, went or moved. */
  trashMoved: ReadonlySet<string>
  lookups: TreeLookups
  scope: ReadScope | undefined
}

/**
 * The load's repair passes (`runRepairPasses`), each over what the reload
 * touched, in the order a load makes its rows: the file's. Each pass's own
 * code runs, taking the ids it looks at (`among`). As steps (EA15b part 4,
 * step 7): it yields between two passes, and inside the broadcast between
 * two tags, so a reload of many headings can pause there. A pass that is a
 * loop over the blocks touched, one block's work reading nothing of the
 * next's, runs a chunk a step (EA15b part 4b): the stubs, the fields'
 * sources and the task fields, the Library's refile and its filing. The
 * others run whole.
 */
export function* settleSteps(db: Database, now: number, opts: Pick<LoadOptions, 'syncTagTemplate'>, t: Touched): Generator<void, void, void> {
  const { a, b } = t
  const ctx = { db, requestOrgSync: () => {} }
  // In the order a load inserts them; what the passes made, after, as made.
  const rank = (id: string) => a.order.get(id) ?? Number.MAX_SAFE_INTEGER
  const inOrder = (ids: Iterable<string>) =>
    [...new Set(ids)]
      .map((id, i) => ({ id, i }))
      .sort((x, y) => rank(x.id) - rank(y.id) || x.i - y.i)
      .map((e) => e.id)
  const written = inOrder([...t.own, ...t.placed])
  const tagsUnder = () => new Set(statement(db, 'SELECT block_id FROM placements WHERE parent_id = ?', { pluck: true }).all(TAGS_BLOCK_ID) as string[])

  // What the trash holds, before the passes read it, as a load settles it
  // first: when the reload wrote where the trash is.
  const inTrash = statement(db, 'SELECT 1 FROM trash WHERE block_id = ?', { pluck: true })
  const nearTrash = t.trashMoved.size > 0 || [...t.own, ...t.went, ...t.placed, ...t.lists].some((id) => inTrash.get(id) !== undefined)
  if (nearTrash) settleTrashHeld(db)
  yield

  // 1a, 1b: the tags each tag extends, its child tag and its task setting,
  // for the tags read anew. A name no tag has makes one.
  const tagsAtStart = tagsUnder()
  loadTagExtends(db, t.lookups.pendingExtends, now)
  loadTagChildren(db, t.lookups.pendingChildren, now)
  writeTagTasks(db, t.lookups.pendingTagTasks)
  const madeTags = [...tagsUnder()].filter((id) => !tagsAtStart.has(id))
  yield

  // 2, 3: template marks with no source, and empty copies nothing was built on.
  clearOrphanTemplateMarks(db, [...t.own])
  const parentsOfMoved = [...t.trashMoved].flatMap((id) => (a.placesOf.get(id) ?? b.placesOf.get(id) ?? '').split('\n').filter(Boolean))
  trashTemplateGhosts(db, now, [...written, ...t.lists, ...t.named, ...parentsOfMoved])
  yield

  // The tags whose blocks, containers, bindings or Template the reload
  // wrote, by name: and above a block read anew, the tag whose Template
  // holds it.
  const tagBlocks = new Set<string>(madeTags)
  const changedTags = new Set<string>(t.tags)
  const templates = new Set<string>()
  const above = (r: Read, id: string) => r.byId.get(id)?.parentId ?? (r.defs.has(id) ? PROPERTIES_BLOCK_ID : null)
  for (const id of [...t.own, ...t.went, ...t.placed, ...t.lists]) {
    for (const r of [a, b]) {
      let x: string | null = id
      let child: string | null = null
      for (let depth = 0; x !== null && depth < 64; depth++) {
        const parent = above(r, x)
        if (parent === TAGS_BLOCK_ID) {
          tagBlocks.add(x)
          const name = r.byId.get(x)?.heading.content
          if (name !== undefined) {
            changedTags.add(name)
            if (child !== null && r.byId.get(child)?.heading.kind === TEMPLATE_KIND) templates.add(name)
          }
          break
        }
        child = x
        x = parent
      }
    }
  }

  // 3b, 3b': each such tag's containers, and every tag's colour.
  ensureTagContainers(db, now, [...tagBlocks])
  ensureTagColors(db)
  yield

  // 4. The broadcast: a tag whose Template changed reaches every block it
  // reaches; any other tag, the blocks read anew that carry it, and the
  // carriers above a template copy read anew, whose missing rows come back.
  const carriers = new Set<string>([...t.own, ...t.placed, ...t.lists])
  for (const id of [...t.own, ...t.placed, ...t.lists, ...t.went]) {
    for (const r of [a, b]) {
      let x: string | undefined = id
      for (let depth = 0; x !== undefined && r.byId.get(x)?.heading.templateTag != null && depth < 64; depth++) {
        x = r.byId.get(x)?.parentId ?? undefined
      }
      if (x !== undefined) carriers.add(x)
    }
  }
  for (const name of changedTags) for (const id of blocksAtOrBelow(db, name)) carriers.add(id)
  const carried = statement(db, 'SELECT tag FROM block_tags WHERE block_id = ?', { pluck: true })
  const broadcast = new Set<string>([...templates, ...t.tagsBefore])
  for (const id of carriers) {
    for (const tag of carried.all(id) as string[]) for (const l of lineageOf(db, tag)) broadcast.add(l.tag)
  }
  for (const name of changedTags) broadcast.add(name)
  if (opts.syncTagTemplate !== undefined) {
    // In the load's order, by name.
    for (const tag of [...broadcast].sort()) {
      // A tag no block carries, and none below it: the load runs the tags
      // carried, and the ones above them, and makes a tag block for each.
      const reach = blocksAtOrBelow(db, tag)
      if (reach.length === 0) continue
      const targets = templates.has(tag) ? reach : reach.filter((id) => carriers.has(id))
      syncTagTemplate(ctx, tag, now, inOrder(targets))
      yield
    }
  }
  yield

  // 5, 6: a block named with no heading gets a row, in the order a load
  // meets its first link; one nothing names any more goes.
  const stubs = yield* settleNamedSteps(db, now, a, inOrder([...linksIn(db, written), ...t.went, ...t.named]), t.scope, t.names)
  yield

  // 8, 8b: each field row's source, and a task its mapped field disagrees
  // with: every block's sources first, then every block's task fields.
  const sourced = inOrder([...t.own, ...[...changedTags].flatMap((name) => blocksAtOrBelow(db, name))])
  for (let at = 0; at < sourced.length; at += SOURCES_STEP) {
    settleStoredSources(db, sourced.slice(at, at + SOURCES_STEP))
    yield
  }
  for (let at = 0; at < sourced.length; at += SOURCES_STEP) {
    reconcileTaskFieldsAtLoad(db, now, sourced.slice(at, at + SOURCES_STEP))
    yield
  }
  yield

  // 10: a block twice under one parent.
  collapseDuplicatePlacements(db, [...t.lists])

  // 12, 13, 13b: schema and calendar blocks out of the Library, and the
  // calendar's lists in date order.
  const touched = [...written, ...stubs]
  dropSchemaBlocksFromLibrary(db, touched)
  dropCalendarBlocksFromLibrary(db, touched)
  const calendar: Array<{ parentId: string; depth: number }> = []
  // The lists written, and the lists holding a heading read anew: a year or a
  // month retitled into no date, or a row into one, takes another place in
  // its parent's date order though the list itself is unchanged.
  const sortedLists = new Set(t.lists)
  for (const id of t.own) {
    const parent = a.byId.get(id)?.parentId
    if (parent != null) sortedLists.add(parent)
  }
  for (const parent of sortedLists) {
    if (parent === DAYS_BLOCK_ID) calendar.push({ parentId: parent, depth: 1 })
    else {
      const step = a.byId.get(parent)
      if (step?.ownDate != null) calendar.push({ parentId: parent, depth: step.parentId === DAYS_BLOCK_ID ? 2 : 3 })
    }
  }
  if (calendar.length > 0) sortCalendar(db, calendar)
  yield

  // 13c: the clone repairs. The first reads its days from the blocks touched up (E56).
  convertDayClonesToLinks(db, touched)
  yield
  // A row holding one link is refused while its parent holds the node, or
  // holds it inside itself, or while the node has no other place: a node
  // placed again, a row moved, or a row read anew that links the node or
  // holds it as a value (a place of it, `otherPlaces`; in a file the read
  // leaves out too, #1512) can lift that for a row the reload didn't write.
  const moved = [...t.placed].flatMap((id) => subtree(db, id))
  convertSoleLinkWrappers(db, [...touched, ...t.lists, ...t.named, ...soleLinksTo(db, [...t.placed, ...linksIn(db, touched)]), ...moved])
  yield
  // 13d: the tag each Calendar level gives, on the headings read anew (their tags were written again) and the nodes placed.
  if (touched.some((id) => isCalendarTag(db, id))) settleCalendarTags(db)
  else settleCalendarTagsOf(db, new Set([...touched, ...t.placed]))
  // 13e: the rows tags with text formulas build (docs/plans/built-text.md,
  // D6): the headings read anew or gone, and the rows a tag read anew builds
  // or built, from the keys of the text read or, where the read left a
  // row's file out, from its line, with the tags as the text before held
  // them.
  settleBuiltRows(db, t.lookups.pendingBuilt, [...t.own, ...t.went], (id) => {
    const heading = b.byId.get(id)?.heading
    return heading === undefined ? undefined : { name: heading.content, formula: heading.textBy === 'formula' }
  })

  // 14a: date values.
  settleDateValues(db, [...t.own])
  yield

  // 15: the Library in the order its pages were made: a page the text placed
  // in it goes to its creation's place, as the filing places one, and the
  // rest stay where the list had them. First, so the filing finds every page
  // in that order: a page the text put among pages made later would leave it
  // no key between its time's neighbours. A stub pass 5 filed is such a page
  // too: `makeStub` puts it last, where a load's sort moves it before any
  // page made after it.
  const libraryStubs = stubs.filter((id) => !a.trashed.has(id))
  if (t.lists.has(LIBRARY_BLOCK_ID) || libraryStubs.length > 0) yield* refileInLibrarySteps(db, [...t.placed, ...libraryStubs])
  yield
  // 15b: the Library's filing.
  // Only blocks with a row: the load files what its rows hold, and a place
  // whose heading went keeps no row (a load writes it as an empty heading).
  const hasRow = statement(db, 'SELECT 1 FROM blocks WHERE id = ?', { pluck: true })
  // And the nodes its fields hold now: a field holding a node with a row
  // files it (docs/plans/exact-clones.md, revised 2026-11-19).
  const filing = inOrder([
    ...written,
    ...t.named,
    ...linksIn(db, written),
    ...valueTargets(db, [...written]),
    ...stubs,
    ...madeTags,
    ...[...t.trashMoved].flatMap((id) => subtree(db, id)),
  ])
  const filingRows = filing.filter((id) => hasRow.get(id) !== undefined)
  const outside = unfiledOutside(db, a, t.scope, filingRows)
  yield* reconcileFilingInOrderSteps(db, filingRows, PASS_STEP)
  askFiledTogether(db, outside)
  yield

  // 16: what the trash holds, after the places the passes changed.
  if (nearTrash) settleTrashHeld(db)

  seedIfNeeded(db)
}

/** A block and every block placed under it, at any depth. */
function subtree(db: Database, root: string): string[] {
  const out: string[] = []
  const kids = statement(db, 'SELECT block_id FROM placements WHERE parent_id = ?', { pluck: true })
  const seen = new Set<string>()
  const walk = [root]
  while (walk.length > 0) {
    const id = present(walk.pop())
    if (seen.has(id)) continue
    seen.add(id)
    out.push(id)
    for (const k of kids.all(id) as string[]) walk.push(k)
  }
  return out
}

/** The rows whose whole text is one link to one of `targets`. */
function soleLinksTo(db: Database, targets: readonly string[]): string[] {
  if (targets.length === 0) return []
  return statement(
    db,
    "SELECT source_id FROM block_links WHERE target IN (SELECT value FROM json_each(?)) AND source_kind = 'block' AND sole = 1 AND kind IN ('id', 'ref')",
    { pluck: true },
  ).all(JSON.stringify(targets)) as string[]
}

/** The blocks `ids`' texts and values link to now. */
function linksIn(db: Database, ids: readonly string[]): string[] {
  if (ids.length === 0) return []
  return statement(
    db,
    "SELECT l.target FROM block_links l WHERE l.kind = 'id' AND l.source_kind = 'block' AND l.source_id IN (SELECT value FROM json_each(?)) " +
      'UNION ALL SELECT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id ' +
      'WHERE v.ref_block_id IS NOT NULL AND bp.block_id IN (SELECT value FROM json_each(?))',
    { pluck: true },
  ).all(JSON.stringify(ids), JSON.stringify(ids)) as string[]
}

/** Whether the read leaves out `file`, or the part of it the texts leave out: a heading there is asked for. */
const leftOut = (scope: ReadScope, file: string | null): file is string => file !== null && (!scope.files.has(file) || scope.parts?.has(file) === true)

/**
 * Asks, into `needed`, for each heading of `ids` the read leaves out
 * (`leftOut`); how many it asked for.
 */
function askHeadings(a: Read, scope: ReadScope | undefined, ids: Iterable<string>, needed: Map<string, Set<string>>): number {
  if (scope === undefined) return 0
  let asks = 0
  for (const id of ids) {
    if (a.order.has(id)) continue
    const file = scope.where.headingFile(id)
    if (!leftOut(scope, file)) continue
    addToSet(needed, file, id)
    asks++
  }
  return asks
}

/** What the filing may place in the Library with no heading in the read: each page's file, and every page it may place made at their times. */
interface FiledOutside {
  files: Map<string, string>
  same: string[]
}

/**
 * Before the filing (pass 15b): the pages of `ids` it may place in the
 * Library, held nowhere there now, whose headings the read leaves out, each
 * with its file, read now: `headingFile` answers by the Library's month for
 * a page filed. And the pages of `ids` held nowhere there made at their
 * times. Null when there are none, as nearly always.
 */
function unfiledOutside(db: Database, a: Read, scope: ReadScope | undefined, ids: readonly string[]): FiledOutside | null {
  if (scope === undefined) return null
  const filed = statement(db, 'SELECT 1 FROM placements WHERE block_id = ? AND parent_id = ?', { pluck: true })
  const files = new Map<string, string>()
  for (const id of ids) {
    if (a.order.has(id) || filed.get(id, LIBRARY_BLOCK_ID) !== undefined) continue
    const file = scope.where.headingFile(id)
    if (leftOut(scope, file)) files.set(id, file)
  }
  if (files.size === 0) return null
  const same = statement(
    db,
    'SELECT id FROM blocks WHERE id IN (SELECT value FROM json_each(?)) ' +
      'AND created_at IN (SELECT created_at FROM blocks WHERE id IN (SELECT value FROM json_each(?))) ' +
      'AND id NOT IN (SELECT block_id FROM placements WHERE parent_id = ?)',
    { pluck: true },
  ).all(JSON.stringify(ids), JSON.stringify([...files.keys()]), LIBRARY_BLOCK_ID) as string[]
  return { files, same }
}

/**
 * The pages the filing placed in the Library stand among the pages made
 * with them in the order a load files them, its blocks', the files'
 * (`sortLibrary` keeps it). The reload files them in the order of the
 * headings it read, one the read leaves out last: where it placed two or
 * more made at one time, the heading of each the read leaves out is asked
 * for (`unfiledOutside`), and the next try ranks it (backlog #102).
 */
function askFiledTogether(db: Database, outside: FiledOutside | null): void {
  if (outside === null) return
  const made = statement(db, 'SELECT b.created_at FROM blocks b JOIN placements p ON p.block_id = b.id WHERE b.id = ? AND p.parent_id = ?', { pluck: true })
  const byTime = new Map<number, string[]>()
  for (const id of outside.same) {
    const at = made.get(id, LIBRARY_BLOCK_ID) as number | undefined
    if (at === undefined) continue
    const together = byTime.get(at)
    if (together === undefined) byTime.set(at, [id])
    else together.push(id)
  }
  const needed = new Map<string, Set<string>>()
  for (const together of byTime.values()) {
    if (together.length < 2) continue
    for (const id of together) {
      const file = outside.files.get(id)
      if (file !== undefined) addToSet(needed, file, id)
    }
  }
  if (needed.size > 0) throw new NeedFiles([], needed)
}

/**
 * What passes 5 and 6 read for a block with no heading: the first live text
 * linking it and the first value naming it, each in the order a load reads
 * the texts, and the headings those answers need that the read leaves out,
 * by file (`needed`), asked for at once, so the read grows once (E51).
 */
function stubLabels(db: Database, a: Read, scope: ReadScope | undefined, names: ReadonlyMap<string, string>) {
  const linkers = statement(
    db,
    "SELECT l.source_id FROM block_links l JOIN blocks b ON b.id = l.source_id WHERE l.target = ? AND l.kind = 'id' AND l.source_kind = 'block' AND l.source_id NOT IN (SELECT block_id FROM trash) AND (b.kind IS NULL OR b.kind != ?)",
    { pluck: true },
  )
  const content = statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true })
  const valuesNaming = statement(
    db,
    'SELECT bp.block_id AS holder, v.value FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE v.ref_block_id = ? ORDER BY v.rowid',
  )
  const nameEmpty = statement(db, "UPDATE block_property_values SET value = ? WHERE ref_block_id = ? AND value = ''")
  const needed = new Map<string, Set<string>>()
  const askFor = (ids: Iterable<string>): number => askHeadings(a, scope, ids, needed)
  const linkIn = (source: string, id: string) => extractInlineLinks((content.get(source) as string | undefined) ?? '').find(([uuid]) => uuid === id)?.[1]
  return {
    needed,
    /** The first live text linking `id`, a text the read leaves out read too: null while one is asked for. */
    firstLink(id: string): { label: string; at: number } | null {
      let best: { label: string; at: number } | null = null
      const sources = linkers.all(id, CODE_KIND) as string[]
      if (askFor(sources) > 0) return null
      for (const source of sources) {
        const at = a.order.get(source) ?? Number.MAX_SAFE_INTEGER
        if (best !== null && at >= best.at) continue
        const label = linkIn(source, id)
        if (label !== undefined) best = { label, at }
      }
      return best
    },
    /** Whether a live text links `id` with a label. */
    labelled: (id: string): boolean => (linkers.all(id, CODE_KIND) as string[]).some((source) => linkIn(source, id) !== undefined),
    /**
     * The label of the first value naming `id`: its holder's heading first,
     * then the holder's own order (#103). A label stored empty follows its
     * node (E22): the node dropped with its holder keeps the name it had
     * (F7). Holders that agree need no order; null while one the read leaves
     * out is asked for; undefined when no value names it.
     */
    firstValue(id: string): string | null | undefined {
      const rows = valuesNaming.all(id) as Array<{ holder: string; value: string }>
      const label = (value: string) => (value !== '' ? value : (names.get(id) ?? value))
      const [first] = rows
      if (first === undefined) return undefined
      if (rows.every((r) => label(r.value) === label(first.value))) return label(first.value)
      if (askFor(rows.map((r) => r.holder)) > 0) return null
      let best = { label: label(first.value), at: Number.MAX_SAFE_INTEGER }
      for (const r of rows) {
        const at = a.order.get(r.holder) ?? Number.MAX_SAFE_INTEGER
        if (at < best.at) best = { label: label(r.value), at }
      }
      return best.label
    },
    /**
     * `id` made again as `label`, another name than the one its labels
     * stored empty followed (#103): those labels keep the name their lines
     * hold, and the node's row empties the ones that follow it (migration
     * v40's trigger), as a load stores them.
     */
    keepLines(id: string, label: string): void {
      const was = names.get(id)
      if (was !== undefined && was !== label) nameEmpty.run(was, id)
    },
  }
}

/**
 * Passes 5 and 6 over `candidates`: a block a live text links to (code links
 * none, C3, #1307), with no heading, gets a row labelled as its first link
 * reads and a Library entry; one only a value names gets a row alone,
 * labelled as the first value naming it reads (`stubLabels`,
 * `settleUnheadedBlocks`). A row the load made so, that nothing names any
 * more, goes. Returns the rows made, `STUBS_STEP` a step (EA15b part 4b).
 */
function* settleNamedSteps(
  db: Database,
  now: number,
  a: Read,
  candidates: readonly string[],
  scope: ReadScope | undefined,
  names: ReadonlyMap<string, string>,
): Generator<void, string[], void> {
  const made: string[] = []
  const valueLabel = statement(db, 'SELECT value FROM block_property_values WHERE ref_block_id = ? ORDER BY rowid LIMIT 1', { pluck: true })
  const exists = statement(db, 'SELECT 1 FROM blocks WHERE id = ?', { pluck: true })
  const placedAt = statement(db, 'SELECT 1 FROM placements WHERE block_id = ? LIMIT 1', { pluck: true })
  const inTrash = statement(db, 'SELECT 1 FROM trash WHERE block_id = ?', { pluck: true })
  const dropBlock = statement(db, 'DELETE FROM blocks WHERE id = ?')
  const read = stubLabels(db, a, scope, names)
  const linked: Array<{ id: string; label: string; at: number }> = []
  const valued: Array<{ id: string; label: string }> = []
  for (const id of new Set(candidates)) {
    if (a.byId.has(id) || a.defs.has(id)) continue
    // A block that has its row takes no label (`makeStub` leaves it): whether
    // a live text or a value names it is all the pass asks, which the index
    // answers and no file's order does (E51).
    const there = exists.get(id) !== undefined
    const link = there ? (read.labelled(id) ? { label: '', at: 0 } : null) : read.firstLink(id)
    if (link !== null) {
      linked.push({ id, ...link })
      continue
    }
    const value = there ? (valueLabel.get(id) as string | undefined) : read.firstValue(id)
    if (value === null) continue
    if (value !== undefined) valued.push({ id, label: value })
    else if (there && placedAt.get(id) === undefined && inTrash.get(id) === undefined) dropBlock.run(id)
  }
  if (read.needed.size > 0) throw new NeedFiles([], read.needed)
  // Linked first, by where a load meets the link, as the pass makes them.
  linked.sort((x, y) => x.at - y.at)
  let asked = 0
  for (const { id, label } of linked) {
    if (makeStub(db, id, label, !a.trashed.has(id), now)) made.push(id)
    if (++asked % STUBS_STEP === 0) yield
  }
  for (const { id, label } of withoutTextValues(db, a, valued)) {
    if (exists.get(id) === undefined) read.keepLines(id, label)
    makeStub(db, id, label, false, now)
    if (++asked % STUBS_STEP === 0) yield
  }
  return made
}

/**
 * `valued` less the ids a value line with no label names when no block has
 * them: each such line keeps the text it was typed as, by the load's rule
 * (`keepBareValueAsText`, backlog #2086), and needs no row. The ids named bare
 * are those the read's Properties outlines name so (#1830), as a load gathers
 * them. A node a rename left behind has a block, so the reload needs no note
 * of those, which the load passes.
 */
function withoutTextValues<T extends { id: string; label: string }>(db: Database, a: Read, valued: readonly T[]): readonly T[] {
  if (!valued.some((v) => v.label === '')) return valued
  const bare = new Set(a.blocks.flatMap((b) => b.bareValueIds ?? []))
  const trashed = new Set(a.trashed.keys())
  return valued.filter(({ id, label }) => !(label === '' && bare.has(id) && keepBareValueAsText(db, id, trashed)))
}
