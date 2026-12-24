// Restore from the Trash puts back the links a Delete everywhere made plain
// (docs/plans/restore-puts-links-back.md, backlog #50): each mention row that
// still reads what the delete left, and each value whose plain node is
// unchanged; the rest stays text and is counted. Its undo takes them out
// again, and a removed value's Restore keeps the row and field it came from.

import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LIBRARY_BLOCK_ID, formatOrgLink, linkPieces, present } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { serializeWorkspace } from '../org-sync/sync.js'
import { renderTrash } from '../org-sync/trash-render.js'
import { withoutPropertyDrawers } from '../org-sync/test-support.js'
import type { Ctx } from './context.js'
import { createBlock, updateBlock } from './block-edits.js'
import { addPropertyValue, getBlockProperties } from './block-properties.js'
import { dissolveLibraryNode } from './library-dissolve.js'
import { trashBlock } from './trash.js'
import { readTrashWindows } from './trash-view.js'
import { removeValue } from './value-removal.js'
import { restoreFromTrash, unrestoreFromTrash } from './trash-relink.js'

const STAMP = '[2026-11-21 Sat 09:00]'
const ROOT = '00000000-0000-0000-0000-000000000001'
const LIBRARY = LIBRARY_BLOCK_ID
const HOME = '00000000-0000-0000-0000-000000000008'
const PROPERTIES = '00000000-0000-0000-0000-000000000005'
const ALPHA = 'af000000-0000-4000-a000-000000000001'
const HOLDER = 'af000000-0000-4000-a000-000000000002'
const STATUS = 'af000000-0000-4000-a000-000000000003'
const BETA = 'af000000-0000-4000-a000-000000000004'
const drawer = (id: string, extra = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`

// Home holds Alpha (untagged, so the Library files it too) and a row whose
// field names it; Beta, a second Library node.
const SOURCE = `* Root
${drawer(ROOT)}** Home
${drawer(HOME)}*** Alpha
${drawer(ALPHA)}*** Holder
${drawer(HOLDER, `:status: [[id:${ALPHA}][Alpha]]\n`)}** Library
${drawer(LIBRARY)}*** Beta
${drawer(BETA)}** Properties
${drawer(PROPERTIES)}*** status
${drawer(STATUS, ':TYPE: free\n:MULTI: true\n')}`

function withCtx<T>(fn: (ctx: Ctx) => T, source = SOURCE): T {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-trash-relink-'))
  try {
    const db = openDatabase(dir)
    try {
      loadWorkspace(db, source)
      return fn({ db, requestOrgSync: () => {} })
    } finally {
      db.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const contentOf = (ctx: Ctx, id: string) => ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string
const inTrash = (ctx: Ctx, id: string) => ctx.db.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(id) !== undefined
const blockOf = (ctx: Ctx, id: string) => ctx.db.prepare('SELECT * FROM blocks WHERE id = ?').get(id)
const valuesOf = (ctx: Ctx, holder: string) => present(getBlockProperties(ctx, holder).find((p) => p.propertyId === STATUS)).values.map((v) => v.refBlockId)
const unlinkedOf = (ctx: Ctx, id: string) =>
  ctx.db.prepare('SELECT unlinked FROM trash WHERE block_id = ? AND root_id IS NULL').pluck().get(id) as string | null | undefined

/** Two rows mentioning Alpha on Home, then Delete everywhere. */
function deleted(ctx: Ctx) {
  const see = createBlock(ctx, `see [[id:${ALPHA}][Alpha]] here`, null, HOME, 'z0').block.id
  const ask = createBlock(ctx, `ask [[id:${ALPHA}][Alpha]] later`, null, HOME, 'z1').block.id
  const before = withoutPropertyDrawers(serializeWorkspace(ctx.db))
  const receipt = dissolveLibraryNode(ctx, ALPHA)
  const plain = present(receipt.values[0]).plainId
  return { see, ask, before, plain }
}

describe('Restore from the Trash, after a Delete everywhere', () => {
  it('puts back every mention and value a Delete everywhere left, when none changed since', () => {
    withCtx((ctx) => {
      const { see, ask, before, plain } = deleted(ctx)
      expect(contentOf(ctx, see)).toBe('see Alpha here')
      const r = restoreFromTrash(ctx, ALPHA)
      expect(contentOf(ctx, see)).toBe(`see [[id:${ALPHA}][Alpha]] here`)
      expect(contentOf(ctx, ask)).toBe(`ask [[id:${ALPHA}][Alpha]] later`)
      expect(valuesOf(ctx, HOLDER)).toEqual([ALPHA])
      expect(present(r.relinked).back).toBe(3)
      expect(present(r.relinked).total).toBe(3)
      expect(r.from).toBeNull()
      // The plain node, Aleph's own stand-in, goes for good: neither in the index nor in the Trash.
      expect(blockOf(ctx, plain)).toBeUndefined()
      expect(inTrash(ctx, plain)).toBe(false)
      expect(present(r.relinked).taken.map((t) => t.root)).toEqual([plain])
      expect(withoutPropertyDrawers(serializeWorkspace(ctx.db))).toBe(before)
    })
  })

  it('leaves a mention edited since as text, and counts it', () => {
    withCtx((ctx) => {
      const { see, ask } = deleted(ctx)
      updateBlock(ctx, see, 'see Alpha here soon', null)
      const r = restoreFromTrash(ctx, ALPHA)
      expect(contentOf(ctx, see)).toBe('see Alpha here soon')
      expect(contentOf(ctx, ask)).toBe(`ask [[id:${ALPHA}][Alpha]] later`)
      expect([present(r.relinked).back, present(r.relinked).total]).toEqual([2, 3])
    })
  })

  it('leaves a mention row trashed since, and counts it', () => {
    withCtx((ctx) => {
      const { see } = deleted(ctx)
      trashBlock(ctx, see)
      const r = restoreFromTrash(ctx, ALPHA)
      expect(contentOf(ctx, see)).toBe('see Alpha here')
      expect([present(r.relinked).back, present(r.relinked).total]).toEqual([2, 3])
    })
  })

  it('never touches a row typed after the delete with the same plain text', () => {
    withCtx((ctx) => {
      deleted(ctx)
      const typed = createBlock(ctx, 'see Alpha here', null, HOME, 'z9').block.id
      restoreFromTrash(ctx, ALPHA)
      expect(contentOf(ctx, typed)).toBe('see Alpha here')
    })
  })

  it('leaves a value whose plain node was renamed, or given a row, and counts it', () => {
    withCtx((ctx) => {
      const { plain } = deleted(ctx)
      updateBlock(ctx, plain, 'Alpha, renamed', null)
      const r = restoreFromTrash(ctx, ALPHA)
      expect(valuesOf(ctx, HOLDER)).toEqual([plain])
      expect([present(r.relinked).back, present(r.relinked).total]).toEqual([2, 3])
    })
    withCtx((ctx) => {
      const { plain } = deleted(ctx)
      createBlock(ctx, 'a row under it', null, plain, 'a0')
      const r = restoreFromTrash(ctx, ALPHA)
      expect(valuesOf(ctx, HOLDER)).toEqual([plain])
      expect(present(r.relinked).back).toBe(2)
    })
  })

  it('keeps a plain node another value names alive after its value points back', () => {
    withCtx((ctx) => {
      const { plain } = deleted(ctx)
      // A second row's value names the plain node: picked there since.
      const other = createBlock(ctx, 'Other holder', null, HOME, 'z5').block.id
      addPropertyValue(ctx, { id: '', blockId: other, propertyId: STATUS }, 'Alpha', plain)
      const r = restoreFromTrash(ctx, ALPHA)
      expect(valuesOf(ctx, HOLDER)).toEqual([ALPHA])
      expect(inTrash(ctx, plain)).toBe(false)
      expect(blockOf(ctx, plain)).toBeDefined()
      expect(present(r.relinked).taken).toEqual([])
      expect(valuesOf(ctx, other)).toEqual([plain])
    })
  })

  it('puts back the same after a save and a load into a fresh index', () => {
    let text = ''
    let trash = ''
    withCtx((ctx) => {
      deleted(ctx)
      text = serializeWorkspace(ctx.db)
      trash = renderTrash(ctx.db, new Set()).text
      expect(trash).toContain(':TRASHED_MENTION:')
      expect(trash).toContain(':TRASHED_VALUE:')
    })
    const dir = mkdtempSync(join(tmpdir(), 'aleph-trash-relink-fresh-'))
    try {
      const db = openDatabase(dir)
      try {
        loadWorkspace(db, text, { trash })
        const ctx: Ctx = { db, requestOrgSync: () => {} }
        const r = restoreFromTrash(ctx, ALPHA)
        expect([present(r.relinked).back, present(r.relinked).total]).toEqual([3, 3])
        expect(valuesOf(ctx, HOLDER)).toEqual([ALPHA])
        expect(db.prepare('SELECT COUNT(*) FROM blocks WHERE content LIKE ?').pluck().get(`%[[id:${ALPHA}][Alpha]]%`)).toBe(2)
      } finally {
        db.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('its undo brings the plain text, the node back in the Trash and the record back; a second Restore relinks again', () => {
    withCtx((ctx) => {
      const { see, plain } = deleted(ctx)
      const record = unlinkedOf(ctx, ALPHA)
      const r = restoreFromTrash(ctx, ALPHA)
      unrestoreFromTrash(ctx, { blockId: ALPHA, relinked: r.relinked, from: r.from })
      expect(contentOf(ctx, see)).toBe('see Alpha here')
      expect(valuesOf(ctx, HOLDER)).toEqual([plain])
      expect(inTrash(ctx, ALPHA)).toBe(true)
      expect(inTrash(ctx, plain)).toBe(false)
      expect(unlinkedOf(ctx, ALPHA)).toBe(record)
      const again = restoreFromTrash(ctx, ALPHA)
      expect(present(again.relinked).back).toBe(3)
      expect(contentOf(ctx, see)).toBe(`see [[id:${ALPHA}][Alpha]] here`)
    })
  })

  it('takes the plain node away for good; its undo makes it again under its id, text and times, the value naming it; a redo takes it away again', () => {
    withCtx((ctx) => {
      const { plain } = deleted(ctx)
      const made = blockOf(ctx, plain)
      expect(made).toBeDefined()
      const r = restoreFromTrash(ctx, ALPHA)
      expect(blockOf(ctx, plain)).toBeUndefined()
      unrestoreFromTrash(ctx, { blockId: ALPHA, relinked: r.relinked, from: r.from })
      // Every column as it was, the id, the text and the times among them.
      expect(blockOf(ctx, plain)).toEqual(made)
      expect(inTrash(ctx, plain)).toBe(false)
      expect(valuesOf(ctx, HOLDER)).toEqual([plain])
      // The redo is a Restore afresh: the same node taken away again, held on its own receipt.
      const again = restoreFromTrash(ctx, ALPHA)
      expect(blockOf(ctx, plain)).toBeUndefined()
      expect(valuesOf(ctx, HOLDER)).toEqual([ALPHA])
      expect(present(again.relinked).taken.map((t) => t.root)).toEqual([plain])
      unrestoreFromTrash(ctx, { blockId: ALPHA, relinked: again.relinked, from: again.from })
      expect(blockOf(ctx, plain)).toEqual(made)
    })
  })

  it('restores a trashed node with no record as a restore does', () => {
    withCtx((ctx) => {
      trashBlock(ctx, BETA)
      expect(restoreFromTrash(ctx, BETA)).toEqual({ joinedInto: null, relinked: null, from: null })
      expect(inTrash(ctx, BETA)).toBe(false)
    })
  })

  // Claude's call 2: mentions match on exact text.
  it('two nodes deleted everywhere from one row: the later one first relinks both, the earlier one first finds the row changed', () => {
    const both = (ctx: Ctx) => {
      const row = createBlock(ctx, `[[id:${ALPHA}][Alpha]] and [[id:${BETA}][Beta]]`, null, HOME, 'z0').block.id
      dissolveLibraryNode(ctx, ALPHA)
      dissolveLibraryNode(ctx, BETA)
      return row
    }
    withCtx((ctx) => {
      const row = both(ctx)
      restoreFromTrash(ctx, BETA)
      expect(contentOf(ctx, row)).toBe(`Alpha and [[id:${BETA}][Beta]]`)
      restoreFromTrash(ctx, ALPHA)
      expect(contentOf(ctx, row)).toBe(`[[id:${ALPHA}][Alpha]] and [[id:${BETA}][Beta]]`)
    })
    withCtx((ctx) => {
      const row = both(ctx)
      const r = restoreFromTrash(ctx, ALPHA)
      expect(contentOf(ctx, row)).toBe('Alpha and Beta')
      expect(present(r.relinked).back).toBe(present(r.relinked).total - 1)
    })
  })
})

// #1809: the plain node holds what the value showed, its own label here,
// and the value's label follows it, stored empty. The record keeps the
// label, so the Restore gives it back.
describe('Restore from the Trash of a value that showed its own label', () => {
  const LABELLED = SOURCE.replace(`:status: [[id:${ALPHA}][Alpha]]`, `:status: [[id:${ALPHA}][The first letter]]`)
  const valueRow = (ctx: Ctx) =>
    ctx.db
      .prepare(
        'SELECT v.ref_block_id AS ref, v.value AS value FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id = ?',
      )
      .get(HOLDER) as { ref: string; value: string }

  it('keeps the label in the record, points the value back with it, and its undo leaves the value following the plain node again', () => {
    withCtx((ctx) => {
      const { before, plain } = deleted(ctx)
      expect(contentOf(ctx, plain)).toBe('The first letter')
      expect(valueRow(ctx)).toEqual({ ref: plain, value: '' })
      expect(unlinkedOf(ctx, ALPHA)).toContain(`{"holderId":"${HOLDER}","plainId":"${plain}","label":"The first letter"}`)
      const r = restoreFromTrash(ctx, ALPHA)
      expect([present(r.relinked).back, present(r.relinked).total]).toEqual([3, 3])
      expect(valueRow(ctx)).toEqual({ ref: ALPHA, value: 'The first letter' })
      expect(withoutPropertyDrawers(serializeWorkspace(ctx.db))).toBe(before)
      unrestoreFromTrash(ctx, { blockId: ALPHA, relinked: r.relinked, from: r.from })
      expect(valueRow(ctx)).toEqual({ ref: plain, value: '' })
      expect(contentOf(ctx, plain)).toBe('The first letter')
    }, LABELLED)
  })

  it('reads the label from the trash file in a fresh index, and gives it back', () => {
    let text = ''
    let trash = ''
    let before = ''
    withCtx((ctx) => {
      const d = deleted(ctx)
      before = d.before
      text = serializeWorkspace(ctx.db)
      trash = renderTrash(ctx.db, new Set()).text
      expect(trash).toContain(`:TRASHED_VALUE: [[id:${HOLDER}]] [[id:${d.plain}][The first letter]]`)
    }, LABELLED)
    const dir = mkdtempSync(join(tmpdir(), 'aleph-trash-relink-label-'))
    try {
      const db = openDatabase(dir)
      try {
        loadWorkspace(db, text, { trash })
        const ctx: Ctx = { db, requestOrgSync: () => {} }
        const r = restoreFromTrash(ctx, ALPHA)
        expect([present(r.relinked).back, present(r.relinked).total]).toEqual([3, 3])
        expect(valueRow(ctx)).toEqual({ ref: ALPHA, value: 'The first letter' })
        expect(withoutPropertyDrawers(serializeWorkspace(db))).toBe(before)
      } finally {
        db.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('counts the value changed when its plain node no longer reads the label', () => {
    withCtx((ctx) => {
      const { plain } = deleted(ctx)
      updateBlock(ctx, plain, 'The first letter, again', null)
      const r = restoreFromTrash(ctx, ALPHA)
      expect(valueRow(ctx)).toEqual({ ref: plain, value: '' })
      expect([present(r.relinked).back, present(r.relinked).total]).toEqual([2, 3])
    }, LABELLED)
  })
})

// Backlog #1850: what a Delete everywhere leaves of a label whose characters
// form Org's markup reads as the label did, and a Restore, in this index or
// in a fresh one loaded from the files, finds it as it was left.
describe('Restore from the Trash of links whose labels form markup', () => {
  const MARKED = SOURCE.replace(`:status: [[id:${ALPHA}][Alpha]]`, `:status: ${formatOrgLink(ALPHA, 'C++ vs +C+')}`)

  it('puts back the mention and the value, here and after a save and a load', () => {
    let text = ''
    let trash = ''
    let before = ''
    withCtx((ctx) => {
      const see = createBlock(ctx, `see ${formatOrgLink(ALPHA, 'a *starred* word')} here`, null, HOME, 'z0').block.id
      before = withoutPropertyDrawers(serializeWorkspace(ctx.db))
      const plain = present(dissolveLibraryNode(ctx, ALPHA).values[0]).plainId
      expect(linkPieces(contentOf(ctx, see))).toEqual([{ kind: 'text', text: 'see a *starred* word here', em: [] }])
      expect(linkPieces(contentOf(ctx, plain))).toEqual([{ kind: 'text', text: 'C++ vs +C+', em: [] }])
      text = serializeWorkspace(ctx.db)
      trash = renderTrash(ctx.db, new Set()).text
      const r = restoreFromTrash(ctx, ALPHA)
      expect([present(r.relinked).back, present(r.relinked).total]).toEqual([2, 2])
      expect(withoutPropertyDrawers(serializeWorkspace(ctx.db))).toBe(before)
    }, MARKED)
    const dir = mkdtempSync(join(tmpdir(), 'aleph-trash-relink-marked-'))
    try {
      const db = openDatabase(dir)
      try {
        loadWorkspace(db, text, { trash })
        const r = restoreFromTrash({ db, requestOrgSync: () => {} }, ALPHA)
        expect([present(r.relinked).back, present(r.relinked).total]).toEqual([2, 2])
        expect(withoutPropertyDrawers(serializeWorkspace(db))).toBe(before)
      } finally {
        db.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('Restore from the Trash of a removed value', () => {
  it('files it in the Library and returns its row and field; its undo puts the node back in the Trash with them, and a second Restore takes them again', () => {
    withCtx((ctx) => {
      const node = createBlock(ctx, 'Second thoughts', null, null, '').block.id
      const f = present(getBlockProperties(ctx, HOLDER).find((p) => p.propertyId === STATUS))
      const value = addPropertyValue(ctx, { id: f.id, blockId: HOLDER, propertyId: STATUS }, 'Second thoughts', node).id
      removeValue(ctx, value, true)
      const kept = ctx.db.prepare('SELECT value_from FROM trash WHERE block_id = ?').pluck().get(node)
      const r = restoreFromTrash(ctx, node)
      expect(r.relinked).toBeNull()
      expect(r.from).toEqual({ holderId: HOLDER, fieldId: STATUS, key: null })
      expect(ctx.db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().all(node)).toEqual([LIBRARY])
      unrestoreFromTrash(ctx, { blockId: node, relinked: null, from: r.from })
      expect(ctx.db.prepare('SELECT value_from FROM trash WHERE block_id = ?').pluck().get(node)).toBe(kept)
      const entry = present(present(readTrashWindows(ctx, [[0, 100]])[0]).rows.find((e) => e.ids.includes(node)))
      expect(present(entry.from).ancestors.at(-1)?.blockId).toBe(HOLDER)
      expect(restoreFromTrash(ctx, node).from).toEqual(r.from)
    })
  })
})
