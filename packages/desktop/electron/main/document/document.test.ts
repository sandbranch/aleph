// The document holds what the index holds (EA13a, docs/plans/ea13-devices-in-sync.md,
// Tests): after each write of a random walk through the services, every
// record, list, tag, value and setting read back from the buckets equals the
// index read in the document's form, and a seed of the files the walk saved
// equals it. A rename writes one record. The device's log and the base hold
// the document: a device reading them builds the same buckets.
//
// Both sides of each comparison are read through one reader
// (`DocumentReader`): the translator fills the document through it, the index
// is read in the document's form through it (`indexState`), and so is a load
// of the saved files. A change to what the reader keeps, made alike on both
// sides, passes every walk here and in devices.test.ts (test audit MC5).
// reader-columns.test.ts holds what it keeps against the index's own columns
// and tables, each one it leaves out named with its reason; "the reader's
// calendar" here holds a day it leaves out and keeps; and the cases of
// devices.test.ts that read what a take carried (a row's text, its note, the
// copy beside it) hold what a record carries across, with their answers
// written out. With `note` taken out of the reader's `OWN` (Table 2.1, row 32
// of docs/test-audit.md), every walk here passed, and three cases of devices'
// "a take through the record while this device writes" failed (ME5); so do
// reader-columns' first two cases (step 12).

import { describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { DAYS_BLOCK_ID, LIBRARY_BLOCK_ID, bucketOf, hostTimeZone, present } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { renderWorkspace } from '../org-sync/sync.js'
import { throughFolder } from '../org-sync/test-support.js'
import { renderTrash } from '../org-sync/trash-render.js'
import { renameTag } from '../services/tag-edits.js'
import { updateBlock } from '../services/block-edits.js'
import { addPropertyValue } from '../services/block-properties.js'
import type { Ctx } from '../services/context.js'
import { NOTE_TAG, PERSON, SOURCE, TASK, seeded, walkOps } from '../../../test-support/writer-workspace.js'
import { SCENARIOS } from '../../../test-support/scenarios.js'
import { settleLabels } from '../services/labels.js'
import { setTagChildTag } from '../services/tag-children.js'
import { fieldRowId } from '../services/tag-fields.js'
import { restoreBlock, trashBlock } from '../services/trash.js'
import { TrashHeldWatch } from '../services/trash-held.js'
import { WorkspaceDocument } from './document.js'
import { DocumentFolder } from './folder.js'
import { DocumentReader } from './reader.js'
import { loro, wasmBytes } from './loro.js'
import { addBucket, differences, documentState, indexState, layoutOps, type State } from './test-support.js'

/** The workspace folder in `root`, holding `home.org`: no write lands in one that doesn't (#1694). */
function workspaceIn(root: string): string {
  const folder = join(root, 'folder')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'home.org'), '')
  return folder
}

interface Session {
  ctx: Ctx
  doc: WorkspaceDocument
  folder: string
  dir: string
  clock: { now: number }
}

/** A session over the walk's workspace with its document open and seeded; everything goes after `fn`. */
async function withDocument(fn: (s: Session) => void | Promise<void>, source = SOURCE): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'aleph-document-'))
  const zone = hostTimeZone()
  const db = openDatabase(join(root, 'index'))
  const clock = { now: Date.UTC(2026, 10, 5, 12) }
  let doc: WorkspaceDocument | null = null
  try {
    loadWorkspace(db, source === SOURCE ? throughFolder(source, zone) : source, { zone })
    doc = new WorkspaceDocument(db, { dir: join(root, 'index'), folder: workspaceIn(root), zone, later: () => {}, now: () => clock.now })
    doc.open()
    doc.settle()
    await fn({ ctx: { db, requestOrgSync: () => {} }, doc, folder: workspaceIn(root), dir: join(root, 'index'), clock })
  } finally {
    doc?.close()
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
}

/** The document a seed of the files the index would save holds. */
function seedOfSaved(db: Database): State {
  const zone = hostTimeZone()
  const out = renderWorkspace(db)
  const trash = renderTrash(db, out.written).text
  const root = mkdtempSync(join(tmpdir(), 'aleph-document-seed-'))
  const fresh = openDatabase(join(root, 'index'))
  try {
    loadWorkspace(fresh, out.text, { zone, trash })
    const doc = new WorkspaceDocument(fresh, { dir: join(root, 'index'), folder: workspaceIn(root), zone, later: () => {} })
    doc.open()
    doc.settle()
    const state = documentState(doc.store)
    doc.close()
    return state
  } finally {
    fresh.close()
    rmSync(root, { recursive: true, force: true })
  }
}

/** The buckets the updates waiting for the log touch. */
function outboxBuckets(doc: WorkspaceDocument): number[] {
  return [...new Set(doc.store.takeOutbox().map(([b]) => b))].sort((a, b) => a - b)
}

// More walks, longer: `DOCUMENT_SEEDS=5 DOCUMENT_STEPS=2000` runs five of 2,000 steps;
// `DOCUMENT_LOAD_SEEDS` sets the walks a load of the saved files is held over.
const SEEDS = Number(process.env['DOCUMENT_SEEDS'] ?? 1)
const STEPS = Number(process.env['DOCUMENT_STEPS'] ?? 400)
const LOAD_SEEDS = Number(process.env['DOCUMENT_LOAD_SEEDS'] ?? 6)
// A walk's timeout grows with its steps: today's at the default 400, and room on a slow Mac past it.
const walkTimeout = (floor: number, msPerStep: number) => Math.max(floor, STEPS * msPerStep)

/**
 * The writer's cases that reach a state a load of the files builds
 * otherwise, and the step from which they do: the index holds what the
 * files can't, and a load rebuilds it as they say.
 */
const SEED_STOPS: ReadonlyArray<[caseStart: string, step: string]> = [
  // A row whose whole text is one link is the file's placement line: it loads as a place of its node.
  ['after rows Aleph takes away for good', 'a row of one link'],
  ['after a trail kept', 'the Keep undone'],
  // The row typed into a tag's Fields is trashed once the field replaces it, with no place left: the index and the document keep its trash entry, the files leave it out.
  ['after a field bound by a typed row', 'the typed row bound to a new field'],
  // The plain copy a dissolve made of a value stays in the trash, with no place, for a redo: the files leave it out.
  ['after a Library row named by a value', 'brought back'],
]

// A node many values name, shaped as `value-labels.test.ts`'s `phaseSource`:
// `holders` rows under Tasks, and one more, each with the drawer line
// `line` gives it.
const PHASE = 'd0c00000-0000-4000-a000-000000000100'
const STAGE = 'd0c00000-0000-4000-a000-000000000101'
const holderId = (n: number) => `d0c10000-0000-4000-a000-${String(n).padStart(12, '0')}`

function phaseSource(holders: number, line: (n: number) => string): string {
  const drawer = (id: string, extra = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-01-05 Mon 10:00]\n${extra}:END:\n`
  let rows = ''
  for (let n = 0; n <= holders; n++) rows += `**** Task ${n}\n${drawer(holderId(n), line(n))}`
  return (
    `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}` +
    `** Home\n${drawer('00000000-0000-0000-0000-000000000008')}` +
    `*** Phase 1\n${drawer(PHASE)}` +
    `*** Tasks\n${drawer('d0c00000-0000-4000-a000-000000000102')}` +
    rows +
    `** Properties\n${drawer('00000000-0000-0000-0000-000000000005')}` +
    `*** stage\n${drawer(STAGE, ':TYPE: free\n')}`
  )
}

// Backlog #92: a value's node placed under a row by a line typed outside Aleph.
const PLACED_FILM = 'd0c92000-0000-4000-a000-000000000001'
const PLACED_VALUE = 'd0c92000-0000-4000-a000-000000000002'
const PLACED_LIST = 'd0c92000-0000-4000-a000-000000000003'
const PLACED_SUMMARY = 'd0c92000-0000-4000-a000-000000000004'

function valuePlacedSource(): string {
  const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-01-05 Mon 10:00]\n:END:\n`
  return (
    `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}` +
    `** Home\n${drawer('00000000-0000-0000-0000-000000000008')}` +
    `*** A film\n${drawer(PLACED_FILM)}` +
    '**** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n' +
    `***** [[id:${PLACED_SUMMARY}][summary]]\n` +
    `****** A slow first act\n${drawer(PLACED_VALUE)}` +
    `*** A list\n${drawer(PLACED_LIST)}` +
    `**** [[id:${PLACED_VALUE}]]\n` +
    `** Properties\n${drawer('00000000-0000-0000-0000-000000000005')}` +
    `*** summary\n${drawer(PLACED_SUMMARY)}`
  )
}

describe('the document (EA13a)', () => {
  it('seeded, holds what the index holds', async () => {
    await withDocument(({ ctx, doc }) => {
      expect(differences(documentState(doc.store), indexState(ctx.db))).toEqual([])
      expect(doc.store.meta('seeded')).toBe('1')
    })
  })

  // The walk moves and tags blocks as the app never does (a calendar's own),
  // which leaves an index a load of its files wouldn't build: that one is
  // `kept-index.test.ts`'s, and the writer's cases below hold the seed.
  it.each(Array.from({ length: SEEDS }, (_, i) => i))('after each write of a random walk, holds what the index holds (seed %i)', async seed => {
    await withDocument(async ({ ctx, doc }) => {
      const walk = walkOps(ctx, seeded(0xd0c + seed))
      const { at, pick } = walk
      const ops = [...walk.ops, ...layoutOps(ctx, walk)]
      for (at.n = 0; at.n < STEPS; at.n++) {
        if (at.n % 50 === 0) await new Promise(resolve => setImmediate(resolve))
        try {
          pick(ops)()
        } catch {
          // A refused operation changes nothing.
        }
        doc.changed()
        doc.settle()
        expect(differences(documentState(doc.store), indexState(ctx.db)), `step ${at.n}`).toEqual([])
      }
    })
  }, walkTimeout(300_000, 750))

  // A load of the files a writer saved reads as its index, in the
  // document's form, wherever a walk of the app's gestures leaves it: what
  // a computer new to the workspace needs to read only what the logs
  // changed past the base (EA13d, question 10).
  it.each(Array.from({ length: LOAD_SEEDS }, (_, i) => i))('a load of the files a walk saved reads as the index that saved them (seed %i)', async seed => {
    await withDocument(async ({ ctx }) => {
      // A session settles the rows the trash holds after each write, before its save.
      const trashHeld = new TrashHeldWatch(ctx.db)
      trashHeld.install()
      ctx.requestOrgSync = () => {
        trashHeld.settle()
      }
      try {
        const zone = hostTimeZone()
        const walk = walkOps(ctx, seeded(0x10ad + seed), { calendar: false })
        const { at, pick } = walk
        const ops = [...walk.ops, ...layoutOps(ctx, walk)]
        for (at.n = 0; at.n < STEPS; at.n++) {
          try {
            pick(ops)()
          } catch {
            // A refused operation changes nothing.
          }
          if (at.n % 10 !== 9) continue
          await new Promise(resolve => setImmediate(resolve))
          const saved = renderWorkspace(ctx.db)
          const root = mkdtempSync(join(tmpdir(), 'aleph-document-load-'))
          const loaded = openDatabase(join(root, 'index'))
          try {
            loadWorkspace(loaded, saved.text, { zone, trash: renderTrash(ctx.db, saved.written).text })
            // The folder's `.aleph/` copies load apart from the files.
            const apart = (lines: string[]) => lines.filter(l => !/^settings (graph_node_positions|asset_widths|cover_positions|workspace_settings):/.test(l))
            expect(apart(differences(indexState(loaded), indexState(ctx.db))), `step ${at.n}`).toEqual([])
          } finally {
            loaded.close()
            rmSync(root, { recursive: true, force: true })
          }
        }
      } finally {
        trashHeld.uninstall()
      }
    })
  }, walkTimeout(120_000, 300))

  it.each(SCENARIOS)('after the writer\'s case %s, holds what the index holds, and what a seed of the saved files holds', async (name, run) => {
    // The seed holds until a case reaches what a load of the files builds
    // otherwise, by the file's design, which these cases hold the writer to.
    const loadsOtherwise = SEED_STOPS.find(([prefix]) => name.startsWith(prefix))?.[1]
    let seeding = true
    await withDocument(({ ctx, doc }) => {
      run(ctx, label => {
        doc.settle()
        const state = documentState(doc.store)
        expect(differences(state, indexState(ctx.db)), label).toEqual([])
        if (label === loadsOtherwise) seeding = false
        expect(seeding ? differences(seedOfSaved(ctx.db), state) : [], `seed after ${label}`).toEqual([])
      })
    })
    // A seed of the saved files at each step.
  }, 30_000)

  it('names the files it saves as holding its base, unless a row names a tag or a field in the trash (EA13d)', async () => {
    await withDocument(({ ctx, doc }) => {
      doc.rendered()
      expect(doc.held()).not.toBeNull()
      // #task's new rows take #note, and #note goes to the trash: the link
      // stays for an undo, and the files leave it out until the next open.
      setTagChildTag(ctx, TASK, NOTE_TAG)
      trashBlock(ctx, NOTE_TAG)
      doc.changed()
      doc.settle()
      doc.rendered()
      expect(doc.held()).toBeNull()
      setTagChildTag(ctx, TASK, null)
      doc.changed()
      doc.settle()
      doc.rendered()
      expect(doc.held()).not.toBeNull()
    })
  })

  it('writes one record for a rename, whatever rows show the name', async () => {
    await withDocument(({ ctx, doc }) => {
      doc.store.takeOutbox()
      // Ana is mentioned in a row's text and in a value's text.
      updateBlock(ctx, PERSON, 'Ana Sousa', null)
      doc.settle()
      expect(outboxBuckets(doc)).toEqual([bucketOf(PERSON)])
      expect(differences(documentState(doc.store), indexState(ctx.db))).toEqual([])
    })
  })

  // EA15b part 2d: a holder's record reads the node a value names two ways
  // alone, its own line and whether a stored label follows a name. A node
  // the document keeps a record of has no line, and a label stored empty
  // always follows, so a word typed in it reads none of its holders.
  it('reads none of the holders of a node 2,000 values name when a word is typed in it (EA15b part 2d)', async () => {
    const ROW = holderId(2_000)
    await withDocument(
      ({ ctx, doc }) => {
        doc.store.takeOutbox()
        const read = vi.spyOn(DocumentReader.prototype, 'block')
        try {
          const step = (name: string, write: () => void) => {
            read.mockClear()
            write()
            doc.settle()
            expect(read.mock.calls.length, name).toBeLessThan(20)
            expect(differences(documentState(doc.store), indexState(ctx.db)), name).toEqual([])
          }
          step('a word typed', () => updateBlock(ctx, PHASE, 'Phase 1 — Local', null, { labels: 'later' }))
          step('typed down to an empty name', () => updateBlock(ctx, PHASE, '', null, { labels: 'later' }))
          step('typed on, and the edit ended', () => {
            updateBlock(ctx, PHASE, 'Phase 2', null, { labels: 'later' })
            settleLabels(ctx, PHASE)
          })
          step('a value naming the node set on one row', () =>
            addPropertyValue(ctx, { id: fieldRowId(ROW, STAGE), blockId: ROW, propertyId: STAGE }, '', PHASE),
          )
        } finally {
          read.mockRestore()
        }
      },
      phaseSource(2_000, n => (n < 2_000 ? `:stage: [[id:${PHASE}][Phase 1]]\n` : '')),
    )
  }, 120_000)

  it('writes a long list it wrote last without reading it from its bucket or the index, and reads the bucket again once something else moves it (#1955, #1978)', async () => {
    const { createBlock } = await import('../services/block-edits.js')
    const { removePlacement } = await import('../services/placement-edits.js')
    const TASKS = 'd0c00000-0000-4000-a000-000000000102'
    await withDocument(
      ({ ctx, doc }) => {
        const { db } = ctx
        const positionOf = (n: number) => db.prepare('SELECT position FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(holderId(n), TASKS) as string
        // The reads of a list as long as Tasks, counted as they happen (a list's handle is let go after): what the kept list spares.
        const original = loro.LoroMovableList.prototype.toArray
        let longReads = 0
        const toArray = vi.spyOn(loro.LoroMovableList.prototype, 'toArray').mockImplementation(function (this: InstanceType<typeof loro.LoroMovableList>): unknown[] {
          if (this.length >= 500) longReads++
          return original.call(this) as unknown[]
        })
        // And the index's whole reads of Tasks, which its copy kept by change spares (#1978).
        const list = vi.spyOn(DocumentReader.prototype, 'list')
        const indexReads = () => list.mock.calls.filter(([parent]) => parent === TASKS).length
        try {
          const step = (name: string, reads: number, whole: number, write: () => void) => {
            longReads = 0
            list.mockClear()
            write()
            doc.settle()
            expect(longReads, name).toBe(reads)
            expect(indexReads(), name).toBe(whole)
            expect(differences(documentState(doc.store), indexState(db)), name).toEqual([])
          }
          step('a row made under the third: read once, then kept', 1, 1, () => createBlock(ctx, 'A new row', null, TASKS, 'zz', { after: positionOf(2) }))
          step('a row made under the sixth', 0, 0, () => createBlock(ctx, 'Another row', null, TASKS, 'zz', { after: positionOf(5) }))
          step('a word typed in a row', 0, 0, () => updateBlock(ctx, holderId(7), 'Task 7, renamed', null, { labels: 'later' }))
          step('a row taken out', 0, 0, () => {
            removePlacement(ctx, db.prepare('SELECT id FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(holderId(9), TASKS) as string)
          })
          // Another computer's import stands for any write around the translator: here, its last entry taken out of the bucket.
          const b = bucketOf(TASKS, doc.store.n)
          const bucket = doc.store.doc(b)
          const from = bucket.oplogVersion()
          const tasks = bucket.getMap('lists').get(TASKS) as InstanceType<typeof loro.LoroMovableList>
          tasks.delete(tasks.length - 1, 1)
          tasks.free()
          bucket.commit()
          doc.store.keep(b, bucket.export({ mode: 'update', from }))
          from.free()
          // The index didn't move: its copy stands.
          step('a row made after the bucket moved: read again, the entry put back', 1, 0, () => createBlock(ctx, 'A third row', null, TASKS, 'zz', { after: positionOf(3) }))
          step('a row made once more', 0, 0, () => createBlock(ctx, 'A fourth row', null, TASKS, 'zz', { after: positionOf(4) }))
        } finally {
          toArray.mockRestore()
          list.mockRestore()
        }
      },
      phaseSource(600, () => ''),
    )
  }, 120_000)

  // The lookup the part replaces: a label of your own reads as following
  // while the node's name, flattened as the files write a label, equals it.
  it('a label of your own that a name equals once flattened follows while it does', async () => {
    await withDocument(
      ({ ctx, doc }) => {
        updateBlock(ctx, PHASE, '*bold* task', null, { labels: 'later' })
        doc.settle()
        expect(differences(documentState(doc.store), indexState(ctx.db))).toEqual([])
        updateBlock(ctx, PHASE, '*bold* tasks', null, { labels: 'later' })
        doc.settle()
        expect(differences(documentState(doc.store), indexState(ctx.db))).toEqual([])
      },
      phaseSource(2, n => `:stage: [[id:${PHASE}][${n === 1 ? 'bold task' : 'Phase 1'}]]\n`),
    )
  })

  it("a value written as its holder's line, taken by a second row, is kept by id on both", async () => {
    const A = holderId(0)
    const B = holderId(1)
    await withDocument(
      ({ ctx, doc }) => {
        const value = ctx.db
          .prepare('SELECT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id = ?')
          .pluck()
          .get(A) as string
        expect(typeof value).toBe('string')
        expect(differences(documentState(doc.store), indexState(ctx.db))).toEqual([])
        addPropertyValue(ctx, { id: fieldRowId(B, STAGE), blockId: B, propertyId: STAGE }, '', value)
        doc.settle()
        expect(differences(documentState(doc.store), indexState(ctx.db))).toEqual([])
      },
      phaseSource(1, n => (n === 0 ? ':stage: [[https://example.org][Example]]\n' : '')),
    )
  })

  // A value's block goes to the trash with the one row whose field holds it,
  // and in the trash it is no longer that row's line (`ownLine`): the trash
  // and the restore each read it and its holder again (backlog #1406, where
  // devices.test.ts's walk met it about once in fifty runs).
  it("a row holding a value written as its line, trashed and restored: the document reads as the index", async () => {
    const A = holderId(0)
    await withDocument(
      ({ ctx, doc }) => {
        const value = ctx.db
          .prepare('SELECT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id = ?')
          .pluck()
          .get(A) as string
        const inTrash = () => ctx.db.prepare('SELECT 1 FROM trash WHERE block_id = ?').pluck().get(value) === 1
        expect(differences(documentState(doc.store), indexState(ctx.db))).toEqual([])
        trashBlock(ctx, A)
        doc.settle()
        expect(inTrash()).toBe(true)
        expect(differences(documentState(doc.store), indexState(ctx.db))).toEqual([])
        restoreBlock(ctx, A)
        doc.settle()
        expect(inTrash()).toBe(false)
        expect(differences(documentState(doc.store), indexState(ctx.db))).toEqual([])
      },
      phaseSource(1, n => (n === 0 ? ':stage: [[https://example.org][Example]]\n' : '')),
    )
  })

  it("writes one record for a tag's rename, its carriers and binding kept by its id", async () => {
    await withDocument(({ ctx, doc }) => {
      doc.store.takeOutbox()
      renameTag(ctx, 'task', 'chore')
      updateBlock(ctx, TASK, 'chore', null)
      doc.settle()
      expect(outboxBuckets(doc)).toEqual([bucketOf(TASK)])
      expect(differences(documentState(doc.store), indexState(ctx.db))).toEqual([])
    })
  })

  it('makes the same buckets from the same saved files, seeded twice', async () => {
    // The files as Aleph saves them: a load writes no block the files don't name.
    let saved = ''
    await withDocument(({ ctx }) => {
      saved = renderWorkspace(ctx.db).text
    })
    const snapshots: Array<Map<number, string>> = []
    for (let i = 0; i < 2; i++) {
      await withDocument(({ doc }) => {
        snapshots.push(new Map(doc.store.stored().map(b => [b, Buffer.from(present(doc.store.snapshot(b)).snapshot).toString('base64')])))
      }, saved)
    }
    expect(present(snapshots[0]).size).toBeGreaterThan(10)
    expect([...present(snapshots[1])]).toEqual([...present(snapshots[0])])
  })

  it('makes the same document from the same files, loaded a day apart', async () => {
    // A field's value an older file's holder names by link alone has no
    // heading, so no times: a load that gave it the load's own made two
    // documents of one file (found in EA13d: a new computer's join rewrote
    // 407 blocks). The load dates it from its holder (`namedTime`).
    const VALUE = 'aa000000-0000-4000-a000-000200000001'
    const drawer = (id: string, more = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-05-29 Fri 20:40]\n${more}:END:\n`
    const source = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}** Favorites
${drawer('00000000-0000-0000-0000-000000000006')}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}** Library
${drawer('00000000-0000-0000-0000-000000000002')}*** Norte Foods
${drawer('aa000000-0000-4000-a000-000100000001', `:sector: [[id:${VALUE}][varejo]]\n`)}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** sector
${drawer('edd05a71-2e21-4e1b-bea3-fac525627256', ':TYPE: free\n:MULTI: false\n')}`
    const zone = hostTimeZone()
    const states: State[] = []
    for (const now of [Date.UTC(2026, 10, 5, 12), Date.UTC(2026, 10, 6, 12)]) {
      const root = mkdtempSync(join(tmpdir(), 'aleph-document-day-'))
      const db = openDatabase(join(root, 'index'))
      try {
        loadWorkspace(db, source, { zone, now })
        expect(db.prepare('SELECT count(*) FROM placements WHERE block_id = ? OR parent_id = ?').pluck().get(VALUE, VALUE)).toBe(0)
        expect(new DocumentReader(db).block(VALUE)?.own['text']).toBe('varejo')
        const doc = new WorkspaceDocument(db, { dir: join(root, 'index'), folder: workspaceIn(root), zone, later: () => {}, now: () => now })
        doc.open()
        doc.settle()
        states.push(documentState(doc.store))
        doc.close()
      } finally {
        db.close()
        rmSync(root, { recursive: true, force: true })
      }
    }
    expect(differences(present(states[1]), present(states[0]))).toEqual([])
  })

  it("keeps WASM's memory flat over a long walk", async () => {
    await withDocument(async ({ ctx, doc }) => {
      const { ops, at, pick } = walkOps(ctx, seeded(0x3e3))
      const walk = async (steps: number) => {
        for (let i = 0; i < steps; i++, at.n++) {
          if (i % 50 === 0) await new Promise(resolve => setImmediate(resolve))
          try {
            pick(ops)()
          } catch {
            // Refused.
          }
          doc.settle()
        }
      }
      await walk(200)
      const before = wasmBytes()
      await walk(800)
      expect(wasmBytes() - before).toBeLessThan(8 * 1024 * 1024)
    })
  }, 300_000)

  it("writes each save's updates into the device's log, the base after the seed, and a day's log folded once it's past", async () => {
    await withDocument(({ ctx, doc, folder, clock }) => {
      const files = new DocumentFolder(folder, doc.identity.id)
      const base = files.latestBase()
      expect(base?.buckets).toBe(4096)
      expect(new Set(files.readBase(present(base)).map(([b]) => b))).toEqual(new Set(doc.store.stored()))

      updateBlock(ctx, PERSON, 'Ana Sousa', null)
      doc.saved()
      const today = files.logs()
      expect(today.map(l => l.day)).toEqual(['2026-11/05'])
      expect(files.readLog(present(today[0]).path).records.map(([b]) => b)).toEqual([bucketOf(PERSON)])
      updateBlock(ctx, PERSON, 'Ana Sousa Lima', null)
      doc.saved()
      expect(files.readLog(present(today[0]).path).records).toHaveLength(2)

      // The next day: yesterday's log is folded, one update a bucket.
      clock.now += 24 * 3600 * 1000
      updateBlock(ctx, PERSON, 'Ana', null)
      doc.saved()
      const days = files.logs()
      expect(days.map(l => l.day)).toEqual(['2026-11/05', '2026-11/06'])
      const yesterday = files.readLog(present(days[0]).path)
      expect(yesterday.folded).toBe(true)
      expect(yesterday.records.map(([b]) => b)).toEqual([bucketOf(PERSON)])

      // A device reading the base and the logs builds the same buckets.
      const read = new Map<number, Uint8Array[]>()
      for (const [b, bytes] of files.readBase(present(base))) read.set(b, [...(read.get(b) ?? []), bytes])
      for (const log of files.logs()) for (const [b, bytes] of files.readLog(log.path).records) read.set(b, [...(read.get(b) ?? []), bytes])
      const state: State = { blocks: {}, lists: {}, settings: {} }
      for (const [, blobs] of read) {
        const d = new loro.LoroDoc()
        d.importBatch(blobs)
        addBucket(state, d.toJSON() as Record<string, unknown>)
        d.free()
      }
      expect(differences(state, documentState(doc.store))).toEqual([])
      expect(state.blocks[DAYS_BLOCK_ID]).toBeDefined()
    })
  })

  // EA15b part 3 (docs/plans/ea15-the-budgets.md, E25): a tick took 200 ids
  // whatever they cost, and a save's log step translated the rest in one task.
  it('translates a large write in timed ticks, a few ids at a time, and tells whoever waits once it has read it all', () => {
    const root = mkdtempSync(join(tmpdir(), 'aleph-document-'))
    const zone = hostTimeZone()
    const db = openDatabase(join(root, 'index'))
    // The session's `later`, a tick at a time; and a clock that moves 10 ms a read.
    const ticks: Array<() => void> = []
    const clock = { ms: 0 }
    const tick = () => { present(ticks.shift())() }
    let doc: WorkspaceDocument | null = null
    try {
      loadWorkspace(db, phaseSource(99, () => ''), { zone })
      doc = new WorkspaceDocument(db, {
        dir: join(root, 'index'),
        folder: workspaceIn(root),
        zone,
        later: fn => void ticks.push(fn),
        now: () => Date.UTC(2026, 10, 5, 12),
        clock: () => (clock.ms += 10),
      })
      doc.open()
      doc.settle()
      while (ticks.length > 0) tick()
      const ctx: Ctx = { db, requestOrgSync: () => {} }
      expect(doc.backlog()).toBe(0)
      let told = 0
      // Nothing to read: whoever asks hears at once.
      doc.whenCaughtUp(() => void told++)
      expect(told).toBe(1)

      // A write naming 100 rows.
      for (let n = 0; n < 100; n++) updateBlock(ctx, holderId(n), `Task ${n}, written again`, null)
      expect(doc.backlog()).toBe(100)
      doc.changed()
      doc.whenCaughtUp(() => void told++)
      expect(ticks).toHaveLength(1)
      // A tick is three parts of 10 ids: the clock reads 10, 20 and 30 ms after its start, and 25 ends it.
      const left: number[] = []
      while (ticks.length > 0) {
        expect(told).toBe(1)
        tick()
        left.push(doc.backlog())
      }
      expect(left).toEqual([70, 40, 10, 0])
      // Told once, from the tick that read the last of them.
      expect(told).toBe(2)
      expect(differences(documentState(doc.store), indexState(db))).toEqual([])

      // Parked, nothing here translates: no backlog to wait for, and the wait is answered once it goes on.
      updateBlock(ctx, holderId(0), 'Task 0, once more', null)
      doc.park()
      expect(doc.backlog()).toBe(0)
      doc.whenCaughtUp(() => void told++)
      while (ticks.length > 0) tick()
      expect(told).toBe(2)
      doc.unpark()
      expect(doc.backlog()).toBe(1)
      while (ticks.length > 0) tick()
      expect(told).toBe(3)
      expect(differences(documentState(doc.store), indexState(db))).toEqual([])
    } finally {
      doc?.close()
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("names the device in the folder, with this Mac's name", async () => {
    await withDocument(({ doc, folder }) => {
      const files = new DocumentFolder(folder, doc.identity.id)
      expect(doc.identity.name).not.toBe('')
      expect(files.deviceDir).toContain(doc.identity.id)
    })
  })
})

describe("the reader's calendar", () => {
  it('leaves an empty day out, and keeps it while a search node’s query names it (EA15b part 20)', async () => {
    const { createBlock } = await import('../services/block-edits.js')
    const { getOrCreateDate } = await import('../services/calendar-dates.js')
    const { setBlockKind } = await import('../services/search.js')
    const { setSearchQuery } = await import('../services/search-queries.js')
    const { positionAfterLast } = await import('../services/positions.js')
    const { DocumentReader } = await import('./reader.js')
    const dir = mkdtempSync(join(tmpdir(), 'aleph-reader-calendar-'))
    const db = openDatabase(dir)
    try {
      loadWorkspace(db, SOURCE)
      const ctx: Ctx = { db, requestOrgSync: () => {} }
      const { dayId } = getOrCreateDate(ctx, 2026, 10, 3)
      const reader = new DocumentReader(db)
      reader.begin()
      expect(reader.emptyCalendar(dayId, 3)).toBe(true)
      const HOME = '00000000-0000-0000-0000-000000000008'
      const node = createBlock(ctx, 'Under that day', null, HOME, positionAfterLast(db, HOME)).block.id
      setBlockKind(ctx, node, 'search')
      setSearchQuery(ctx, node, { filter: { kind: 'relation', relation: 'child-of', target: dayId } })
      // Read afresh at the next read.
      expect(reader.emptyCalendar(dayId, 3)).toBe(true)
      reader.begin()
      expect(reader.emptyCalendar(dayId, 3)).toBe(false)
      setSearchQuery(ctx, node, { filter: { kind: 'text', text: 'nothing' } })
      reader.begin()
      expect(reader.emptyCalendar(dayId, 3)).toBe(true)
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  // Backlog #1861: a row that goes to the trash, or comes back, keeps its
  // links in the index, so no link changes. The day its link alone held is
  // left out of the files meanwhile, and the document follows.
  it('leaves out a day a link alone holds while the row that links to it is in the trash, and keeps it once the row is back (#1861)', async () => {
    const { createBlock } = await import('../services/block-edits.js')
    const { getOrCreateDate } = await import('../services/calendar-dates.js')
    const HOME = '00000000-0000-0000-0000-000000000008'
    await withDocument(({ ctx, doc }) => {
      const step = (name: string, write: () => void) => {
        write()
        doc.changed()
        doc.settle()
        expect(differences(documentState(doc.store), indexState(ctx.db)), name).toEqual([])
      }
      let day = ''
      let row = ''
      step('an empty day made', () => {
        day = getOrCreateDate(ctx, 2026, 10, 3).dayId
      })
      expect(documentState(doc.store).blocks[day], 'an empty day is left out').toBeUndefined()
      step('a row linking to it', () => {
        row = createBlock(ctx, `See [[id:${day}][that day]]`, null, HOME, 'zz').block.id
      })
      expect(documentState(doc.store).blocks[day], 'the link holds the day').toBeDefined()
      step('the row trashed', () => {
        trashBlock(ctx, row)
      })
      expect(documentState(doc.store).blocks[day], 'a link from the trash holds nothing').toBeUndefined()
      step('the row restored', () => {
        restoreBlock(ctx, row)
      })
      expect(documentState(doc.store).blocks[day], 'the link holds the day again').toBeDefined()
    })
  })

  it('a value’s node placed under a row by a line typed outside Aleph: holds what the index holds, and what a seed of the saved files holds (backlog #92)', async () => {
    await withDocument(({ ctx, doc }) => {
      expect(ctx.db.prepare('SELECT parent_id FROM placements WHERE block_id = ? ORDER BY parent_id').pluck().all(PLACED_VALUE)).toEqual([LIBRARY_BLOCK_ID, PLACED_LIST])
      expect(differences(documentState(doc.store), indexState(ctx.db))).toEqual([])
    }, valuePlacedSource())
    // The files Aleph saves next: the anchors a load makes carry their stamps there, as SOURCE's do.
    await withDocument(({ doc, ctx }) => {
      expect(differences(seedOfSaved(ctx.db), documentState(doc.store))).toEqual([])
    }, throughFolder(valuePlacedSource(), hostTimeZone()))
  })
})
