// A block placed inside its own subtree. A move and a mention refuse it; a
// clone dropped there (`createPlacement`) refuses it too. The file can still
// hold one, a placement line an edit outside Aleph wrote under the block's
// own descendant, and trashing a block on the cycle has to finish: the
// template cascade walked it for ever, until the process ran out of memory.
//
// A node with no row of its own lives in its field, so its subtree runs on
// through that field (backlog #1981): a row placed under a value its own
// subtree holds is refused the same way, and a delete that would leave a
// node standing only under its own subtree trashes it, where the next open
// would drop it with its rows. A value still names its node wherever its
// holder stands.
//
// A value with no row of its own lives under its home, the holder whose id
// sorts first outside its own subtree (backlog #1993): a row under it that
// holds it is passed over, and with no holder outside left the Library files
// it. The path and the files both take that home (#1994).

import { describe, expect, it } from 'vitest'
import { present } from '@aleph/shared'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { loadsAsSaved } from '../../../test-support/devices.js'
import type { Ctx } from './context.js'
import { createPlacement, movePlacement } from './placement-edits.js'
import { restoreBlock, trashBlock } from './trash.js'
import { deleteRendering } from './delete-rendering.js'
import { createBlock } from './block-edits.js'
import { convertToClone } from './clones.js'
import { copyRows } from './rows-clipboard.js'
import { pasteRows } from './paste-rows.js'
import { applyOp } from './workspace-ops.js'
import { addPropertyValue } from './block-properties.js'
import { removeValue } from './value-removal.js'
import { fieldRowId } from './tag-fields.js'
import { firstLiveFieldHolder } from './node-places.js'
import { renderWorkspace } from '../org-sync/sync.js'

const STAMP = '[2026-10-05 Mon 12:00]'
const HOME = '00000000-0000-0000-0000-000000000008'
const DEFINITIONS = '00000000-0000-0000-0000-000000000005'
const PROJECT = 'fd000000-0000-4000-a000-000000000001'
const STEP = 'fd000000-0000-4000-a000-000000000002'
/** A row a project stands under. */
const PLANS = 'fd000000-0000-4000-a000-000000000003'
/** The project's `brief`, a value: in the first workspace a node with no row of its own. */
const BRIEF = 'fd000000-0000-4000-a000-000000000004'
const BRIEF_FIELD = 'fd000000-0000-4000-a000-000000000005'
const h = (lvl: number, title: string, id: string, extra = '') =>
  `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n:UPDATED: ${STAMP}\n${extra}:END:\n`
/** A node's Properties heading, and one of its fields, as the writer writes them. */
const outline = (lvl: number) => `${'*'.repeat(lvl)} Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n`
const field = (lvl: number) => `${'*'.repeat(lvl)} [[id:${BRIEF_FIELD}][brief]]\n`
const line = (lvl: number, id: string, label: string) => `${'*'.repeat(lvl)} [[id:${id}][${label}]]\n`
/** The anchors a load would make otherwise, each stamped with the time it made it. */
const anchors =
  h(2, 'Library', '00000000-0000-0000-0000-000000000002') +
  h(2, 'Calendar', '00000000-0000-0000-0000-000000000003') +
  h(2, 'Properties', DEFINITIONS) +
  h(3, 'brief', BRIEF_FIELD, ':TYPE: free\n')

function withCtx(source: string, fn: (ctx: Ctx) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-cycle-'))
  const db = openDatabase(dir)
  try {
    loadWorkspace(db, source)
    fn({ db, requestOrgSync: () => {} })
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

const TREE = h(1, 'Root', '00000000-0000-0000-0000-000000000001') + h(2, 'Home', HOME) + h(3, 'Project', PROJECT) + h(4, 'A step', STEP)

/** Plans › Project, whose `brief` holds a node with no row of its own, written in full under it. */
const IN_FIELD =
  h(1, 'Root', '00000000-0000-0000-0000-000000000001') +
  h(2, 'Home', HOME) +
  h(3, 'Plans', PLANS) +
  h(4, 'Project', PROJECT) +
  outline(5) +
  field(6) +
  h(7, 'A short brief', BRIEF) +
  anchors

/** A node's place under `parentId`. */
function placementOf(ctx: Ctx, blockId: string, parentId: string): string {
  return ctx.db.prepare('SELECT id FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(blockId, parentId) as string
}

const inTrash = (ctx: Ctx, id: string) => ctx.db.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(id) !== undefined

describe('a block inside its own subtree', () => {
  it('a clone dropped into its own subtree is refused', () => {
    withCtx(TREE, ctx => {
      expect(() => createPlacement(ctx, PROJECT, STEP, 'zz')).toThrow(/inside itself/)
      expect(() => createPlacement(ctx, PROJECT, PROJECT, 'zz')).toThrow(/inside itself/)
    })
  })

  it('trashing a block on a cycle the file holds finishes', () => {
    withCtx(`${TREE}***** [[id:${PROJECT}][Project]]\n`, ctx => {
      const cycle = ctx.db
        .prepare('SELECT COUNT(*) FROM placements WHERE block_id = ? AND parent_id = ?')
        .pluck()
        .get(PROJECT, STEP)
      expect(cycle).toBe(1)
      trashBlock(ctx, STEP)
      trashBlock(ctx, PROJECT)
      const trashed = ctx.db.prepare('SELECT block_id FROM trash ORDER BY 1').pluck().all()
      expect(trashed).toEqual([PROJECT, STEP])
    })
  })
})

describe('a row under a value its own subtree holds (backlog #1981)', () => {
  it('is refused, whether placed, moved, pasted as a clone, made a clone of, or moved by a connection', () => {
    withCtx(IN_FIELD, ctx => {
      const home = placementOf(ctx, PLANS, HOME)
      expect(() => createPlacement(ctx, PLANS, BRIEF, 'zz')).toThrow(/inside itself/)
      expect(() => movePlacement(ctx, home, BRIEF, 'zz')).toThrow(/inside itself/)
      expect(() => applyOp(ctx, { op: 'move', id: PLANS, to: BRIEF }, new Map())).toThrow(/inside itself/)
      const payload = JSON.stringify(copyRows(ctx, { rows: [{ placementId: home, blockId: PLANS }], mode: 'copy' }).payload)
      expect(pasteRows(ctx, { target: { kind: 'end', parentId: BRIEF }, payload, text: '', asClones: true }).refused).toBe(1)
      const row = createBlock(ctx, 'see the plans', null, BRIEF, 'a0')
      expect(() => convertToClone(ctx, row.placement.id, PLANS)).toThrow(/inside itself/)
      // Nothing placed the plans under the brief, and the files load as the index holds them.
      expect(ctx.db.prepare('SELECT COUNT(*) FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(PLANS, BRIEF)).toBe(0)
      expect(loadsAsSaved(ctx.db)).toEqual([])
    })
  })

  it('a row a file holds with only a link to the plans, under the brief, loads as a row holding the link', () => {
    // The load turns a row holding one link into a place of its node where it can (`convertSoleLinkWrappers`),
    // through the check a mention made a clone meets: here the place would stand inside the plans' own subtree.
    const ROW = 'fd000000-0000-4000-a000-000000000006'
    const source = IN_FIELD.replace(h(7, 'A short brief', BRIEF), h(7, 'A short brief', BRIEF) + h(8, `[[id:${PLANS}][Plans]]`, ROW))
    withCtx(source, ctx => {
      expect(ctx.db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().all(ROW)).toEqual([BRIEF])
      expect(ctx.db.prepare('SELECT COUNT(*) FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(PLANS, BRIEF)).toBe(0)
      expect(loadsAsSaved(ctx.db)).toEqual([])
    })
  })

  it('a node a file left standing under a value its own subtree holds goes to the Trash with its last other place', () => {
    // An edit outside Aleph placed the plans under the brief: a link line there.
    const source = IN_FIELD.replace(h(7, 'A short brief', BRIEF), h(7, 'A short brief', BRIEF) + line(8, PLANS, 'Plans'))
    withCtx(source, ctx => {
      expect(placementOf(ctx, PLANS, BRIEF)).toBeDefined()
      expect(loadsAsSaved(ctx.db)).toEqual([])
      // Its place under the brief stands below it alone: the place at Home was its last.
      const done = deleteRendering(ctx, placementOf(ctx, PLANS, HOME))
      expect(loadsAsSaved(ctx.db)).toEqual([])
      expect(done).toEqual({ kind: 'trashed' })
      // With its rows: the project under it, and the brief that lives in the project's field.
      expect([PLANS, PROJECT, BRIEF].map((id) => inTrash(ctx, id))).toEqual([true, true, true])
      // The undo brings it back, at Home and under the brief.
      restoreBlock(ctx, PLANS)
      expect([PLANS, PROJECT, BRIEF].map((id) => inTrash(ctx, id))).toEqual([false, false, false])
      expect(placementOf(ctx, PLANS, HOME)).toBeDefined()
      expect(loadsAsSaved(ctx.db)).toEqual([])
    })
  })

  it('a value whose holder stands under its row alone stays in the Library when its row goes, named by the value', () => {
    // The brief has a row at Home, and the project, which holds it, stands under that row alone. A value is a
    // place where a node is named, wherever its holder stands: the delete keeps the brief, filed in the Library.
    const source =
      h(1, 'Root', '00000000-0000-0000-0000-000000000001') +
      h(2, 'Home', HOME) +
      h(3, 'A short brief', BRIEF) +
      h(4, 'Project', PROJECT) +
      outline(5) +
      field(6) +
      line(7, BRIEF, 'A short brief') +
      anchors
    withCtx(source, ctx => {
      expect(loadsAsSaved(ctx.db)).toEqual([])
      const done = deleteRendering(ctx, placementOf(ctx, BRIEF, HOME))
      expect(loadsAsSaved(ctx.db)).toEqual([])
      expect(done).toEqual({ kind: 'detached', isReference: false, unpinned: null, staysNamed: { values: 1, mentions: 0 } })
      expect(ctx.db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().all(BRIEF)).toEqual(['00000000-0000-0000-0000-000000000002'])
      expect(placementOf(ctx, PROJECT, BRIEF)).toBeDefined()
      expect([BRIEF, PROJECT].map((id) => inTrash(ctx, id))).toEqual([false, false])
    })
  })
})

describe('a value its own subtree holds (backlog #1993), and its home (#1994)', () => {
  const LIBRARY = '00000000-0000-0000-0000-000000000002'
  /** A second project, whose id sorts after the step's. */
  const OTHER = 'fd000000-0000-4000-a000-000000000009'
  /** Home › Project, whose `brief` holds a node with no row of its own, a step under it; another project beside it. */
  const UNDER_VALUE =
    h(1, 'Root', '00000000-0000-0000-0000-000000000001') +
    h(2, 'Home', HOME) +
    h(3, 'Project', PROJECT) +
    outline(4) +
    field(5) +
    h(6, 'A short brief', BRIEF) +
    h(7, 'A step', STEP) +
    h(3, 'Another project', OTHER) +
    anchors
  const briefOf = (holder: string) => ({ id: fieldRowId(holder, BRIEF_FIELD), blockId: holder, propertyId: BRIEF_FIELD })
  /** The value naming `node` in `holder`'s field. */
  const valueOn = (ctx: Ctx, holder: string, node = BRIEF) =>
    ctx.db
      .prepare('SELECT v.id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id = ? AND v.ref_block_id = ?')
      .pluck()
      .get(holder, node) as string
  const placesOf = (ctx: Ctx, id: string) => ctx.db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().all(id)
  /** Which of `holders` the written files hold `id`'s heading under: the nearest holder's heading before it, its one heading. */
  const writtenUnder = (ctx: Ctx, id: string, holders: readonly string[]): string | undefined => {
    const text = renderWorkspace(ctx.db).text
    const at = text.indexOf(`:ID: ${id}\n`)
    expect(at, 'the heading is written').toBeGreaterThan(0)
    expect(text.indexOf(`:ID: ${id}\n`, at + 1), 'once').toBe(-1)
    return holders.map((holder) => [holder, text.lastIndexOf(`:ID: ${holder}\n`, at)] as const).sort((a, b) => b[1] - a[1])[0]?.[0]
  }

  it('a row under the value given the value, then the first holder cleared: the value has no home, and the Library files it', () => {
    withCtx(UNDER_VALUE, ctx => {
      addPropertyValue(ctx, briefOf(STEP), 'A short brief', BRIEF)
      expect(loadsAsSaved(ctx.db)).toEqual([])
      removeValue(ctx, valueOn(ctx, PROJECT), true)
      // The step holds it from inside its subtree alone: before, the path passed to the step, and a load dropped both.
      expect(placesOf(ctx, BRIEF)).toEqual([LIBRARY])
      expect(placementOf(ctx, STEP, BRIEF)).toBeDefined()
      expect([BRIEF, STEP].map((id) => inTrash(ctx, id))).toEqual([false, false])
      expect(loadsAsSaved(ctx.db)).toEqual([])
    })
  })

  it('a holder inside the subtree whose id sorts first is passed over: the home is the first outside it', () => {
    withCtx(UNDER_VALUE, ctx => {
      addPropertyValue(ctx, briefOf(STEP), 'A short brief', BRIEF)
      addPropertyValue(ctx, briefOf(OTHER), 'A short brief', BRIEF)
      removeValue(ctx, valueOn(ctx, PROJECT), true)
      // The step's id sorts first, and its value is the older: before, the path and the files both took it, and a
      // load dropped the step and the brief's rows.
      expect(firstLiveFieldHolder(ctx.db, BRIEF)).toBe(OTHER)
      expect(writtenUnder(ctx, BRIEF, [STEP, OTHER])).toBe(OTHER)
      expect(placesOf(ctx, BRIEF)).toEqual([])
      expect(loadsAsSaved(ctx.db)).toEqual([])
      // The last holder outside cleared: the Library files it.
      removeValue(ctx, valueOn(ctx, OTHER), true)
      expect(placesOf(ctx, BRIEF)).toEqual([LIBRARY])
      expect(loadsAsSaved(ctx.db)).toEqual([])
    })
  })

  it('a value two holders hold is written under the holder its path runs through (#1994)', () => {
    withCtx(UNDER_VALUE, ctx => {
      // The other project's value is made first, the project's id sorts first: before, the path took the other.
      const made = present(addPropertyValue(ctx, briefOf(OTHER), 'Kettle', null).refBlockId)
      addPropertyValue(ctx, briefOf(PROJECT), 'Kettle', made)
      expect(firstLiveFieldHolder(ctx.db, made)).toBe(PROJECT)
      expect(writtenUnder(ctx, made, [PROJECT, OTHER])).toBe(PROJECT)
      expect(loadsAsSaved(ctx.db)).toEqual([])
    })
  })
})
