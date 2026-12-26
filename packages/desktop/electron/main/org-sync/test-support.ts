// Helpers for tests that read the org files Aleph writes, and compare two
// indexes of them.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { expect } from 'vitest'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { joinFolder, namedByLayout, splitText } from '@aleph/org'
import { formatPropertyName, hostTimeZone, parseOrgDate, present, type GraphSnapshot, now as clockNow } from '@aleph/shared'
import { leftOut, readOrgFileRecords, recordOrgFiles } from '../org-file-state.js'
import { listWholeFolder, orgWriteStaging, readOrgTexts, writeOrgFiles } from '../workspace-folder.js'
import { openDatabase } from '../db/index.js'
import { searchBlocks } from '../services/block-search.js'
import { readCalendarBlocks } from '../services/calendar-blocks.js'
import type { Ctx } from '../services/context.js'
import { settleCounts } from '../services/kept-counts.js'
import { settlePins } from '../services/place-pins.js'
import { settleGraph } from '../services/graph-kept.js'
import { readTrashWindows } from '../services/trash-view.js'
import { loadWorkspace } from './load.js'
import { renderWorkspace, serializeWorkspace, type RenderedFolder } from './sync.js'
import type { RenderedOrg } from './org-writer.js'
import { unwrittenAfter } from '../workspace-trash.js'
import { FormulaKeeper } from '../services/formula-kept.js'
import { snapshotFormulaReads } from '../session/copies.js'
import { SnapshotWriter } from './snapshot.js'
import { snapshotsHere } from './snapshot-builds.js'
import { renderTrash } from './trash-render.js'
import { settleBuilds, stepBuilds } from '../services/built-settle.js'
import { pickCanonicalPlacement } from '../services/ancestor-paths.js'
import { getBlockReferences, getInverseRelations } from '../services/references.js'
import { readTaggedWindow } from '../services/tagged-window.js'
import { getUnlinkedMentions } from '../services/unlinked-mentions.js'

export { withoutPropertyDrawers } from '../../../test-support/org-text.js'

/** `text`, one text in the writer's shape, written into `folder` as its files (EA12a), its months in `zone`. */
export function writeFolderText(folder: string, text: string, zone = hostTimeZone()): void {
  for (const [path, file] of splitText(text, zone)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true })
    writeFileSync(join(folder, path), file, 'utf8')
  }
}

/**
 * `text` as a load reads it once it is a folder (EA12a): cut into the files
 * and joined again, Root's anchors in their files' order and Root made from
 * Home's creation; its months in `zone`.
 */
export function throughFolder(text: string, zone = hostTimeZone()): string {
  return joinFolder(splitText(text, zone)).text
}

/** The load version's corpus (`corpus/workspace/`, EA12a), as the one text a load of it reads. */
export function corpusText(): string {
  return readFolderText(join(import.meta.dirname, 'corpus', 'workspace'))
}

/** The one text a load of `folder` reads: its files, joined. */
export function readFolderText(folder: string): string {
  return joinFolder(readOrgTexts(folder, [...listWholeFolder(folder).keys()].filter(namedByLayout))).text
}

/**
 * The name a load of `text` (one text in the writer's shape) gives the block
 * `id` with its heading cut out, as the files stand until a save writes a
 * node a session made for a link to a block gone: pass 5 names it after the
 * link it reads first (`makeStub`, backlog #1971). Undefined when it makes none.
 */
export function nameALoadGives(text: string, id: string, zone = hostTimeZone()): string | undefined {
  const heading = new RegExp(`^\\*+ [^\\n]*\\n:PROPERTIES:\\n:ID: ${id}\\n(?:[^\\n]*\\n)*?:END:\\n`, 'm')
  expect(text, `the text holds ${id}'s heading`).toMatch(heading)
  const dir = mkdtempSync(join(tmpdir(), 'aleph-name-a-load-gives-'))
  const db = openDatabase(dir)
  try {
    loadWorkspace(db, throughFolder(text.replace(heading, ''), zone), { zone })
    return db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string | undefined
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * A render's files saved into `folder` and recorded, as a session's save
 * does: a whole render's every file written, the ones it left out removed;
 * the writer's files reached by its writes (EA12b), and what they leave out
 * asked again of the blocks it names. `indexDir` holds a save's staging.
 */
export function saveFolder(
  db: Database,
  folder: string,
  indexDir: string,
  out: RenderedFolder | RenderedOrg,
  loadVersion = 'b',
  now = clockNow(),
): void {
  const whole = !('whole' in out) || out.whole
  const changes = new Map<string, string | null>([...out.files].map(([path, text]) => [path, text === null ? null : String(text)]))
  if (whole) for (const path of readOrgFileRecords(db).keys()) if (!out.files.has(path)) changes.set(path, null)
  const { wrote, gone } = writeOrgFiles(folder, orgWriteStaging(indexDir), changes)
  const carries = 'written' in out ? out.written : out.carries
  const unwritten = 'written' in out ? { all: leftOut(db, out.written) } : unwrittenAfter(db, out, renderTrash(db, carries), null)
  recordOrgFiles(db, wrote, gone, unwritten, loadVersion, now)
}

/** Load `text` into a fresh index and write it back. */
export function reserialize(text: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-reserialize-'))
  try {
    const db = openDatabase(dir)
    try {
      loadWorkspace(db, text)
      return serializeWorkspace(db)
    } finally {
      db.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Every live year, month and day of the Calendar, by id: a kept open's are a
 * load's, a day the files leave out gone (backlog #1350).
 */
export function calendarIds(db: Database): string[] {
  return readCalendarBlocks(db)
    .map(c => c.id)
    .sort()
}

/**
 * `db` with the rows' text its load left to build built, as the session's
 * steps build it after an open (docs/plans/built-text.md, D9): a load reads
 * each row and builds nothing, and where a typed text stands is the build's.
 */
export function builtUp(db: Database): Database {
  settleBuilds(db)
  while (stepBuilds(db, Infinity).more);
  return db
}

/**
 * The graph as the index holds it, without ids and times a load mints: what
 * two indexes of the same files hold alike (P1's kept index, EA11's reload).
 */
export function graphOf(db: Database) {
  const all = <T>(sql: string) => db.prepare(sql).all() as T[]
  // A Date value's block holds its stamp and is written as the stamp alone,
  // so a rebuild gives it a new id, as it gives a line holding pills one
  // (docs/plans/datetime.md, DT1). Such a block reads as its stamp.
  const stamps = new Set(
    all<{ id: string; content: string }>(
      'SELECT id, content FROM blocks WHERE id NOT IN (SELECT block_id FROM placements)',
    )
      .filter(b => parseOrgDate(b.content) !== null)
      .map(b => b.id),
  )
  // A year, month or day the file leaves out is the session's own until
  // the next open drops it (backlog #1350): a fresh index of the files has
  // none. `kept-index.test.ts` holds a kept open's Calendar to a load's.
  const files = renderWorkspace(db)
  const ownDays = new Set(readCalendarBlocks(db).map(c => c.id).filter(id => !files.written.has(id)))
  const blocks = all<Record<string, unknown>>(
    'SELECT id, content, kind, template_tag, template_source_id, note, task_state, code_header, clip_place, clip_document, icon, cover FROM blocks ORDER BY id',
  )
    .filter(b => !ownDays.has(b.id as string))
    .map(b => (stamps.has(b.id as string) ? { ...b, id: 'a stamp' } : b))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  // Ties broken by insertion, as the writer breaks them: seeding an anchor
  // the file lacks can give it a position another row already has.
  const children = all<{ parent_id: string; block_id: string; is_reference: number }>(
    'SELECT parent_id, block_id, is_reference FROM placements ORDER BY parent_id, position, rowid',
  )
    .filter(r => !ownDays.has(r.block_id))
    .map(r => `${r.parent_id} > ${r.block_id}${r.is_reference === 1 ? ' (ref)' : ''}`)
  // A tag a Calendar level gives (`services/calendar-tags.ts`) is told apart from a node's own, and a day the files leave out carries none in a load.
  const tags = all<{ block_id: string; tag: string; implied: number }>('SELECT block_id, tag, implied FROM block_tags ORDER BY 1, 2')
    .filter(r => !ownDays.has(r.block_id))
    .map(r => `${r.block_id} #${r.tag}${r.implied === 1 ? ' (by its Calendar level)' : ''}`)
  const properties = all<{ block_id: string; key: string; property_id: string | null; source: string }>(
    'SELECT block_id, key, property_id, source FROM block_properties ORDER BY 1, 2, 3',
  ).map(r => `${r.block_id} ${r.key} ${r.property_id ?? '-'} ${r.source}`)
  const values = all<{ block_id: string; value: string; ref_block_id: string | null }>(
    'SELECT bp.block_id, v.value, v.ref_block_id FROM block_property_values v ' +
      // By field, then place: a label that follows its node is empty (EA15b part 2), and two fields' values tie on their places.
      // Two fields of one name (two definitions, #1374) in the order the app and the writer show them, not as a plan scans them (#1512).
      'JOIN block_properties bp ON bp.id = v.property_id ORDER BY 1, bp.key, bp.created_at, bp.rowid, v.position, 2',
  ).map(r => `${r.block_id} = ${r.value} ${r.ref_block_id === null ? '-' : stamps.has(r.ref_block_id) ? 'a stamp' : r.ref_block_id}`)
  const hidden = all<{ block_id: string; property_id: string }>(
    'SELECT block_id, property_id FROM block_hidden_fields ORDER BY 1, 2',
  ).map(r => `${r.block_id} hides ${r.property_id}`)
  // The Template rows taken out of each block (docs/plans/template-rows-you-delete.md).
  const declined = all<{ block_id: string; source_id: string }>(
    'SELECT block_id, source_id FROM block_template_declines ORDER BY 1, 2',
  ).map(r => `${r.block_id} declines ${r.source_id}`)
  // The trash whole, to the minute the trash file keeps when each went
  // (EA4), and the Graph's places, widths and covers' places: a fresh index reads them from
  // the folder (V2). A place by its node, a drawn node's own over its
  // layout's, and the own places of nodes not drawn: a fresh index takes a
  // drawn node's as its layout (EA14d, part 5).
  // An entry's records go with it (docs/plans/restore-puts-links-back.md).
  const trash = all<{ block_id: string; trashed_at: number; root_id: string | null; unlinked: string | null; value_from: string | null }>(
    'SELECT block_id, trashed_at, root_id, unlinked, value_from FROM trash ORDER BY 1',
  ).map(
    r =>
      `${r.block_id} at ${Math.floor(r.trashed_at / 60_000)}${r.root_id === null ? '' : ` with ${r.root_id}`}` +
      `${r.unlinked === null ? '' : ` unlinked ${r.unlinked}`}${r.value_from === null ? '' : ` from ${r.value_from}`}`,
  )
  const positions = all<{ node_id: string; x: number; y: number }>(
    `SELECT n.id AS node_id, COALESCE(p.x, l.x) AS x, COALESCE(p.y, l.y) AS y FROM graph_nodes n
       LEFT JOIN graph_node_positions p ON p.node_id = n.id LEFT JOIN graph_layout l ON l.slot = n.slot
      WHERE p.node_id IS NOT NULL OR l.slot IS NOT NULL
     UNION ALL
     SELECT node_id, x, y FROM graph_node_positions WHERE node_id NOT IN (SELECT id FROM graph_nodes)
     ORDER BY 1`,
  ).map(r => `${r.node_id} [${r.x}, ${r.y}]`)
  const widths = all<{ block_id: string; path: string; width: number }>(
    'SELECT block_id, path, width FROM asset_widths ORDER BY 1, 2',
  ).map(r => `${r.block_id} ${r.path} ${r.width}`)
  const covers = all<{ block_id: string; path: string; y: number }>(
    'SELECT block_id, path, y FROM cover_positions ORDER BY 1, 2',
  ).map(r => `${r.block_id} ${r.path} ${r.y}`)
  // A trail's question (TQ3), as its drawer names it.
  const trails = all<Record<string, unknown>>(
    'SELECT block_id, from_id, from_label, to_id, to_label FROM block_trails ORDER BY 1',
  )
  // A search node's question, as its drawer's `:QUERY:` names it.
  const queries = all<Record<string, unknown>>('SELECT block_id, query_json FROM block_search_queries ORDER BY 1')
  // The links every text holds (EA5), a value's by its holder: a load gives
  // a value row a new id.
  const links = all<{ source_kind: string; source_id: string; holder: string | null; kind: string; target: string; sole: number }>(
    `SELECT l.source_kind, l.source_id, bp.block_id AS holder, l.kind, l.target, l.sole FROM block_links l
       LEFT JOIN block_property_values v ON l.source_kind = 'value' AND v.id = l.source_id
       LEFT JOIN block_properties bp ON bp.id = v.property_id`,
  )
    .map(r => {
      const source = r.source_kind === 'value' ? `a value of ${String(r.holder)}` : `${r.source_kind} ${stamps.has(r.source_id) ? 'a stamp' : r.source_id}`
      return `${source}: ${r.kind} ${r.target}${r.sole === 1 ? ' (sole)' : ''}`
    })
    .sort()
  // A list's view (V1), as the file names it.
  const views = all<Record<string, unknown>>(
    'SELECT block_id, sort_by, sort_property_id, sort_desc, group_property_id, hide_done, show_fields, show_path, layout, card_picture, card_picture_property_id, numbered FROM block_views ORDER BY 1',
  )
  const settings = [
    ...all<Record<string, unknown>>('SELECT * FROM tag_colors ORDER BY 1'),
    ...all<Record<string, unknown>>('SELECT * FROM tag_extends ORDER BY 1, 2'),
    ...all<Record<string, unknown>>('SELECT * FROM tag_tasks ORDER BY 1'),
    ...all<Record<string, unknown>>('SELECT * FROM tag_clippings ORDER BY 1'),
    ...all<Record<string, unknown>>('SELECT * FROM tag_text_formulas ORDER BY 1'),
    // A built row's line (docs/plans/built-text.md, D7).
    ...all<Record<string, unknown>>('SELECT * FROM built_rows ORDER BY 1'),
    ...all<Record<string, unknown>>('SELECT * FROM tag_children ORDER BY 1'),
    ...all<Record<string, unknown>>(
      'SELECT id, type, multi, values_mode, suggest_saved FROM property_definitions ORDER BY 1',
    ),
  ]
  // The counts search and the Tags page read (EA8), settled as a read
  // settles them.
  settleCounts(db)
  const carriers = all<{ tag: string; count: number }>('SELECT tag, count FROM tag_carriers ORDER BY 1').map(r => `${r.tag} ${r.count}`)
  // The tags' kept lineage and each tag's properties through it (migration
  // v52), kept by triggers a load rests and fills: by name, since a load
  // makes the block of a tag only an `:EXTENDS:` names.
  const lineage = [
    ...all<{ tag: string; ancestor: string; depth: number }>('SELECT tag, ancestor, depth FROM tag_lineage ORDER BY 1, 2, 3').map(
      r => `${r.tag} < ${r.ancestor} ${r.depth}`,
    ),
    ...all<{ tag: string; property_id: string; required: number; depth: number }>(
      'SELECT tag, property_id, required, depth FROM effective_tag_properties ORDER BY 1, 2',
    ).map(r => `${r.tag} has ${r.property_id} ${r.depth}${r.required === 1 ? ' required' : ''}`),
  ]
  // A Date value's block, which a load mints afresh, by its stamp: a value
  // names it, so it has a count (docs/plans/exact-clones.md, revised
  // 2026-11-19).
  const places = all<{ block_id: string; places: number; filed: number }>('SELECT block_id, places, filed FROM block_places ORDER BY 1')
    .filter(r => !ownDays.has(r.block_id))
    .map(r => `${stamps.has(r.block_id) ? 'a stamp' : r.block_id} ${r.places}${r.filed === 1 ? ' filed' : ''}`)
    .sort()
  // The kept graph (EA14b), settled as a read settles it: its nodes and
  // edges by id, whatever slots they hold, a Date value's block by its
  // stamp, and the index's own days and their edges left out, with an
  // untagged node whose every edge reaches one (docs/plans/graph-values.md:
  // its values draw no node of their own to hold it in the graph).
  settleGraph(db)
  const node = (id: string) => (stamps.has(id) ? 'a stamp' : id)
  const edges = all<{ s: string; t: string; kind: number }>(
    'SELECT s.id AS s, t.id AS t, e.kind FROM graph_edges e JOIN graph_nodes s ON s.slot = e.source JOIN graph_nodes t ON t.slot = e.target',
  ).filter(r => !ownDays.has(r.s) && !ownDays.has(r.t))
  const ending = new Set(edges.flatMap(r => [r.s, r.t]))
  const graph = [
    ...all<{ id: string; kind: number; tag: string | null }>(
      'SELECT n.id, n.kind, t.tag FROM graph_nodes n LEFT JOIN graph_tags t ON t.idx = n.tag',
    )
      .filter(r => !ownDays.has(r.id) && (r.tag !== null || ending.has(r.id)))
      .map(r => `node ${node(r.id)} ${r.kind} ${r.tag ?? ''}`),
    ...edges.map(r => `edge ${node(r.s)} ${node(r.t)} ${r.kind}`),
  ].sort()
  // The Map's pins (docs/plans/map-section.md, part 2), settled as a read settles them.
  settlePins(db)
  const pins = [
    ...all<{ place_id: string; made: number; named: number; notes: number }>('SELECT place_id, made, named, notes FROM place_pins ORDER BY 1').map(
      r => `pin ${r.place_id} made ${r.made} named ${r.named} notes ${r.notes}`,
    ),
    ...all<{ place_id: string; block_id: string; how: number }>('SELECT place_id, block_id, how FROM place_notes ORDER BY 1, 2').map(
      r => `note ${r.place_id} ${r.block_id} ${r.how}`,
    ),
  ]
  const ctx: Ctx = { db, requestOrgSync: () => {} }
  const found = (q: string) => searchBlocks(ctx, q).map(b => b.block.id).sort()
  return {
    carriers,
    lineage,
    places,
    pins,
    graph,
    file: files.text,
    trashFile: renderTrash(db, files.written).text,
    listed: present(readTrashWindows(ctx, [[0, Number.MAX_SAFE_INTEGER]])[0]).rows.map(e => e.ids.join(' ')),
    blocks,
    children,
    tags,
    properties,
    values,
    hidden,
    declined,
    views,
    trails,
    queries,
    links,
    // The file nodes (E106, migration v50), kept by triggers a load rests and `fillLinks` fills.
    fileNodes: all<{ block_id: string; path: string; label: string }>('SELECT block_id, path, label FROM file_nodes ORDER BY 1').map(
      r => `${r.block_id} ${r.path} ${r.label}`,
    ),
    trash,
    positions,
    widths,
    covers,
    settings,
    search: { step: found('step'), detail: found('detail'), ana: found('Ana') },
  }
}

export type Graph = ReturnType<typeof graphOf>

/** Each part of two graphs, with only what differs spelled out; empty when they hold alike. */
export function graphDiff(kept: Graph, rebuilt: Graph): string {
  const lines = (v: unknown): string[] =>
    Array.isArray(v) ? v.map(x => (typeof x === 'string' ? x : JSON.stringify(x))) : [JSON.stringify(v)]
  const diffs: string[] = []
  for (const key of Object.keys(rebuilt) as Array<keyof typeof rebuilt>) {
    if (key === 'file' || key === 'trashFile') {
      if (kept[key] !== rebuilt[key]) diffs.push(`${key}: the two indexes write different text`)
      continue
    }
    const k = lines(kept[key])
    const r = lines(rebuilt[key])
    const onlyKept = k.filter(x => !r.includes(x))
    const onlyRebuilt = r.filter(x => !k.includes(x))
    if (onlyKept.length === 0 && onlyRebuilt.length === 0 && k.join() !== r.join()) {
      diffs.push(`${key}, in another order:\n  kept: ${k.join('\n        ')}\n  rebuilt: ${r.join('\n           ')}`)
    } else if (onlyKept.length > 0 || onlyRebuilt.length > 0) {
      diffs.push(`${key}:\n  only kept: ${onlyKept.join('\n             ')}\n  only rebuilt: ${onlyRebuilt.join('\n                ')}`)
    }
  }
  return diffs.join('\n')
}

/** One of a page's relation groups as the Mac lists it: its title, and its entries' block ids in order. */
export interface RelationGroup {
  title: string
  entries: string[]
}

/** More entries than any fixture's group holds: every group read whole. */
const EVERY_ENTRY = 10_000

/**
 * The groups the Mac lists on `id`'s page, reached through `cameThrough`,
 * in its order, each left out when empty (backlog #1801): Made here and the
 * sections an inverse name gives, then References' Tagged with this,
 * Mentioned in, Cloned in, each Appears as, Used by tags, Held by, Extended
 * by and Unlinked mentions. The Clippings, which the phone doesn't list,
 * and Related are left out. `tag` is the page's name when it is a tag.
 */
function macRelationGroups(ctx: Ctx, id: string, cameThrough: string | null, tag: string | null): RelationGroup[] {
  const groups: RelationGroup[] = []
  const add = (title: string, entries: string[]) => {
    if (entries.length > 0) groups.push({ title, entries })
  }
  for (const s of getInverseRelations(ctx, id, EVERY_ENTRY, true)) add(s.name, s.entries.map(e => e.block.id))
  if (tag !== null) add('Tagged with this', readTaggedWindow(ctx, tag, 0, EVERY_ENTRY).rows.map(e => e.block.id))
  const refs = getBlockReferences(ctx, id, EVERY_ENTRY, 0, EVERY_ENTRY, 0, EVERY_ENTRY, 0, cameThrough)
  add('Mentioned in', refs.mentionedIn.map(e => e.block.id))
  add('Cloned in', refs.clonedIn.map(e => e.parent.block.id))
  for (const g of refs.appearsAsProperty) add(`Appears as ${formatPropertyName(g.propertyName)}`, g.entries.map(e => e.block.id))
  add('Used by tags', refs.usedByTags.map(e => e.block.id))
  add('Held by', refs.heldBy.map(e => e.block.id))
  add('Extended by', refs.extendedBy.map(e => e.block.id))
  add('Unlinked mentions', getUnlinkedMentions(ctx, id, EVERY_ENTRY, 0).entries.map(e => e.block.id))
  return groups
}

/**
 * The parity fixture of a page's relations (backlog #1801), written into
 * `packages/shared/fixtures/relations.json` beside `snapshot` itself: for
 * every node of `snapshot`, the place its page is reached through, its
 * canonical place's parent as the Mac's trail shows it, and the groups the
 * Mac lists there.
 */
export function relationsFixture(ctx: Ctx, snapshot: GraphSnapshot): Record<string, { cameThrough: string | null; groups: RelationGroup[] }> {
  const tagOf = new Map(Object.entries(snapshot.tags).map(([name, t]) => [t.id, name]))
  const out: Record<string, { cameThrough: string | null; groups: RelationGroup[] }> = {}
  for (const id of Object.keys(snapshot.nodes).sort()) {
    const cameThrough = pickCanonicalPlacement(ctx, id)?.parentId ?? null
    out[id] = { cameThrough, groups: macRelationGroups(ctx, id, cameThrough, tagOf.get(id) ?? null) }
  }
  return out
}

/**
 * A fixture the phone's tests decode (packages/mobile, ContractTests.swift and others): written again with
 * `ALEPH_WRITE_FIXTURES=1`; otherwise the committed copy must be what this run writes.
 */
export function phoneFixture(name: string, text: string): void {
  const file = new URL(`../../../../shared/fixtures/${name}`, import.meta.url)
  if (process.env['ALEPH_WRITE_FIXTURES'] === '1') writeFileSync(file, text)
  else expect(readFileSync(file, 'utf8'), `packages/shared/fixtures/${name} differs from what the Mac writes now: run snapshot.test.ts with ALEPH_WRITE_FIXTURES=1, read the diff and commit it`).toBe(text)
}

/** The snapshot a session's writer writes into `folder` at quit, its formulas' values worked out by a keeper opened on `ctx`. */
export async function writtenWithFormulas(ctx: Ctx, folder: string): Promise<GraphSnapshot> {
  const keeper = new FormulaKeeper()
  const withKeeper: Ctx = { ...ctx, formulas: keeper }
  keeper.open(withKeeper)
  await keeper.settled()
  const writer = new SnapshotWriter({ folder, ctx: () => withKeeper, builds: () => snapshotsHere(folder, () => ctx.db), pending: () => false, web: () => ({}), ...snapshotFormulaReads(keeper) })
  try {
    writer.saved()
    await writer.finish(60_000)
  } finally {
    writer.close()
    keeper.clear()
  }
  return JSON.parse(readFileSync(join(folder, '.aleph', 'snapshot.json'), 'utf8')) as GraphSnapshot
}
