// A field's value removed by the user (2026-11-14): the node it named goes to
// the Trash with it when it lived only in the field and held something, the
// Trash lists it, and the undo brings both back as they were. A field hidden
// (its ×) removes each of its values by the same rule (backlog #1840), and so
// does a connection's property write, whose undo takes the nodes it made away
// for good, as the undo of a tick takes the value block the tick made (backlog #1852).

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { LIBRARY_BLOCK_ID, present, type ConnectionStep, type FieldAddress } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { renderTrash, trashShown } from '../org-sync/trash-render.js'
import { renderWorkspace } from '../org-sync/sync.js'
import { differences, indexState } from '../document/test-support.js'
import type { Ctx } from './context.js'
import { createBlock, setTaskState } from './block-edits.js'
import { addPropertyValue, getBlockProperties } from './block-properties.js'
import { removeValue, restoreRemovedValue, takeValueBack, takeValuesBack, hideBlockField, unhideBlockField } from './value-removal.js'
import { applyStepOps, runTool } from './connection-tools.js'
import { fieldRowId } from './tag-fields.js'
import { restoreTaskFields } from './tag-tasks.js'
import { addTag, putTagBackOnBlocks, removeTag } from './tag-edits.js'
import { moveFilling } from './field-from-parent.js'

const STAMP = '[2026-11-14 Fri 09:00]'
const h = (lvl: number, title: string, id: string, extra = '') =>
  `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`
const id = (n: number) => `vr000000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`
const MEETING = id(1)
const ANA = id(2)
const WHO = id(3)
const LEAD = id(4)
const ROOM = id(5)
const JOB = id(6)
const FINISHED = id(8)
const TRIP = id(9)
const TO_CHECK = id(11)
const TRAIN = id(12)

// A meeting whose participants field names Ana, who has a place on Home.
const SOURCE =
  h(1, 'Root', '00000000-0000-0000-0000-000000000001') +
  h(2, 'Home', '00000000-0000-0000-0000-000000000008') +
  h(3, 'Christmas campaign', MEETING, `:participantes: [[id:${ANA}][Ana]]\n`) +
  h(3, 'Ana', ANA) +
  // A #job is a task whose box sets its Boolean finished field.
  h(3, 'TODO Book the room  :job:', ROOM) +
  h(3, 'Book the train', TRAIN) +
  h(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
  h(3, 'job', JOB, `:TASK: on\n:TASK_FIELD: [[id:${FINISHED}][finished]]\n`) +
  h(4, 'Fields', id(7), ':KIND: fields\n') +
  `***** [[ref:${FINISHED}][finished]]\n` +
  // A #trip fills its to check field with a typed default, and takes its lead from the row above.
  h(3, 'trip', TRIP) +
  h(4, 'Fields', id(10), ':KIND: fields\n') +
  `***** [[ref:${TO_CHECK}][to check]]\n` +
  `***** [[ref:${LEAD}][lead]]\n` +
  h(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  h(3, 'participantes', WHO, ':TYPE: free\n:MULTI: true\n') +
  h(3, 'lead', LEAD, ':TYPE: free\n:MULTI: false\n:FROM_PARENT: t\n') +
  h(3, 'to check', TO_CHECK, ':TYPE: free\n:MULTI: false\n:DEFAULT: the timetable\n') +
  h(3, 'finished', FINISHED, ':TYPE: boolean\n:MULTI: false\n') +
  // The anchors a load would make, written, so a load of the saved files makes none anew.
  h(1, 'Library', '00000000-0000-0000-0000-000000000002') +
  h(1, 'Calendar', '00000000-0000-0000-0000-000000000003')

let dir: string
let db: Database
const ctx = (): Ctx => ({ db, requestOrgSync: () => {} })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-value-removal-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const field = (): FieldAddress => {
  const f = present(getBlockProperties(ctx(), MEETING).find((p) => p.propertyId === WHO))
  return { id: f.id, blockId: MEETING, propertyId: WHO }
}

/** A node made in the field, as the value cell makes one: no place, then the value. */
function madeInField(content: string, propertyId = WHO): { node: string; value: string } {
  const node = createBlock(ctx(), content, null, null, '').block.id
  const address = propertyId === WHO ? field() : { id: fieldRowId(MEETING, propertyId), blockId: MEETING, propertyId }
  const value = addPropertyValue(ctx(), address, content, node)
  return { node, value: value.id }
}

const inTrash = (blockId: string) => db.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(blockId) !== undefined
const places = (blockId: string) => db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().all(blockId) as string[]
const values = () => present(getBlockProperties(ctx(), MEETING).find((p) => p.propertyId === WHO)).values.map((v) => v.refBlockId)

describe('a value removed from its field', () => {
  it('takes a node that lived only there and held text to the Trash, which lists it', () => {
    const { node, value } = madeInField('Joaquim')
    expect(removeValue(ctx(), value, true).trashed).toBe(node)
    expect(inTrash(node)).toBe(true)
    expect(values()).toEqual([ANA])
    expect(trashShown(db).map((t) => t.id)).toContain(node)
  })

  it('keeps the row and the field on the node’s trash row, and its undo leaves none', () => {
    const { node, value } = madeInField('Joaquim')
    removeValue(ctx(), value, true)
    expect(db.prepare('SELECT value_from FROM trash WHERE block_id = ?').pluck().get(node)).toBe(JSON.stringify({ holderId: MEETING, fieldId: WHO }))
    restoreRemovedValue(ctx(), field(), 'Joaquim', node, node)
    expect(db.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(node)).toBeUndefined()
  })

  it('and the undo brings both back as they were: the value in its field, the node in no place', () => {
    const { node, value } = madeInField('Joaquim')
    removeValue(ctx(), value, true)
    const back = restoreRemovedValue(ctx(), field(), 'Joaquim', node, node)
    expect(back.refBlockId).toBe(node)
    expect(inTrash(node)).toBe(false)
    expect(places(node)).toEqual([])
    expect(values()).toEqual([ANA, node])
  })

  it('and the undo after a Restore from the Trash keeps the node where the Restore put it', () => {
    const { node, value } = madeInField('Joaquim')
    removeValue(ctx(), value, true)
    db.prepare('DELETE FROM trash WHERE block_id = ?').run(node)
    restoreRemovedValue(ctx(), field(), 'Joaquim', node, node)
    expect(places(node)).toEqual([LIBRARY_BLOCK_ID])
    expect(values()).toEqual([ANA, node])
  })

  it('leaves an empty node as it did: nothing to keep', () => {
    const { node, value } = madeInField('')
    expect(removeValue(ctx(), value, true).trashed).toBeNull()
    expect(inTrash(node)).toBe(false)
  })

  it('leaves a node that stands somewhere, or that another value names', () => {
    const ana = present(present(getBlockProperties(ctx(), MEETING).find((p) => p.propertyId === WHO)).values.find((v) => v.refBlockId === ANA))
    expect(removeValue(ctx(), ana.id, true).trashed).toBeNull()
    expect(inTrash(ANA)).toBe(false)
    const { node, value } = madeInField('Joaquim')
    addPropertyValue(ctx(), field(), 'Joaquim', node)
    expect(removeValue(ctx(), value, true).trashed).toBeNull()
    expect(inTrash(node)).toBe(false)
  })

  it('leaves the node alone when the removal is not the user\'s', () => {
    const { node, value } = madeInField('Joaquim')
    expect(removeValue(ctx(), value, false).trashed).toBeNull()
    expect(inTrash(node)).toBe(false)
  })
})

/** Where a load of the files the index saves reads otherwise, as the long document walk checks it: none. */
function loadReadsOtherwise(): string[] {
  const saved = renderWorkspace(db)
  const again = mkdtempSync(join(tmpdir(), 'aleph-value-removal-load-'))
  const loaded = openDatabase(again)
  try {
    loadWorkspace(loaded, saved.text, { trash: renderTrash(db, saved.written).text })
    return differences(indexState(loaded), indexState(db))
  } finally {
    loaded.close()
    rmSync(again, { recursive: true, force: true })
  }
}

describe('a field holding several values, as the index marks it (backlog #1292)', () => {
  it('is marked from its second value, unmarked at its last but one, and both ends follow a value moved', () => {
    const several = (holder: string) =>
      db.prepare('SELECT several FROM block_properties WHERE block_id = ? AND property_id = ?').pluck().get(holder, WHO) as number
    expect(several(MEETING)).toBe(0)
    const second = addPropertyValue(ctx(), field(), 'Rita', null)
    expect(several(MEETING)).toBe(1)
    removeValue(ctx(), second.id, false)
    expect(several(MEETING)).toBe(0)
    addPropertyValue(ctx(), field(), 'Rita', null)
    const third = addPropertyValue(ctx(), field(), 'Tomás', null)
    removeValue(ctx(), third.id, false)
    expect(several(MEETING)).toBe(1)
    // A value moved to the room's field: the meeting keeps one, the room holds two.
    const room = { id: fieldRowId(ROOM, WHO), blockId: ROOM, propertyId: WHO }
    addPropertyValue(ctx(), room, 'Rui', null)
    expect(several(ROOM)).toBe(0)
    const ana = db.prepare('SELECT id FROM block_property_values WHERE property_id = ? AND ref_block_id = ?').pluck().get(field().id, ANA)
    db.prepare('UPDATE block_property_values SET property_id = ?, position = 99 WHERE id = ?').run(room.id, ana)
    expect([several(MEETING), several(ROOM)]).toEqual([0, 1])
  })
})

describe('a field hidden by its × (backlog #1840)', () => {
  it('takes a node that lived only in it and held text to the Trash, so a load of the saved files reads as the index', () => {
    const { node } = madeInField('Wren')
    const receipt = hideBlockField(ctx(), MEETING, WHO)
    expect(loadReadsOtherwise()).toEqual([])
    expect(receipt.trashed).toEqual([node])
    expect(inTrash(node)).toBe(true)
    expect(trashShown(db).map((t) => t.id)).toContain(node)
    expect(db.prepare('SELECT value_from FROM trash WHERE block_id = ?').pluck().get(node)).toBe(JSON.stringify({ holderId: MEETING, fieldId: WHO }))
  })

  it('leaves a node that stands somewhere, and an empty one, as removing their values does', () => {
    const { node } = madeInField('')
    expect(hideBlockField(ctx(), MEETING, WHO).trashed).toEqual([])
    expect(inTrash(ANA)).toBe(false)
    expect(inTrash(node)).toBe(false)
  })

  it('and one undo brings the field, its values and their nodes back as they were', () => {
    const { node } = madeInField('Wren')
    const receipt = hideBlockField(ctx(), MEETING, WHO)
    unhideBlockField(ctx(), receipt)
    expect(inTrash(node)).toBe(false)
    expect(places(node)).toEqual([])
    expect(values()).toEqual([ANA, node])
    expect(loadReadsOtherwise()).toEqual([])
    // The redo takes it to the Trash again.
    expect(hideBlockField(ctx(), MEETING, WHO).trashed).toEqual([node])
  })
})

// Backlog #2000: the window removed a value its read didn't hold with no rule
// for the node and no undo step. A node the field alone held, with rows, was
// left with no place: nothing wrote it, and a load of the files dropped it.
describe('a value removed, whoever removes it (backlog #2000)', () => {
  /** A node made in the field, with a row of its own under it. */
  function holdingARow(): { node: string; value: string; row: string } {
    const { node, value } = madeInField('Wren')
    const row = createBlock(ctx(), 'Book the flights', null, node, 'a0').block.id
    return { node, value, row }
  }
  const rowsUnder = (blockId: string) => db.prepare('SELECT block_id FROM placements WHERE parent_id = ?').pluck().all(blockId) as string[]

  it('answers with the value as it stood, as a read of the fields gives it out, for the undo to write back', () => {
    const { node, value } = madeInField('Joaquim')
    const address = field()
    // Stored empty while it follows its node, as the read gives it out.
    const read = present(present(getBlockProperties(ctx(), MEETING).find((p) => p.propertyId === WHO)).values.find((v) => v.id === value))
    expect(removeValue(ctx(), value, true).removed).toEqual({ field: address, value: read.value, refBlockId: node })
  })

  it('removes nothing for a value gone already, and answers that it removed nothing', () => {
    const { value } = madeInField('Joaquim')
    removeValue(ctx(), value, true)
    expect(removeValue(ctx(), value, true)).toEqual({ removed: null, trashed: null })
    expect(values()).toEqual([ANA])
  })

  it('takes a node the field alone held, with rows of its own, to the Trash with no rule asked, so a load of the saved files reads as the index', () => {
    const { node, value, row } = holdingARow()
    const { trashed } = removeValue(ctx(), value, false)
    expect(loadReadsOtherwise()).toEqual([])
    expect(trashed).toBe(node)
    expect(trashShown(db).map((t) => t.id)).toContain(node)
    expect(rowsUnder(node)).toEqual([row])
  })

  it('and the undo brings the value back, and its node out of the Trash with its rows', () => {
    const { node, value, row } = holdingARow()
    const { removed, trashed } = removeValue(ctx(), value, false)
    const was = present(removed)
    restoreRemovedValue(ctx(), was.field, was.value, was.refBlockId, present(trashed))
    expect(values()).toEqual([ANA, node])
    expect(inTrash(node)).toBe(false)
    expect(places(node)).toEqual([])
    expect(rowsUnder(node)).toEqual([row])
    expect(loadReadsOtherwise()).toEqual([])
  })
})

describe("a connection's property write (backlog #1852)", () => {
  const step = async (name: string, args: Record<string, unknown>): Promise<ConnectionStep> => present((await runTool(ctx(), 'Claude', name, args)).step)
  const undo = (s: ConnectionStep) => applyStepOps(ctx(), s.undo, null)
  const redo = (s: ConnectionStep) => applyStepOps(ctx(), s.redo, 'Claude')
  const exists = (blockId: string) => db.prepare('SELECT 1 FROM blocks WHERE id = ?').get(blockId) !== undefined
  const lead = () => getBlockProperties(ctx(), MEETING).find((p) => p.propertyId === LEAD)?.values.map((v) => v.refBlockId) ?? []

  it('clear_property takes a node made in the field to the Trash, and its undo and redo leave what a load of the files builds', async () => {
    const { node } = madeInField('Wren')
    const cleared = await step('clear_property', { id: MEETING, property: 'participantes' })
    expect(loadReadsOtherwise()).toEqual([])
    expect(trashShown(db).map((t) => t.id)).toContain(node)
    expect(db.prepare('SELECT value_from FROM trash WHERE block_id = ?').pluck().get(node)).toBe(JSON.stringify({ holderId: MEETING, fieldId: WHO }))
    undo(cleared)
    expect(inTrash(node)).toBe(false)
    expect(places(node)).toEqual([])
    expect(values()).toEqual([ANA, node])
    expect(loadReadsOtherwise()).toEqual([])
    redo(cleared)
    expect(inTrash(node)).toBe(true)
    expect(loadReadsOtherwise()).toEqual([])
    undo(cleared)
    expect(values()).toEqual([ANA, node])
    expect(places(node)).toEqual([])
  })

  it('set_property on a single field takes the value it replaces to the Trash, and its undo takes the node it made away for good', async () => {
    const { node: wren } = madeInField('Wren', LEAD)
    const set = await step('set_property', { id: MEETING, property: 'lead', value: 'Ivo' })
    const ivo = present(lead()[0])
    expect(inTrash(wren)).toBe(true)
    expect(loadReadsOtherwise()).toEqual([])
    undo(set)
    expect(lead()).toEqual([wren])
    expect(places(wren)).toEqual([])
    expect(exists(ivo)).toBe(false)
    expect(trashShown(db)).toEqual([])
    expect(loadReadsOtherwise()).toEqual([])
    // The redo makes the same node again, so the next undo finds it.
    redo(set)
    expect(lead()).toEqual([ivo])
    expect(inTrash(wren)).toBe(true)
    expect(loadReadsOtherwise()).toEqual([])
    undo(set)
    expect(lead()).toEqual([wren])
    expect(exists(ivo)).toBe(false)
    expect(loadReadsOtherwise()).toEqual([])
  })

  it("set_property's undo on a field of several takes its values off with nothing in the Trash, and gives back the ones it had", async () => {
    const { node } = madeInField('Wren')
    const set = await step('set_property', { id: MEETING, property: 'participantes', value: 'Ivo' })
    expect(trashShown(db)).toEqual([])
    undo(set)
    expect(values()).toEqual([ANA, node])
    expect(trashShown(db)).toEqual([])
    expect(places(node)).toEqual([])
    expect(loadReadsOtherwise()).toEqual([])
  })
})

describe('the undo of a tick on a task whose box sets a field (backlog #1852)', () => {
  const finished = () => getBlockProperties(ctx(), ROOM).find((p) => p.propertyId === FINISHED)?.values.map((v) => v.refBlockId) ?? []
  const exists = (blockId: string) => db.prepare('SELECT 1 FROM blocks WHERE id = ?').get(blockId) !== undefined
  /** The window's undo of a tick: the box back, then the fields as they were. */
  const untick = (fields: Parameters<typeof restoreTaskFields>[1]) => {
    setTaskState(ctx(), ROOM, 'todo')
    restoreTaskFields(ctx(), fields)
  }

  it('takes the value block the tick made away for good, and leaves what a load of the files builds', () => {
    expect(loadReadsOtherwise()).toEqual([])
    const tick = setTaskState(ctx(), ROOM, 'done')
    const made = present(finished()[0])
    expect(loadReadsOtherwise()).toEqual([])
    untick(tick.fields)
    expect(loadReadsOtherwise()).toEqual([])
    expect(finished()).toEqual([])
    expect(exists(made)).toBe(false)
    expect(inTrash(made)).toBe(false)
    // The redo ticks it again, and the undo takes that one away too.
    const again = setTaskState(ctx(), ROOM, 'done')
    expect(loadReadsOtherwise()).toEqual([])
    untick(again.fields)
    expect(finished()).toEqual([])
    expect(loadReadsOtherwise()).toEqual([])
  })

  it('keeps the block the field held before the tick, with its text', () => {
    const own = createBlock(ctx(), 'false', null, null, '').block.id
    addPropertyValue(ctx(), { id: fieldRowId(ROOM, FINISHED), blockId: ROOM, propertyId: FINISHED }, 'false', own)
    const tick = setTaskState(ctx(), ROOM, 'done')
    untick(tick.fields)
    expect(finished()).toEqual([own])
    expect(db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(own)).toBe('false')
    expect(inTrash(own)).toBe(false)
    expect(loadReadsOtherwise()).toEqual([])
  })
})

describe('the undo of values a tag or a move wrote (backlog #1857)', () => {
  const HOME = '00000000-0000-0000-0000-000000000008'
  const held = (blockId: string, propertyId: string) => (getBlockProperties(ctx(), blockId).find((p) => p.propertyId === propertyId)?.values ?? []).map((v) => present(v.refBlockId))
  const blocks = () => db.prepare('SELECT id FROM blocks ORDER BY id').pluck().all()
  /** The train's place on Home, not the Library's, which its tag files it in. */
  const onHome = () => db.prepare('SELECT id, position FROM placements WHERE block_id = ? AND parent_id = ?').get(TRAIN, HOME) as { id: string; position: string }

  it('takes the nodes a tag’s default and the row above made away for good, and leaves what a load of the files builds', () => {
    madeInField('Wren', LEAD)
    const at = onHome()
    db.prepare('UPDATE placements SET parent_id = ? WHERE id = ?').run(MEETING, at.id)
    const before = blocks()
    const added = addTag(ctx(), TRAIN, 'trip')
    expect(added.defaulted).toHaveLength(2)
    expect(loadReadsOtherwise()).toEqual([])
    // One removed by hand meanwhile is passed over, and the rest go.
    takeValuesBack(ctx(), ['gone-already', ...present(added.defaulted)])
    removeTag(ctx(), TRAIN, 'trip')
    expect(blocks()).toEqual(before)
    expect(loadReadsOtherwise()).toEqual([])
  })

  it('and so does the undo of a tag taken off, which writes the defaults as the tag goes back on', () => {
    const before = blocks()
    putTagBackOnBlocks(ctx(), 'trip', [{ blockId: TRAIN, boxes: [] }])
    expect(held(TRAIN, TO_CHECK)).toEqual([])
    expect(blocks()).toEqual(before)
    expect(loadReadsOtherwise()).toEqual([])
  })

  it('and so does a move’s undo, whose redo writes the same value and the same node again', () => {
    madeInField('Wren', LEAD)
    addTag(ctx(), TRAIN, 'trip')
    const at = onHome()
    const before = blocks()
    moveFilling(ctx(), at.id, MEETING, 'y0', false, false, { fill: 'tab-1' })
    const [copy] = held(TRAIN, LEAD)
    expect(before).not.toContain(present(copy))
    expect(loadReadsOtherwise()).toEqual([])
    moveFilling(ctx(), at.id, HOME, at.position, false, false, { unfill: 'tab-1' })
    expect(held(TRAIN, LEAD)).toEqual([])
    expect(blocks()).toEqual(before)
    expect(loadReadsOtherwise()).toEqual([])
    moveFilling(ctx(), at.id, MEETING, 'y0', false, false, { fill: 'tab-1' })
    expect(held(TRAIN, LEAD)).toEqual([copy])
    expect(loadReadsOtherwise()).toEqual([])
  })

  it('keeps a node that stands somewhere or that another row names, and puts one that holds rows by now in the Trash', () => {
    addPropertyValue(ctx(), { id: fieldRowId(MEETING, LEAD), blockId: MEETING, propertyId: LEAD }, 'Ana', ANA)
    const named = madeInField('Wren')
    createBlock(ctx(), `Ask [[id:${named.node}][Wren]]`, null, HOME, 'y1')
    const kept = madeInField('Joaquim')
    const row = createBlock(ctx(), 'brings the projector', null, kept.node, 'a0').block.id
    const lead = present(getBlockProperties(ctx(), MEETING).find((p) => p.propertyId === LEAD)?.values[0]).id
    for (const value of [lead, named.value, kept.value]) takeValueBack(ctx(), value)
    expect(values()).toEqual([ANA])
    expect(held(MEETING, LEAD)).toEqual([])
    expect([ANA, named.node, kept.node].map(inTrash)).toEqual([false, false, true])
    expect(blocks()).toEqual(expect.arrayContaining([ANA, named.node, kept.node, row]))
  })
})
