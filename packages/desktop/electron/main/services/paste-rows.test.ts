// Rows on the clipboard (docs/plans/rows-on-the-clipboard.md): what a copy
// writes, and what a paste, a cut's paste, Paste as Clones and Duplicate
// make of it. Each case drives the services the IPC calls.

import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_WORKSPACE_SETTINGS, formatOrgLink, linkPieces, numbersFor, present, TEMPLATE_KIND, type CopyRowsRequest, type PasteTarget, type RowsClipboardPayload } from '@aleph/shared'
import { writeSettingsToIndex } from '../workspace-settings.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import type { Ctx } from './context.js'
import { deleteRendering } from './delete-rendering.js'
import { duplicateRows, pasteRows, redoPasteRows, undoPasteRows } from './paste-rows.js'
import { copyRows } from './rows-clipboard.js'
import { addTag } from './tag-edits.js'
import { createBlock, setTaskState, updateBlock } from './block-edits.js'
import { addPropertyValue } from './block-properties.js'
import { ensureTagContainer, findOrCreateTagBlock } from './tag-blocks.js'
import { createPropertyDefinition, updatePropertyDefinition } from './property-definitions.js'
import { trashBlock } from './trash.js'
import { renderWorkspace } from '../org-sync/sync.js'
import { renderTrash } from '../org-sync/trash-render.js'
import { setTagTask } from './tag-tasks.js'
import { getBlockView, setBlockView } from './views.js'

const STAMP = '[2026-10-07 Wed 09:00]'
const ROOT = '00000000-0000-0000-0000-000000000001'
const LIBRARY = '00000000-0000-0000-0000-000000000002'
const CALENDAR = '00000000-0000-0000-0000-000000000003'
const HOME = '00000000-0000-0000-0000-000000000008'
const MEETING = 'cb000000-0000-4000-a000-000000000001'
const BUDGET = 'cb000000-0000-4000-a000-000000000002'
const JOSE = 'cb000000-0000-4000-a000-000000000003'
const ANDRE = 'cb000000-0000-4000-a000-000000000004'
const PLANS = 'cb000000-0000-4000-a000-000000000005'
const FIRST = 'cb000000-0000-4000-a000-000000000006'
const CALL = 'cb000000-0000-4000-a000-000000000007'
const EMPTY = 'cb000000-0000-4000-a000-000000000008'
const YEAR = 'cb000000-0000-4000-a000-000000000009'
const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n:END:\n`

// Meeting holds a plain row, José (tagged, so the Library files him) and
// Bruno as an @-mention's clone. Bruno lives in Home. Plans is where rows
// get pasted.
const SOURCE = `* Root
${drawer(ROOT)}** Home
${drawer(HOME)}*** Meeting
${drawer(MEETING)}**** Agreed on budget
${drawer(BUDGET)}**** José  :pessoa:
${drawer(JOSE)}**** [[ref:${ANDRE}][Bruno]]
*** Bruno
${drawer(ANDRE)}*** Plans
${drawer(PLANS)}**** first
${drawer(FIRST)}*** Call Ana about [[id:${JOSE}][José]]  :task:
${drawer(CALL)}***
${drawer(EMPTY)}** Library
${drawer(LIBRARY)}** Calendar
${drawer(CALENDAR)}*** 2026
${drawer(YEAR)}`

function withCtx<T>(fn: (ctx: Ctx) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-paste-rows-'))
  try {
    const db = openDatabase(dir)
    try {
      loadWorkspace(db, SOURCE)
      return fn({ db, requestOrgSync: () => {}, workspace: 'test' })
    } finally {
      db.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const placementUnder = (ctx: Ctx, blockId: string, parentId: string) =>
  ctx.db.prepare('SELECT id FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(blockId, parentId) as
    | string
    | undefined

/** A parent's live rows, as [block id, content], in order. */
const rowsUnder = (ctx: Ctx, parentId: string) =>
  ctx.db
    .prepare(
      `SELECT b.id, b.content FROM placements p JOIN blocks b ON b.id = p.block_id
        WHERE p.parent_id = ? AND b.id NOT IN (SELECT block_id FROM trash) ORDER BY p.position`,
    )
    .raw()
    .all(parentId) as Array<[string, string]>

const contents = (ctx: Ctx, parentId: string) => rowsUnder(ctx, parentId).map(r => r[1])

function copy(ctx: Ctx, request: CopyRowsRequest): string {
  return JSON.stringify(copyRows(ctx, request).payload)
}

function paste(ctx: Ctx, payload: string | null, target: PasteTarget, text = '', asClones = false) {
  return pasteRows(ctx, { target, payload, text, asClones })
}

const endOfPlans: PasteTarget = { kind: 'end', parentId: PLANS }

describe('a copy', () => {
  it('writes a row in full, and what lives elsewhere as placement lines', () => {
    withCtx(ctx => {
      const copied = copyRows(ctx, { rows: [{ placementId: present(placementUnder(ctx, MEETING, HOME)), blockId: MEETING }], mode: 'copy' })
      const org = copied.payload.org
      expect(org).toContain(`* Meeting\n:PROPERTIES:\n:ID: ${MEETING}\n`)
      expect(org).toContain(`** Agreed on budget\n:PROPERTIES:\n:ID: ${BUDGET}\n`)
      expect(org).toContain(`** [[id:${JOSE}][José]]\n`)
      expect(org).toContain(`** [[ref:${ANDRE}][Bruno]]\n`)
      expect(copied.plain).toBe(`* Meeting\n** Agreed on budget\n** [[id:${JOSE}][José]]\n** [[ref:${ANDRE}][Bruno]]\n`)
      expect(copied.html).toContain('<li>Meeting<ul><li>Agreed on budget</li><li>José</li><li>Bruno</li></ul></li>')
      expect(copied.payload.placements).toHaveLength(4)
      expect(copied.payload.placements[0]).toBe(placementUnder(ctx, MEETING, HOME))
      expect(copied.payload.workspace).toBe('test')
      expect(copied.count).toBe(1)
    })
  })

  it('writes a web link into the HTML as a link, and into the text as Org writes it', () => {
    withCtx(ctx => {
      ctx.db.prepare('UPDATE blocks SET content = ? WHERE id = ?').run('*Agreed* on [[https://x.com/?a\\[0\\]=1][the <budget>]]', BUDGET)
      const copied = copyRows(ctx, { rows: [{ placementId: present(placementUnder(ctx, BUDGET, MEETING)), blockId: BUDGET }], mode: 'copy' })
      expect(copied.html).toContain('<li>Agreed on <a href="https://x.com/?a[0]=1">the &lt;budget&gt;</a></li>')
      expect(copied.plain).toBe('* *Agreed* on [[https://x.com/?a\\[0\\]=1][the <budget>]]\n')
    })
  })

  it('writes a row that shows as a clone as its placement line', () => {
    withCtx(ctx => {
      const copied = copyRows(ctx, { rows: [{ placementId: present(placementUnder(ctx, ANDRE, MEETING)), blockId: ANDRE }], mode: 'copy' })
      expect(copied.payload.org).toBe(`* [[ref:${ANDRE}][Bruno]]\n`)
      expect(present(copied.payload.rows[0]).clone).toBe(true)
    })
  })

  it('takes no calendar year, no anchor, and no tag', () => {
    withCtx(ctx => {
      const tag = ctx.db.prepare("SELECT id FROM blocks WHERE content = 'pessoa'").pluck().get() as string
      const copied = copyRows(ctx, {
        rows: [
          { placementId: present(placementUnder(ctx, YEAR, CALENDAR)), blockId: YEAR },
          { placementId: present(placementUnder(ctx, HOME, ROOT)), blockId: HOME },
          { placementId: null, blockId: tag, listed: true },
        ],
        mode: 'copy',
      })
      expect(copied.count).toBe(0)
    })
  })
})

describe('a paste of copied rows', () => {
  it('makes copies, and keeps what they hold that lives elsewhere the same node', () => {
    withCtx(ctx => {
      const payload = copy(ctx, { rows: [{ placementId: present(placementUnder(ctx, MEETING, HOME)), blockId: MEETING }], mode: 'copy' })
      const pasted = paste(ctx, payload, endOfPlans)
      expect(contents(ctx, PLANS)).toEqual(['first', 'Meeting'])
      const copyId = present(pasted.rows[0]).blockId
      expect(copyId).not.toBe(MEETING)
      const inside = rowsUnder(ctx, copyId)
      expect(inside.map(r => r[1])).toEqual(['Agreed on budget', 'José', 'Bruno'])
      expect(present(inside[0])[0]).not.toBe(BUDGET)
      expect(present(inside[1])[0]).toBe(JOSE)
      expect(present(inside[2])[0]).toBe(ANDRE)
      // The original is untouched.
      expect(contents(ctx, MEETING)).toEqual(['Agreed on budget', 'José', 'Bruno'])
      expect(pasted.headingPlacements).toHaveLength(4)
      expect(pasted.headingPlacements[0]).toBe(present(pasted.rows[0]).placementId)
    })
  })

  it('carries tags, and a tagged copy gets its own Library entry', () => {
    withCtx(ctx => {
      const payload = copy(ctx, { rows: [{ placementId: present(placementUnder(ctx, CALL, HOME)), blockId: CALL }], mode: 'copy' })
      const pasted = paste(ctx, payload, endOfPlans)
      const copyId = present(pasted.rows[0]).blockId
      expect(ctx.db.prepare('SELECT tag FROM block_tags WHERE block_id = ?').pluck().all(copyId)).toEqual(['task'])
      expect(placementUnder(ctx, copyId, LIBRARY)).toBeDefined()
      // Its mention still names José.
      expect(ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(copyId)).toBe(
        `Call Ana about [[id:${JOSE}][José]]`,
      )
    })
  })

  it('places a clone row as a clone, and refuses one under a parent that holds the node', () => {
    withCtx(ctx => {
      const payload = copy(ctx, { rows: [{ placementId: present(placementUnder(ctx, ANDRE, MEETING)), blockId: ANDRE }], mode: 'copy' })
      paste(ctx, payload, endOfPlans)
      expect(placementUnder(ctx, ANDRE, PLANS)).toBeDefined()
      const again = paste(ctx, payload, endOfPlans)
      expect(again.refused).toBe(1)
      expect(again.rows).toEqual([])
      expect(contents(ctx, PLANS)).toEqual(['first', 'Bruno'])
    })
  })

  it('lands after a row, before it, or in place of an empty one', () => {
    withCtx(ctx => {
      const text = 'one\n  two'
      paste(ctx, null, { kind: 'after', placementId: present(placementUnder(ctx, FIRST, PLANS)) }, text)
      expect(contents(ctx, PLANS)).toEqual(['first', 'one'])
      paste(ctx, null, { kind: 'before', placementId: present(placementUnder(ctx, FIRST, PLANS)) }, 'zero\n  half')
      expect(contents(ctx, PLANS)).toEqual(['zero', 'first', 'one'])
      const pasted = paste(ctx, null, { kind: 'replace', placementId: present(placementUnder(ctx, EMPTY, HOME)) }, 'filled\n  in')
      expect(pasted.receipt.replaced).toBe(EMPTY)
      expect(contents(ctx, HOME)).toContain('filled')
      expect(contents(ctx, HOME)).not.toContain('')
    })
  })

  it('keeps the empty row it was aimed at when every row it brings is refused, and names nothing to undo', () => {
    withCtx(ctx => {
      // Bruno is under Home already, so his clone row can't land there.
      const payload = copy(ctx, { rows: [{ placementId: present(placementUnder(ctx, ANDRE, MEETING)), blockId: ANDRE }], mode: 'copy' })
      const target = present(placementUnder(ctx, EMPTY, HOME))
      const pasted = paste(ctx, payload, { kind: 'replace', placementId: target })
      expect([pasted.refused, pasted.rows]).toEqual([1, []])
      expect(pasted.receipt).toMatchObject({ restored: [], placed: [], created: [], tagBlocks: [], replaced: null })
      expect(ctx.db.prepare('SELECT parent_id FROM placements WHERE id = ?').pluck().get(target)).toBe(HOME)
      expect(ctx.db.prepare('SELECT 1 FROM blocks WHERE id = ?').get(EMPTY)).toBeDefined()
    })
  })

  it('refuses the Library, a calendar year, and a tag\'s Fields, writing nothing', () => {
    withCtx(ctx => {
      const before = ctx.db.prepare('SELECT COUNT(*) FROM blocks').pluck().get()
      expect(() => paste(ctx, null, { kind: 'end', parentId: LIBRARY }, 'a\n  b')).toThrow(/The Library files itself/)
      expect(() => paste(ctx, null, { kind: 'end', parentId: YEAR }, 'a\n  b')).toThrow(/rows cannot be pasted into a calendar year or month/)
      expect(ctx.db.prepare('SELECT COUNT(*) FROM blocks').pluck().get()).toBe(before)
    })
  })
})

describe('a paste of text from outside', () => {
  it('reads Org: an ID the index holds is a copy, one it lacks is kept', () => {
    withCtx(ctx => {
      const foreign = 'ff000000-0000-4000-a000-000000000001'
      const text = `* Kept\n${drawer(foreign)}* Copied\n${drawer(BUDGET)}`
      paste(ctx, null, endOfPlans, text)
      const rows = rowsUnder(ctx, PLANS)
      expect(rows.map(r => r[1])).toEqual(['first', 'Kept', 'Copied'])
      expect(present(rows[1])[0]).toBe(foreign)
      expect(present(rows[2])[0]).not.toBe(BUDGET)
    })
  })

  it('turns a link to a node this workspace lacks into its label', () => {
    withCtx(ctx => {
      paste(ctx, null, endOfPlans, '* see [[id:ff000000-0000-4000-a000-0000000000ff][Ghost]] now\n* and [[id:' + JOSE + '][José]]\n')
      expect(contents(ctx, PLANS)).toEqual(['first', 'see Ghost now', `and [[id:${JOSE}][José]]`])
    })
  })

  // Backlog #1850: the label becomes text that reads as the label did, its markers as written.
  it('turns a link to a node this workspace lacks into text that reads as its label, whatever its markers', () => {
    withCtx(ctx => {
      const labels = ['a *starred* word', 'C++ vs +C+', '=IF(x="203";1;0)', 'a `tick` pair', 'Q1 [*draft*]', '[[=x=]]']
      const ghost = (i: number) => `ff000000-0000-4000-a000-0000000001${String(i).padStart(2, '0')}`
      paste(ctx, null, endOfPlans, labels.map((label, i) => `* see ${formatOrgLink(ghost(i), label)} now\n`).join(''))
      const pasted = contents(ctx, PLANS).slice(1)
      expect(pasted.map(text => linkPieces(text))).toEqual(labels.map(label => [{ kind: 'text', text: `see ${label} now`, em: [] }]))
    })
  })

  it('reads indentation and Markdown as rows with depth, and task boxes', () => {
    withCtx(ctx => {
      const pasted = paste(ctx, null, endOfPlans, '- [ ] buy milk\n  - call `Ana`\nnext')
      expect(contents(ctx, PLANS)).toEqual(['first', 'buy milk', 'next'])
      const milk = present(pasted.rows[0]).blockId
      expect(contents(ctx, milk)).toEqual(['call ~Ana~'])
      expect(ctx.db.prepare('SELECT task_state FROM blocks WHERE id = ?').pluck().get(milk)).toBe('todo')
    })
  })
})

describe('a formula in a sentence, pasted as text (backlog #1570)', () => {
  it('keeps its formula in every row, stored at the workspace’s marks, and a load of the saved file reads it again', () => {
    withCtx(ctx => {
      writeSettingsToIndex(ctx.db, { ...DEFAULT_WORKSPACE_SETTINGS, numbers: numbersFor(',') }, 1)
      paste(ctx, null, endOfPlans, '- first {=1+2} apples\n  - second {=sum(1,5;2)} pears\nthird {=3*4}')
      const [first, third] = rowsUnder(ctx, PLANS).slice(1)
      expect([present(first)[1], present(third)[1]]).toEqual(['first {=1+2} apples', 'third {=3*4}'])
      expect(contents(ctx, present(first)[0])).toEqual(['second {=SUM(1.5;2)} pears'])
      const saved = renderWorkspace(ctx.db).text
      expect(saved).toContain('**** first {=1+2} apples\n')
      expect(saved).toContain('***** second {=SUM(1.5;2)} pears\n')
      const dir = mkdtempSync(join(tmpdir(), 'aleph-paste-rows-load-'))
      try {
        const loaded = openDatabase(dir)
        try {
          loadWorkspace(loaded, saved)
          expect(contents({ ...ctx, db: loaded }, PLANS)).toEqual(contents(ctx, PLANS))
        } finally {
          loaded.close()
        }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  })
})

describe('a pasted drawer', () => {
  // A paste resolved a drawer's keys against every definition, the ones in the trash among them, where a load leaves
  // those out (EA4): the pasted row's fields read differently from a load of the files it saved (backlog #1346).
  // Since backlog #1366 a key naming a definition in the trash by its id binds it, as a load does.
  it('reads its fields as a load of the saved files reads them', () => {
    withCtx(ctx => {
      const trashedDue = createPropertyDefinition(ctx, 'Due', 'free', false).id
      trashBlock(ctx, trashedDue)
      const due = createPropertyDefinition(ctx, 'Due', 'free', false).id
      const mood = createPropertyDefinition(ctx, 'Mood', 'free', false).id
      trashBlock(ctx, mood)
      const pasted = paste(ctx, null, endOfPlans, `* A pasted row\n:PROPERTIES:\n:due: soon\n:prop@${mood}: calm\n:END:\n`)
      const row = pasted.rows[0]?.blockId
      const fields = (db: Ctx['db']) =>
        db.prepare('SELECT key, property_id FROM block_properties WHERE block_id = ? ORDER BY key').raw().all(row) as Array<[string, string | null]>
      expect(fields(ctx.db)).toEqual([
        ['Due', due],
        ['Mood', mood],
      ])
      const saved = renderWorkspace(ctx.db)
      const trash = renderTrash(ctx.db, saved.written).text
      const dir = mkdtempSync(join(tmpdir(), 'aleph-paste-rows-load-'))
      try {
        const loaded = openDatabase(dir)
        try {
          loadWorkspace(loaded, saved.text, { trash })
          expect(fields(loaded)).toEqual(fields(ctx.db))
        } finally {
          loaded.close()
        }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  })
})

describe('a cut, pasted', () => {
  it('moves the rows back in with their IDs, and a mention of them still resolves', () => {
    withCtx(ctx => {
      const placement = present(placementUnder(ctx, MEETING, HOME))
      const payload = copy(ctx, { rows: [{ placementId: placement, blockId: MEETING }], mode: 'cut' })
      deleteRendering(ctx, placement)
      expect(contents(ctx, HOME)).not.toContain('Meeting')
      const pasted = paste(ctx, payload, endOfPlans)
      expect(pasted.rows[0]).toEqual({ placementId: placement, blockId: MEETING })
      expect(rowsUnder(ctx, PLANS).map(r => r[0])).toEqual([FIRST, MEETING])
      expect(rowsUnder(ctx, MEETING).map(r => r[0])).toEqual([BUDGET, JOSE, ANDRE])
      // A second paste of the same cut makes copies.
      const again = paste(ctx, payload, endOfPlans)
      expect(present(again.rows[0]).blockId).not.toBe(MEETING)
    })
  })

  it('places a cut clone again', () => {
    withCtx(ctx => {
      const placement = present(placementUnder(ctx, ANDRE, MEETING))
      const payload = copy(ctx, { rows: [{ placementId: placement, blockId: ANDRE }], mode: 'cut' })
      deleteRendering(ctx, placement)
      paste(ctx, payload, endOfPlans)
      expect(placementUnder(ctx, ANDRE, MEETING)).toBeUndefined()
      expect(placementUnder(ctx, ANDRE, PLANS)).toBeDefined()
    })
  })
})

describe('undo and redo', () => {
  it('take a paste back and put it back with the same IDs', () => {
    withCtx(ctx => {
      const payload = copy(ctx, { rows: [{ placementId: present(placementUnder(ctx, MEETING, HOME)), blockId: MEETING }], mode: 'copy' })
      const pasted = paste(ctx, payload, endOfPlans)
      const copyId = present(pasted.rows[0]).blockId
      undoPasteRows(ctx, pasted.receipt)
      expect(contents(ctx, PLANS)).toEqual(['first'])
      const receipt = redoPasteRows(ctx, pasted.receipt)
      expect(rowsUnder(ctx, PLANS).map(r => r[0])).toEqual([FIRST, copyId])
      undoPasteRows(ctx, receipt)
      expect(contents(ctx, PLANS)).toEqual(['first'])
    })
  })

  it('put a cut back where the cut left it', () => {
    withCtx(ctx => {
      const placement = present(placementUnder(ctx, MEETING, HOME))
      const payload = copy(ctx, { rows: [{ placementId: placement, blockId: MEETING }], mode: 'cut' })
      deleteRendering(ctx, placement)
      const pasted = paste(ctx, payload, endOfPlans)
      undoPasteRows(ctx, pasted.receipt)
      expect(contents(ctx, PLANS)).toEqual(['first'])
      expect(ctx.db.prepare('SELECT parent_id FROM placements WHERE id = ?').pluck().get(placement)).toBe(HOME)
      expect(ctx.db.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(MEETING)).toBeDefined()
    })
  })

  it('give a replaced empty row back', () => {
    withCtx(ctx => {
      const pasted = paste(ctx, null, { kind: 'replace', placementId: present(placementUnder(ctx, EMPTY, HOME)) }, 'a\n  b')
      // The row it replaced is gone for good: nothing in the Trash (your answer of 2026-12-01).
      expect(ctx.db.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(EMPTY)).toBeUndefined()
      undoPasteRows(ctx, pasted.receipt)
      expect(rowsUnder(ctx, HOME).map(r => r[0])).toContain(EMPTY)
      redoPasteRows(ctx, pasted.receipt)
      expect(ctx.db.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(EMPTY)).toBeUndefined()
      expect(ctx.db.prepare('SELECT 1 FROM blocks WHERE id = ?').get(EMPTY)).toBeUndefined()
    })
  })
})

describe('Paste as Clones', () => {
  it('places the copied rows themselves', () => {
    withCtx(ctx => {
      const payload = copy(ctx, { rows: [{ placementId: present(placementUnder(ctx, MEETING, HOME)), blockId: MEETING }], mode: 'copy' })
      const pasted = paste(ctx, payload, endOfPlans, '', true)
      expect(present(pasted.rows[0]).blockId).toBe(MEETING)
      expect(ctx.db.prepare('SELECT is_reference FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(MEETING, PLANS)).toBe(1)
      expect(pasted.receipt.placed).toHaveLength(1)
    })
  })
})

describe('Duplicate', () => {
  // A row its tag makes a task, its box taken off (Remove checkbox): a copy
  // of it has none either, made with Duplicate or copied and pasted (your
  // answer of 2026-11-23, docs/plans/every-paste-at-the-key.md), as a load
  // of its heading builds it. Text pasted from outside still takes the box
  // its tag gives.
  it("keeps a row's box off in its copy where its tag would give one", () => {
    withCtx(ctx => {
      setTagTask(ctx, findOrCreateTagBlock(ctx, 'task', 1_790_000_000_000), { mode: 'on', fieldId: null, doneId: null, todoId: null })
      const box = (id: string) => ctx.db.prepare('SELECT task_state FROM blocks WHERE id = ?').pluck().get(id) as string | null
      expect(box(CALL)).toBe('todo')
      setTaskState(ctx, CALL, null)
      expect(box(CALL)).toBeNull()
      const duplicated = duplicateRows(ctx, { rows: [{ placementId: present(placementUnder(ctx, CALL, HOME)), blockId: CALL }] })
      expect(box(present(duplicated.rows[0]).blockId)).toBeNull()
      const payload = copy(ctx, { rows: [{ placementId: present(placementUnder(ctx, CALL, HOME)), blockId: CALL }], mode: 'copy' })
      expect(box(present(paste(ctx, payload, endOfPlans).rows[0]).blockId)).toBeNull()
      // A row with its box keeps it, ticked or not.
      setTaskState(ctx, CALL, 'done')
      const done = duplicateRows(ctx, { rows: [{ placementId: present(placementUnder(ctx, CALL, HOME)), blockId: CALL }] })
      expect(box(present(done.rows[0]).blockId)).toBe('done')
      // From outside, the tag gives its box.
      expect(box(present(paste(ctx, null, endOfPlans, '* Water the plants  :task:\n').rows[0]).blockId)).toBe('todo')
    })
  })

  it('puts copies right after each run of rows, a clone row as a copy', () => {
    withCtx(ctx => {
      const rows = [
        { placementId: present(placementUnder(ctx, BUDGET, MEETING)), blockId: BUDGET },
        { placementId: present(placementUnder(ctx, JOSE, MEETING)), blockId: JOSE },
        { placementId: present(placementUnder(ctx, ANDRE, MEETING)), blockId: ANDRE },
      ]
      const made = duplicateRows(ctx, { rows })
      expect(contents(ctx, MEETING)).toEqual(['Agreed on budget', 'José', 'Bruno', 'Agreed on budget', 'José', 'Bruno'])
      const ids = rowsUnder(ctx, MEETING).map(r => r[0])
      expect(new Set(ids).size).toBe(6)
      expect(made.rows).toHaveLength(3)
      undoPasteRows(ctx, made.receipt)
      expect(contents(ctx, MEETING)).toEqual(['Agreed on budget', 'José', 'Bruno'])
    })
  })

  // A copy reads its row's drawer as a load does (docs/plans/every-paste-at-the-key.md):
  // the Template rows taken out of it stay out, and its view comes with it.
  it('keeps the Template rows taken out of the row out of its copy', () => {
    withCtx(ctx => {
      const trip = findOrCreateTagBlock(ctx, 'trip', 1_790_000_000_000)
      const template = ensureTagContainer(ctx, trip, TEMPLATE_KIND, 1_790_000_000_000)
      createBlock(ctx, 'Pack', null, template, 'a0')
      createBlock(ctx, 'Book', null, template, 'a1')
      addTag(ctx, PLANS, 'trip')
      const book = present(rowsUnder(ctx, PLANS).find(r => r[1] === 'Book'))[0]
      deleteRendering(ctx, present(placementUnder(ctx, book, PLANS)))
      expect(contents(ctx, PLANS)).toEqual(['Pack', 'first'])
      const made = duplicateRows(ctx, { rows: [{ placementId: present(placementUnder(ctx, PLANS, HOME)), blockId: PLANS }] })
      expect(contents(ctx, present(made.rows[0]).blockId)).toEqual(['Pack', 'first'])
    })
  })

  // A Duplicate made at the key names every row it made, each row before its
  // rows (`CopyOp`), and its undo goes this way when the window can't replay
  // it: a row its row's take-away took with it is held already, and comes
  // back with it.
  it('takes back a receipt naming the copy\'s rows under it too, and puts each back', () => {
    withCtx(ctx => {
      const made = duplicateRows(ctx, { rows: [{ placementId: present(placementUnder(ctx, PLANS, HOME)), blockId: PLANS }] })
      const copy = present(made.rows[0])
      const under = rowsUnder(ctx, copy.blockId).map(([blockId]) => ({ blockId, placementId: present(placementUnder(ctx, blockId, copy.blockId)) }))
      const receipt = { ...made.receipt, created: [copy, ...under] }
      undoPasteRows(ctx, receipt)
      expect(contents(ctx, HOME)).not.toContain(copy.blockId)
      expect(rowsUnder(ctx, HOME).filter(r => r[1] === 'Plans')).toHaveLength(1)
      redoPasteRows(ctx, receipt)
      expect(rowsUnder(ctx, HOME).filter(r => r[1] === 'Plans')).toHaveLength(2)
      expect(contents(ctx, copy.blockId)).toEqual(['first'])
    })
  })

  // A value typed on the row lives in the row's field (the user's answer on backlog #1481, 2026-12-09): a copy of the
  // row, made with Duplicate or copied and pasted, gets a node of its own for it, with the value's rows, so an edit of
  // one row's value leaves the other's. A value of a field whose values are nodes, and a node with a place of its own,
  // stay the one node, as a fill from the parent keeps them (`field-from-parent.ts`).
  it("gives the copy a node of its own for a value typed on the row, with the value's rows", () => {
    withCtx(ctx => {
      const status = createPropertyDefinition(ctx, 'Status', 'free', false).id
      const lead = createPropertyDefinition(ctx, 'Lead', 'free', false).id
      const people = createPropertyDefinition(ctx, 'People', 'free', true).id
      updatePropertyDefinition(ctx, people, { valuesMode: 'nodes' })
      const on = (propertyId: string) => ({ id: randomUUID(), blockId: PLANS, propertyId })
      const typed = present(addPropertyValue(ctx, on(status), 'Drafted', null).refBlockId)
      createBlock(ctx, 'Signed off by the board', null, typed, 'a0')
      const someone = present(addPropertyValue(ctx, on(people), 'Rita', null).refBlockId)
      addPropertyValue(ctx, on(lead), 'Bruno', ANDRE)
      const valueOf = (holder: string, propertyId: string) =>
        ctx.db
          .prepare('SELECT v.ref_block_id FROM block_properties bp JOIN block_property_values v ON v.property_id = bp.id WHERE bp.block_id = ? AND bp.property_id = ?')
          .pluck()
          .get(holder, propertyId) as string
      const text = (id: string) => ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string
      const source = [{ placementId: present(placementUnder(ctx, PLANS, HOME)), blockId: PLANS }]
      const duplicated = present(duplicateRows(ctx, { rows: source }).rows[0]).blockId
      const pasted = present(paste(ctx, copy(ctx, { rows: source, mode: 'copy' }), { kind: 'end', parentId: HOME }).rows[0]).blockId
      const copies = [duplicated, pasted].map(row => valueOf(row, status))
      for (const [i, row] of [duplicated, pasted].entries()) {
        const own = present(copies[i])
        expect(own).not.toBe(typed)
        expect(text(own)).toBe('Drafted')
        expect(contents(ctx, own)).toEqual(['Signed off by the board'])
        expect(rowsUnder(ctx, own)[0]?.[0]).not.toBe(rowsUnder(ctx, typed)[0]?.[0])
        expect(valueOf(row, people)).toBe(someone)
        expect(valueOf(row, lead)).toBe(ANDRE)
      }
      expect(new Set(copies).size).toBe(2)
      updateBlock(ctx, present(copies[0]), 'Approved', null)
      expect(text(typed)).toBe('Drafted')
      expect(text(present(copies[1]))).toBe('Drafted')
    })
  })

  it('gives the copy its row\'s view', () => {
    withCtx(ctx => {
      const view = { sort: { by: 'text' as const, propertyId: null, desc: true }, groupPropertyId: null, hideDone: true, showFields: null, showPath: false }
      setBlockView(ctx, PLANS, view)
      const made = duplicateRows(ctx, { rows: [{ placementId: present(placementUnder(ctx, PLANS, HOME)), blockId: PLANS }] })
      expect(getBlockView(ctx.db, present(made.rows[0]).blockId)).toEqual(view)
    })
  })
})

describe('the payload', () => {
  it('is refused when its version is unknown, and the text pastes instead', () => {
    withCtx(ctx => {
      const payload = JSON.parse(copy(ctx, { rows: [{ placementId: present(placementUnder(ctx, MEETING, HOME)), blockId: MEETING }], mode: 'copy' })) as RowsClipboardPayload
      const stale = JSON.stringify({ ...payload, version: 99 })
      paste(ctx, stale, endOfPlans, 'from the text\n  below')
      expect(contents(ctx, PLANS)).toEqual(['first', 'from the text'])
    })
  })
})
