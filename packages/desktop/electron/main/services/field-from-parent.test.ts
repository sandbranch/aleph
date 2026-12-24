// A field filled from the row above (docs/plans/field-from-parent.md): a
// tag's field switched on takes, empty, the value of the row it stands
// under, or that row itself when it is a value the field takes; once,
// before the defaults, never over a value or into a field taken off. A row
// a gesture puts under a new parent fills the same way, and the undo's move
// back takes exactly that fill away (your answer of 2026-11-15).

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { present, type MoveOp } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { serializeWorkspace } from '../org-sync/sync.js'
import type { Ctx } from './context.js'
import { addTag } from './tag-edits.js'
import { createBlock } from './block-edits.js'
import { addPropertyValue, getBlockProperties, removePropertyValue } from './block-properties.js'
import { hideBlockField } from './value-removal.js'
import { getPropertyDefinition, updatePropertyDefinition } from './property-definitions.js'
import { applyOutlineEdit } from './outline-edit.js'
import { fillValueId, moveFilling } from './field-from-parent.js'
import { copyRows } from './rows-clipboard.js'
import { pasteRows, redoPasteRows, undoPasteRows } from './paste-rows.js'
import { deleteRendering } from './delete-rendering.js'
import { writtenLabel } from './labels.js'
import { fieldRowId } from './tag-fields.js'

const STAMP = '[2026-11-14 Sat 09:00]'
const h = (lvl: number, title: string, id: string, extra = '') =>
  `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`
const id = (n: number) => `fp000000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`
const MEETING = id(1)
const BRIEF = id(2)
const CARD = id(3)
const CC = id(4)
const OLD = id(5)
const UNDER_CC = id(6)
const PROJECTO = id(10)
const WHO = id(11)

// A meeting whose projecto is CardAvantaj, a row under it; Command Center,
// which an old task names as its projecto, a row under it; projecto filled
// from the row above, participantes not.
const SOURCE =
  h(1, 'Root', '00000000-0000-0000-0000-000000000001') +
  h(2, 'Home', '00000000-0000-0000-0000-000000000008') +
  h(3, 'Nexent weekly alignment  :reuniao:', MEETING, `:projecto: [[id:${CARD}][CardAvantaj]]\n:participantes: Ana\n`) +
  h(4, 'write the brief', BRIEF) +
  h(3, 'CardAvantaj', CARD) +
  h(3, 'Command Center', CC) +
  h(4, 'plan the launch', UNDER_CC) +
  h(3, 'An old task  :tarefa:', OLD, `:projecto: [[id:${CC}][Command Center]]\n`) +
  h(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
  h(3, 'tarefa', id(20)) +
  h(4, 'Fields', id(21), ':KIND: fields\n') +
  `***** [[ref:${PROJECTO}][projecto]]\n` +
  `***** [[ref:${WHO}][participantes]]\n` +
  h(3, 'reuniao', id(22)) +
  h(4, 'Fields', id(23), ':KIND: fields\n') +
  `***** [[ref:${PROJECTO}][projecto]]\n` +
  `***** [[ref:${WHO}][participantes]]\n` +
  h(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  h(3, 'projecto', PROJECTO, ':TYPE: free\n:MULTI: false\n:FROM_PARENT: t\n') +
  h(3, 'participantes', WHO, ':TYPE: free\n')

let dir: string
let db: Database
const ctx = (): Ctx => ({ db, requestOrgSync: () => {} })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-field-from-parent-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** A field's values on a block, each label as shown (EA15b part 2), with the node it names. */
const valuesOf = (blockId: string, propertyId: string) =>
  (getBlockProperties(ctx(), blockId).find((p) => p.propertyId === propertyId)?.values ?? []).map((v) => [writtenLabel(db, v.id) ?? v.value, v.refBlockId])
const valueIds = (blockId: string, propertyId: string) =>
  (getBlockProperties(ctx(), blockId).find((p) => p.propertyId === propertyId)?.values ?? []).map((v) => v.id)
const placementOf = (blockId: string, parentId: string) =>
  db.prepare('SELECT id, position FROM placements WHERE block_id = ? AND parent_id = ?').get(blockId, parentId) as { id: string; position: string }
const HOME = '00000000-0000-0000-0000-000000000008'

describe('a field filled from the row above', () => {
  it('reads its switch from the definition’s drawer, and writes it back', () => {
    expect(getPropertyDefinition(ctx(), PROJECTO).fromParent).toBe(true)
    expect(getPropertyDefinition(ctx(), WHO).fromParent).toBe(false)
    const text = serializeWorkspace(db)
    expect(text).toContain(':MULTI: false\n:FROM_PARENT: t\n')
    expect(text.match(/:FROM_PARENT:/g)).toHaveLength(1)
  })

  it('takes the parent’s value when a tag brings the field, and the undo’s receipt names it', () => {
    const added = addTag(ctx(), BRIEF, 'tarefa')
    expect(valuesOf(BRIEF, PROJECTO)).toEqual([['CardAvantaj', CARD]])
    // participantes is off: nothing from the meeting.
    expect(valuesOf(BRIEF, WHO)).toEqual([])
    expect(added.defaulted).toHaveLength(1)
  })

  it('takes the parent itself when it is a value the field takes', () => {
    addTag(ctx(), UNDER_CC, 'tarefa')
    expect(valuesOf(UNDER_CC, PROJECTO)).toEqual([['Command Center', CC]])
  })

  it('takes nothing from a parent that neither holds the field nor is one of its values', () => {
    // The brief holds no projecto, and no projecto names it.
    const row = createBlock(ctx(), 'a loose task', null, BRIEF, 'a0')
    addTag(ctx(), row.block.id, 'tarefa')
    expect(valuesOf(row.block.id, PROJECTO)).toEqual([])
  })

  it('never writes over a value, nor into a field taken off', () => {
    addTag(ctx(), OLD, 'reuniao')
    expect(valuesOf(OLD, PROJECTO)).toEqual([['Command Center', CC]])
    // Filled by one tag, the field taken off; a second tag bringing it fills nothing.
    addTag(ctx(), BRIEF, 'tarefa')
    hideBlockField(ctx(), BRIEF, PROJECTO)
    expect(valuesOf(BRIEF, PROJECTO)).toEqual([])
    addTag(ctx(), BRIEF, 'reuniao')
    expect(valuesOf(BRIEF, PROJECTO)).toEqual([])
  })

  it('fills once: the parent’s later value stays the parent’s', () => {
    addTag(ctx(), BRIEF, 'tarefa')
    db.prepare(
      'UPDATE block_property_values SET ref_block_id = ?, value = ? WHERE property_id IN (SELECT id FROM block_properties WHERE block_id = ? AND property_id = ?)',
    ).run(CC, 'Command Center', MEETING, PROJECTO)
    expect(valuesOf(BRIEF, PROJECTO)).toEqual([['CardAvantaj', CARD]])
  })

  it('does nothing with the switch off', () => {
    updatePropertyDefinition(ctx(), PROJECTO, { fromParent: false })
    addTag(ctx(), BRIEF, 'tarefa')
    expect(valuesOf(BRIEF, PROJECTO)).toEqual([])
    expect(serializeWorkspace(db)).not.toContain(':FROM_PARENT:')
  })
})

describe('a row a gesture puts under a new parent', () => {
  /** A #tarefa written on Home, its projecto empty: Home holds none, and no projecto names it. */
  const task = (text = 'send the deck'): string => {
    const row = createBlock(ctx(), text, null, HOME, 'z0')
    addTag(ctx(), row.block.id, 'tarefa')
    expect(valuesOf(row.block.id, PROJECTO)).toEqual([])
    return row.block.id
  }
  /** A move at the key, as the window sends it, and the move back an undo sends. */
  const move = (blockId: string, from: string, to: string, extra: Partial<Pick<MoveOp, 'fill' | 'unfill'>> = {}): MoveOp => {
    const at = placementOf(blockId, from)
    return { kind: 'move', placementId: at.id, blockId, from: { parentId: from, position: at.position }, to: { parentId: to, position: 'y0' }, ...extra }
  }

  it('takes the new parent’s value on a Tab; the undo’s move back takes it away, and the redo writes it again with the same id', () => {
    const t = task()
    applyOutlineEdit(ctx(), { ops: [move(t, HOME, MEETING, { fill: 'tab-1' })] })
    expect(valuesOf(t, PROJECTO)).toEqual([['CardAvantaj', CARD]])
    expect(valuesOf(t, WHO)).toEqual([])
    const filled = valueIds(t, PROJECTO)
    expect(filled).toEqual([fillValueId('tab-1', t, PROJECTO, 0, 'value')])
    applyOutlineEdit(ctx(), { ops: [move(t, MEETING, HOME, { unfill: 'tab-1' })] })
    expect(valuesOf(t, PROJECTO)).toEqual([])
    applyOutlineEdit(ctx(), { ops: [move(t, HOME, MEETING, { fill: 'tab-1' })] })
    expect(valueIds(t, PROJECTO)).toEqual(filled)
  })

  // docs/plans/one-field-type-for-writing.md, step 11: in a field whose
  // values are nodes, the row names the parent's node itself.
  it('shares the parent’s node in a Nodes field: the undo’s move back leaves it, and the redo names it again', () => {
    updatePropertyDefinition(ctx(), PROJECTO, { valuesMode: 'nodes' })
    const parent = createBlock(ctx(), 'Quarterly review', null, HOME, 'y5').block.id
    addTag(ctx(), parent, 'reuniao')
    // A node made in the parent's cell: its one place is the value.
    const made = createBlock(ctx(), 'Orion', null, null, 'a0').block.id
    expect(db.prepare('SELECT COUNT(*) FROM placements WHERE block_id = ?').pluck().get(made)).toBe(0)
    addPropertyValue(ctx(), { id: fieldRowId(parent, PROJECTO), blockId: parent, propertyId: PROJECTO }, 'Orion', made)
    const t = task()
    applyOutlineEdit(ctx(), { ops: [move(t, HOME, parent, { fill: 'tab-n' })] })
    expect(valuesOf(t, PROJECTO)).toEqual([['Orion', made]])
    applyOutlineEdit(ctx(), { ops: [move(t, parent, HOME, { unfill: 'tab-n' })] })
    expect(valuesOf(t, PROJECTO)).toEqual([])
    expect(valuesOf(parent, PROJECTO)).toEqual([['Orion', made]])
    expect(db.prepare('SELECT COUNT(*) FROM trash WHERE block_id = ?').pluck().get(made)).toBe(0)
    applyOutlineEdit(ctx(), { ops: [move(t, HOME, parent, { fill: 'tab-n' })] })
    expect(valuesOf(t, PROJECTO)).toEqual([['Orion', made]])
  })

  it('takes the page it goes onto when the page is a value the field takes, the main process’s way (Shift+Tab, Move to…)', () => {
    const row = createBlock(ctx(), 'book the room', null, UNDER_CC, 'a0').block.id
    addTag(ctx(), row, 'tarefa')
    expect(valuesOf(row, PROJECTO)).toEqual([])
    const at = placementOf(row, UNDER_CC)
    moveFilling(ctx(), at.id, CC, 'y0', false, false, { fill: 'out-1' })
    expect(valuesOf(row, PROJECTO)).toEqual([['Command Center', CC]])
    moveFilling(ctx(), at.id, UNDER_CC, at.position, false, false, { unfill: 'out-1' })
    expect(valuesOf(row, PROJECTO)).toEqual([])
    expect(placementOf(row, UNDER_CC).position).toBe(at.position)
  })

  it('fills nothing on a move within one parent, nor on an undo’s move back', () => {
    // Under the meeting, its value taken away by hand: empty where a fill could come from.
    const row = createBlock(ctx(), 'call Ana', null, MEETING, 'b0').block.id
    addTag(ctx(), row, 'tarefa')
    for (const id of valueIds(row, PROJECTO)) removePropertyValue(ctx(), id)
    applyOutlineEdit(ctx(), { ops: [move(row, MEETING, MEETING, { fill: 'reorder' })] })
    expect(valuesOf(row, PROJECTO)).toEqual([])
    // An undo's move back carries no fill: under the meeting again, it takes nothing.
    const t = task()
    applyOutlineEdit(ctx(), { ops: [move(t, HOME, MEETING, { unfill: 'never-filled' })] })
    expect(valuesOf(t, PROJECTO)).toEqual([])
  })

  it('never writes over a value, and a later move’s undo leaves an earlier move’s fill', () => {
    const t = task()
    applyOutlineEdit(ctx(), { ops: [move(t, HOME, MEETING, { fill: 'first' })] })
    applyOutlineEdit(ctx(), { ops: [move(t, MEETING, CC, { fill: 'second' })] })
    expect(valuesOf(t, PROJECTO)).toEqual([['CardAvantaj', CARD]])
    applyOutlineEdit(ctx(), { ops: [move(t, CC, MEETING, { unfill: 'second' })] })
    expect(valuesOf(t, PROJECTO)).toEqual([['CardAvantaj', CARD]])
    applyOutlineEdit(ctx(), { ops: [move(t, MEETING, HOME, { unfill: 'first' })] })
    expect(valuesOf(t, PROJECTO)).toEqual([])
  })

  it('fills nothing into a field taken off the row', () => {
    const t = task()
    hideBlockField(ctx(), t, PROJECTO)
    applyOutlineEdit(ctx(), { ops: [move(t, HOME, MEETING, { fill: 'tab-1' })] })
    expect(valuesOf(t, PROJECTO)).toEqual([])
  })

  it('fills a cut’s row pasted under a new parent; the paste’s undo takes it away, and its redo writes it again', () => {
    const t = task()
    const placement = placementOf(t, HOME).id
    const payload = JSON.stringify(copyRows(ctx(), { rows: [{ placementId: placement, blockId: t }], mode: 'cut' }).payload)
    deleteRendering(ctx(), placement)
    const pasted = pasteRows(ctx(), { target: { kind: 'end', parentId: MEETING }, payload, text: '', asClones: false })
    expect(present(pasted.rows[0]).blockId).toBe(t)
    expect(valuesOf(t, PROJECTO)).toEqual([['CardAvantaj', CARD]])
    const filled = valueIds(t, PROJECTO)
    undoPasteRows(ctx(), pasted.receipt)
    expect(valuesOf(t, PROJECTO)).toEqual([])
    redoPasteRows(ctx(), pasted.receipt)
    expect(valueIds(t, PROJECTO)).toEqual(filled)
  })

  it('fills a node pasted as a clone under a new parent, and the paste’s undo takes it away', () => {
    const t = task()
    const payload = JSON.stringify(copyRows(ctx(), { rows: [{ placementId: placementOf(t, HOME).id, blockId: t }], mode: 'copy' }).payload)
    const pasted = pasteRows(ctx(), { target: { kind: 'end', parentId: MEETING }, payload, text: '', asClones: true })
    expect(present(pasted.rows[0]).blockId).toBe(t)
    expect(valuesOf(t, PROJECTO)).toEqual([['CardAvantaj', CARD]])
    undoPasteRows(ctx(), pasted.receipt)
    expect(valuesOf(t, PROJECTO)).toEqual([])
  })

  it('names a fill’s values by ids its token makes: the same for the same move, a UUID of version 8', () => {
    const one = fillValueId('tok', BRIEF, PROJECTO, 0, 'value')
    expect(fillValueId('tok', BRIEF, PROJECTO, 0, 'value')).toBe(one)
    expect(fillValueId('tok', BRIEF, PROJECTO, 1, 'value')).not.toBe(one)
    expect(fillValueId('tok', BRIEF, PROJECTO, 0, 'node')).not.toBe(one)
    expect(fillValueId('other', BRIEF, PROJECTO, 0, 'value')).not.toBe(one)
    expect(one).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u)
  })
})
