// The properties a formula reads against the targets of FX4's 2.20
// (docs/plans/fx4-formulas-in-fields.md, `formula-fields.ts`,
// `formula-field-columns.ts`, `formula-tag-lists.ts`), with as many #invoice
// nodes as the size, 100,000 and 1,000,000, each holding its Price and Qty in
// value blocks (so the index holds three blocks a node), and Total set by
// `[@Price]*[@Qty]`:
//
// - a digit typed in a Price a kept Total reads: 4 statements or fewer in the
//   keeper, 3 ms or less;
// - the same with `SUM([[#invoice]][Total])` kept: the SUM's new value in the
//   same take, 16 ms or less at 100,000, 150 ms or less at 1,000,000;
// - a write that names nothing a formula reads: no statement;
// - a key in Total's formula with 1,000 cells kept: the cells in 16 ms or
//   less, the column over every node landing in 1 s or less (3 s for a
//   formula reading each node's rows, a statement a row);
// - that SUM made: the tag's nodes and the stored columns read on the thread
//   (read here before, as FX2's perf test reads its long list), the main
//   process's longest task 16 ms or less, landing in 1 s or less at 100,000,
//   8 s or less at 1,000,000;
// - a tag added to one node while the list is kept: 3 statements or fewer, no
//   whole read;
// - the heap: 25 bytes a row, 17 for each stored column, 9 for the computed
//   one, 100 MB or less at 1,000,000;
// - 10,000 cells kept: 5 MB or less;
// - the same writes run as many statements at both sizes.
//
// The second describe holds the reads steps 9 and 10 added, over the same
// invoices (step 11): `formula_fields`, 3 statements or fewer for THIS and
// 10 ms or less for a list's first 200 rows; the phone's snapshot with Total
// on every invoice, 3 µs or less a node added (the build's statement, the
// main process's slices, the values' message to the snapshot's thread and the
// write together) and no task over 16 ms on the main process; and the MCP's
// `read_node` of an invoice, its statements the same at every size. The snapshot is measured twice: the first since the
// launch, which works Total's column out across #invoice's carriers (the
// carriers and the stored columns read on the thread, done here before, as
// the first describe does), and the one after a digit typed, which reads the
// column kept and works out the one row the change named. A snapshot is
// built only under `SNAPSHOT_MAX_BLOCKS`, so its lines run at 100,000
// invoices (300,000 blocks) alone. Its last case runs the same reads with 300
// tags beside #invoice (backlog #1526): the tags' lineage is kept (migration
// v52), so the reads run the statements they run with one tag and meet the
// same targets, where each statement naming the lineage's views took 27 ms.
//
// On demand, with the perf suite: ALEPH_PERF=1 (pnpm test:perf formula-perf),
// on the Mac, under EA15's measuring lock. `ALEPH_PERF_FORMULA_SIZES` sets the
// sizes, by default 100000,1000000; `ALEPH_PERF_FORMULA_READ_SIZES` the second
// describe's, by default 100000.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { MessageChannel } from 'node:worker_threads'
import type { Database } from 'better-sqlite3'
import { FORMULA_KIND, SNAPSHOT_MAX_BLOCKS, formatOrgLink, formulaCellKey, type GraphSnapshot } from '@aleph/shared'
import { storedFormula } from '../../../test-support/writer-workspace.js'
import { counted, countedAsync } from '../../../test-support/counted.js'
import { dataHeap } from '../../../test-support/data-heap.js'
import { letGo } from '../../../test-support/let-go.js'
import { ChangeSets } from '../change-sets.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { ComputedReads, computedAsks, computedFieldsOf, withComputed } from '../org-sync/snapshot-computed.js'
import { createBlock, setBlockNote, updateBlock } from './block-edits.js'
import { runTool } from './connection-tools.js'
import type { Ctx } from './context.js'
import { formulaFieldCandidates, type FormulaFieldOf } from './formula-field-candidates.js'
import { readFieldRows, type FieldRead } from './formula-field-columns.js'
import { restGraphTriggers } from './graph-kept.js'
import { FormulaKeeper } from './formula-kept.js'
import { readTagColumns, type TagRead } from './formula-tag-lists.js'
import { createPropertyDefinition } from './property-definitions.js'
import { setBlockKind } from './search.js'
import { addTag } from './tag-edits.js'
import { setTagExtends } from './tag-extends.js'
import { liveTagIdOf } from './tag-lineage.js'
import { addTagProperty } from './tag-schema.js'

const SIZES = (process.env['ALEPH_PERF_FORMULA_SIZES'] ?? '100000,1000000').split(',').map(Number)

const id = (n: number) => `01b2f700-0000-7a00-a000-${n.toString(16).padStart(12, '0')}`
const ROOT = '00000000-0000-0000-0000-000000000001'
const HOME = '00000000-0000-0000-0000-000000000008'
const PRICE = id(1)
const QTY = id(2)
const TOTAL = id(3)
const TOTAL_FORMULA = id(4)
const INVOICE = id(7)
const LIST = id(10)
const FIRST = id(11)

const STAMP = '[2026-11-24 Tue 10:00]'
const head = (lvl: number, title: string, at: string, extra = '') =>
  `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${at}\n:CREATED: ${STAMP}\n${extra}:END:\n`
const props = (lvl: number) => `${'*'.repeat(lvl)} Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n`
const value = (lvl: number, def: string, name: string, text: string, at: string) => `${'*'.repeat(lvl)} ${formatOrgLink(def, name)}\n${head(lvl + 1, text, at)}`
const P = `[@${formatOrgLink(PRICE, 'Price')}]`
const Q = `[@${formatOrgLink(QTY, 'Qty')}]`

/** One invoice, its Price and Qty; #invoice binding Price, Qty and Total; Total set by a formula. The rest is grown from the first invoice. */
const SOURCE =
  head(1, 'Root', ROOT) +
  head(2, 'Library', '00000000-0000-0000-0000-000000000002') +
  head(2, 'Home', HOME) +
  head(3, 'Invoices', LIST) +
  head(4, 'Invoice 0  :invoice:', FIRST) +
  props(5) +
  value(6, PRICE, 'Price', '12', id(30)) +
  value(6, QTY, 'Qty', '3', id(31)) +
  head(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
  head(3, 'invoice', INVOICE) +
  head(4, 'Fields', id(9), ':KIND: fields\n') +
  `***** [[ref:${PRICE}][Price]]\n***** [[ref:${QTY}][Qty]]\n***** [[ref:${TOTAL}][Total]]\n` +
  head(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  head(3, 'Price', PRICE, ':TYPE: number\n:MULTI: false\n') +
  head(3, 'Qty', QTY, ':TYPE: number\n:MULTI: false\n') +
  head(3, 'Total', TOTAL, ':TYPE: number\n:MULTI: false\n:SET_BY: formula\n') +
  head(4, storedFormula(`=${P}*${Q}`), TOTAL_FORMULA, ':KIND: formula\n')

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-formula-perf-fields-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const grown = (prefix: string, i: string) => `printf('${prefix}000000-0000-4000-a000-%012d', ${i})`
const invoice = (i: number) => `c1000000-0000-4000-a000-${String(i).padStart(12, '0')}`

/**
 * `n` invoices more under Invoices, written straight into the index, each
 * carrying #invoice and holding a Price (`i % 97`) and a Qty (`1 + i % 5`)
 * in value blocks of their own, as the first invoice does.
 */
function grow(n: number): void {
  const rows = `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${String(n - 1)})`
  const first = (sql: string, ...args: string[]) =>
    db
      .prepare(sql)
      .pluck()
      .get(...args) as string
  db.transaction(() => {
    // The kept graph's log rests while the rows go in, as at a load, and the graph is left without them: no formula
    // reads it, and settling three million blocks at the first change set took 90 s at 1,000,000.
    const graphBack = restGraphTriggers(db)
    db.exec(`${rows} INSERT INTO blocks (id, content, created_at, updated_at) SELECT ${grown('c1', 'i')}, 'Invoice ' || (i + 1), 0, 0 FROM n`)
    db.exec(
      `${rows} INSERT INTO placements (id, block_id, parent_id, position, created_at) ` +
        `SELECT ${grown('c2', 'i')}, ${grown('c1', 'i')}, '${LIST}', printf('b%08d', i), 0 FROM n`,
    )
    db.exec(
      `${rows} INSERT INTO block_tags (block_id, tag, created_at) SELECT ${grown('c1', 'i')}, t.tag, 0 FROM n, block_tags t WHERE t.block_id = '${FIRST}'`,
    )
    for (const [def, prefix, content] of [
      [PRICE, 'p', 'CAST(i % 97 AS TEXT)'],
      [QTY, 'q', 'CAST(1 + i % 5 AS TEXT)'],
    ] as const) {
      const bp = first('SELECT id FROM block_properties WHERE block_id = ? AND property_id = ?', FIRST, def)
      db.exec(`${rows} INSERT INTO blocks (id, content, created_at, updated_at) SELECT ${grown(`${prefix}1`, 'i')}, ${content}, 0, 0 FROM n`)
      db.exec(
        `${rows} INSERT INTO block_properties (id, block_id, key, value, source, property_id, created_at, updated_at) ` +
          `SELECT ${grown(`${prefix}2`, 'i')}, ${grown('c1', 'i')}, t.key, ${content}, t.source, t.property_id, 0, 0 FROM n, block_properties t WHERE t.id = '${bp}'`,
      )
      db.exec(
        `${rows} INSERT INTO block_property_values (id, property_id, value, ref_block_id, position, created_at, updated_at) ` +
          `SELECT ${grown(`${prefix}3`, 'i')}, ${grown(`${prefix}2`, 'i')}, ${content}, ${grown(`${prefix}1`, 'i')}, 0, 0, 0 FROM n`,
      )
    }
    db.exec("UPDATE tag_carriers SET count = (SELECT COUNT(*) FROM block_tags WHERE tag = 'invoice') WHERE tag = 'invoice'")
    db.exec('DELETE FROM count_changes')
    graphBack()
  })()
}

/** A node's Price value block, grown or the first's. */
const priceOf = (node: string) =>
  db
    .prepare(
      'SELECT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id = ? AND bp.property_id = ?',
    )
    .pluck()
    .get(node, PRICE) as string

interface Took {
  runs: number
  ms: number
  /** The slowest of the runs a best was taken from. */
  slowest?: number
  sources: string[]
  changed: string[]
}

interface Measured {
  cell: Took
  sum: Took
  quiet: Took
  key: { cells: Took; landing: number }
  keyRows: { cells: Took; landing: number }
  first: { landing: number; longest: number; value: unknown; expected: number }
  tagged: Took
  bytesPerRow: number
  heapMb: number
  cellsMb: number
  grownS: number
}

/**
 * A keeper whose thread's reads are done before they are asked for
 * (`readAhead`, which gives their time): the main side's work is the
 * keeper's alone.
 */
function keeperAhead(): { keeper: FormulaKeeper; readAhead: () => number } {
  let tagRead: TagRead | null = null
  const fieldReads = new Map<string, FieldRead>()
  let preRows = 0
  const thread = async <T>(read: () => T): Promise<T> => {
    await new Promise((resolve) => setImmediate(resolve))
    return read()
  }
  const keeper = new FormulaKeeper({
    tagRows: (tag, mark) =>
      thread(() => {
        const pre = tagRead
        tagRead = null
        return pre ?? readTagColumns(db, tag, mark)
      }),
    fieldRows: (req) =>
      thread(() => {
        const pre = req.rowids.length === preRows ? fieldReads.get(req.def) : undefined
        fieldReads.delete(req.def)
        return pre ?? readFieldRows(db, req)
      }),
  })
  // In a function of its own: the carriers' rowids, an array of the test's, are let go before the heap is counted (8 bytes a row otherwise).
  const readAhead = (): number => {
    const t0 = performance.now()
    const rowids = db
      .prepare("SELECT rowid FROM blocks WHERE id IN (SELECT block_id FROM block_tags WHERE tag = 'invoice') ORDER BY rowid")
      .pluck()
      .all() as number[]
    tagRead = readTagColumns(db, INVOICE, '.')
    preRows = rowids.length
    for (const def of [PRICE, QTY]) fieldReads.set(def, readFieldRows(db, { byBlock: true, rowids, def, setBy: null, mark: '.', zone: null }))
    return performance.now() - t0
  }
  return { keeper, readAhead }
}

/** The keeper over `n` invoices, each target of 2.20 measured. */
async function measure(n: number): Promise<Measured> {
  const grownAt = performance.now()
  grow(n - 1)
  const grownS = (performance.now() - grownAt) / 1000
  const ctx: Ctx = { db, requestOrgSync: () => {} }
  const { keeper, readAhead } = keeperAhead()
  const kept: Ctx = { ...ctx, formulas: keeper }
  const changes = new ChangeSets(db)
  changes.install()
  keeper.open(kept)
  await keeper.settled()
  const take = (write: () => void): Took => {
    write()
    const body = changes.drain() ?? { blocks: [], places: [], lists: [] }
    const t0 = performance.now()
    const taken = counted(db, () => keeper.take(kept, { ...body, results: [] }))
    return { runs: taken.runs, ms: performance.now() - t0, sources: taken.sources, changed: taken.result }
  }
  /** The best of five, warm. */
  const best = (write: (k: number) => void): Took => {
    const runs = [0, 1, 2, 3, 4].map((k) =>
      take(() => {
        write(k)
      }),
    )
    const fastest = runs.reduce((a, b) => (b.ms < a.ms ? b : a))
    return { ...fastest, runs: Math.max(...runs.map((r) => r.runs)), slowest: Math.max(...runs.map((r) => r.ms)) }
  }
  const middle = invoice(Math.floor(n / 2))
  const middlePrice = priceOf(middle)
  // A Total kept for a window, and a digit typed in its Price.
  keeper.valuesOf(kept, [formulaCellKey(middle, TOTAL)])
  await keeper.settled()
  const cell = best((k) => updateBlock(ctx, middlePrice, String(20 + k), null))
  const quiet = best((k) => setBlockNote(ctx, LIST, `A note ${String(k)}`))
  // The SUM over every invoice's Total made: read on the thread, worked out in slices. The thread's reads are
  // done here, after the writes above, and the heap counted before them: they are the thread's until the keeper takes them.
  const before = await dataHeap()
  readAhead()
  // The thread's garbage is the thread's too: at 1,000,000 its reads leave 300 MB of dead rows on this heap, which put
  // off every major collection while the column is worked out (holds of 16 and 32 ms that no collection made, and none with them collected first).
  await letGo()
  await letGo()
  const sumId = createBlock(ctx, '', null, HOME, 'zz').block.id
  setBlockKind(ctx, sumId, FORMULA_KIND)
  const delay = monitorEventLoopDelay({ resolution: 1 })
  delay.enable()
  const t0 = performance.now()
  take(() => updateBlock(ctx, sumId, storedFormula(`=SUM(${formatOrgLink(INVOICE, 'invoice')}[${formatOrgLink(TOTAL, 'Total')}])`), null))
  await keeper.settled()
  const landing = performance.now() - t0
  delay.disable()
  const heap = (await dataHeap()) - before
  const expected = db
    .prepare(
      'SELECT SUM(CAST(p.content AS REAL) * CAST(q.content AS REAL)) FROM block_properties bp JOIN block_property_values pv ON pv.property_id = bp.id JOIN blocks p ON p.id = pv.ref_block_id ' +
        'JOIN block_properties bq ON bq.block_id = bp.block_id AND bq.property_id = ? JOIN block_property_values qv ON qv.property_id = bq.id JOIN blocks q ON q.id = qv.ref_block_id WHERE bp.property_id = ?',
    )
    .pluck()
    .get(QTY, PRICE) as number
  const first = { landing, longest: delay.max / 1e6, value: keeper.fact(sumId), expected }
  const sum = best((k) => updateBlock(ctx, middlePrice, String(30 + k), null))
  expect(sum.changed).toContain(sumId)
  // A node tagged while the list is kept.
  const loose = [0, 1, 2, 3, 4].map((k) => createBlock(ctx, `Loose ${String(k)}`, null, HOME, `y${String(k)}`).block.id)
  take(() => {})
  const tagged = best((k) => addTag(ctx, loose[k] ?? '', 'invoice'))
  // A thousand Totals kept for windows, then a key typed in Total's formula; then a formula reading each node's rows.
  keeper.valuesOf(
    kept,
    Array.from({ length: 1000 }, (_, i) => formulaCellKey(invoice(i), TOTAL)),
  )
  await keeper.settled()
  const keyed = async (typed: string) => {
    const t = performance.now()
    const cells = take(() => updateBlock(ctx, TOTAL_FORMULA, storedFormula(typed), null))
    await keeper.settled()
    return { cells, landing: performance.now() - t }
  }
  const key = await keyed(`=${P}*${Q}+1`)
  const keyRows = await keyed(`=${P}*${Q}+COUNT(CHILDREN)`)
  await keyed(`=${P}*${Q}`)
  // Ten thousand more cells kept, the formula plain again.
  const bare = await dataHeap()
  keeper.valuesOf(
    kept,
    Array.from({ length: 10_000 }, (_, i) => formulaCellKey(invoice(n - 1 - i), TOTAL)),
  )
  await keeper.settled()
  const cellsMb = ((await dataHeap()) - bare) / 1024 / 1024
  changes.uninstall()
  return { cell, sum, quiet, key, keyRows, first, tagged, bytesPerRow: heap / n, heapMb: heap / 1024 / 1024, cellsMb, grownS }
}

/** The tag list's whole read (`formula-tag-lists.ts`). */
const CARRIERS = 'SELECT b.id, b.rowid, b.content, b.kind FROM blocks b WHERE b.id IN (SELECT block_id FROM block_tags'

describe.skipIf(!process.env['ALEPH_PERF'])('the properties a formula reads meet their targets (pnpm test:perf formula-perf)', () => {
  const results = new Map<number, Measured>()
  for (const n of SIZES) {
    it(`over ${n.toLocaleString('en')} invoices`, async () => {
      const m = await measure(n)
      results.set(n, m)
      const line = (what: string, got: string, target: string) => {
        // Straight to the terminal: the run's console is shown only for a test that fails.
        process.stdout.write(`${n.toLocaleString('en')} invoices, ${what}: ${got} (target ${target})\n`)
      }
      const ran = (t: Took, digits = 2) => `${String(t.runs)} statements, ${t.ms.toFixed(digits)} ms`
      const big = n >= 1_000_000
      line('a digit in a Price a kept Total reads', ran(m.cell), '4, 3 ms')
      line('the same with the SUM over every Total kept', ran(m.sum, 1), big ? '150 ms' : '16 ms')
      line('a write naming nothing a formula reads', ran(m.quiet, 3), '0')
      line('a key in Total’s formula, 1,000 cells kept', `${ran(m.key.cells)}, the column landed in ${m.key.landing.toFixed(0)} ms`, '16 ms, 1,000 ms')
      line(
        'the same, a formula reading each node’s rows',
        `${ran(m.keyRows.cells)}, the column landed in ${m.keyRows.landing.toFixed(0)} ms`,
        '16 ms, 3,000 ms',
      )
      line('the SUM made, its longest hold of the main process', `${m.first.longest.toFixed(1)} ms`, '16 ms')
      line('the SUM made, landed', `${m.first.landing.toFixed(0)} ms`, big ? '8,000 ms' : '1,000 ms')
      line(
        'a node tagged while the list is kept',
        `${ran(m.tagged)} (the slowest of five ${(m.tagged.slowest ?? 0).toFixed(2)} ms), ${String(m.tagged.sources.filter((s) => s.includes(CARRIERS)).length)} whole reads`,
        '3, 16 ms, none',
      )
      line('the heap', `${m.bytesPerRow.toFixed(1)} bytes a row, ${m.heapMb.toFixed(1)} MB`, '68 bytes (25 + 2 × 17 + 9), 100 MB')
      line('the SUM', JSON.stringify(m.first.value), String(m.first.expected))
      line('10,000 cells kept', `${m.cellsMb.toFixed(2)} MB`, '5 MB')
      line('the fixture grown', `${m.grownS.toFixed(1)} s`, 'none')
      // Every line of 2.20 held. The landings of a key in Total's formula are 2.20's for a 100,000-row column, held there and shown at the other sizes.
      const hundredThousand = n === 100_000
      expect(m.first.value).toEqual({ value: { kind: 'number', value: m.first.expected } })
      expect(m.cell.runs).toBeLessThanOrEqual(4)
      expect(m.cell.ms).toBeLessThanOrEqual(3)
      expect(m.sum.ms).toBeLessThanOrEqual(big ? 150 : 16)
      expect(m.quiet.runs).toBe(0)
      expect(m.key.cells.ms).toBeLessThanOrEqual(16)
      expect(m.keyRows.cells.ms).toBeLessThanOrEqual(16)
      expect(m.key.landing).toBeLessThanOrEqual(hundredThousand ? 1000 : Infinity)
      expect(m.keyRows.landing).toBeLessThanOrEqual(hundredThousand ? 3000 : Infinity)
      expect(m.first.longest).toBeLessThanOrEqual(16)
      expect(m.first.landing).toBeLessThanOrEqual(big ? 8000 : 1000)
      expect(m.tagged.runs).toBeLessThanOrEqual(3)
      // The slowest of the five, the first, which nothing has warmed: a node tagged never holds the main process a frame.
      expect(m.tagged.slowest).toBeLessThanOrEqual(16)
      expect(m.tagged.sources.some((s) => s.includes(CARRIERS))).toBe(false)
      expect(m.bytesPerRow).toBeLessThanOrEqual(68)
      expect(m.heapMb).toBeLessThanOrEqual(100)
      expect(m.cellsMb).toBeLessThanOrEqual(5)
    }, 1_800_000)
  }

  it('runs as many statements for the same writes at every size', () => {
    const counts = [...results.values()].map((m) => [m.cell.runs, m.sum.runs, m.quiet.runs, m.tagged.runs, m.key.cells.runs])
    expect(counts.length).toBe(SIZES.length)
    for (const count of counts) expect(count).toEqual(counts[0])
  })
})

const READ_SIZES = (process.env['ALEPH_PERF_FORMULA_READ_SIZES'] ?? '100000').split(',').map(Number)

/** One snapshot's computed values: the main process's slices, the longest turn of its loop, their statements, the values' message to the thread, the write, and a node's Total as written. */
interface SnapshotRun {
  valuesMs: number
  longest: number
  runs: number
  /** `runs` with the landing's read of a batch's rows counted once: the statements no slice's timing moves. */
  fixedRuns: number
  messageMs: number
  writeMs: number
  sample: unknown
}

interface Reads {
  /** `formula_fields` for THIS in Invoice 0's Price value, and for a link to Invoices, its first 200 rows read. */
  fieldsThis: Took
  fieldsList: Took
  /**
   * The snapshot, null past its limit: the build's statement, the thread's
   * reads for the first one, then the first since the launch and the one
   * after a digit typed in the middle invoice's Price.
   */
  snapshot: { holders: number; buildMs: number; buildRuns: number; threadMs: number; first: SnapshotRun; next: SnapshotRun; typed: unknown } | null
  /** `read_node` of an invoice through the MCP. */
  readNode: Took
}

/** The fastest of five of an act that awaits, its statements the most any run made. */
async function bestAsync(act: () => Promise<unknown>): Promise<Took> {
  const runs: Took[] = []
  for (let k = 0; k < 5; k++) {
    const t0 = performance.now()
    const c = await countedAsync(db, act)
    runs.push({ runs: c.runs, ms: performance.now() - t0, sources: c.sources, changed: [] })
  }
  const fastest = runs.reduce((a, b) => (b.ms < a.ms ? b : a))
  return { ...fastest, runs: Math.max(...runs.map((r) => r.runs)), slowest: Math.max(...runs.map((r) => r.ms)) }
}

const MORE_TAGS = 300

/**
 * `count` tags beside #invoice, made as a session makes them, each on a row
 * of its own under Home and binding Batch, a property no invoice has; two in
 * three extend the tag before them, in chains of three.
 */
function moreTags(ctx: Ctx, count: number): void {
  if (count === 0) return
  const batch = createPropertyDefinition(ctx, 'Batch', 'free', false).id
  const kinds = createBlock(ctx, 'Kinds', null, HOME, 'zy').block.id
  for (let i = 0; i < count; i++) {
    const name = `kind${String(i)}`
    addTag(ctx, createBlock(ctx, `A row of kind ${String(i)}`, null, kinds, `k${String(i).padStart(4, '0')}`).block.id, name)
    addTagProperty(ctx, name, batch)
    if (i % 3 !== 0) setTagExtends(ctx, liveTagIdOf(db, name) ?? '', [`kind${String(i - 1)}`])
  }
}

/** The reads steps 9 and 10 added, over `n` invoices, with `tags` tags beside #invoice. */
async function measureReads(n: number, tags = 0): Promise<Reads> {
  const ctx: Ctx = { db, requestOrgSync: () => {} }
  moreTags(ctx, tags)
  grow(n - 1)
  const { keeper, readAhead } = keeperAhead()
  const kept: Ctx = { ...ctx, formulas: keeper }
  const changes = new ChangeSets(db)
  changes.install()
  keeper.open(kept)
  await keeper.settled()
  // THIS in a formula value: Invoice 0's Price value block, read as the value's own node; a list: Invoices' rows.
  const fieldsThis = await bestAsync(() => formulaFieldCandidates(kept, id(30), 'this', ''))
  const formulaRow = createBlock(ctx, '=', null, HOME, 'zz').block.id
  setBlockKind(ctx, formulaRow, FORMULA_KIND)
  const list: Exclude<FormulaFieldOf, string> = { link: LIST }
  const fieldsList = await bestAsync(() => formulaFieldCandidates(kept, formulaRow, list, ''))
  const readNode = await bestAsync(() => runTool(kept, 'Claude', 'read_node', { id: invoice(Math.floor(n / 2)) }))
  const blocks = db.prepare('SELECT COUNT(*) FROM blocks').pluck().get() as number
  if (blocks > SNAPSHOT_MAX_BLOCKS) return { fieldsThis, fieldsList, snapshot: null, readNode }
  keeper.take(kept, { ...(changes.drain() ?? { blocks: [], places: [], lists: [] }), results: [] })
  // Every block a node of the snapshot, as a workspace under the limit writes them all; each snapshot its own nodes, which the write fills.
  // Made when it is read and let go after: the snapshot is the thread's, and its 300,000 nodes on this heap lengthen the main process's collections.
  const snapshotOf = (): GraphSnapshot => {
    const nodes: GraphSnapshot['nodes'] = {}
    for (const blockId of db.prepare('SELECT id FROM blocks').pluck().all() as string[]) nodes[blockId] = { title: '', created: 0, updated: 0 }
    return {
      version: 1,
      writtenAt: 0,
      orgSha256: '',
      resultsSha256: '',
      roots: { home: HOME, library: '', calendar: '', tags: '', pinned: [] },
      days: {},
      tags: {},
      fields: {},
      nodes,
    }
  }
  await letGo()
  // The build's statement, on the snapshot's thread: the fastest of three.
  let buildMs = Infinity
  let built = counted(db, () => computedFieldsOf(db, snapshotOf()))
  for (let k = 0; k < 3; k++) {
    const snapshot = snapshotOf()
    const t0 = performance.now()
    built = counted(db, () => computedFieldsOf(db, snapshot))
    buildMs = Math.min(buildMs, performance.now() - t0)
  }
  const fields = built.result
  const holders = fields.reduce((sum, f) => sum + f.holders.length, 0)
  // The main process is asked by the nodes' rowids: their ids stay with the build.
  const asks = computedAsks(fields)
  const reads = new ComputedReads()
  // The values' message as the main process posts it to the snapshot's thread: the copy the post makes is the main process's work.
  const channel = new MessageChannel()
  channel.port2.on('message', () => {})
  // The keeper's landing of the columns reads its rows a batch at a time, in 8 ms slices that the clock ends, and a slice
  // ended inside a batch leaves the batch's rest to a read of its own: that read's count moves with the time the slices
  // take (1,581 to 1,584 on a quiet Mac, 1,643 on a busy one). The landing is counted apart, its most-run statement once.
  let repeats = 0
  const land = keeper.fieldsAcross.bind(keeper)
  keeper.fieldsAcross = async (...args) => {
    const landed = await countedAsync(db, () => land(...args))
    const each = new Map<string, number>()
    for (const sql of landed.sources) each.set(sql, (each.get(sql) ?? 0) + 1)
    repeats = Math.max(1, ...each.values()) - 1
    return landed.result
  }
  /** One snapshot's values and its write, the longest turn of the main process's loop watched; `of` the node whose Total is read back. */
  const run = async (of: string): Promise<SnapshotRun> => {
    await letGo()
    await letGo()
    repeats = 0
    const delay = monitorEventLoopDelay({ resolution: 1 })
    delay.enable()
    const t0 = performance.now()
    const c = await countedAsync(db, () => reads.values(kept, asks))
    const valuesMs = performance.now() - t0
    if (c.result === null) throw new Error('the slices stopped')
    const t1 = performance.now()
    channel.port1.postMessage({ type: 'write', computed: [...c.result] })
    const messageMs = performance.now() - t1
    delay.disable()
    // The thread's snapshot, built long before its write: what making it here leaves is collected first.
    const snapshot = snapshotOf()
    await letGo()
    const t2 = performance.now()
    const written = withComputed(snapshot, fields, c.result)
    const writeMs = performance.now() - t2
    const sample = written.nodes[of]?.fields?.find((f) => f.field === TOTAL)?.values
    return { valuesMs, longest: Math.max(delay.max / 1e6, messageMs), runs: c.runs, fixedRuns: c.runs - repeats, messageMs, writeMs, sample }
  }
  // The first snapshot since the launch: the thread's reads done before, as the first describe's, their garbage the thread's.
  const threadMs = readAhead()
  const first = await run(invoice(7))
  // A digit typed in the middle invoice's Price, its change set taken, and the snapshot the save asks for.
  const middle = invoice(Math.floor(n / 2))
  updateBlock(ctx, priceOf(middle), '50', null)
  keeper.take(kept, { ...(changes.drain() ?? { blocks: [], places: [], lists: [] }), results: [] })
  const next = await run(middle)
  const typed = [String(50 * (1 + (Math.floor(n / 2) % 5)))]
  channel.port1.close()
  changes.uninstall()
  return { fieldsThis, fieldsList, snapshot: { holders, buildMs, buildRuns: built.runs, threadMs, first, next, typed }, readNode }
}

describe.skipIf(!process.env['ALEPH_PERF'])('the reads of a property set by a formula meet their targets (pnpm test:perf formula-perf)', () => {
  const results = new Map<number, Reads>()
  /** A node added: the build's statement, the main process's slices, the values' message and the write together. */
  const perNode = (m: Reads, r: SnapshotRun | undefined) =>
    m.snapshot === null || r === undefined ? 0 : ((m.snapshot.buildMs + r.valuesMs + r.messageMs + r.writeMs) * 1000) / m.snapshot.holders
  /** Each line of `m`, printed under `over`, and held to its target. */
  const held = (n: number, over: string, m: Reads) => {
    const line = (what: string, got: string, target: string) => {
      process.stdout.write(`${over}, ${what}: ${got} (target ${target})\n`)
    }
    const ran = (t: Took) => `${String(t.runs)} statements, ${t.ms.toFixed(2)} ms (the slowest of five ${(t.slowest ?? 0).toFixed(2)} ms)`
    line('formula_fields, THIS in a formula value', ran(m.fieldsThis), '3 statements')
    line('formula_fields, a list’s first 200 rows', ran(m.fieldsList), '10 ms')
    line('read_node of an invoice', ran(m.readNode), 'the same statements at every size')
    // Grown invoice 7's Total: its Price 7 % 97, its Qty 1 + 7 % 5.
    const seven = [String((7 % 97) * (1 + (7 % 5)))]
    const snap = m.snapshot
    if (snap !== null) {
      line(
        'the snapshot, the build’s statement',
        `${String(snap.buildRuns)} statement, ${snap.buildMs.toFixed(1)} ms for ${snap.holders.toLocaleString('en')} holders`,
        'on the thread',
      )
      line('the first snapshot, the thread’s reads of the carriers and the two stored columns', `${snap.threadMs.toFixed(1)} ms`, 'on the thread')
      for (const [what, r] of [
        ['the first snapshot', snap.first],
        ['the snapshot after a digit typed', snap.next],
      ] as const) {
        line(
          `${what}, the main process’s slices`,
          `${String(r.runs)} statements, ${r.valuesMs.toFixed(1)} ms, the longest turn ${r.longest.toFixed(1)} ms`,
          '16 ms a turn',
        )
        line(`${what}, the values’ message to the thread`, `${r.messageMs.toFixed(1)} ms`, '16 ms a turn')
        line(`${what}, the write`, `${r.writeMs.toFixed(1)} ms`, 'on the thread')
        line(`${what}, a node added`, `${perNode(m, r).toFixed(2)} µs`, '3 µs')
      }
    }
    // Past the snapshot's limit no snapshot is built, and its lines hold at the sizes that build one.
    expect(snap?.first.sample ?? seven).toEqual(seven)
    expect(snap?.next.sample ?? []).toEqual(snap?.typed ?? [])
    expect(snap?.holders ?? n).toBe(n)
    expect(snap?.buildRuns ?? 1).toBe(1)
    expect(snap?.first.longest ?? 0).toBeLessThanOrEqual(16)
    expect(snap?.next.longest ?? 0).toBeLessThanOrEqual(16)
    expect(perNode(m, snap?.first)).toBeLessThanOrEqual(3)
    expect(perNode(m, snap?.next)).toBeLessThanOrEqual(3)
    expect(m.fieldsList.ms).toBeLessThanOrEqual(10)
  }
  for (const n of READ_SIZES) {
    it(`over ${n.toLocaleString('en')} invoices`, async () => {
      const m = await measureReads(n)
      results.set(n, m)
      held(n, `${n.toLocaleString('en')} invoices`, m)
      expect(m.fieldsThis.runs).toBeLessThanOrEqual(3)
    }, 1_800_000)
  }

  // Backlog #1526. The case reads the first size's counts when that size ran before it, and holds its own lines alone otherwise.
  const tagged = READ_SIZES[0] ?? 100_000
  it(`over ${tagged.toLocaleString('en')} invoices with ${String(MORE_TAGS)} tags beside #invoice, in the statements and the time they take with one`, async () => {
    const m = await measureReads(tagged, MORE_TAGS)
    held(tagged, `${tagged.toLocaleString('en')} invoices and ${String(MORE_TAGS)} tags`, m)
    const plain = results.get(tagged) ?? m
    expect(db.prepare('SELECT COUNT(*) FROM tag_lineage WHERE depth = 0').pluck().get()).toBe(MORE_TAGS + 1)
    // THIS in well under a frame: 0.16 ms with one tag, 35 ms with 300 while the lineage was two views.
    expect(m.fieldsThis.ms).toBeLessThanOrEqual(1)
    expect(m.fieldsThis.runs).toBeLessThanOrEqual(3)
    expect(m.fieldsThis.runs).toBe(plain.fieldsThis.runs)
    expect(m.fieldsList.runs).toBe(plain.fieldsList.runs)
    // One statement more than with #invoice alone: the Required properties its tags get through an Extends link, read once a workspace has a link.
    expect(m.readNode.runs).toBeLessThanOrEqual(plain.readNode.runs + 1)
    // The first snapshot's statements with the landing's batch read counted once, a count its slices' timing can't move.
    expect(m.snapshot?.first.fixedRuns).toBe(plain.snapshot?.first.fixedRuns)
    expect(m.snapshot?.next.runs).toBe(plain.snapshot?.next.runs)
  }, 1_800_000)

  it('runs as many statements for the same reads at every size', () => {
    const counts = [...results.values()].map((m) => [m.fieldsThis.runs, m.fieldsList.runs, m.readNode.runs])
    expect(counts.length).toBe(READ_SIZES.length)
    for (const count of counts) expect(count).toEqual(counts[0])
  })
})
