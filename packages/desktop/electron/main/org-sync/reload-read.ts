// One version of the workspace as a reload reads it, and what its comparison reads of two versions (split of reload.ts,
// docs/plans/split-reload.md, seam 4): the load's walks in pieces (EA15b part 4b, step 7b), a heading's own rows, the bindings and fields it
// names, and the index's places between two keys.
import type { Database } from 'better-sqlite3'
import { DAYS_BLOCK_ID, LIBRARY_BLOCK_ID, PROPERTIES_BLOCK_ID, ROOT_BLOCK_ID, TAGS_BLOCK_ID, graftTrash, parse, parseInChunks, type OrgBlock } from '@aleph/org'
import { statement } from '../db/statements.js'
import { readDrawerView } from '../services/views.js'
import { definitionIds, readBindings, readDefinitions, readTree, type DefinitionHeading, type TagBindings, type TreeBlock } from './load.js'
import { fieldOfKey, type FieldLookups } from '../services/drawer-fields.js'
import type { WorkspaceTexts, Entry, Read } from './reload-types.js'
import { inNamedOrder } from './place-order.js'
import { joinRepeatedDates } from './repeated-dates.js'

/**
 * What a load reads in `texts`, their times in `zone`, in pieces (EA15b
 * part 4b, step 7b): the text parsed a piece at a time, then the Trash's
 * grafted, the definitions and bindings, the tree, and the lists, with a
 * `yield` between each, so a reload in turns ends its task there.
 */
export function* readSteps(texts: WorkspaceTexts, now: number, zone: string): Generator<void, Read, void> {
  const parsed = yield* parseInChunks(texts.text, zone)
  const { grafted } = joinRepeatedDates(graftTrash(parsed, parse(texts.trash, zone)), now)
  yield
  const blocks = grafted.blocks
  const definitions = readDefinitions(blocks, now)
  const bindings = readBindings(blocks, new Set(grafted.trashed.keys()))
  yield
  const tree = readTree(blocks, definitionIds(definitions), now, zone)
  yield
  const byId = new Map<string, TreeBlock>()
  const entries = new Map<string, Entry[]>()
  const parents = new Map<string, string[]>()
  const order = new Map<string, number>()
  const place = (parentId: string, block: string, key: string) => {
    const list = entries.get(parentId)
    if (list === undefined) entries.set(parentId, [{ block, key }])
    else list.push({ block, key })
    const of = parents.get(block)
    if (of === undefined) parents.set(block, [parentId])
    else of.push(parentId)
  }
  // Pass 1 writes the definitions before the tree.
  for (const d of definitions) {
    order.set(d.id, order.size)
    place(PROPERTIES_BLOCK_ID, d.id, `def ${d.id}`)
  }
  for (const step of tree) {
    if (step.kind === 'link') {
      place(step.parentId, step.target, `${step.reference ? 'ref' : 'link'} ${step.target}`)
      continue
    }
    byId.set(step.id, step)
    if (!order.has(step.id)) order.set(step.id, order.size)
    if (step.slot !== null && step.parentId !== null) place(step.parentId, step.id, `home ${step.id}`)
  }
  yield
  return {
    blocks,
    trashed: grafted.trashed,
    unlinked: grafted.unlinked,
    from: grafted.from,
    definitions,
    bindings,
    tree,
    byId,
    defs: new Map(definitions.map((d) => [d.id, d])),
    entries,
    lists: new Map([...entries].map(([k, list]) => [k, list.map((e) => e.key).join('\n')])),
    // A node in the Trash has its places in the order its entry names them, as a load makes them (backlog #1841).
    placesOf: new Map([...parents].map(([k, list]) => [k, inNamedOrder(list, (p) => p, grafted.places.get(k)).join('\n')])),
    order,
  }
}

/** What a heading's own rows are read from: everything but its level and its place. */
export function ownOf(step: TreeBlock): string {
  const { level: _level, ...heading } = step.heading
  return JSON.stringify([heading, step.valueHeading, step.parentId === TAGS_BLOCK_ID, step.ownDate, step.dateAbove])
}

export function defOf(d: DefinitionHeading): string {
  const { level: _level, ...heading } = d.heading
  return JSON.stringify(heading)
}

/** Each tag's bindings and required keys, as one string a comparison reads. */
export function bindingsByTag(b: TagBindings): Map<string, string> {
  const out = new Map<string, string[]>()
  const add = (tag: string, entry: string) => {
    const list = out.get(tag)
    if (list === undefined) out.set(tag, [entry])
    else list.push(entry)
  }
  for (const x of b.bindings) add(x.tag, `${x.propertyId} ${x.position}`)
  for (const [tag, key] of b.required) add(tag, `required ${key}`)
  return new Map([...out].map(([tag, entries]) => [tag, entries.join('\n')]))
}

/** Whether two readings of the definitions name every key alike: the live ones, and those in the trash a field's id key names (backlog #1366). */
export function sameFields(x: FieldLookups, y: FieldLookups): boolean {
  return sameNames(x.propDefNames, y.propDefNames) && sameNames(x.trashedDefNames, y.trashedDefNames)
}

/** Whether two maps of names by id hold the same pairs. */
function sameNames(x: ReadonlyMap<string, string>, y: ReadonlyMap<string, string>): boolean {
  return x.size === y.size && [...x].every(([id, name]) => y.get(id) === name)
}

/** Whether a heading's drawer keys (its values, hidden fields and view) name other fields under `y`. */
export function keysReadDifferently(h: OrgBlock, x: FieldLookups, y: FieldLookups): boolean {
  const named = (l: FieldLookups, id: string | null) => (id === null ? null : `${id} ${l.propDefNames.get(id) ?? l.trashedDefNames.get(id) ?? ''}`)
  // A value's, a hidden mark's and a view's key name a live definition, or one in the trash by its id (`fieldOfKey`).
  const reads = (k: string) => named(x, fieldOfKey(x, k)) !== named(y, fieldOfKey(y, k))
  if (h.properties.some(([k]) => reads(k)) || h.hiddenKeys.some(reads)) return true
  if (h.viewSort === null && h.viewGroup === null && h.viewShow === null && h.viewPicture === null) return false
  // A layout names no field, so it reads the same under either; a card's picture may.
  const view = (l: FieldLookups) => JSON.stringify(readDrawerView(h, (key) => fieldOfKey(l, key)))
  return view(x) !== view(y)
}

/**
 * Whether `parent`'s list spans files: Root's anchors, the Library's pages,
 * the Calendar's years and a year's months each start one.
 */
export function spansFiles(parent: string, a: Read, b: Read): boolean {
  if (parent === ROOT_BLOCK_ID || parent === LIBRARY_BLOCK_ID || parent === DAYS_BLOCK_ID) return true
  return (a.byId.get(parent) ?? b.byId.get(parent))?.parentId === DAYS_BLOCK_ID
}

/** How many places the index holds under `parent` after the key `from` and before the key `to`, each null for the list's own end. */
export function rowsBetween(db: Database, parent: string, from: string | null, to: string | null): number {
  const sql = `SELECT COUNT(*) FROM placements WHERE parent_id = ?${from === null ? '' : ' AND position > ?'}${to === null ? '' : ' AND position < ?'}`
  return statement(db, sql, { pluck: true }).get(parent, ...[from, to].filter((key): key is string => key !== null)) as number
}

/** The blocks the index places under `parent` after the key `from` and before the key `to`, each null for the list's own end. */
export function blocksBetween(db: Database, parent: string, from: string | null, to: string | null): string[] {
  const sql = `SELECT block_id FROM placements WHERE parent_id = ?${from === null ? '' : ' AND position > ?'}${to === null ? '' : ' AND position < ?'}`
  return statement(db, sql, { pluck: true }).all(parent, ...[from, to].filter((key): key is string => key !== null)) as string[]
}
