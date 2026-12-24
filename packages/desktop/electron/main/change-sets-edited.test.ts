// A write that moves only a block's edited time names it in `edited`, with the time, and leaves it out of `blocks`
// (macedotavares/aleph-backlog#1910, docs/plans/field-edit-refresh.md): a keystroke in a field's value writes its
// holder's Date edited, and only what reads that time reads the holder again. The lists whose view reads the time
// are named in `editedLists`.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { present, type BlockView } from '@aleph/shared'
import { DIRECTOR, HOME, PROJECT, SOURCE, STEP } from '../../test-support/writer-workspace.js'
import { openDatabase } from './db/index.js'
import { loadWorkspace } from './org-sync/load.js'
import { OrgWriter } from './org-sync/org-writer.js'
import { ChangeSets, type ChangeSetBody } from './change-sets.js'
import { TrashHeldWatch } from './services/trash-held.js'
import type { Ctx } from './services/context.js'
import { addPropertyValue, removePropertyValue, reorderPropertyValues } from './services/block-properties.js'
import { updateBlock } from './services/block-edits.js'
import { setBlockView } from './services/views.js'
import { createPropertyDefinition, updatePropertyDefinition } from './services/property-definitions.js'

let dir: string
let db: Database
let ctx: Ctx
let changes: ChangeSets
let log: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-change-sets-edited-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
  const writer = new OrgWriter(db)
  writer.install()
  writer.render()
  const trashHeld = new TrashHeldWatch(db)
  trashHeld.install()
  log = join(dir, 'change-set-misses.log')
  changes = new ChangeSets(db, log)
  changes.install()
  ctx = {
    db,
    requestOrgSync: () => {
      trashHeld.settle()
    },
  }
})

afterEach(() => {
  changes.uninstall()
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const misses = () => (existsSync(log) ? readFileSync(log, 'utf8') : '')
const editedAt = (id: string) => db.prepare('SELECT updated_at FROM blocks WHERE id = ?').pluck().get(id) as number
/** The node's time put long ago and drained, so the next edit moves it. */
const age = (id: string) => {
  db.prepare('UPDATE blocks SET updated_at = 1000 WHERE id = ?').run(id)
  changes.drain()
}
const drained = (): ChangeSetBody => present(changes.drain())
const editedIds = (body: ChangeSetBody) => (body.edited ?? []).map(([id]) => id)
const view = (patch: Partial<BlockView>): BlockView => ({ sort: null, groupPropertyId: null, hideDone: false, showFields: null, showPath: false, ...patch })

describe('a change set names a block whose edited time alone moved in `edited`', () => {
  it("a keystroke in a value of the holder's own field names the holder edited, not in blocks", () => {
    const value = addPropertyValue(ctx, { id: 'n1', blockId: STEP, propertyId: DIRECTOR }, 'Wong', null)
    age(STEP)
    updateBlock(ctx, present(value.refBlockId), 'Chen Ka-wing', null)
    const body = drained()
    expect(body.edited).toEqual([[STEP, editedAt(STEP)]])
    expect(body.blocks).not.toContain(STEP)
    expect(body.blocks).toContain(value.refBlockId)
    expect(misses()).toBe('')
  })

  it('adding, reordering and removing a value names the holder edited and in fields, not in blocks', () => {
    age(STEP)
    const first = addPropertyValue(ctx, { id: 'n1', blockId: STEP, propertyId: DIRECTOR }, 'Wong', null)
    let body = drained()
    expect(editedIds(body)).toContain(STEP)
    expect(body.fields).toContain(STEP)
    expect(body.blocks).not.toContain(STEP)
    age(STEP)
    const second = addPropertyValue(ctx, { id: 'n1', blockId: STEP, propertyId: DIRECTOR }, 'Lara', null)
    changes.drain()
    age(STEP)
    reorderPropertyValues(ctx, 'n1', [second.id, first.id])
    body = drained()
    expect(editedIds(body)).toContain(STEP)
    expect(body.fields).toContain(STEP)
    expect(body.blocks).not.toContain(STEP)
    age(STEP)
    removePropertyValue(ctx, first.id)
    body = drained()
    expect(editedIds(body)).toContain(STEP)
    expect(body.fields).toContain(STEP)
    expect(body.blocks).not.toContain(STEP)
    expect(misses()).toBe('')
  })

  it('a raw write of the time alone names only `edited`, with the time written, and the check misses nothing', () => {
    db.prepare('UPDATE blocks SET updated_at = ? WHERE id = ?').run(4242, STEP)
    const body = drained()
    expect(body.edited).toEqual([[STEP, 4242]])
    expect(body.blocks).toEqual([])
    expect(body.lists).toEqual([])
    expect(body.fields).toEqual([])
    expect(body.editedLists).toBeUndefined()
    expect(misses()).toBe('')
  })

  it('names a list whose view sorts by the edited time, or shows a field set by it, in `editedLists`; not one sorted by text', () => {
    setBlockView(ctx, PROJECT, view({ sort: { by: 'edited', propertyId: null, desc: true } }))
    changes.drain()
    db.prepare('UPDATE blocks SET updated_at = ? WHERE id = ?').run(5000, STEP)
    expect(drained().editedLists).toEqual([PROJECT])

    setBlockView(ctx, PROJECT, view({ sort: { by: 'text', propertyId: null, desc: false } }))
    changes.drain()
    db.prepare('UPDATE blocks SET updated_at = ? WHERE id = ?').run(5001, STEP)
    expect(drained().editedLists).toBeUndefined()

    const changed = createPropertyDefinition(ctx, 'Changed', 'date', true).id
    updatePropertyDefinition(ctx, changed, { setBy: 'edited' })
    setBlockView(ctx, PROJECT, view({ showFields: [changed] }))
    changes.drain()
    db.prepare('UPDATE blocks SET updated_at = ? WHERE id = ?').run(5002, STEP)
    expect(drained().editedLists).toEqual([PROJECT])
    expect(misses()).toBe('')
  })

  it('a content edit names the block in blocks, and not in `edited`', () => {
    age(STEP)
    updateBlock(ctx, STEP, 'A step, retitled', null)
    const body = drained()
    expect(body.blocks).toContain(STEP)
    expect(editedIds(body)).not.toContain(STEP)
    expect(body.lists).not.toContain(HOME)
    expect(misses()).toBe('')
  })
})
