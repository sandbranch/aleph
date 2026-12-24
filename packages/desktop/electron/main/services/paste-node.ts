// One heading of a paste and its subtree, written as a load reads it
// (docs/plans/rows-on-the-clipboard.md): the block's row, its places, drawer
// values, kind rows and tags. A leaf of `paste-rows.ts`.

import { randomUUID } from 'node:crypto'
import {
  FILE_FORMULA_OPTIONS,
  newBlockId,
  TRAIL_KIND,
  canonicalTagName,
  hostTimeZone,
  picksNodes,
  readValuesMode,
  textToContent,
  type CopyOp,
  type PrimitiveType,
} from '@aleph/shared'
import { ANCHOR_IDS, flattenOrgLabel, indexToKey, labelAsText, parseFragment, parsePlacementLine, walkLink, type FragmentNode } from '@aleph/org'
import type { Database } from 'better-sqlite3'
import { statement } from '../db/statements.js'
import { blockLabel } from './code-blocks.js'
import { canonicalizeContentLinks } from './canonical.js'
import { AppError, type Ctx } from './context.js'
import { namesColumn, normalizeNames } from './names.js'
import { isInsideItself } from './placement-edits.js'
import { stripOrgLinks } from './org-links.js'
import { drawerFieldRow, fieldOfKey, groupDrawerValues, type FieldLookups } from './drawer-fields.js'
import { isEmptied } from './taken-rows.js'
import { setTrailQuestionFromOrg } from './trail-question.js'
import { readDrawerView, writeViewRow } from './views.js'
import { nodeText } from './rows-clipboard.js'

export const ANCHORS = new Set<string>(ANCHOR_IDS)

/** What a paste has made so far. */
export interface Run {
  now: number
  /** Drawer keys and the tag bindings, read once per paste through the loader's own reader: a definition in the trash names a field by its id alone, as a load reads it. */
  lookups: FieldLookups
  /** Tags to add once the subtrees are in, so seeding sees the template copies already there. */
  tags: Array<[string, string]>
  /** Every block the paste made or placed, for Library filing. */
  touched: string[]
  refused: number
  /** The placement each heading became, in pre-order; null where it made none. */
  headings: Array<string | null>
  /**
   * Where the rows came from, for a block whose text holds none
   * (docs/plans/mcp-and-api.md): `pasted` for text from outside Aleph; none
   * for Aleph's own rows, which keep theirs.
   */
  origin: string | null
  /**
   * Whether each row keeps the box its heading has as its tags come: Aleph's
   * own rows, copied (a paste of copied rows, a Duplicate, a copy at the
   * key), where a row whose box was taken off copies with none (your answer
   * of 2026-11-23). Text from outside takes the box its tags give.
   */
  keepBoxes: boolean
  /**
   * A copy made at the key (`copyRowsAt`): the ids, parent and position of
   * each row the window made, in the order the rows are made, each heading
   * taking the next. Absent for a paste the main process makes alone.
   */
  ids?: CopyOp['made']
  /** The values being copied, row's own nodes, down to the one in hand: one a row of its own copy names again is shared, not copied for ever. */
  copying?: Set<string>
}

export function blockExists(db: Database, id: string): boolean {
  return statement(db, 'SELECT 1 FROM blocks WHERE id = ?').get(id) !== undefined
}

/** In the trash, or an empty row a delete took away for good: gone from the outline, and a restore brings it back. */
export function isTrashed(db: Database, id: string): boolean {
  return statement(db, 'SELECT 1 FROM trash WHERE block_id = ?').get(id) !== undefined || isEmptied(db, id)
}

function isLive(db: Database, id: string): boolean {
  return blockExists(db, id) && !isTrashed(db, id)
}

/** Where a placement goes: under `parentId` at `key`, a clone's (`isReference`) or the node's own. */
interface Landing {
  parentId: string
  key: string
  isReference: boolean
}

/** A placement of a live node under `parentId`, or null (and a refusal) where one can't go. */
export function place(ctx: Ctx, blockId: string, at: Landing, run: Run): string | null {
  const { db } = ctx
  const { parentId, key, isReference } = at
  const already = statement(db, 'SELECT 1 FROM placements WHERE block_id = ? AND parent_id = ?').get(blockId, parentId)
  if (already !== undefined || blockId === parentId || isInsideItself(db, blockId, parentId)) {
    run.refused += 1
    return null
  }
  const placementId = randomUUID()
  statement(db, 'INSERT INTO placements (id, block_id, parent_id, position, created_at, is_reference) VALUES (?, ?, ?, ?, ?, ?)').run(
    placementId,
    blockId,
    parentId,
    key,
    run.now,
    isReference ? 1 : 0,
  )
  return placementId
}

/** One heading and its subtree under `parentId`, as a load reads it. */
export function insertNode(ctx: Ctx, node: FragmentNode, parentId: string, key: string, run: Run): { placementId: string; blockId: string } | null {
  const { db } = ctx
  const block = node.block
  // At the key, the row the window made for this heading (`Run.ids`).
  const given = nextGiven(run, parentId)

  // A bare placement line places the node it names. A node this workspace
  // doesn't have becomes a row holding the link's label.
  const sole = soleLine(node)
  if (sole !== null) {
    if (isLive(db, sole.uuid) && !ANCHORS.has(sole.uuid))
      return placeNamed(ctx, sole, { parentId, key, isReference: sole.isReference }, run, given !== undefined)
    // The label came from a file: a formula in it is in the stored form already.
    block.content = textToContent(flattenOrgLabel(block.content), FILE_FORMULA_OPTIONS)
  }

  // Rule 3: an ID the index holds, live or trashed, is a copy's; one it
  // doesn't hold is kept, with its times and other names.
  const kept = block.id !== null && !blockExists(db, block.id) && !ANCHORS.has(block.id)
  if (kept && given !== undefined) throw AppError.invalidInput(`The copy keeps an ID the index lacks: ${String(block.id)}`)
  const blockId = given?.blockId ?? (kept && block.id !== null ? block.id : newBlockId(run.now))
  insertBlockRow(db, block, blockId, kept, run)
  writeKindRows(db, block, blockId, run)
  const placementId = given?.placementId ?? randomUUID()
  statement(db, 'INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, ?)').run(
    placementId,
    blockId,
    parentId,
    given?.position ?? key,
    run.now,
  )
  run.headings.push(placementId)
  run.touched.push(blockId)
  writeFields(ctx, blockId, block, run)
  declineTemplateRows(db, blockId, block.templateDeleted, run.now)
  queueTags(block.tags, blockId, run)

  node.children.forEach((child, i) => insertNode(ctx, child, blockId, indexToKey(i), run))
  return { placementId, blockId }
}

/** The row the window made for the next heading (`Run.ids`), or none for a paste the main process makes alone. */
function nextGiven(run: Run, parentId: string): NonNullable<Run['ids']>[number] | undefined {
  const given = run.ids === undefined ? undefined : run.ids.shift()
  if (run.ids !== undefined && given?.parentId !== parentId) throw AppError.invalidInput(`The copy makes another row than the edit made under ${parentId}`)
  return given
}

/** The Template rows taken out of the copied node stay out of the copy (docs/plans/template-rows-you-delete.md). */
function declineTemplateRows(db: Database, blockId: string, sourceIds: readonly string[], now: number): void {
  for (const sourceId of sourceIds) {
    statement(
      db,
      'INSERT OR IGNORE INTO block_template_declines (block_id, source_id, created_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM blocks WHERE id = ?)',
    ).run(blockId, sourceId, now, sourceId)
  }
}

/** The tags the block's heading names, to add once the subtrees are in. */
function queueTags(tags: readonly string[], blockId: string, run: Run): void {
  for (const tag of tags) {
    const name = canonicalTagName(tag)
    if (name !== '') run.tags.push([blockId, name])
  }
}

/** The placement a heading is, when its text is one line placing a node and it has nothing else. */
function soleLine(node: FragmentNode): ReturnType<typeof parsePlacementLine> {
  const block = node.block
  return block.id === null && block.note === '' && block.task === null && block.planning === null && node.children.length === 0
    ? parsePlacementLine(block.content)
    : null
}

/** A heading that places a live node: its placement, or null where one can't go. `copied` throws, the window having made another row. */
function placeNamed(ctx: Ctx, sole: { uuid: string }, at: Landing, run: Run, copied: boolean): { placementId: string; blockId: string } | null {
  if (copied) throw AppError.invalidInput(`The copy places ${sole.uuid} again`)
  const placementId = place(ctx, sole.uuid, at, run)
  run.headings.push(placementId)
  if (placementId === null) return null
  run.touched.push(sole.uuid)
  return { placementId, blockId: sole.uuid }
}

/** The block's own row, with the times, names and origin a load gives it. */
function insertBlockRow(db: Database, block: FragmentNode['block'], blockId: string, kept: boolean, run: Run): void {
  const createdAt = kept ? (block.createdAt ?? run.now) : run.now
  const updatedAt = kept ? (block.updatedAt ?? createdAt) : run.now
  const isCode = block.kind === 'code'
  const content = isCode ? block.content : settleLinks(db, block.content, blockId)
  // A template mark names its source; one that names nothing here is dropped.
  const source = block.templateSourceId !== null && blockExists(db, block.templateSourceId) ? block.templateSourceId : null
  const aliases = kept ? namesColumn(normalizeNames(block.aliases, blockLabel(content, block.kind))) : null

  statement(
    db,
    'INSERT INTO blocks (id, content, type, kind, template_tag, template_source_id, note, task_state, closed_at, planning, last_repeat, code_header, clip_place, clip_document, aliases, origin, created_at, updated_at) ' +
      'VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    blockId,
    content,
    block.kind,
    source === null ? null : block.templateTag,
    source,
    block.note,
    block.task,
    block.task === 'done' ? block.closedAt : null,
    block.planning,
    block.lastRepeat,
    block.codeHeader,
    block.clipPlace,
    block.clipDocument,
    aliases,
    block.origin ?? run.origin,
    createdAt,
    updatedAt,
  )
}

/** The rows a block's kind keeps beside it: a search's query, a trail's question, the list's view. */
function writeKindRows(db: Database, block: FragmentNode['block'], blockId: string, run: Run): void {
  if (block.kind === 'search' && block.queryJson !== null) {
    statement(db, 'INSERT OR REPLACE INTO block_search_queries (block_id, query_json, updated_at) VALUES (?, ?, ?)').run(blockId, block.queryJson, run.now)
  }
  if (block.kind === TRAIL_KIND) setTrailQuestionFromOrg(db, blockId, block.trailFrom, block.trailTo, run.now)
  // The list's view, as a load reads it (`load.ts`): a field its keys name
  // that this workspace lacks is dropped, and the rest of the view stays.
  const view = readDrawerView(block, (key) => fieldOfKey(run.lookups, key))
  if (view !== null) writeViewRow(db, blockId, view, run.now)
}

/** The drawer's values and hidden marks, as the loader writes them (load.ts). */
function writeFields(ctx: Ctx, blockId: string, block: FragmentNode['block'], run: Run): void {
  const { db } = ctx
  const { properties, tags, hiddenKeys } = block
  const { lookups, now } = run
  const insertProp = statement(
    db,
    'INSERT OR IGNORE INTO block_properties (id, block_id, key, value, source, property_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  )
  // A row by its definition, or a loose one by its key (backlog #1374: two definitions of one name each keep a row).
  const findField = statement(db, 'SELECT id FROM block_properties WHERE block_id = ? AND property_id = ?')
  const findLoose = statement(db, 'SELECT id FROM block_properties WHERE block_id = ? AND key = ? AND property_id IS NULL')
  const insertValueBlock = statement(db, 'INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
  const insertValue = statement(
    db,
    'INSERT OR IGNORE INTO block_property_values (id, property_id, value, ref_block_id, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
  const canonicalTags = tags.map(canonicalTagName)
  for (const [key, parsedRaw] of groupDrawerValues(properties)) {
    // Each value the line lists, as a load reads it.
    const values = parsedRaw.map(([v, r]): [string, string | null] => (r !== null && !isLive(db, r) ? [v, null] : [v, r]))
    if (values.length === 0) continue
    const row = drawerFieldRow(lookups, blockId, key, canonicalTags, values)
    insertProp.run(row.id, blockId, row.key, row.value, row.source, row.propertyId, now, now)
    const found = row.propertyId === null ? findLoose.get(blockId, row.key) : findField.get(blockId, row.propertyId)
    const actualPropId = (found as { id: string } | undefined)?.id ?? row.id
    const shares = row.propertyId !== null && picksNodeValues(db, row.propertyId)
    values.forEach(([val, refId], pos) => {
      let ref = refId
      let label = val
      if (ref === null) {
        // A free-text value gets a value block of its own, as the loader
        // gives one: shared with the original, an edit would change both.
        ref = newBlockId(now)
        insertValueBlock.run(ref, settleLinks(db, val, ref), now, now)
        label = stripOrgLinks(val)
      } else if (!shares && isOwnValue(db, ref, run)) {
        ref = copyOwnValue(ctx, ref, run)
      }
      insertValue.run(randomUUID(), actualPropId, label, ref, pos, now, now)
    })
  }
  for (const key of hiddenKeys) {
    const propertyId = fieldOfKey(lookups, key)
    if (propertyId === null || findField.get(blockId, propertyId) !== undefined) continue
    statement(db, 'INSERT OR IGNORE INTO block_hidden_fields (block_id, property_id, created_at) VALUES (?, ?, ?)').run(blockId, propertyId, now)
  }
}

/** A field whose values are nodes: a copy names the node itself, which a copy of it would make twice. */
function picksNodeValues(db: Database, propertyId: string): boolean {
  const def = statement(db, 'SELECT type, values_mode FROM property_definitions WHERE id = ?').get(propertyId) as
    | { type: string; values_mode: string | null }
    | undefined
  return def !== undefined && picksNodes(def.type as PrimitiveType, readValuesMode(def.values_mode))
}

/**
 * A node a value names that has no place of its own lives in the row's
 * field: a value typed on the row, as the editor makes one (#1324). A copy
 * of the row gets a copy of it, its rows with it, so an edit of one row's
 * value never changes the other's, and the copy's undo takes its own along
 * (the user's answer on backlog #1481, 2026-12-09). A node placed anywhere
 * (an option, a page, a day), and any value of a field whose values are
 * nodes, stays the one node: the rule a fill from the parent keeps
 * (`ownRef`, `field-from-parent.ts`).
 */
function isOwnValue(db: Database, ref: string, run: Run): boolean {
  return !ANCHORS.has(ref) && run.copying?.has(ref) !== true && statement(db, 'SELECT 1 FROM placements WHERE block_id = ?').get(ref) === undefined
}

/** A copy of the row's own value node, as a paste of it would make one, with no place of its own: its id. */
function copyOwnValue(ctx: Ctx, ref: string, run: Run): string {
  const node = parseFragment(nodeText(ctx, ref), hostTimeZone()).roots[0]
  if (node === undefined) return ref
  const blockId = newBlockId(run.now)
  run.copying ??= new Set()
  run.copying.add(ref)
  insertBlockRow(ctx.db, node.block, blockId, false, run)
  writeKindRows(ctx.db, node.block, blockId, run)
  writeFields(ctx, blockId, node.block, run)
  queueTags(node.block.tags, blockId, run)
  // Its rows under it: none the window made, and none a heading of the paste's.
  const rows: Run = { ...run, headings: [] }
  delete rows.ids
  node.children.forEach((child, i) => insertNode(ctx, child, blockId, indexToKey(i), rows))
  run.refused = rows.refused
  run.copying.delete(ref)
  return blockId
}

/**
 * A row's links as they should land: a link to a node this workspace has
 * points where a load would point it, and one to a node it doesn't have
 * becomes its label (a load would make a stub node for it in the Library),
 * as text that reads as the label did (`labelAsText`, backlog #1850).
 */
function settleLinks(db: Database, content: string, selfId: string): string {
  if (!content.includes('[[id:')) return content
  const enc = new TextEncoder()
  const dec = new TextDecoder()
  const bytes = enc.encode(content)
  const out: string[] = []
  let i = 0
  let textStart = 0
  let changed = false
  while (i < bytes.length) {
    if (bytes[i] === 0x5b) {
      const hit = walkLink(bytes, i)
      if (hit !== null) {
        const [idStart, labelStart, labelEnd] = hit
        const uuid = dec.decode(bytes.subarray(idStart, labelStart - 2))
        if (!isLive(db, uuid)) {
          out.push(dec.decode(bytes.subarray(textStart, i)))
          out.push(labelAsText(dec.decode(bytes.subarray(labelStart, labelEnd))))
          i = labelEnd + 2
          textStart = i
          changed = true
          continue
        }
      }
    }
    i += 1
  }
  const labelled = changed ? out.join('') + dec.decode(bytes.subarray(textStart)) : content
  return canonicalizeContentLinks(db, labelled, selfId)
}
