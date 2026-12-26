// The workspace's ops (docs/plans/mcp-and-api.md, One library both use):
// a row made, moved, retexted, noted, tagged, given a field's value, ticked,
// removed, trashed; a field defined. Each through Aleph's own services, as
// the backlog script runs them on a throwaway index (`scripts/backlog.ts`)
// and the connections you turn on run them on the open workspace (the MCP,
// the API).
//
// A ref is a block id or a unique start of one (8 characters or more), a
// caller's alias (the backlog script's lists), or
// `$name`, a row an earlier `add` in the same batch named.

import { flattenOrgLabel } from '@aleph/org'
import { generateKeyBetween, LIBRARY_BLOCK_ID, NO_VIEW, picksNodes, type At, type FieldValue, type WorkspaceOp, present } from '@aleph/shared'
import type { Ctx } from './context.js'
import {
  addTag,
  removeTag,
} from './tag-edits.js'
import { createBlock, setBlockNote, setTaskState, updateBlock } from './block-edits.js'
import { addTagProperty } from './tag-schema.js'
import { addPropertyValue, removePropertyValue } from './block-properties.js'
import { getOptionsContainer, getPropertyDefinitions, updatePropertyDefinition } from './property-definitions.js'
import { newProperty } from './adhoc-properties.js'
import { deleteRendering } from './delete-rendering.js'
import { movePlacement } from './placement-edits.js'
import { setBlockKind } from './search.js'
import { setSearchQuery } from './search-queries.js'
import { setBlockView } from './views.js'
import { trashBlock } from './trash.js'
import { refileByCreation } from './library-filing.js'
import { positionAfterLast, positionBeforeFirst } from './positions.js'
import { fieldRowId } from './tag-fields.js'
import { addValueBlock } from './value-blocks.js'
import { bringBack, takeAwayMade } from './take-away.js'
import { bringBackRemovedNode, removeValue } from './value-removal.js'
import { noteCopyTakenOut } from './template-declines.js'
import { bringBackEmptied } from './taken-rows.js'
import { placedLine, placeLinkRow } from './link-row-places.js'

type Db = Ctx['db']

export function resolveRef(db: Db, ref: string, named: Map<string, string>, aliases: Readonly<Record<string, string>> = {}): string {
  if (ref.startsWith('$')) {
    const id = named.get(ref.slice(1))
    if (id === undefined) throw new Error(`no node named ${ref} earlier in the batch`)
    return id
  }
  const list = aliases[ref]
  if (list !== undefined) return list
  if (ref.length < 8) throw new Error(`“${ref}” is too short for an id: give 8 characters or more.`)
  const ids = db.prepare('SELECT id FROM blocks WHERE id LIKE ?').pluck().all(`${ref}%`) as string[]
  if (ids.length === 0) throw new Error(`no node has an id starting “${ref}”.`)
  if (ids.length > 1) throw new Error(`more than one node has an id starting “${ref}”: give more of it.`)
  return present(ids[0])
}

/** The place of `blockId` under `parentId`, or its one place outside the Library. */
export function placementOf(db: Db, blockId: string, parentId: string | null): string {
  const rows = db
    .prepare('SELECT id, parent_id AS parent FROM placements WHERE block_id = ?')
    .all(blockId) as Array<{ id: string; parent: string | null }>
  const fit = rows.filter((r) => (parentId === null ? r.parent !== LIBRARY_BLOCK_ID : r.parent === parentId))
  if (fit.length !== 1) {
    throw new Error(`${blockId} has ${fit.length} places${parentId === null ? ' outside the Library: name one with "from"' : ` under ${parentId}`}`)
  }
  return present(fit[0]).id
}

function positionAt(db: Db, parentId: string, at: At | undefined, named: Map<string, string>, aliases: Readonly<Record<string, string>> = {}): string {
  if (at === undefined || at === 'last') return positionAfterLast(db, parentId)
  if (at === 'first') return positionBeforeFirst(db, parentId)
  const after = resolveRef(db, at.after, named, aliases)
  const siblings = db
    .prepare('SELECT block_id AS id, position FROM placements WHERE parent_id = ? ORDER BY position')
    .all(parentId) as Array<{ id: string; position: string }>
  const i = siblings.findIndex((s) => s.id === after)
  if (i === -1) throw new Error(`${after} is not under ${parentId}`)
  return generateKeyBetween(present(siblings[i]).position, siblings[i + 1]?.position ?? null)
}

/** A local time, "2026-10-18" or "2026-10-18 09:00", in ms. */
function localTime(when: string): number {
  const m = /^(\d{4})-(\d\d)-(\d\d)(?: (\d\d):(\d\d))?$/.exec(when)
  if (m === null) throw new Error(`“${when}” is no time: write 2026-10-18 or 2026-10-18 09:00`)
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0)).getTime()
}

// --- fields -------------------------------------------------------------------------

export function definitionNamed(ctx: Ctx, field: string) {
  const def = getPropertyDefinitions(ctx).find((d) => d.name === field)
  if (def === undefined) throw new Error(`no property named “${field}”`)
  return def
}

/**
 * Every value of the field on the block goes, from its row whatever its id: a
 * key a property took in keeps its own (backlog #3). Each by the rule of a
 * value you remove (`removeValue`): a node the field alone held goes to the
 * Trash when it holds something (backlog #1852). An undo's leaves the nodes
 * as they are, for its own ops after it.
 */
function clearField(ctx: Ctx, blockId: string, defId: string, asUndo = false): number {
  const values = ctx.db
    .prepare('SELECT v.id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id = ? AND bp.property_id = ?')
    .pluck()
    .all(blockId, defId) as string[]
  for (const v of values) {
    if (asUndo) removePropertyValue(ctx, v)
    else removeValue(ctx, v, true)
  }
  return values.length
}

/** A value of the field on the block: one more on a multi field, the one value on a single field. */
export function addFieldValue(ctx: Ctx, blockId: string, field: string, given: FieldValue, named: Map<string, string>, aliases: Readonly<Record<string, string>> = {}): void {
  const def = definitionNamed(ctx, field)
  let value: string
  let ref: string | null
  if (typeof given !== 'string') {
    // A node: its link, labelled with its name as a picked value is.
    ref = resolveRef(ctx.db, given.ref, named, aliases)
    const content = ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(ref) as string
    value = flattenOrgLabel(content)
  } else if (picksNodes(def.type, def.valuesMode)) {
    // A field whose values are nodes takes one by its ref: text written there
    // made a new node of the name each time (docs/plans/one-field-type-for-writing.md).
    throw new Error(`“${given}” is text, and ${field} takes a node: give it by "ref"`)
  } else if (def.valuesMode === 'fixed') {
    value = given
    const container = getOptionsContainer(ctx, def.id)
    ref = container === null
      ? null
      : ((ctx.db
          .prepare('SELECT b.id FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? AND b.content = ?')
          .pluck()
          .get(container, value) as string | undefined) ?? null)
    if (ref === null) throw new Error(`“${value}” is none of ${field}’s options`)
  } else {
    // Text, or a Date's: its own block, as the field's editor makes it, so a window showing the field draws it.
    if (!def.multi) clearField(ctx, blockId, def.id)
    addValueBlock(ctx, { id: fieldRowId(blockId, def.id), blockId, propertyId: def.id }, given, def.type)
    return
  }
  if (!def.multi) clearField(ctx, blockId, def.id)
  addPropertyValue(ctx, { id: fieldRowId(blockId, def.id), blockId, propertyId: def.id }, value, ref)
}

// --- the ops -------------------------------------------------------------------------

type OpOf<K extends WorkspaceOp['op']> = Extract<WorkspaceOp, { op: K }>

/** What one op reads from its batch: the context, the rows named so far, and the two lookups over them. */
interface OpRun {
  ctx: Ctx
  named: Map<string, string>
  aliases: Readonly<Record<string, string>>
  ref: (r: string) => string
  at: (parent: string, where: At | undefined) => string
}

function applyAdd(run: OpRun, op: OpOf<'add'>): string {
  const { ctx, named, aliases, ref, at } = run
  const { db } = ctx
  const parent = ref(op.parent)
  const id = createBlock(ctx, op.text, null, parent, at(parent, op.at), op.id === undefined ? {} : { id: op.id }).block.id
  for (const tag of op.tags ?? []) addTag(ctx, id, tag)
  if (op.note !== undefined) setBlockNote(ctx, id, op.note)
  for (const [field, values] of Object.entries(op.fields ?? {})) {
    for (const v of Array.isArray(values) ? values : [values]) addFieldValue(ctx, id, field, v, named, aliases)
  }
  if (op.query !== undefined) {
    setBlockKind(ctx, id, 'search')
    setSearchQuery(ctx, id, op.query)
  }
  if (op.view !== undefined) setBlockView(ctx, id, { ...NO_VIEW, ...op.view })
  if (op.created !== undefined) {
    const t = localTime(op.created)
    db.prepare('UPDATE blocks SET created_at = ?, updated_at = ? WHERE id = ?').run(t, t, id)
    // The Library keeps its pages in the order they were made (EA12).
    refileByCreation(db, id)
  }
  if (op.as !== undefined) named.set(op.as, id)
  return `added ${id} under ${parent}: ${op.text.slice(0, 60)}`
}

function applyTick(run: OpRun, op: OpOf<'tick'> | OpOf<'untick'>): string {
  const { ctx, ref } = run
  const id = ref(op.id)
  setTaskState(ctx, id, op.op === 'tick' ? 'done' : 'todo')
  if (op.op === 'tick' && op.on !== undefined) {
    const t = localTime(op.on)
    ctx.db.prepare(`UPDATE blocks SET closed_at = ?, updated_at = ? WHERE id = ? AND task_state = 'done'`).run(t, t, id)
  }
  return `${op.op === 'tick' ? 'ticked' : 'unticked'} ${id}`
}

function applyDefine(run: OpRun, op: OpOf<'define'>): string {
  const { ctx } = run
  // What a new field in a tag's Fields makes: its definition under
  // Properties, its Options when its values are fixed, and the binding.
  if (getPropertyDefinitions(ctx).some((d) => d.name === op.field)) throw new Error(`a property named “${op.field}” exists already`)
  const def = newProperty(ctx, op.field, op.type ?? 'free', op.multi ?? false).id
  if (op.options !== undefined) {
    updatePropertyDefinition(ctx, def, { valuesMode: 'fixed' })
    const container = getOptionsContainer(ctx, def)
    if (container === null) throw new Error(`a ${op.type ?? 'free'} property takes no options`)
    for (const name of op.options) createBlock(ctx, name, null, container, positionAfterLast(ctx.db, container))
  }
  if (op.tag === undefined) return `defined ${op.field}: ${def}`
  addTagProperty(ctx, op.tag, def)
  return `defined ${op.field} on #${op.tag}: ${def}`
}

function applyMove(run: OpRun, op: OpOf<'move'>): string {
  const { ctx, ref, at } = run
  const id = ref(op.id)
  const to = ref(op.to)
  movePlacement(ctx, placementOf(ctx.db, id, op.from === undefined ? null : ref(op.from)), to, at(to, op.at))
  return `moved ${id} under ${to}`
}

function applyTask(run: OpRun, op: OpOf<'task'>): string {
  const id = run.ref(op.id)
  setTaskState(run.ctx, id, op.state)
  return `task of ${id}: ${op.state ?? 'none'}`
}

function applyField(run: OpRun, op: OpOf<'field'>): string {
  const { ctx, named, aliases, ref } = run
  const id = ref(op.id)
  const value: FieldValue | undefined = op.ref !== undefined ? { ref: op.ref } : op.value
  if (value === undefined) throw new Error('a field op takes a value or a ref')
  addFieldValue(ctx, id, op.field, value, named, aliases)
  return `${op.field} of ${id}: ${String(op.value ?? op.ref)}`
}

function applyRemove(run: OpRun, op: OpOf<'remove'>): string {
  const { ctx, ref } = run
  const id = ref(op.id)
  deleteRendering(ctx, placementOf(ctx.db, id, op.from === undefined ? null : ref(op.from)))
  return `removed ${id}${op.from === undefined ? '' : ` from ${op.from}`}`
}

function applyQuery(run: OpRun, op: OpOf<'query'>): string {
  const { ctx, ref } = run
  const id = ref(op.id)
  const kind = ctx.db.prepare('SELECT kind FROM blocks WHERE id = ?').pluck().get(id) as string | null
  if (kind !== 'search') throw new Error(`${id} is no search node`)
  setSearchQuery(ctx, id, op.query)
  return `query of ${id}`
}

function applyDefinition(run: OpRun, op: OpOf<'definition'>): string {
  const { ctx } = run
  // A field's settings, through the service its settings rows call: a
  // field a variable sets stays single whatever the patch says.
  const def = definitionNamed(ctx, op.field)
  const after = updatePropertyDefinition(ctx, def.id, {
    ...(op.multi === undefined ? {} : { multi: op.multi }),
    ...(op.partOf === undefined ? {} : { partOf: op.partOf }),
  })
  return `${op.field}: multi ${String(after.multi)}, part of ${String(after.partOf)}`
}

/**
 * A row taken away or trashed, back. A node a removed value took to the
 * Trash comes back as that value's undo brings it (`bringBackRemovedNode`):
 * with no Library entry, for the value the step gives it next (backlog #1852).
 * A row of one link a step made a place of its node (`clone`) comes back
 * whole, every column as it was, as the blur's undo brings it (backlog #1914).
 */
function applyBringBack(ctx: Ctx, id: string): string {
  if (bringBackEmptied(ctx, id, 'swapped')) return `brought back ${id}`
  const removed = ctx.db.prepare('SELECT 1 FROM trash WHERE block_id = ? AND root_id IS NULL AND value_from IS NOT NULL').get(id) !== undefined
  if (removed) bringBackRemovedNode(ctx, id)
  else bringBack(ctx, id)
  return `brought back ${id}`
}

/**
 * One op made through Aleph's own services, as the backlog script and the
 * connections make them: what it did, in a line. `named` holds the rows an
 * earlier `add` in the batch named; `aliases` names a caller's own refs
 * (the backlog's lists).
 */
export function applyOp(ctx: Ctx, op: WorkspaceOp, named: Map<string, string>, aliases: Readonly<Record<string, string>> = {}): string {
  const { db } = ctx
  const run: OpRun = {
    ctx,
    named,
    aliases,
    ref: (r) => resolveRef(db, r, named, aliases),
    at: (parent, where) => positionAt(db, parent, where, named, aliases),
  }
  const { ref } = run
  switch (op.op) {
    case 'add':
      return applyAdd(run, op)
    case 'move':
      return applyMove(run, op)
    case 'text': {
      const id = ref(op.id)
      const type = db.prepare('SELECT type FROM blocks WHERE id = ?').pluck().get(id) as string | null
      updateBlock(ctx, id, op.text, type)
      return `text of ${id}: ${op.text.slice(0, 60)}`
    }
    case 'query':
      return applyQuery(run, op)
    case 'note': {
      const id = ref(op.id)
      setBlockNote(ctx, id, op.note)
      return `note of ${id}`
    }
    case 'tag':
      addTag(ctx, ref(op.id), op.tag)
      return `tagged ${op.id} #${op.tag}`
    case 'untag':
      removeTag(ctx, ref(op.id), op.tag)
      return `untagged ${op.id} #${op.tag}`
    case 'field':
      return applyField(run, op)
    case 'unfield': {
      const id = ref(op.id)
      const n = clearField(ctx, id, definitionNamed(ctx, op.field).id, op.undo === true)
      return `${op.field} of ${id}: ${n} value(s) gone`
    }
    case 'tick':
    case 'untick':
      return applyTick(run, op)
    case 'task':
      return applyTask(run, op)
    case 'remove':
      return applyRemove(run, op)
    case 'trash': {
      // What Delete on its last place does to a node: the file then writes
      // none of its places, and the rows only it held go with it.
      const id = ref(op.id)
      // A copy of a Template row stays out of its node, as a Delete in Aleph
      // leaves it (docs/plans/template-rows-you-delete.md).
      noteCopyTakenOut(ctx, id)
      trashBlock(ctx, id)
      return `trashed ${id}`
    }
    case 'define':
      return applyDefine(run, op)
    case 'definition':
      return applyDefinition(run, op)
    default:
      return applyRowStepOp(run, op)
  }
}

/**
 * The ops a step's undo and redo run on a row the step made or changed:
 * taken away for good, brought back, made a place of the node it links to.
 */
function applyRowStepOp(run: OpRun, op: OpOf<'take-away'> | OpOf<'bring-back'> | OpOf<'clone'>): string {
  const { ctx, ref } = run
  switch (op.op) {
    case 'take-away': {
      // What an undo of a row it made does: gone for good, held for a redo.
      const id = ref(op.id)
      return `${takeAwayMade(ctx, id)} ${id}`
    }
    case 'bring-back':
      // A row taken away for good is no row until it's back: its id as given.
      return applyBringBack(ctx, op.id)
    case 'clone': {
      const id = ref(op.id)
      return placedLine(id, placeLinkRow(ctx, id))
    }
    default:
      throw new Error(`unknown op: ${JSON.stringify(op)}`)
  }
}

