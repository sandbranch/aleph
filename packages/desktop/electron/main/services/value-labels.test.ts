// A value's label that follows its node is stored empty and read from the
// node (EA15b part 2, docs/plans/ea15-the-budgets.md): the index, the window's
// read, the files, and a name changed by any path reaching the holders' files
// and the next change set.

import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { present, type FilterNode, type SearchQuery } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { OrgWriter } from '../org-sync/org-writer.js'
import { renderFolder, serializeWorkspace } from '../org-sync/sync.js'
import { EncodedText } from '../org-file-state.js'
import { ChangeSets } from '../change-sets.js'
import { createBlock, updateBlock } from './block-edits.js'
import { getBlockProperties } from './block-properties.js'
import type { Ctx } from './context.js'
import { settleLabels, writtenLabel } from './labels.js'
import { ListKeeper } from './list-kept.js'
import { readChildrenWindows, readListWindows } from './list-window.js'
import { executeSearchQuery, setBlockKind } from './search.js'
import { setSearchQuery } from './search-queries.js'
import { SearchKeeper } from './search-kept.js'
import { getBlockView, setBlockView } from './views.js'
import { writtenValues } from '../../../test-support/org-text.js'
import { counted, flatBetween } from '../../../test-support/counted.js'
import { onTheMac } from '../../../test-support/on-the-mac.js'
import { ESTADO, HOLDERS as NAMED_HOLDERS, HOME, NAMED, namedSource } from '../../../test-support/named-node.js'
import { batchPlaceCounts } from './clone-rule.js'
import { anyTagTask } from './tag-tasks.js'
import { labelIsName } from './value-labels.js'
import { withIndex } from '../../../test-support/with-index.js'

const STAMP = '[2026-10-06 Tue 10:00]'
const drawer = (id: string, extra = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`
const NINA = 'vl000000-0000-4000-a000-000000000001'
const ME = 'vl000000-0000-4000-a000-000000000002'
const NOTES = 'vl000000-0000-4000-a000-000000000003'
const SPOUSE = 'vl000000-0000-4000-a000-000000000004'
const WHEN = 'vl000000-0000-4000-a000-000000000005'
const DINNER = 'vl000000-0000-4000-a000-000000000006'

/** Nina, held by a field that says her name and by one with a label of its own; a Date value beside them. */
const SOURCE =
  `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}` +
  `** Library\n${drawer('00000000-0000-0000-0000-000000000002')}` +
  `*** nina\n${drawer(NINA)}` +
  `*** Eu\n${drawer(ME, `:spouse: [[id:${NINA}][nina]]\n`)}` +
  `*** Notas\n${drawer(NOTES, `:spouse: [[id:${NINA}][Mãe]]\n`)}` +
  `*** Jantar\n${drawer(DINNER, ':quando: 2026-09-25\n')}` +
  `** Properties\n${drawer('00000000-0000-0000-0000-000000000005')}` +
  `*** spouse\n${drawer(SPOUSE, ':TYPE: free\n')}` +
  `*** quando\n${drawer(WHEN, ':TYPE: date\n:MULTI: false\n')}`

function withCtx<T>(fn: (ctx: Ctx) => T): T {
  return withIndex(SOURCE, fn)
}

const stored = (ctx: Ctx, holder: string, property: string) =>
  ctx.db
    .prepare('SELECT v.value FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id = ? AND bp.property_id = ?')
    .pluck()
    .get(holder, property) as string
/** The holder's label as the files write it and a view sorts by it; the window reads it as stored. */
const shown = (ctx: Ctx, holder: string) => writtenLabel(ctx.db, present(present(getBlockProperties(ctx, holder).find(p => p.propertyId === SPOUSE)).values[0]).id)
/** The text the writer's render gave every file it wrote, joined. */
const rendered = (writer: OrgWriter) => [...writer.render().files.values()].join('\n')
/** The spouse value `holder`'s Properties outline writes, as its line (docs/plans/fields-as-rows.md). */
const lineOf = (text: string, holder: string) => writtenValues(text, holder).find(v => v.definition === SPOUSE)?.title
/** A render, then the catch-up's steps to the end (EA15b part 2c), each landed: every file they wrote, as last written, joined. */
function caughtUp(writer: OrgWriter): string {
  const files = new Map<string, string | null>()
  const land = (out: ReturnType<OrgWriter['render']>) => {
    for (const [path, text] of out.files) files.set(path, text === null ? null : String(text))
    writer.landed(out.labels)
  }
  land(writer.render())
  while (writer.stepLabels()) land(writer.render())
  return [...files.values()].join('\n')
}

describe('a label that follows its node', () => {
  it('is stored empty and read from the node; a label of your own and a date keep their text', () => {
    withCtx(ctx => {
      expect(stored(ctx, ME, SPOUSE)).toBe('')
      expect(stored(ctx, NOTES, SPOUSE)).toBe('Mãe')
      expect(stored(ctx, DINNER, WHEN)).toBe('2026-09-25')
      expect(shown(ctx, ME)).toBe('nina')
      expect(shown(ctx, NOTES)).toBe('Mãe')
      const out = serializeWorkspace(ctx.db)
      expect(lineOf(out, ME)).toBe(`[[id:${NINA}][nina]]`)
      expect(lineOf(out, NOTES)).toBe(`[[id:${NINA}][Mãe]]`)
    })
  })

  it('follows a name put back with no relabel, as an undo writes it: the holders are named once and their files take it in the catch-up', () => {
    withCtx(ctx => {
      const writer = new OrgWriter(ctx.db)
      writer.install()
      writer.render()
      const changes = new ChangeSets(ctx.db)
      changes.install()
      updateBlock(ctx, NINA, 'Nina Duarte', null, { labels: 'keep' })
      expect(shown(ctx, ME)).toBe('Nina Duarte')
      expect(changes.drain()?.fields).toContain(ME)
      // Told once: the next change set names it no more.
      updateBlock(ctx, DINNER, 'Jantar fora', null)
      expect(changes.drain()?.fields ?? []).not.toContain(ME)
      expect(ctx.db.prepare('SELECT COUNT(*) FROM labels_behind').pluck().get()).toBe(1)
      const out = caughtUp(writer)
      expect(lineOf(out, ME)).toBe(`[[id:${NINA}][Nina Duarte]]`)
      expect(lineOf(out, NOTES)).toBe(`[[id:${NINA}][Mãe]]`)
      expect(ctx.db.prepare('SELECT COUNT(*) FROM labels_behind').pluck().get()).toBe(0)
    })
  })

  it("keeps the name from before a rename's typing in the files until the edit ends", () => {
    withCtx(ctx => {
      const writer = new OrgWriter(ctx.db)
      writer.install()
      writer.render()
      updateBlock(ctx, NINA, 'Nina', null, { labels: 'later' })
      updateBlock(ctx, NINA, 'Nina Duarte', null, { labels: 'later' })
      // Its own heading writes the new text; its holders' lines wait.
      const typing = rendered(writer)
      expect(typing).not.toContain(`[[id:${NINA}][Nina Duarte]]`)
      expect(lineOf(serializeWorkspace(ctx.db), ME)).toBe(`[[id:${NINA}][nina]]`)
      settleLabels(ctx, NINA)
      expect(lineOf(caughtUp(writer), ME)).toBe(`[[id:${NINA}][Nina Duarte]]`)
    })
  })
})

// The counting test (E22): a word typed in a node 10,000 values name writes
// its own row alone and re-tests no holder; the edit's end names the
// holders once, which a kept search leaves alone and a list sorted by their
// field moves.

const PHASE = 'vl000000-0000-4000-a000-000000000100'
const INICIATIVA = 'vl000000-0000-4000-a000-000000000101'
const TASKS = 'vl000000-0000-4000-a000-000000000102'
const HOLDERS = 10_000
const holder = (n: number) => `vl100000-0000-4000-a000-${String(n).padStart(12, '0')}`

function phaseSource(): string {
  let rows = ''
  for (let n = 0; n < HOLDERS; n++) rows += `*** TODO Task ${n}\n${drawer(holder(n), `:iniciativa: [[id:${PHASE}][Phase 1]]\n`)}`
  return (
    `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}` +
    `** Home\n${drawer('00000000-0000-0000-0000-000000000008')}` +
    `*** Phase 1\n${drawer(PHASE)}` +
    `*** Tasks\n${drawer(TASKS)}` +
    rows.replace(/^\*\*\* /gm, '**** ') +
    `** Properties\n${drawer('00000000-0000-0000-0000-000000000005')}` +
    `*** iniciativa\n${drawer(INICIATIVA, ':TYPE: free\n')}`
  )
}

describe('a word typed in a node 10,000 values name (E22)', () => {
  it('writes its row alone and re-tests no holder; the edit ends naming each holder once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aleph-value-labels-'))
    const db = openDatabase(dir)
    try {
      loadWorkspace(db, phaseSource())
      expect(db.prepare("SELECT COUNT(*) FROM block_property_values WHERE ref_block_id = ? AND value = ''").pluck().get(PHASE)).toBe(HOLDERS)
      const changes = new ChangeSets(db)
      changes.install()
      const searches = new SearchKeeper()
      const lists = new ListKeeper({ from: 0 })
      const ctx: Ctx = { db, requestOrgSync: () => {}, searches, lists }
      // Kept searches: open tasks, which lists them all; by the field's node;
      // by its text. And the list of tasks sorted by the field.
      const nodes: Record<string, [string, SearchQuery]> = {}
      const queries: Record<string, FilterNode> = {
        open: { kind: 'task', state: 'todo' },
        node: { kind: 'property', key: 'iniciativa', op: 'eq', values: [{ type: 'free', raw: 'Phase 1', refBlockId: PHASE }] },
        text: { kind: 'property', key: 'iniciativa', op: 'eq', values: [{ type: 'free', raw: 'Phase 1' }] },
      }
      for (const [name, filter] of Object.entries(queries)) {
        const id = createBlock(ctx, name, null, '00000000-0000-0000-0000-000000000008', `z-${name}`).block.id
        setBlockKind(ctx, id, 'search')
        const query: SearchQuery = { filter, limit: 50 }
        setSearchQuery(ctx, id, query)
        nodes[name] = [id, query]
      }
      setBlockView(ctx, TASKS, { sort: { by: 'field', propertyId: INICIATIVA, desc: false }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false })
      changes.drain()
      for (const [id, query] of Object.values(nodes)) expect(await executeSearchQuery(ctx, id, query)).toHaveLength(50)
      const read = { parentId: TASKS, at: { index: 0 }, count: 20 }
      await readListWindows(ctx, [read])
      expect(lists.kept(ctx, TASKS, present(getBlockView(db, TASKS)), false)).not.toBeNull()
      // Every write to a value from here on, counted.
      db.exec(`CREATE TEMP TABLE value_writes (n INTEGER);
        CREATE TEMP TRIGGER value_writes_u AFTER UPDATE ON block_property_values BEGIN INSERT INTO value_writes VALUES (1); END;
        CREATE TEMP TRIGGER value_writes_i AFTER INSERT ON block_property_values BEGIN INSERT INTO value_writes VALUES (1); END;
        CREATE TEMP TRIGGER value_writes_d AFTER DELETE ON block_property_values BEGIN INSERT INTO value_writes VALUES (1); END;`)
      const valueWrites = () => db.prepare('SELECT COUNT(*) FROM temp.value_writes').pluck().get() as number

      // A word typed: the node's row alone, and its holders tested by no query.
      const typed = counted(db, () => {
        updateBlock(ctx, PHASE, 'Phase 1 — Local', null, { labels: 'later' })
        const body = present(changes.drain())
        lists.take(ctx, body)
        return { body, named: searches.take(ctx, body) }
      })
      expect(valueWrites()).toBe(0)
      expect(typed.result.body.blocks).toEqual([PHASE])
      expect(typed.result.body.fields).toEqual([])
      // The queries on the field run whole once the typing pauses; the one on tasks stays.
      expect(typed.result.named.now).toEqual([])
      expect(typed.result.named.later.sort()).toEqual([present(nodes['node'])[0], present(nodes['text'])[0]].sort())
      expect(typed.runs).toBeLessThan(150)

      // The edit ends: each holder is named once, and no query re-tests one.
      const ended = counted(db, () => {
        settleLabels(ctx, PHASE)
        const body = present(changes.drain())
        return { body, named: searches.take(ctx, { ...body, followers: body.followers ?? [] }) }
      })
      expect(valueWrites()).toBe(0)
      expect(ended.result.body.fields).toHaveLength(HOLDERS)
      expect(ended.result.body.followers).toHaveLength(HOLDERS)
      expect(ended.result.named).toEqual({ now: [], later: [] })
      expect(ended.runs).toBeLessThan(150)
      // A list sorted by the field moves them, once.
      lists.take(ctx, ended.result.body)
      expect(await readListWindows(ctx, [read])).toEqual(readChildrenWindows({ db, requestOrgSync: () => {} }, [read]))
      // Every kept query equal to its run whole.
      for (const [id, query] of Object.values(nodes)) {
        expect((await executeSearchQuery(ctx, id, query)).map(r => r.block.id)).toEqual(
          (await executeSearchQuery({ db, requestOrgSync: () => {} }, id, query)).map(r => r.block.id),
        )
      }
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
})

// The counting test (E39, EA15b part 9): a word typed in a node many values
// name reads none of its holders, whatever their number: the fields naming
// it are counted (`value_fields`), the task boxes' read follows a text that
// says `true` alone, and the clone rule reads the kept places.
describe('a word typed in a node 20,000 values name costs what it costs at 1,000 (E39)', () => {
  it('runs the same statements, in at most four times the time plus 3 ms', async () => {
    const made: Array<{ db: ReturnType<typeof openDatabase>; dir: string }> = []
    const at = async (count: number) => {
      const dir = mkdtempSync(join(tmpdir(), 'aleph-value-labels-e39-'))
      const db = openDatabase(dir)
      made.push({ db, dir })
      loadWorkspace(db, namedSource(count, { boxes: true }))
      expect(anyTagTask(db)).toBe(true)
      const changes = new ChangeSets(db)
      changes.install()
      const searches = new SearchKeeper()
      const lists = new ListKeeper({ from: 0 })
      const ctx: Ctx = { db, requestOrgSync: () => {}, searches, lists }
      const search = createBlock(ctx, 'done ones', null, HOME, 'z-search').block.id
      setBlockKind(ctx, search, 'search')
      const query: SearchQuery = {
        filter: { kind: 'property', key: 'estado', op: 'eq', values: [{ type: 'free', raw: 'done', refBlockId: NAMED }] },
        limit: 50,
      }
      setSearchQuery(ctx, search, query)
      setBlockView(ctx, NAMED_HOLDERS, { sort: { by: 'field', propertyId: ESTADO, desc: false }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false })
      changes.drain()
      expect(await executeSearchQuery(ctx, search, query)).toHaveLength(50)
      await readListWindows(ctx, [{ parentId: NAMED_HOLDERS, at: { index: 0 }, count: 20 }])
      expect(lists.kept(ctx, NAMED_HOLDERS, present(getBlockView(db, NAMED_HOLDERS)), false)).not.toBeNull()
      let n = 0
      return () => {
        updateBlock(ctx, NAMED, `done ${n++}`, null, { labels: 'later' })
        const body = present(changes.drain())
        lists.take(ctx, body)
        searches.take(ctx, body)
        batchPlaceCounts(ctx, [NAMED])
      }
    }
    try {
      const small = await at(1_000)
      const large = await at(20_000)
      expect(flatBetween(small, large).message).toBe('')
    } finally {
      for (const { db, dir } of made) {
        db.close()
        rmSync(dir, { recursive: true, force: true })
      }
    }
  }, 120_000)
})

// The catch-up (EA15b part 2c): the save after the word writes the node's
// own heading, and the holders' headings follow a step at a time, each step
// a render of a few files and the bytes encoded, the main process's part of
// a save of a file past 1 MiB (its id and writes go to the thread pool).
// Their 10,000 holders sit in one file with 40,000 rows more, Home's, the
// worst a step meets: every step renders it.
//
// A step's time is held against a save of as many holders' rows in that file,
// taken after each step, so that both meet the same load. A line in
// milliseconds failed on unchanged code while other test runs shared the Mac
// (macedotavares/aleph-backlog#2002). Measured on 2026-12-24, one-minute load
// 3 to 16: a step's median went from 37 to 107 ms, and stayed between 0.89 and
// 0.99 of the save's. The line is 1.3 times the save's, and a step made
// about 1.4 times slower goes over it. A slowdown that every save shares moves both
// sides, so the 250 ms the main process may be held bounds a step too.

const FILLER = 40_000
const filler = (n: number) => `vl200000-0000-4000-a000-${String(n).padStart(12, '0')}`

describe("a rename's catch-up at 10,000 holders, in a file of 50,000 rows (EA15b part 2c)", () => {
  it("writes the node's heading at once; then 250 holders a step, each costing about a save of as many rows, in its heading's file alone", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aleph-value-labels-'))
    const db = openDatabase(dir)
    try {
      let rows = ''
      for (let n = 0; n < FILLER; n++) rows += `**** Row ${n}\n${drawer(filler(n))}`
      loadWorkspace(db, phaseSource().replace(`** Properties\n`, `*** Rows\n${drawer('vl000000-0000-4000-a000-000000000103')}${rows}** Properties\n`))
      expect(db.prepare('SELECT COUNT(*) FROM blocks').pluck().get()).toBeGreaterThan(50_000)
      const folder = new Map<string, string>(renderFolder(db).files)
      const writer = new OrgWriter(db, null, path => folder.get(path) ?? null)
      writer.install()
      const ctx: Ctx = { db, requestOrgSync: () => {} }
      /** A save's part on the main process: the render and its bytes encoded; then its landing. */
      const save = () => {
        const start = performance.now()
        const out = writer.render()
        for (const text of out.files.values()) if (text !== null) void new EncodedText(String(text)).bytes
        const ms = performance.now() - start
        for (const [path, text] of out.files) if (text !== null) folder.set(path, String(text))
        writer.landed(out.labels)
        return { out, ms }
      }
      // Home's file held, as after any save there.
      updateBlock(ctx, 'vl000000-0000-4000-a000-000000000103', 'Rows, typed', null)
      save()

      // A word typed, and the edit's end: the node's heading alone, no holder's row read.
      updateBlock(ctx, PHASE, 'Phase 1 — Local', null, { labels: 'later' })
      const typed = save()
      settleLabels(ctx, PHASE)
      const ended = save()
      expect(typed.out.rows).toBeLessThan(50)
      expect(ended.out.rows).toBeLessThan(50)
      expect([...folder.values()].some(text => text.includes('* Phase 1 — Local\n:PROPERTIES:'))).toBe(true)
      // The holders' lines keep the name from before until the catch-up reaches them.
      for (const n of [0, HOLDERS - 1]) {
        expect(writtenValues(present(folder.get('home.org')), holder(n)).map(v => v.title)).toEqual([`[[id:${PHASE}][Phase 1]]`])
      }

      // The catch-up, a step at a time: the steps that read the holders'
      // list write nothing, and each one that renders is saved here (EA15b part 2d).
      const steps: number[] = []
      const reads: number[] = []
      const sizes: number[] = []
      // The yardstick: the holders the step has just rendered, their text
      // written again, and the save that renders them the ordinary way.
      const plain: number[] = []
      let done = 0
      const plainSave = (count: number) => {
        for (let n = done; n < done + count; n++) updateBlock(ctx, holder(n), `Task ${n}, written again`, null)
        done += count
        const { out, ms } = save()
        // As a step's save: those rows' headings, in their one file.
        expect(out.whole).toBe(false)
        expect(out.rendered).toBe(1)
        expect(out.rows).toBeGreaterThanOrEqual(count)
        expect(out.rows).toBeLessThan(300)
        plain.push(ms)
      }
      for (;;) {
        // Yield between steps, as the session does: better-sqlite3 frees a statement's memory then.
        await new Promise(resolve => setImmediate(resolve))
        const start = performance.now()
        const step = writer.stepLabels()
        if (step === null) break
        const marked = performance.now() - start
        if (step !== 'rendered') {
          reads.push(marked)
          continue
        }
        const size = writer.stepRead.rows
        sizes.push(size)
        const { out, ms } = save()
        expect(out.rows).toBeLessThan(300)
        expect(out.rendered).toBeLessThanOrEqual(4)
        steps.push(marked + ms)
        plainSave(size)
      }
      // A node's first two steps read cold, and take fewer holders (EA15b part 2e).
      expect(sizes.slice(0, 3)).toEqual([60, 120, 250])
      expect(steps).toHaveLength(2 + Math.ceil((HOLDERS - 180) / 250))
      expect(reads.length).toBeGreaterThan(0)
      // The bounds in time are the Mac's; the counts above hold anywhere.
      for (const ms of reads) expect(ms).toBeLessThan(onTheMac(50))
      expect(db.prepare('SELECT COUNT(*) FROM labels_behind').pluck().get()).toBe(0)
      expect(folder.get('home.org')).toBe(renderFolder(db).files.get('home.org'))
      const median = (times: number[]) => present([...times].sort((a, b) => a - b)[times.length >> 1])
      console.log(
        `[catch-up] ${steps.length} steps over ${present(folder.get('home.org')).length} characters: ` +
          `median ${median(steps).toFixed(1)} ms, slowest ${Math.max(...steps).toFixed(1)} ms, ` +
          `a plain save of as many rows ${median(plain).toFixed(1)} ms; ` +
          `the word ${typed.ms.toFixed(1)} ms, the edit's end ${ended.ms.toFixed(1)} ms`,
      )
      expect(median(steps)).toBeLessThan(onTheMac(1.3 * median(plain)))
      expect(median(steps)).toBeLessThan(onTheMac(250))
      writer.uninstall()
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120_000)
})

// The names kept while a node is behind (EA15b part 2d, migration v42,
// `labels-behind.ts`): the name from before, by the trigger, and each name a
// render would write into a holder's file, by the writer. A label read from a
// file follows the node when it is one of them, so the names a typing passes
// through, which no holder is written with, stay out: a label of your own
// equal to one stays yours.
describe('the names a renamed node’s holders may still show (EA15b part 2d)', () => {
  it("keeps the names a holder's file can hold, and none a typing passes through", () => {
    const dir = mkdtempSync(join(tmpdir(), 'aleph-value-labels-'))
    const db = openDatabase(dir)
    try {
      loadWorkspace(db, phaseSource())
      const ctx: Ctx = { db, requestOrgSync: () => {} }
      const writer = new OrgWriter(db)
      writer.install()
      writer.render()
      const names = () => db.prepare('SELECT name FROM labels_behind_names WHERE id = ? ORDER BY name').pluck().all(PHASE) as string[]
      expect(names()).toEqual([])
      // A typing: the name from before alone, whatever it passes through.
      for (const text of ['Phase', 'Phase 1 —', 'Phase 1 — Local']) {
        updateBlock(ctx, PHASE, text, null, { labels: 'later' })
        writer.render()
        expect(names()).toEqual(['Phase 1'])
      }
      // The edit ends: a holder rendered from here on takes the new name.
      settleLabels(ctx, PHASE)
      writer.render()
      expect(names()).toEqual(['Phase 1', 'Phase 1 — Local'])
      // A rename nothing defers, before the holders caught up.
      updateBlock(ctx, PHASE, 'Phase 2', null)
      writer.render()
      expect(names()).toEqual(['Phase 1', 'Phase 1 — Local', 'Phase 2'])
      // The catch-up to its end: the node leaves the list, its names with it.
      caughtUp(writer)
      expect(db.prepare('SELECT COUNT(*) FROM labels_behind').pluck().get()).toBe(0)
      expect(db.prepare('SELECT COUNT(*) FROM labels_behind_names').pluck().get()).toBe(0)
      writer.uninstall()
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
})

describe('a label that is its node’s name as a save writes it (backlog #1654)', () => {
  const Z = '\u200B'
  it('follows the name a save flattened, though flattened again it reads otherwise', () => {
    // Markup typed as text holds Org's escape, which the file's label drops.
    expect(labelIsName('Deposit *kept* by the bank', `Deposit *${Z}kept* by the bank`)).toBe(true)
    // A formula turned back to a plain row is named `=` and the escape.
    expect(labelIsName('=IF(x="203";1;0)', `=${Z}IF(x="203";1;0)`)).toBe(true)
    expect(labelIsName(`=${Z}IF(x="203";1;0)`, `=${Z}IF(x="203";1;0)`)).toBe(true)
  })
  it('keeps the rules it had: a bold name read as its words follows, other words and a name with a link don’t', () => {
    expect(labelIsName('Ana', '*Ana*')).toBe(true)
    expect(labelIsName('Deposit kept by the bank', `Deposit *${Z}kept* by the bank`)).toBe(false)
    expect(labelIsName('IF(x"203";1;0)', `=${Z}IF(x="203";1;0)`)).toBe(false)
    expect(labelIsName('paper.pdf', 'Paper [[file:assets/paper.pdf][paper.pdf]]')).toBe(false)
  })
})
