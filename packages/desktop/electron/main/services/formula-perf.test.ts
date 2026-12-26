// The formulas' keeper against the targets of FX2's 2.4
// (docs/plans/fx2-formula-rows.md, `formula-kept.ts`), in a workspace of
// 100,000 blocks and in one of 1,000,000, each holding a list of 1,000 number
// rows and one list of the rest, with a SUM over each:
//
// - a write that names nothing a formula reads runs no statement, under 0.1 ms;
// - a digit typed in a number the SUM over 1,000 rows reads: 3 statements or
//   fewer, 2 ms or less;
// - the same in the long list: 16 ms or less at 100,000 rows, 150 ms or less
//   at 1,000,000;
// - the first build holds the main process no longer than 16 ms at a time but
//   for the long SUM's own evaluation, the long list read off it;
// - the keeper's heap, 64 bytes a row read or less, 100 MB or less;
// - the same formulas run as many statements at both sizes.
//
// And the formula picker's against FX3's 2.14
// (docs/plans/fx3-picking-and-pointing.md, `formula-candidates.ts`), in a
// workspace of the same sizes, half its blocks holding one word:
//
// - the candidates for that word, 25 ms or less, the picker search's
//   statements plus 16 or fewer, as many outside the search's walk at both
//   sizes; where a number is taken at a million blocks, 40 ms or less until
//   S5's near rows stop reading the whole dictionary (#1504);
// - with nothing typed, the rows beside the formula and then the workspace's
//   named formulas, 20 of 50, among 1,000 formulas with no name (backlog
//   #1513): 25 ms or less, as many statements at both sizes;
// - pointing's fits for one node, 3 statements or fewer, 1 ms or less;
// - the preview of a sum over 5,000 rows the keeper doesn't keep, 10 ms or
//   less; over a longer list, 1 statement, under 1 ms, refused;
// - who reads a formula, along a chain of 1,000, no statement, 2 ms or less;
// - the keeper unchanged after 1,000 previews.
//
// And the cells of the formulas in sentences against FX5's 2.14
// (docs/plans/fx5-formulas-in-a-sentence.md, `formula-inline.ts`), in a
// workspace of the same sizes holding 10,000 sentences, each with one formula
// reading a number row of its own:
//
// - the facts of 1,000 such rows, first read: 2 statements, 30 ms or less;
//   read again, no statement, 3 ms or less;
// - one row holding 20 formulas, its first values: 2 ms or less;
// - a digit typed in a number one sentence reads, among the 10,000 cells
//   kept: 1 ms or less in the keeper;
// - a write that names nothing a formula reads: no statement; a write to a
//   row with cells: one, its text;
// - 600 bytes a cell or less, 6 MB for the 10,000;
// - as many statements at both sizes.
//
// And the snapshot's read of all 10,000 (step 6, sliced in step 13): its
// statements and its time printed, each turn of the main process's loop 16 ms
// or less.
//
// On demand, with the perf suite: ALEPH_PERF=1 (pnpm test:perf formula-perf),
// on the Mac, never while EA15's measuring lock is held. `ALEPH_PERF_FORMULA_SIZES`
// sets the sizes, by default 100000,1000000; the larger takes about a minute to grow.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import type { Database } from 'better-sqlite3'
import { FORMULA_KIND, inlineCellKey, type FormulaSlotShape } from '@aleph/shared'
import { HOME, PROJECT, SOURCE, storedFormula } from '../../../test-support/writer-workspace.js'
import { counted, countedAsync } from '../../../test-support/counted.js'
import { dataHeap } from '../../../test-support/data-heap.js'
import { letGo } from '../../../test-support/let-go.js'
import { ChangeSets } from '../change-sets.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { createBlock, setBlockNote, updateBlock } from './block-edits.js'
import type { Ctx } from './context.js'
import { searchBlocks } from './block-search.js'
import { formulaCandidates, formulaFits } from './formula-candidates.js'
import { FormulaKeeper } from './formula-kept.js'
import type { ListColumns } from './formula-columns.js'
import { readListColumns } from './formula-world.js'
import { inlineValues } from '../org-sync/snapshot-inline.js'
import { setBlockKind } from './search.js'

const SIZES = (process.env['ALEPH_PERF_FORMULA_SIZES'] ?? '100000,1000000').split(',').map(Number)
const SHORT = 1_000

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-formula-perf-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** The number a grown row holds. */
const NUMBER_ROW = 'CAST(i % 97 AS TEXT)'
/** Every other row the words "Order" and a number, the rest a number. */
const ORDER_ROW = "CASE WHEN i % 2 = 0 THEN 'Order ' || (i % 97) ELSE CAST(i % 97 AS TEXT) END"

/** `n` rows under `parent`, each `prefix`'s, holding `content`, written straight into the index in one statement each table. */
function grow(parent: string, prefix: string, n: number, content: string = NUMBER_ROW): void {
  const rows = `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${String(n - 1)})`
  db.transaction(() => {
    db.exec(
      `${rows} INSERT INTO blocks (id, content, created_at, updated_at) SELECT printf('${prefix}000000-0000-4000-a000-%012d', i), ${content}, 0, 0 FROM n`,
    )
    db.exec(
      `${rows} INSERT INTO placements (id, block_id, parent_id, position, created_at) ` +
        `SELECT printf('${prefix}100000-0000-4000-a000-%012d', i), printf('${prefix}000000-0000-4000-a000-%012d', i), '${parent}', printf('a%08d', i), 0 FROM n`,
    )
  })()
}

const rowId = (prefix: string, i: number) => `${prefix}000000-0000-4000-a000-${String(i).padStart(12, '0')}`

interface Measured {
  quiet: { runs: number; ms: number }
  short: { runs: number; ms: number }
  long: { runs: number; ms: number }
  open: { runs: number; longest: number }
  bytesPerRow: number
  heapMb: number
}

/** The workspace grown to `blocks`, its two SUMs kept, and each target measured. */
async function measure(blocks: number): Promise<Measured> {
  const ctx: Ctx = { db, requestOrgSync: () => {} }
  const short = createBlock(ctx, 'Short', null, HOME, 'zx').block.id
  const long = createBlock(ctx, 'Long', null, HOME, 'zy').block.id
  const longRows = blocks - SHORT
  grow(short, 'b1', SHORT)
  grow(long, 'b2', longRows)
  for (const [at, list] of [short, long].entries()) {
    const sum = createBlock(ctx, '', null, HOME, `zz${String(at)}`).block.id
    setBlockKind(ctx, sum, FORMULA_KIND)
    updateBlock(ctx, sum, storedFormula(`=SUM([[id:${list}][List]])`), null)
  }
  const changes = new ChangeSets(db)
  changes.install()
  const before = await dataHeap(1)
  // The long list read whole on a thread: read here before the open, so the main side's work is the keeper's alone.
  let read: ListColumns | null = null
  const keeper = new FormulaKeeper({
    wholeRows: async () => {
      await new Promise((resolve) => setImmediate(resolve))
      const columns = read
      read = null
      return { columns }
    },
  })
  const kept: Ctx = { ...ctx, formulas: keeper }
  read = readListColumns(db, long, '.')
  const delay = monitorEventLoopDelay({ resolution: 1 })
  delay.enable()
  const opened = counted(db, () => {
    keeper.open(kept)
  })
  await keeper.settled()
  delay.disable()
  const heap = (await dataHeap(1)) - before
  const take = (write: () => void) => {
    write()
    const body = changes.drain() ?? { blocks: [], places: [], lists: [] }
    const t0 = performance.now()
    const taken = counted(db, () => keeper.take(kept, { ...body, results: [] }))
    return { runs: taken.runs, ms: performance.now() - t0 }
  }
  /** The best of five, warm. */
  const best = (write: (n: number) => void) => {
    const runs = [0, 1, 2, 3, 4].map((n) =>
      take(() => {
        write(n)
      }),
    )
    return { runs: Math.max(...runs.map((r) => r.runs)), ms: Math.min(...runs.map((r) => r.ms)) }
  }
  const measured: Measured = {
    quiet: best((n) => setBlockNote(ctx, PROJECT, `A note ${String(n)}`)),
    short: best((n) => updateBlock(ctx, rowId('b1', SHORT / 2), String(13 + n), null)),
    long: best((n) => updateBlock(ctx, rowId('b2', Math.floor(longRows / 2)), String(13 + n), null)),
    open: { runs: opened.runs, longest: delay.max / 1e6 },
    bytesPerRow: heap / blocks,
    heapMb: heap / 1024 / 1024,
  }
  changes.uninstall()
  return measured
}

describe.skipIf(!process.env['ALEPH_PERF'])('the formulas’ keeper meets its targets (pnpm test:perf formula-perf)', () => {
  const results = new Map<number, Measured>()
  for (const blocks of SIZES) {
    it(`at ${blocks.toLocaleString('en')} blocks`, async () => {
      const m = await measure(blocks)
      results.set(blocks, m)
      const line = (what: string, value: string, target: string) => {
        // Straight to the terminal: the run's console is shown only for a test that fails.
        process.stdout.write(`${blocks.toLocaleString('en')} blocks, ${what}: ${value} (target ${target})\n`)
      }
      line('a write naming nothing a formula reads', `${String(m.quiet.runs)} statements, ${m.quiet.ms.toFixed(3)} ms`, '0, 0.1 ms')
      line(`a digit in a SUM over ${SHORT.toLocaleString('en')} rows`, `${String(m.short.runs)} statements, ${m.short.ms.toFixed(2)} ms`, '3, 2 ms')
      const longTarget = blocks >= 1_000_000 ? 150 : 16
      line(
        `a digit in a SUM over ${(blocks - SHORT).toLocaleString('en')} rows`,
        `${String(m.long.runs)} statements, ${m.long.ms.toFixed(1)} ms`,
        `${String(longTarget)} ms`,
      )
      line(
        'the first build, its longest hold of the main process',
        `${m.open.longest.toFixed(1)} ms`,
        `16 ms but the long SUM's evaluation, ${m.long.ms.toFixed(1)} ms`,
      )
      line('the keeper’s heap', `${m.bytesPerRow.toFixed(0)} bytes a row, ${m.heapMb.toFixed(1)} MB`, '64 bytes, 100 MB')
      expect(m.quiet.runs).toBe(0)
      expect(m.quiet.ms).toBeLessThan(0.1)
      expect(m.short.runs).toBeLessThanOrEqual(3)
      expect(m.short.ms).toBeLessThanOrEqual(2)
      expect(m.long.ms).toBeLessThanOrEqual(longTarget)
      expect(m.open.longest).toBeLessThanOrEqual(16 + m.long.ms)
      expect(m.bytesPerRow).toBeLessThanOrEqual(64)
      expect(m.heapMb).toBeLessThanOrEqual(100)
    }, 600_000)
  }

  it('runs as many statements for the same formulas at every size', () => {
    const counts = [...results.values()].map((m) => [m.quiet.runs, m.short.runs, m.long.runs, m.open.runs])
    expect(counts.length).toBe(SIZES.length)
    for (const count of counts) expect(count).toEqual(counts[0])
  })
})

/** A measure's statements and its fastest time of five, warm. */
interface Timed {
  runs: number
  /** Its statements but the walk's pages and their filter, which read until a page fills. */
  outside: number
  ms: number
}

/** The picker search's walk: its pages, and the filter of each page's rows. */
const WALKS = /ORDER BY b\.updated_at DESC, b\.rowid DESC LIMIT 200|^SELECT b\.id FROM blocks b WHERE b\.id IN \(SELECT value FROM json_each\(\?\)\) AND NOT/

function timed(act: () => unknown): Timed {
  act()
  let best: Timed = { runs: 0, outside: 0, ms: Infinity }
  for (let n = 0; n < 5; n++) {
    const t0 = performance.now()
    const run = counted(db, act)
    const ms = performance.now() - t0
    if (ms < best.ms) best = { runs: run.runs, outside: run.sources.filter((src) => !WALKS.test(src.trim())).length, ms }
  }
  return best
}

async function timedAsync(act: () => Promise<unknown>): Promise<Timed> {
  await act()
  let best: Timed = { runs: 0, outside: 0, ms: Infinity }
  for (let n = 0; n < 5; n++) {
    let answer: Promise<unknown> = Promise.resolve()
    const t0 = performance.now()
    const run = counted(db, () => {
      answer = act()
    })
    await answer
    const ms = performance.now() - t0
    if (ms < best.ms) best = { runs: run.runs, outside: run.runs, ms }
  }
  return best
}

const NUMBER: FormulaSlotShape = { shape: 'value', takes: 'number' }
const EITHER: FormulaSlotShape = { shape: 'either', takes: 'number' }
const ANY: FormulaSlotShape = { shape: 'value', takes: 'any' }
const MID = 5_000
const CHAIN = 1_000
const NAMED = 50

interface Picked {
  anyWord: Timed
  numberWord: Timed
  eitherWord: Timed
  parentWord: Timed
  /** With nothing typed: the rows beside the formula, then the named formulas (backlog #1513). */
  empty: Timed
  /** How many named formulas the list with nothing typed holds. */
  named: number
  /** The picker search alone, for the same words in the same places. */
  search: { anyWord: Timed; numberWord: Timed; eitherWord: Timed; parentWord: Timed }
  fits: Timed
  preview: Timed
  tooLong: Timed
  dependents: Timed
  chain: number
  kept: { before: string; after: string; heapKb: number }
}

/**
 * The workspace grown to `blocks`: Groceries with 1,000 number rows, Mid with
 * 5,000, and Long with the rest, every other one "Order" and a number; a chain
 * of 1,000 formulas with no name, each reading the one before; 50 named
 * formulas; a formula being edited.
 */
async function pick(blocks: number): Promise<Picked> {
  const ctx: Ctx = { db, requestOrgSync: () => {} }
  const groceries = createBlock(ctx, 'Groceries', null, HOME, 'zx').block.id
  const mid = createBlock(ctx, 'Mid', null, HOME, 'zy').block.id
  const long = createBlock(ctx, 'Long', null, HOME, 'zz').block.id
  grow(groceries, 'c1', SHORT)
  grow(mid, 'c2', MID)
  grow(long, 'c3', blocks - SHORT - MID, ORDER_ROW)
  let before = ''
  const links: string[] = []
  for (let n = 0; n < CHAIN; n++) {
    const id = createBlock(ctx, '', null, PROJECT, `c${String(n).padStart(5, '0')}`).block.id
    setBlockKind(ctx, id, FORMULA_KIND)
    updateBlock(ctx, id, storedFormula(before === '' ? '=1' : `=[[id:${before}][Step]]+1`), null)
    links.push(id)
    before = id
  }
  const named = new Set<string>()
  for (let n = 0; n < NAMED; n++) {
    const id = createBlock(ctx, '', null, PROJECT, `v${String(n).padStart(5, '0')}`).block.id
    setBlockKind(ctx, id, FORMULA_KIND)
    updateBlock(ctx, id, storedFormula(`Var${String(n)} =${String(n)}`), null)
    named.add(id)
  }
  const self = createBlock(ctx, '', null, HOME, 'zzz').block.id
  setBlockKind(ctx, self, FORMULA_KIND)
  updateBlock(ctx, self, storedFormula('=1+'), null)
  const keeper = new FormulaKeeper()
  const kept: Ctx = { ...ctx, formulas: keeper }
  keeper.open(kept)
  await keeper.settled()
  const first = links[0] ?? ''
  const sizes = JSON.stringify(keeper.sizes())
  const heap = await dataHeap(1)
  for (let n = 0; n < 1_000; n++) {
    await keeper.preview(kept, self, n % 2 === 0 ? `SUM([[id:${groceries}][Groceries]])` : `[[id:${before}][Step]]*2`)
    if (n % 100 === 99) await letGo()
  }
  const heapKb = ((await dataHeap(1)) - heap) / 1024
  return {
    anyWord: timed(() => formulaCandidates(kept, self, 'order', ANY)),
    numberWord: timed(() => formulaCandidates(kept, self, 'order', NUMBER)),
    eitherWord: timed(() => formulaCandidates(kept, self, 'order', EITHER)),
    parentWord: timed(() => formulaCandidates(kept, self, 'groceries', NUMBER)),
    empty: timed(() => formulaCandidates(kept, self, '', NUMBER)),
    named: formulaCandidates(kept, self, '', NUMBER).filter((c) => named.has(c.id)).length,
    search: {
      anyWord: timed(() => searchBlocks(kept, 'order', ANY)),
      numberWord: timed(() => searchBlocks(kept, 'order', NUMBER)),
      eitherWord: timed(() => searchBlocks(kept, 'order', EITHER)),
      parentWord: timed(() => searchBlocks(kept, 'groceries', NUMBER)),
    },
    fits: timed(() => formulaFits(kept, self, NUMBER, [groceries])),
    preview: await timedAsync(() => keeper.preview(kept, self, `SUM([[id:${mid}][Mid]])`)),
    tooLong: await timedAsync(() => keeper.preview(kept, self, `SUM([[id:${long}][Long]])`)),
    dependents: timed(() => keeper.dependentsOf(first)),
    chain: keeper.dependentsOf(first).size,
    kept: { before: sizes, after: JSON.stringify(keeper.sizes()), heapKb },
  }
}

describe.skipIf(!process.env['ALEPH_PERF'])('the formula picker meets its targets (pnpm test:perf formula-perf)', () => {
  const results = new Map<number, Picked>()
  for (const blocks of SIZES) {
    it(`at ${blocks.toLocaleString('en')} blocks`, async () => {
      const m = await pick(blocks)
      results.set(blocks, m)
      const line = (what: string, t: Timed, target: string) => {
        const outside = t.outside === t.runs ? '' : `, ${String(t.outside)} outside the walk`
        process.stdout.write(
          `${blocks.toLocaleString('en')} blocks, ${what}: ${String(t.runs)} statements${outside}, ${t.ms.toFixed(2)} ms (target ${target})\n`,
        )
      }
      const words = [
        ['the candidates for a word half the blocks hold, any value', 'anyWord'],
        ['the same, where a number is taken and none of its rows is one', 'numberWord'],
        ['the same, in a SUM’s argument, where a number or a list is taken and none of its rows is one', 'eitherWord'],
        ['the candidates for a list’s name, where a number is taken', 'parentWord'],
      ] as const
      // A dense word where a number is taken, at a million blocks: S5's near
      // rows read the whole dictionary (`wordsHolding`, 18.6 ms), a cost every
      // search shares, filed as macedotavares/aleph-backlog#1504. Until it
      // lands the line's ceiling is 40 ms (measured 33); every other line keeps 25.
      const ceilingMs = (key: (typeof words)[number][1]): number => (blocks >= 1_000_000 && (key === 'numberWord' || key === 'eitherWord') ? 40 : 25)
      for (const [what, key] of words) {
        line(what, m[key], `${String(ceilingMs(key))} ms, the search's ${String(m.search[key].runs)} statements plus 16`)
        line(`${what}: the search alone`, m.search[key], 'its own')
      }
      line('the candidates with nothing typed: the rows beside, then the named formulas', m.empty, '25 ms')
      line('pointing’s fits for one node', m.fits, '3, 1 ms')
      line(`a preview of a sum over ${MID.toLocaleString('en')} rows not kept`, m.preview, '10 ms')
      line(`a preview of a sum over ${(blocks - SHORT - MID).toLocaleString('en')} rows not kept`, m.tooLong, '1, 1 ms')
      line(`who reads a formula, along a chain of ${CHAIN.toLocaleString('en')}`, m.dependents, '0, 2 ms')
      process.stdout.write(
        `${blocks.toLocaleString('en')} blocks, the keeper after 1,000 previews: ${m.kept.after} (before ${m.kept.before}), heap ${m.kept.heapKb.toFixed(0)} KB\n`,
      )
      expect(m.chain).toBe(CHAIN - 1)
      for (const [, key] of words) {
        expect(m[key].ms).toBeLessThanOrEqual(ceilingMs(key))
        expect(m[key].runs - m.search[key].runs).toBeLessThanOrEqual(16)
      }
      expect(m.named).toBe(20)
      expect(m.empty.ms).toBeLessThanOrEqual(25)
      expect(m.fits.runs).toBeLessThanOrEqual(3)
      expect(m.fits.ms).toBeLessThanOrEqual(1)
      expect(m.preview.ms).toBeLessThanOrEqual(10)
      expect(m.tooLong.runs).toBe(1)
      expect(m.tooLong.ms).toBeLessThan(1)
      expect(m.dependents.runs).toBe(0)
      expect(m.dependents.ms).toBeLessThanOrEqual(2)
      expect(m.kept.after).toBe(m.kept.before)
      expect(m.kept.heapKb).toBeLessThan(1024)
    }, 900_000)
  }

  it('runs as many statements outside the search’s walk at every size', () => {
    const counts = [...results.values()].map((m) =>
      [m.anyWord, m.numberWord, m.eitherWord, m.parentWord, m.empty, m.fits, m.preview, m.tooLong].map((t) => t.outside),
    )
    expect(counts.length).toBe(SIZES.length)
    for (const count of counts) expect(count).toEqual(counts[0])
  })
})

const CELLS = 10_000
const BATCH = 1_000
const TWENTY = 20

interface Sentenced {
  first: { runs: number; ms: number }
  again: { runs: number; ms: number }
  twenty: { runs: number; ms: number }
  digit: { runs: number; ms: number }
  quiet: { runs: number; ms: number }
  own: { runs: number; ms: number }
  /** The snapshot's read of every sentence in slices (steps 6 and 13): by a keeper that holds no cell yet, and by this one; the longest turn of the loop. */
  snapshotFirst: { runs: number; ms: number; longest: number }
  snapshotAgain: { runs: number; ms: number; longest: number }
  cells: number
  bytesPerCell: number
  heapMb: number
}

/**
 * The workspace grown to `blocks`: Numbers with a number row for each
 * sentence and for each formula of the rows of 20, Lines with 10,000
 * sentences, each reading its own number, five rows of 20 formulas, and Long
 * with the rest. Each target measured.
 */
async function sentenced(blocks: number): Promise<Sentenced> {
  const ctx: Ctx = { db, requestOrgSync: () => {} }
  const numbers = createBlock(ctx, 'Numbers', null, HOME, 'zx').block.id
  const lines = createBlock(ctx, 'Lines', null, HOME, 'zy').block.id
  const long = createBlock(ctx, 'Long', null, HOME, 'zz').block.id
  grow(numbers, 'd1', CELLS + 5 * TWENTY)
  grow(lines, 'd2', CELLS, "'Line ' || i || ' holds {=[[id:' || printf('d1000000-0000-4000-a000-%012d', i) || '][n]]*2} of it'")
  grow(long, 'd3', blocks - 2 * CELLS)
  // Written straight into the index, as a load writes a heading.
  const twenties = [0, 1, 2, 3, 4].map((k) => {
    const row = createBlock(ctx, '', null, HOME, `zw${String(k)}`).block.id
    const formulas = Array.from({ length: TWENTY }, (_, j) => `{=[[id:${rowId('d1', CELLS + k * TWENTY + j)}][n]]+${String(j)}}`)
    db.prepare('UPDATE blocks SET content = ? WHERE id = ?').run(`Twenty: ${formulas.join(' and ')}`, row)
    return row
  })
  const changes = new ChangeSets(db)
  changes.install()
  const keeper = new FormulaKeeper()
  const kept: Ctx = { ...ctx, formulas: keeper }
  keeper.open(kept)
  await keeper.settled()
  /** Rows as a list's read brings them. */
  const rowsOf = (ids: readonly string[]) =>
    db.prepare('SELECT id, content FROM blocks WHERE id IN (SELECT value FROM json_each(?)) ORDER BY rowid').all(JSON.stringify(ids)) as Array<{
      id: string
      content: string
    }>
  const facts = (ids: readonly string[]) => {
    const rows = rowsOf(ids)
    const t0 = performance.now()
    const got = counted(db, () => keeper.inlineFacts(kept, rows))
    return { runs: got.runs, ms: performance.now() - t0, values: got.result }
  }
  const bestOf = (runs: ReadonlyArray<{ runs: number; ms: number }>) => ({ runs: Math.max(...runs.map((r) => r.runs)), ms: Math.min(...runs.map((r) => r.ms)) })
  const batch = (n: number) => Array.from({ length: BATCH }, (_, i) => rowId('d2', n * BATCH + i))
  const twenty = bestOf(twenties.map((row) => facts([row])))
  // The code the reads run is compiled by a keeper of its own first, on rows read again below: compiled while the
  // cells are counted, it is 30 bytes a cell of heap that no cell holds.
  await (async () => {
    const warm = new FormulaKeeper()
    warm.open({ ...ctx, formulas: warm })
    await warm.settled()
    for (let n = 0; n < 3; n++) warm.inlineFacts({ ...ctx, formulas: warm }, rowsOf(batch(n)))
  })()
  // Collected twice at each end: one collection leaves garbage of the reads just made (`formula-perf-fields.test.ts`).
  await letGo()
  const before = await dataHeap(1)
  // Each batch read for the first time, the fastest of ten taken.
  const firsts: Array<{ runs: number; ms: number }> = []
  for (let n = 0; n < CELLS / BATCH; n++) {
    const got = facts(batch(n))
    firsts.push({ runs: got.runs, ms: got.ms })
    const sample = rowId('d2', n * BATCH + 5)
    expect(got.values.get(sample)).toEqual({
      [inlineCellKey(sample, `[[id:${rowId('d1', n * BATCH + 5)}][n]]*2`)]: { value: { kind: 'number', value: ((n * BATCH + 5) % 97) * 2 } },
    })
  }
  await letGo()
  const heap = (await dataHeap(1)) - before
  const again = bestOf([0, 1, 2, 3, 4].map(() => facts(batch(3))))
  const take = (write: () => void) => {
    write()
    const body = changes.drain() ?? { blocks: [], places: [], lists: [] }
    const t0 = performance.now()
    const taken = counted(db, () => keeper.take(kept, { ...body, results: [] }))
    return { runs: taken.runs, ms: performance.now() - t0, named: taken.result.length }
  }
  const digits = [0, 1, 2, 3, 4].map((n) => take(() => updateBlock(ctx, rowId('d1', CELLS / 2), String(13 + n), null)))
  expect(digits.map((d) => d.named)).toEqual([1, 1, 1, 1, 1])
  // The snapshot asks for every sentence, on the main process, in slices (2.17, step 13); the longest turn of the loop watched.
  const every = Array.from({ length: CELLS }, (_, i) => rowId('d2', i))
  const snapshotRead = async (of: FormulaKeeper) => {
    await letGo()
    const delay = monitorEventLoopDelay({ resolution: 1 })
    delay.enable()
    const t0 = performance.now()
    const got = await countedAsync(db, () => inlineValues({ ...ctx, formulas: of }, every, (c, ids) => of.inlineSnapshotOf(c, ids)))
    const ms = performance.now() - t0
    delay.disable()
    expect(got.result?.size).toBe(CELLS)
    return { runs: got.runs, ms, longest: delay.max / 1e6 }
  }
  const slicedBest = (runs: ReadonlyArray<{ runs: number; ms: number; longest: number }>) => ({
    ...bestOf(runs),
    longest: Math.max(...runs.map((r) => r.longest)),
  })
  const unread = new FormulaKeeper()
  unread.open({ ...ctx, formulas: unread })
  await unread.settled()
  const measured: Sentenced = {
    snapshotFirst: await snapshotRead(unread),
    snapshotAgain: slicedBest([await snapshotRead(keeper), await snapshotRead(keeper), await snapshotRead(keeper)]),
    first: bestOf(firsts),
    again,
    twenty,
    digit: bestOf(digits),
    quiet: bestOf([0, 1, 2, 3, 4].map((n) => take(() => setBlockNote(ctx, PROJECT, `A note ${String(n)}`)))),
    own: bestOf([0, 1, 2, 3, 4].map((n) => take(() => setBlockNote(ctx, rowId('d2', 7), `A note ${String(n)}`)))),
    cells: keeper.sizes().inlineCells,
    bytesPerCell: heap / CELLS,
    heapMb: heap / 1024 / 1024,
  }
  changes.uninstall()
  return measured
}

describe.skipIf(!process.env['ALEPH_PERF'])('the sentences’ cells meet their targets (pnpm test:perf formula-perf)', () => {
  const results = new Map<number, Sentenced>()
  for (const blocks of SIZES) {
    it(`at ${blocks.toLocaleString('en')} blocks`, async () => {
      const m = await sentenced(blocks)
      results.set(blocks, m)
      const line = (what: string, t: { runs: number; ms: number }, target: string) => {
        process.stdout.write(`${blocks.toLocaleString('en')} blocks, ${what}: ${String(t.runs)} statements, ${t.ms.toFixed(3)} ms (target ${target})\n`)
      }
      line(`the facts of ${BATCH.toLocaleString('en')} sentences, one formula each reading one linked number, first read`, m.first, '2, 30 ms')
      line('the same, read again', m.again, '0, 3 ms')
      line(`one row holding ${String(TWENTY)} formulas, first values`, m.twenty, '2 ms')
      line(`a digit typed in a number one sentence reads, among ${m.cells.toLocaleString('en')} kept cells`, m.digit, '1 ms')
      line('a write naming nothing a formula reads', m.quiet, '0')
      line('a write to a row with kept cells', m.own, '1')
      line(
        `the snapshot’s read of ${CELLS.toLocaleString('en')} sentences, by a keeper holding none of their cells`,
        m.snapshotFirst,
        `16 ms a turn; the longest ${m.snapshotFirst.longest.toFixed(1)} ms`,
      )
      line('the same, their cells kept', m.snapshotAgain, `16 ms a turn; the longest ${m.snapshotAgain.longest.toFixed(1)} ms`)
      process.stdout.write(
        `${blocks.toLocaleString('en')} blocks, the keeper’s heap for ${CELLS.toLocaleString('en')} cells: ${m.bytesPerCell.toFixed(0)} bytes a cell, ${m.heapMb.toFixed(1)} MB (target 600 bytes, 6 MB)\n`,
      )
      expect(m.cells).toBe(CELLS + 5 * TWENTY)
      expect(m.first.runs).toBe(2)
      expect(m.first.ms).toBeLessThanOrEqual(30)
      expect(m.again.runs).toBe(0)
      expect(m.again.ms).toBeLessThanOrEqual(3)
      expect(m.twenty.ms).toBeLessThanOrEqual(2)
      expect(m.digit.ms).toBeLessThanOrEqual(1)
      expect(m.quiet.runs).toBe(0)
      expect(m.own.runs).toBe(1)
      expect(m.bytesPerCell).toBeLessThanOrEqual(600)
      expect(m.snapshotFirst.longest).toBeLessThanOrEqual(16)
      expect(m.snapshotAgain.longest).toBeLessThanOrEqual(16)
    }, 600_000)
  }

  it('runs as many statements at every size', () => {
    const counts = [...results.values()].map((m) => [m.first.runs, m.again.runs, m.twenty.runs, m.digit.runs, m.quiet.runs, m.own.runs])
    expect(counts.length).toBe(SIZES.length)
    for (const count of counts) expect(count).toEqual(counts[0])
  })
})
