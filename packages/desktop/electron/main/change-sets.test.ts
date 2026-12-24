// EA6's change sets (docs/plans/ea6-every-write-says-what-it-changed.md): each
// write names what it changed. The org writer's cases and its random walk
// (`test-support/writer-workspace.ts`) run with the writer's triggers on, as
// in the app, and after each step two things hold:
//
// - the triggers recorded every row the step wrote, by the check the app
//   runs under ALEPH_VERIFY_CHANGES: a diff of the tables, mapped by plain
//   code (`change-set-check.ts`);
// - what a window shows of every live block, read through the services the
//   window calls, changed only where the change set says: a list, a row, its
//   counts and marks, its fields, its References and inverse relations, a
//   tag's page, the trash, the definitions, the tags' settings.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { FORMULA_KIND, present, TAGS_BLOCK_ID } from '@aleph/shared'
import {
  DIRECTOR,
  DONE,
  DAY,
  HOME,
  MENTION,
  NOTE_TAG,
  PERSON,
  PROJECT,
  SEARCH,
  SOURCE,
  STATUS,
  STEP,
  TASK,
  TODO,
  WRITE,
  seeded,
  storedFormula,
  walkOps,
} from '../../test-support/writer-workspace.js'
import { checking, shown, unnamed } from '../../test-support/window-shown.js'
import { SCENARIOS } from '../../test-support/scenarios.js'
import { openDatabase } from './db/index.js'
import { loadWorkspace } from './org-sync/load.js'
import { OrgWriter } from './org-sync/org-writer.js'
import { ChangeSets, type ChangeSetBody } from './change-sets.js'
import { TrashHeldWatch } from './services/trash-held.js'
import { planReload, reloadByHeading } from './org-sync/reload-plan.js'
import type { Reloaded, WorkspaceTexts } from './org-sync/reload-types.js'
import { renderFolder, renderWorkspace } from './org-sync/sync.js'
import { reloadByFiles } from './org-sync/reload-files.js'
import { joinFolder, splitText } from '@aleph/org'
import { hostTimeZone } from '@aleph/shared'
import { filesReload } from '../../test-support/reload-harness.js'
import { changedOutside, reloadInSlices, rowsToChange } from '../../test-support/outside-reload.js'
import { settled, withDevices } from '../../test-support/devices.js'
import { renderTrash } from './org-sync/trash-render.js'
import type { Ctx } from './services/context.js'
import {
  getOrCreateDate,
} from './services/calendar-dates.js'
import { addTag, removeTag, renameTag } from './services/tag-edits.js'
import { createBlock, setBlockNote, setTaskState, updateBlock } from './services/block-edits.js'
import { addTagProperty, removeTagProperty, updateTagPropertyRequired } from './services/tag-schema.js'
import { syncTagTemplate } from './services/tag-blocks.js'
import { getBlockProperties, addPropertyValue, removePropertyValue } from './services/block-properties.js'
import { updatePropertyDefinition } from './services/property-definitions.js'
import { movePlacement } from './services/placement-edits.js'
import { getBlockReferences } from './services/references.js'
import { setTagExtends } from './services/tag-extends.js'
import { setTagTask } from './services/tag-tasks.js'
import { listCalendarDays } from './services/calendar-blocks.js'
import { setBlockView } from './services/views.js'
import { setBlockKind } from './services/search.js'
import { setSearchQuery } from './services/search-queries.js'
import { restoreBlock, trashBlock } from './services/trash.js'
import { setTagFieldSetting } from './services/tag-field-settings.js'

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-change-sets-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** The index as a session holds it: the writer's triggers, the trash's watch and the change sets, the check on; `on`, a device's index, or the test's. */
function session(on: Database = db, name = 'change-set-misses.log'): { ctx: Ctx; changes: ChangeSets; misses: () => string } {
  const writer = new OrgWriter(on)
  writer.install()
  writer.render()
  const trashHeld = new TrashHeldWatch(on)
  trashHeld.install()
  const log = join(dir, name)
  const changes = new ChangeSets(on, log)
  changes.install()
  const ctx: Ctx = { db: on, requestOrgSync: () => { trashHeld.settle() } }
  return { ctx, changes, misses: () => (existsSync(log) ? readFileSync(log, 'utf8') : '') }
}

describe('a change set names what each write changed', () => {
  for (const [name, run] of SCENARIOS) {
    it(name, () => {
      const { ctx, changes, misses } = session()
      run(ctx, checking(ctx, changes, misses).check)
      expect(misses()).toBe('')
    })
  }

  it("a day's heading written into the table, as a reload of a file edited outside writes it, names the days", () => {
    const { ctx, changes, misses } = session()
    const { check } = checking(ctx, changes, misses)
    db.prepare('UPDATE blocks SET content = ? WHERE id = ?').run('2026-09-29 Tuesday', DAY)
    check("a day's heading changed outside Aleph")
    expect(listCalendarDays(db).map(d => d.iso)).toContain('2026-09-29')
  })

  // A large write rolled back (EA15d part 4): its slices' change sets were
  // sent, the rollback undoes them with no change set of its own, and every
  // window reads everything again. The check starts again from the tables.
  it('a write drained in slices, then rolled back, leaves the check nothing to miss, and the next write is held as any', () => {
    const { ctx, changes, misses } = session()
    db.exec('BEGIN IMMEDIATE')
    createBlock(ctx, 'a slice of a large write', null, DAY, 'a0')
    expect(changes.drain()).not.toBeNull()
    db.exec('ROLLBACK')
    changes.dropAll()
    expect(misses()).toBe('')
    expect(changes.drain()).toBeNull()
    // A write past the check's own record still fails it.
    db.prepare('UPDATE blocks SET note = ? WHERE id = ?').run('written behind the record', DAY)
    db.exec('DELETE FROM temp.change_set')
    changes.drain()
    expect(misses()).toContain(`block ${DAY}`)
  })

  /** The globals the writes since the last drain named: the drain must have said something. */
  const globalsOf = (changes: ChangeSets): string[] => {
    const body = changes.drain()
    expect(body).not.toBeNull()
    return body?.globals ?? []
  }

  it('a note on a day and a row under it name no days', () => {
    const { ctx, changes } = session()
    setBlockNote(ctx, DAY, 'Bring the blue folder')
    expect(globalsOf(changes)).not.toContain('days')
    createBlock(ctx, 'under it', null, DAY, 'a0')
    expect(globalsOf(changes)).not.toContain('days')
  })

  // The formulas' keeper reads again the rows that are formulas or were (FX2,
  // `services/formula-kept.ts`): made, written, turned back, trashed and
  // restored. A write to any other row names none, so the keeper runs no
  // statement for it.
  it('names the rows that are formulas or were, and no other, to the formulas’ keeper', () => {
    const { ctx, changes } = session()
    const formulaRows = () => changes.drain()?.formulaRows ?? []
    updateBlock(ctx, STEP, 'Text', null)
    expect(formulaRows()).toEqual([])
    setBlockKind(ctx, STEP, FORMULA_KIND)
    expect(formulaRows()).toEqual([STEP])
    updateBlock(ctx, STEP, storedFormula('Total =SUM(ABOVE)'), null)
    expect(formulaRows()).toEqual([STEP])
    setBlockNote(ctx, STEP, 'A note')
    expect(formulaRows()).toEqual([])
    trashBlock(ctx, STEP)
    expect(formulaRows()).toEqual([STEP])
    restoreBlock(ctx, STEP)
    expect(formulaRows()).toEqual([STEP])
    setBlockKind(ctx, STEP, null)
    expect(formulaRows()).toEqual([STEP])
    const made = createBlock(ctx, storedFormula('=1'), null, HOME, 'zz').block.id
    expect(formulaRows()).toEqual([])
    setBlockKind(ctx, made, FORMULA_KIND)
    expect(formulaRows()).toEqual([made])
  })

  it('a row whose text holds a date names no days', () => {
    const { ctx, changes } = session()
    updateBlock(ctx, PROJECT, 'Met on 2026-09-30 Wednesday', null)
    expect(globalsOf(changes)).not.toContain('days')
  })

  it('names nothing for a write that changes nothing', () => {
    const { ctx, changes } = session()
    // The open's own writes are the writer's: nothing is pending.
    expect(changes.drain()).toBeNull()
    db.prepare('UPDATE blocks SET content = content, updated_at = updated_at WHERE id = ?').run(STEP)
    db.prepare('UPDATE placements SET position = position WHERE block_id = ?').run(STEP)
    expect(changes.drain()).toBeNull()
    // A day found, where a day made writes.
    getOrCreateDate(ctx, 2026, 9, 30)
    expect(changes.drain()).toBeNull()
    // A write rolled back leaves nothing either.
    expect(() =>
      db.transaction(() => {
        db.prepare("UPDATE blocks SET content = 'gone' WHERE id = ?").run(STEP)
        throw new Error('rolled back')
      })(),
    ).toThrow('rolled back')
    expect(changes.drain()).toBeNull()
  })

  it('records a row written twice before a drain once, and the write goes through', () => {
    const { ctx, changes } = session()
    setBlockKind(ctx, STEP, 'code')
    setBlockKind(ctx, STEP, null)
    expect(present(changes.drain()).blocks).toContain(STEP)
  })

  it('names a trashed block, its parents and children, what it links to, and its tags', () => {
    const { ctx, changes } = session()
    setTaskState(ctx, MENTION, 'todo')
    changes.drain()
    trashBlock(ctx, MENTION)
    const body = present(changes.drain())
    expect(body.globals).toContain('trash')
    expect(body.blocks).toContain(MENTION)
    expect(body.lists).toContain(HOME)
    // Its mention of Ana no longer counts.
    expect(body.refs).toContain(PERSON)
    restoreBlock(ctx, MENTION)
    expect(present(changes.drain()).refs).toContain(PERSON)
  })

  it("names a stand-in's target when the stand-in moves, takes a tag, or takes a row", () => {
    const { ctx, changes } = session()
    // A row whose text is one link to Ana, whole: one of Ana's places.
    const standIn = createBlock(ctx, `[[id:${PERSON}][Ana]]`, null, PROJECT, 'zz')
    expect(present(changes.drain()).places).toContain(PERSON)
    movePlacement(ctx, standIn.placement.id, HOME, 'zz')
    expect(present(changes.drain()).places).toContain(PERSON)
    // A tag of its own makes it a node about the link, and no place.
    addTag(ctx, standIn.block.id, 'note')
    expect(present(changes.drain()).places).toContain(PERSON)
    removeTag(ctx, standIn.block.id, 'note')
    changes.drain()
    // With a row under it, it is a row of its own holding a link, and no
    // place (docs/plans/exact-clones.md, revised 2026-11-19).
    createBlock(ctx, 'under it', null, standIn.block.id, 'a0')
    expect(present(changes.drain()).places).toContain(PERSON)
  })

  it('names the node a value names, made or taken away: a field is one of its places', () => {
    const { ctx, changes } = session()
    const field = getBlockProperties(ctx, PROJECT).find(f => f.propertyId === DIRECTOR) ?? { id: 'cs-director', blockId: PROJECT, propertyId: DIRECTOR }
    const value = addPropertyValue(ctx, field, 'Ana', PERSON)
    expect(present(changes.drain()).places).toContain(PERSON)
    removePropertyValue(ctx, value.id)
    expect(present(changes.drain()).places).toContain(PERSON)
  })

  // A holder whose field has a heading, its own or its tag's, is listed
  // under it on the value's page, and out of References (inverse-by-tag.md).
  it("lands a holder moved between an option's References and a field's heading by the definitions", () => {
    const { ctx, changes, misses } = session()
    const { check } = checking(ctx, changes, misses)
    const holders = () => getBlockReferences(ctx, TODO, 1000, 0, 1000, 0, 1000, 0, null).appearsAsProperty.flatMap(g => g.entries.map(e => e.block.id))
    expect(holders()).toContain(WRITE)
    setTagFieldSetting(ctx, STATUS, 'task', { inverseName: 'Steps' })
    expect(holders()).not.toContain(WRITE)
    check("a tag's heading for the field")
    setTagFieldSetting(ctx, STATUS, 'task', { inverseName: null })
    expect(holders()).toContain(WRITE)
    check("the tag's heading taken away")
    updatePropertyDefinition(ctx, STATUS, { partOf: true })
    expect(holders()).not.toContain(WRITE)
    check("the field's own part-of switch")
    updatePropertyDefinition(ctx, STATUS, { partOf: false })
    check("the field's own part-of switch off")
  })

  it('names a search node whose query changed, and a list whose view changed', () => {
    const { ctx, changes } = session()
    setSearchQuery(ctx, 'fd000000-0000-4000-a000-000000000009', { filter: { kind: 'relation', target: PERSON } } as never)
    expect(present(changes.drain()).queries).toEqual(['fd000000-0000-4000-a000-000000000009'])
    setBlockView(ctx, HOME, { sort: { by: 'created', propertyId: null, desc: true }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false })
    expect(present(changes.drain()).lists).toContain(HOME)
  })

  it("names a tag's carriers, and the carriers of the tags extending it, when its fields change", () => {
    const { ctx, changes } = session()
    addTag(ctx, STEP, 'note')
    changes.drain()
    updateTagPropertyRequired(ctx, 'task', STATUS, true)
    const body = present(changes.drain())
    // #task's own carrier, and #note's, which extends it.
    expect(body.fields).toEqual(expect.arrayContaining([WRITE, STEP]))
    expect(body.globals).toEqual(expect.arrayContaining(['tag-settings', 'definitions']))
  })

  // Whether a carrier's empty field fills as a tag comes (`RowFacts.fills`)
  // follows its definition's default and its switch to take the row above's:
  // a change to either names the carriers. A rename names only the field's
  // holders, whose rows carry its name: not a carrier holding no value.
  it("names a field's carriers when its default or its switch to take the row above's changes", () => {
    const { ctx, changes } = session()
    addTag(ctx, STEP, 'note')
    changes.drain()
    updatePropertyDefinition(ctx, STATUS, { fromParent: true })
    expect(present(changes.drain()).fields).toEqual(expect.arrayContaining([WRITE, STEP]))
    updatePropertyDefinition(ctx, STATUS, { defaultValue: `[[id:${TODO}][Todo]]` })
    expect(present(changes.drain()).fields).toEqual(expect.arrayContaining([WRITE, STEP]))
    updatePropertyDefinition(ctx, STATUS, { name: 'state' })
    expect(present(changes.drain()).fields).not.toContain(STEP)
  })
})

/**
 * The walk's length. Each step reads all a window could show of every live
 * block, about 15 ms at 600 steps: `ALEPH_WALK_STEPS` walks further, as
 * after a change to what a change set names (2,000 steps took 70 s,
 * 2026-10-23).
 */
const STEPS = Number(process.env['ALEPH_WALK_STEPS'] ?? 600)

describe("a random walk over the writer's operations, and the rest of a change set's kinds", () => {
  it(`${STEPS} steps, each change set naming what its step changed`, async () => {
    const { ctx, changes, misses } = session()
    const { check } = checking(ctx, changes, misses)
    const random = seeded()
    const { ops, at, pick } = walkOps(ctx, random)
    const live = () =>
      db
        .prepare(
          'SELECT b.id FROM blocks b WHERE b.id NOT IN (SELECT block_id FROM trash) AND b.kind IS NULL ' +
            "AND b.id NOT IN (SELECT id FROM property_definitions) AND b.id NOT LIKE '00000000-0000-0000-0000-%' " +
            'AND EXISTS (SELECT 1 FROM placements p WHERE p.block_id = b.id AND p.parent_id != ?) ORDER BY b.rowid',
        )
        .pluck()
        .all(TAGS_BLOCK_ID) as string[]
    ops.push(
      // A row whose whole text is one link: a place of its node while nothing
      // is under it (docs/plans/exact-clones.md, revised 2026-11-19).
      () => updateBlock(ctx, pick(live()), `[[id:${pick(live())}][x]]`, null),
      () => { trashBlock(ctx, pick(live())) },
      () => setTagExtends(ctx, NOTE_TAG, random() < 0.5 ? [] : ['task']),
      () => setTagTask(ctx, TASK, random() < 0.5 ? null : { mode: 'on', fieldId: STATUS, doneId: DONE, todoId: TODO }),
      () => { setSearchQuery(ctx, SEARCH, { filter: { kind: 'relation', target: pick(live()) } } as never) },
      () =>
        { setBlockView(
          ctx,
          pick([HOME, ...live()]),
          random() < 0.3
            ? null
            : { sort: { by: 'field', propertyId: STATUS, desc: random() < 0.5 }, groupPropertyId: random() < 0.5 ? DIRECTOR : null, hideDone: random() < 0.5, showFields: random() < 0.5 ? [DIRECTOR] : null, showPath: false },
        ) },
      () => {
        const values = db.prepare('SELECT id FROM block_property_values ORDER BY rowid').pluck().all() as string[]
        if (values.length > 0) removePropertyValue(ctx, pick(values))
      },
      () => updatePropertyDefinition(ctx, STATUS, { name: pick(['status', 'state']) }),
      // A field's fill settings: its default, and its switch to take the row above's.
      () => updatePropertyDefinition(ctx, DIRECTOR, { defaultValue: random() < 0.5 ? null : `[[id:${pick(live())}][x]]` }),
      () => updatePropertyDefinition(ctx, STATUS, { fromParent: random() < 0.5 }),
      () => { renameTag(ctx, pick(['idea', 'thought']), pick(['idea', 'thought'])) },
      () => (random() < 0.5 ? addTagProperty : removeTagProperty)(ctx, 'task', DIRECTOR),
    )
    for (at.n = 0; at.n < STEPS; at.n++) {
      // A statement's native memory goes back when the process yields.
      if (at.n % 100 === 0) await new Promise(resolve => setImmediate(resolve))
      try {
        pick(ops)()
      } catch {
        // A refused operation changes nothing, or rolls back what it began.
      }
      check(`step ${at.n}`)
    }
    expect(at.n).toBe(STEPS)
    expect(misses()).toBe('')
  }, 300_000)
})

// --- A reload of files edited outside, held to what a window shows (test audit W20) ---

/** The text and the trash file the index holds, as a save writes them. */
function savedTexts(): WorkspaceTexts {
  const { text, written } = renderWorkspace(db)
  return { text, trash: renderTrash(db, written).text }
}

/** A heading's level. */
const stars = (lines: string[], at: number) => /^\*+/u.exec(lines[at] ?? '')?.[0].length ?? 1

/** `text` with the subtree of the heading holding `id` changed by `change`, which gets the lines, the heading's line and the line after its subtree. */
function editing(text: string, id: string, change: (lines: string[], at: number, end: number) => void): string {
  const lines = text.split('\n')
  const idAt = lines.indexOf(`:ID: ${id}`)
  if (idAt === -1) throw new Error(`no heading holds ${id}`)
  let at = idAt
  while (!/^\*+ /u.test(lines[at] ?? '')) at--
  const level = stars(lines, at)
  let end = at + 1
  while (end < lines.length && !(/^\*+ /u.test(lines[end] ?? '') && stars(lines, end) <= level)) end++
  change(lines, at, end)
  return lines.join('\n')
}

/** A line set in the drawer of the heading holding `id`: replacing the one with that key, or added last. */
function withLine(text: string, id: string, key: string, line: string | null): string {
  return editing(text, id, (lines, at) => {
    const close = lines.indexOf(':END:', at)
    const own = lines.findIndex((l, i) => i > at && i < close && l.startsWith(`${key} `))
    lines.splice(own === -1 ? close : own, own === -1 ? 0 : 1, ...(line === null ? [] : [line]))
  })
}

/** Edits as Emacs makes them, each of the writer's workspace, by name. */
const RELOAD_EDITS: ReadonlyArray<readonly [string, (text: string) => string]> = [
  ['a row retitled', (t) => editing(t, STEP, (lines, at) => void (lines[at] = `${lines[at] ?? ''} edited`))],
  [
    'a row added under a project',
    (t) => editing(t, PROJECT, (lines, at, end) => void lines.splice(end, 0, `${'*'.repeat(stars(lines, at) + 1)} A row typed in Emacs`)),
  ],
  ['a row removed with the row under it', (t) => editing(t, STEP, (lines, at, end) => void lines.splice(at, end - at))],
  ['a row copied with its ids', (t) => editing(t, STEP, (lines, at, end) => void lines.splice(end, 0, ...lines.slice(at, end)))],
  ['a tag typed on a heading', (t) => editing(t, PERSON, (lines, at) => void (lines[at] = `${lines[at] ?? ''}  :note:`))],
  [
    'a field’s value changed',
    // A value is a line under its property's heading in the node's Properties outline (docs/plans/fields-as-rows.md).
    (t) => editing(t, WRITE, (lines, at, end) => {
      const line = lines.findIndex((l, i) => i > at && i < end && l.endsWith(`[[id:${TODO}][Todo]]`))
      if (line === -1) throw new Error('no Todo value under the row')
      lines[line] = (lines[line] ?? '').replace(`[[id:${TODO}][Todo]]`, `[[id:${DONE}][Done]]`)
    }),
  ],
  ['a note typed under a row', (t) => editing(t, STEP, (lines, at) => void lines.splice(lines.indexOf(':END:', at) + 1, 0, 'A line typed in Emacs.'))],
  ['a search node’s query changed', (t) => withLine(t, SEARCH, ':QUERY:', `:QUERY: {"filter":{"kind":"relation","relation":"child-of","target":"${PERSON}"}}`)],
  ['a list’s view set', (t) => withLine(t, PROJECT, ':SORT:', ':SORT: text desc')],
  ['a tag’s colour changed', (t) => withLine(t, TASK, ':COLOR:', ':COLOR: red')],
  ['a tag no longer extending', (t) => withLine(t, NOTE_TAG, ':EXTENDS:', null)],
  ['a field renamed', (t) => editing(t, STATUS, (lines, at) => void (lines[at] = '** state'.replace('**', '*'.repeat(stars(lines, at)))))],
  ['a row added to a day', (t) => editing(t, DAY, (lines, at, end) => void lines.splice(end, 0, `${'*'.repeat(stars(lines, at) + 1)} Another thing happened`))],
  [
    'a link line added under Home',
    (t) => editing(t, HOME, (lines, at, end) => void lines.splice(end, 0, `${'*'.repeat(stars(lines, at) + 1)} [[id:${MENTION}][Lunch]]`)),
  ],
]

/** A task ticked outside: the reload deletes and writes the row again, and its change set names the lists whose counts changed. */
const TICKED = (t: string) => editing(t, WRITE, (lines, at) => void (lines[at] = (lines[at] ?? '').replace('TODO', 'DONE')))

describe("a reload by heading's change sets, held to what a window shows", () => {
  /** Reload `edit` of the saved text into the session's index and run the check on the reload's change set. */
  function reloaded(edit: (text: string) => string, inSteps = false): ChangeSetBody[] {
    const { ctx, changes, misses } = session()
    const { check, sent } = checking(ctx, changes, misses)
    const before = savedTexts()
    const after: WorkspaceTexts = { text: edit(before.text), trash: before.trash }
    const opts = {
      syncTagTemplate: (d: Database, tag: string, at: number) => {
        syncTagTemplate({ db: d, requestOrgSync: () => {} }, tag, at)
      },
    }
    let done: Reloaded
    if (inSteps) {
      const plan = planReload(db, before, after, opts)
      if (!('steps' in plan)) done = plan
      else {
        db.pragma('foreign_keys = OFF')
        db.exec('BEGIN IMMEDIATE')
        // A reload's steps are one change to a window: it hears of them once they all ran, the way a take's landing is told.
        let step = plan.steps.next()
        while (step.done !== true) step = plan.steps.next()
        db.exec('COMMIT')
        db.pragma('foreign_keys = ON')
        done = step.value
      }
    } else done = reloadByHeading(db, before, after, opts)
    expect(done.ok, 'the reload took the edit').toBe(true)
    check('the reload')
    return sent
  }

  for (const [name, edit] of RELOAD_EDITS) {
    it(`after ${name}, the change set names what the window shows differently`, () => {
      expect(reloaded(edit).length).toBeGreaterThan(0)
    })
  }

  it('after a task ticked, the change set names the lists whose counts changed', () => {
    expect(reloaded(TICKED).length).toBeGreaterThan(0)
  })

  it('after the same edits driven a step at a time inside one transaction, the change set of the whole holds', () => {
    const names = ['a row retitled', 'a row added under a project', 'a tag typed on a heading', 'a field’s value changed', 'a list’s view set']
    const chosen = RELOAD_EDITS.filter(([name]) => names.includes(name))
    expect(chosen).toHaveLength(names.length)
    reloaded((t) => chosen.reduce((text, [, edit]) => edit(text), t), true)
  })

  for (let seed = 1; seed <= 12; seed++) {
    it(`after random edits, a few at a time, seed ${String(seed)}`, () => {
      const random = seeded(seed)
      const sent = reloaded((t) => {
        let text = t
        for (let n = 0; n < 3; n++) {
          const edit = RELOAD_EDITS[Math.floor(random() * RELOAD_EDITS.length)]?.[1]
          try {
            if (edit !== undefined) text = edit(text)
          } catch {
            // The row the edit names is gone from the text.
          }
        }
        return text
      })
      expect(sent.length).toBeGreaterThan(0)
    })
  }
})

describe("a reload by file's change sets, and a reload's in slices, held to what a window shows (test audit W20)", () => {
  const opts = {
    syncTagTemplate: (d: Database, tag: string, at: number) => {
      syncTagTemplate({ db: d, requestOrgSync: () => {} }, tag, at)
    },
  }

  /** The folder a save writes, `edit` made to it outside, reloaded by file (EA12a) into the session's index, the check run on its change set. */
  function byFiles(edit: (text: string) => string): ChangeSetBody[] {
    const { ctx, changes, misses } = session()
    const { check, sent } = checking(ctx, changes, misses)
    const { files, written } = renderFolder(db)
    const trash = renderTrash(db, written).text
    const after = splitText(edit(joinFolder(files).text), hostTimeZone())
    const done = reloadByFiles(db, filesReload(files, after, { before: trash, after: trash }), opts)
    expect(done.ok, 'the reload took the edit').toBe(true)
    check('the reload by file')
    return sent
  }

  /**
   * `edit` reloaded in slices, as the session runs a reload of many headings: each slice drains its change set and
   * its rows are held to it, and the window, whose calls wait behind the write (`WriteLine`: nothing reads half a
   * write), reads what any of them names once it commits. Its slices.
   */
  async function inSlices(held: ReturnType<typeof session>, edit: (text: string) => string): Promise<number> {
    const before = shown(held.ctx)
    const bodies: ChangeSetBody[] = []
    let slices = 0
    const drained = (label: string) => {
      const body = held.changes.drain()
      if (body !== null) bodies.push(body)
      const missed = held.misses()
      if (missed !== '') expect.fail(`${label}: the change set missed rows the step wrote\n${missed}`)
    }
    await reloadInSlices(db, edit, () => {
      drained(`slice ${String(++slices)}`)
    })
    drained('the commit')
    const all = <T,>(of: (b: ChangeSetBody) => readonly T[]) => bodies.flatMap(of)
    const heard: ChangeSetBody = {
      ...(bodies.some((b) => b.all === true) ? { all: true as const } : {}),
      blocks: all((b) => b.blocks),
      edited: all((b) => b.edited ?? []),
      editedLists: all((b) => b.editedLists ?? []),
      lists: all((b) => b.lists),
      places: all((b) => b.places),
      tags: all((b) => b.tags),
      tagNames: all((b) => b.tagNames),
      fields: all((b) => b.fields),
      refs: all((b) => b.refs),
      queries: all((b) => b.queries),
      results: all((b) => b.results),
      related: all((b) => b.related),
      globals: all((b) => b.globals),
    }
    const wrong = unnamed(before, shown(held.ctx), heard)
    if (wrong.length > 0) expect.fail(`a window would show wrongly once the reload committed\n  ${wrong.join('\n  ')}`)
    return slices
  }

  for (const [name, edit] of [...RELOAD_EDITS, ['a task ticked', TICKED] as const]) {
    it(`by file, after ${name}`, () => {
      expect(byFiles(edit).length).toBeGreaterThan(0)
    })

    it(`in slices, after ${name}`, async () => {
      expect(await inSlices(session(), edit)).toBeGreaterThan(0)
    })
  }

  it('in slices, after 40 rows changed outside and 12 made under one list', async () => {
    const held = session()
    const rows = rowsToChange(held.ctx)
    held.changes.drain()
    expect(await inSlices(held, (text) => changedOutside(text, rows))).toBeGreaterThan(1)
  })

  for (let seed = 1; seed <= 6; seed++) {
    it(`by file, after random edits, a few at a time, seed ${String(seed)}`, () => {
      const random = seeded(seed)
      const sent = byFiles((t) => {
        let text = t
        for (let n = 0; n < 3; n++) {
          const edit = RELOAD_EDITS[Math.floor(random() * RELOAD_EDITS.length)]?.[1]
          try {
            if (edit !== undefined) text = edit(text)
          } catch {
            // The row the edit names is gone from the text.
          }
        }
        return text
      })
      expect(sent.length).toBeGreaterThan(0)
    })
  }
})

// --- Another computer's take, held to what a window shows (test audit W21) ---

describe("a take's change sets, held to what a window shows (test audit W21)", () => {
  // Seeded from the files Aleph saved, as a computer new to the workspace is: the case that starts from a row only the
  // writer's own load makes is left out, as devices-cases.test.ts leaves it (W14).
  const LEFT_OUT = 'after a value takes children, loses them, and is shared'
  for (const [name, run] of SCENARIOS) {
    if (name.startsWith(LEFT_OUT)) continue
    it(`${name}, written on one computer and taken on the other`, async () => {
      await withDevices((a, b) => {
        const taker = session(b.ctx.db, 'taker-misses.log')
        const { check } = checking(taker.ctx, taker.changes, taker.misses)
        let crossed = 0
        run(a.ctx, (label) => {
          a.clock.now += 60_000
          settled(a)
          // As `exchange`, the taker's window told after its take and after what its settle writes, a pass at a time.
          for (let pass = 0; ; pass++) {
            if (pass === 6) throw new Error('the devices still write after six passes')
            const wrote = [a.doc.take(), b.doc.take()].some((took) => took !== null)
            check(`${label}, the take of pass ${String(pass)}`)
            settled(a)
            settled(b)
            check(`${label}, the settle of pass ${String(pass)}`)
            if (!wrote) break
          }
          crossed++
        })
        expect(crossed).toBeGreaterThan(0)
      })
    })
  }
})
