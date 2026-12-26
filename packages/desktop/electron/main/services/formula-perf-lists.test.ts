// Formulas reading the graph, and lists as values (FX6), against the lines of
// docs/plans/fx6-nodes-and-lists.md section 7, in a workspace of 100,000
// blocks and in one of 1,000,000. A long list holds 30,000 nodes in the first
// and 100,000 in the second, as the plan's probe measured them. Three
// workspaces a size, each grown as plain rows written into the index:
//
// The graph lists: a hub 1,000 nodes link to and a depot the long list's
// nodes link to, each referrer a row of a Calendar day; a tree of 1,000 rows
// and a long one; the rest filler. A formula under each reads `REFS(PARENT)`
// or `DESCENDANTS(PARENT)`, so no formula's text links what it reads.
//
// - a keystroke in a row no graph list holds: no statement;
// - a keystroke in a row a kept graph list holds: the cell set in place, under
//   0.2 ms in `take`, measured for a row of a DESCENDANTS list and for a
//   referrer of a REFS list, whose keystroke writes its links again;
// - a link added to a node with 1,000 referrers: the list read again under
//   2 ms;
// - a link added to a node with the long list's referrers: nothing on the main
//   process beyond posting the read, and the thread's read under 150 ms;
// - a row added under a node whose DESCENDANTS list holds 1,000 rows: under
//   2 ms; the same under the long tree: on the thread, under 200 ms there;
// - a list formula's first 50 node items read by a window: one statement or
//   none, under 1 ms; the 50 rows the window then asks for, one a call, are
//   printed beside the same rows in one call;
// - `@day` across the long list's referrers, built: in 8 ms slices, no slice
//   past 8 ms.
//
// A list as a value: one node holding 100,000 number rows, each with an
// Hours property, the rest filler. The rows are read as the nodes under it:
// `LET(r; DESCENDANTS(link); FILTER(r; r > 48))`, and the same on the
// property, `FILTER(r; r[Hours] > 48)`, as FX6's examples filter.
//
// - `FILTER` with a comparison over the 100,000 items, one evaluation: under
//   50 ms;
// - a keystroke in one of those items: under 16 ms in `take`; the same for
//   a digit typed in one item's Hours, with the filter on the property;
// - the keeper's memory for a list result: the summary alone, 50 values and
//   50 ids at most;
// - the snapshot's read of 21 such lists (step 10): the run a quit makes,
//   held to a quarter second and one list more, and the run in turns, a list
//   a turn; printed, with no line of its own in section 7.
//
// A property's formula that reads the graph: 10,000 #person nodes, three
// nodes linking each, `Meetings` set by `=COUNT(REFS(THIS))`.
//
// - the column across the carriers, built: under 500 ms in 8 ms slices, no
//   slice past 8 ms (COUNT counts numbers alone and a referrer holds text, so
//   every value is 0: the statements say each row read its list);
// - a keystroke in a node linking to one carrier: one statement, the one row
//   stale, under 0.2 ms.
//
// The same writes run as many statements at both sizes. A line that misses
// is held by a test of its own, named with its backlog item, that fails with
// its numbers until the item ships: no line is written down as met. The
// FILTER keystroke has a test of its own too, as the plan's stop condition 5.
//
// On demand, with the perf suite: ALEPH_PERF=1 (pnpm test:perf formula-perf),
// on the Mac. `ALEPH_PERF_FORMULA_SIZES` takes other sizes; `ALEPH_PERF_LINES`
// names a file the lines are written to as well, since a guarded run keeps
// no log of a run that passes.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import type { Database } from 'better-sqlite3'
import {
  FORMULA_BUILT_IN_FIELDS,
  FORMULA_KIND,
  HOME_BLOCK_ID,
  LIBRARY_BLOCK_ID,
  PROPERTIES_BLOCK_ID,
  ROOT_BLOCK_ID,
  TAGS_BLOCK_ID,
  formatOrgLink,
  formulaSourceKey,
  type FormulaListValue,
} from '@aleph/shared'
import { DAYS_BLOCK_ID } from '@aleph/org'
import { counted, countedAsync } from '../../../test-support/counted.js'
import { dataHeap } from '../../../test-support/data-heap.js'
import { letGo } from '../../../test-support/let-go.js'
import { heading } from '../../../test-support/org-headings.js'
import { storedFormula } from '../../../test-support/writer-workspace.js'
import { ChangeSets } from '../change-sets.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { createBlock, updateBlock } from './block-edits.js'
import { getOrCreateDate } from './calendar-dates.js'
import type { Ctx } from './context.js'
import { rowHash } from './formula-columns.js'
import { readFieldRows } from './formula-field-columns.js'
import { readGraphColumns, readGraphUpTo } from './formula-graph-lists.js'
import { FormulaKeeper } from './formula-kept.js'
import { snapshotLists, snapshotListsNow } from './formula-snapshot-reads.js'
import { restGraphTriggers } from './graph-kept.js'
import { getBlockRow, getBlockRows } from './result-rows.js'
import { setBlockKind } from './search.js'

const SIZES = (process.env['ALEPH_PERF_FORMULA_SIZES'] ?? '100000,1000000').split(',').map(Number)
/** The short lists: a hub's referrers, a tree's rows. */
const SHORT = 1_000
/** The long lists (the plan's section 7): 30,000 nodes in a workspace of 100,000 blocks, 100,000 in a larger one. */
const longOf = (blocks: number) => (blocks >= 1_000_000 ? 100_000 : 30_000)
/** The list FILTER reads. */
const ITEMS = 100_000
/** The list formulas the snapshot reads. */
const LISTS = 21
/** The list formulas the keeper's memory is measured over. */
const SPARE = 200
const CARRIERS = 10_000
/** The nodes linking each carrier. */
const EACH = 3
/** The first page of a list's items, which the keeper's summary holds (`FORMULA_LIST_HEAD`). */
const PAGE = 50
/** The days the referrers sit in: twelve months of 28. */
const DAYS = 12 * 28

const id = (n: number) => `01b2fc00-0000-7a00-a000-${n.toString(16).padStart(12, '0')}`
const HUB = id(1)
const DEPOT = id(2)
const TREE = id(3)
const FOREST = id(4)
const FILLER = id(5)
const LOG = id(6)
const LONG = id(7)
const COUNTER = id(8)
const PEOPLE = id(9)
const PERSON = id(10)
const MEETINGS = id(11)
const MEETINGS_FORMULA = id(12)
const HOURS = id(14)
const FIRST = id(15)
const FIRST_HOURS = id(16)

const SOURCE =
  heading(1, 'Root', ROOT_BLOCK_ID) +
  heading(2, 'Library', LIBRARY_BLOCK_ID) +
  heading(2, 'Home', HOME_BLOCK_ID) +
  heading(3, 'Hub', HUB) +
  heading(3, 'Depot', DEPOT) +
  heading(3, 'Tree', TREE) +
  heading(3, 'Forest', FOREST) +
  heading(3, 'Filler', FILLER) +
  heading(3, 'Log', LOG) +
  heading(3, 'Long', LONG) +
  heading(4, '12', FIRST) +
  '***** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n' +
  `****** ${formatOrgLink(HOURS, 'Hours')}\n` +
  heading(7, '12', FIRST_HOURS) +
  heading(3, 'Counter', COUNTER) +
  heading(3, 'People', PEOPLE) +
  heading(2, 'Calendar', DAYS_BLOCK_ID) +
  heading(2, 'Tags', TAGS_BLOCK_ID) +
  heading(3, 'person', PERSON) +
  heading(4, 'Fields', id(13), ':KIND: fields\n') +
  `***** [[ref:${MEETINGS}][Meetings]]\n` +
  heading(2, 'Properties', PROPERTIES_BLOCK_ID) +
  heading(3, 'Hours', HOURS, ':TYPE: number\n:MULTI: false\n') +
  heading(3, 'Meetings', MEETINGS, ':TYPE: number\n:MULTI: false\n:SET_BY: formula\n') +
  heading(4, storedFormula('=COUNT(REFS(THIS))'), MEETINGS_FORMULA, ':KIND: formula\n')

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-formula-perf-lists-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const rowsOf = (n: number) => `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${String(n - 1)})`
/** A grown row's block id, in SQL, from the expression `i` gives its number by. */
const blockSql = (prefix: string, i = 'i') => `printf('${prefix}000000-0000-4000-a000-%012d', ${i})`
const rowId = (prefix: string, i: number) => `${prefix}000000-0000-4000-a000-${String(i).padStart(12, '0')}`
const quoted = (text: string) => `'${text}'`
/** The day row `i` sits in, in SQL: one of the `DAYS` of 2026, by turns. */
const DAY_SQL = "printf('00000000-0000-0000-0003-00002026%02d%02d', 1 + (i % 12), 1 + ((i / 12) % 28))"
const linkSql = (target: string) => `'Met [[id:' || ${target} || '][someone]] at noon'`

/**
 * `n` rows written straight into the index, a statement a table: each
 * `prefix`'s, holding what the SQL `content` gives, under the node the SQL
 * `parent` gives; `tag`, each carrying it.
 */
function grow(prefix: string, n: number, content: string, parent: string, tag: string | null = null): void {
  if (n <= 0) return
  const rows = rowsOf(n)
  db.transaction(() => {
    const graphBack = restGraphTriggers(db)
    db.exec(`${rows} INSERT INTO blocks (id, content, created_at, updated_at) SELECT ${blockSql(prefix)}, ${content}, 0, 0 FROM n`)
    db.exec(
      `${rows} INSERT INTO placements (id, block_id, parent_id, position, created_at) ` +
        `SELECT printf('${prefix}100000-0000-4000-a000-%012d', i), ${blockSql(prefix)}, ${parent}, printf('a%08d', i), 0 FROM n`,
    )
    if (tag !== null) {
      db.exec(`${rows} INSERT INTO block_tags (block_id, tag, created_at) SELECT ${blockSql(prefix)}, '${tag}', 0 FROM n`)
      db.exec(`UPDATE tag_carriers SET count = (SELECT COUNT(*) FROM block_tags WHERE tag = '${tag}') WHERE tag = '${tag}'`)
      db.exec('DELETE FROM count_changes')
    }
    graphBack()
  })()
}

/** An Hours value for each of the `n` rows of `prefix`, what the SQL `content` gives, as the first item holds its own: a value block each, in `values`. */
function growHours(prefix: string, values: string, n: number, content: string): void {
  const rows = rowsOf(n)
  const first = db.prepare('SELECT id FROM block_properties WHERE block_id = ? AND property_id = ?').pluck().get(FIRST, HOURS) as string
  db.transaction(() => {
    const graphBack = restGraphTriggers(db)
    db.exec(`${rows} INSERT INTO blocks (id, content, created_at, updated_at) SELECT ${blockSql(values)}, ${content}, 0, 0 FROM n`)
    db.exec(
      `${rows} INSERT INTO block_properties (id, block_id, key, value, source, property_id, created_at, updated_at) ` +
        `SELECT printf('${values}100000-0000-4000-a000-%012d', i), ${blockSql(prefix)}, t.key, ${content}, t.source, t.property_id, 0, 0 FROM n, block_properties t WHERE t.id = '${first}'`,
    )
    db.exec(
      `${rows} INSERT INTO block_property_values (id, property_id, value, ref_block_id, position, created_at, updated_at) ` +
        `SELECT printf('${values}200000-0000-4000-a000-%012d', i), printf('${values}100000-0000-4000-a000-%012d', i), ${content}, ${blockSql(values)}, 0, 0, 0 FROM n`,
    )
    graphBack()
  })()
}

/** A tree of `n` rows under `top`: ten rows, ten under each of them, and so on, each level ten times the last and the last level the rest. */
function growTree(prefix: string, top: string, n: number): void {
  const levels: Array<{ start: number; size: number }> = []
  for (let start = 0, size = 10; start < n; size *= 10) {
    const taken = Math.min(n - start, size)
    levels.push({ start, size: taken })
    start += taken
  }
  db.transaction(() => {
    const graphBack = restGraphTriggers(db)
    db.exec(`${rowsOf(n)} INSERT INTO blocks (id, content, created_at, updated_at) SELECT ${blockSql(prefix)}, 'Row ' || i, 0, 0 FROM n`)
    for (const [k, { start, size }] of levels.entries()) {
      const above = levels[k - 1]
      const parent = above === undefined ? quoted(top) : blockSql(prefix, `${String(above.start)} + ((i - ${String(start)}) % ${String(above.size)})`)
      db.exec(
        `${rowsOf(n)} INSERT INTO placements (id, block_id, parent_id, position, created_at) ` +
          `SELECT printf('${prefix}100000-0000-4000-a000-%012d', i), ${blockSql(prefix)}, ${parent}, printf('a%08d', i), 0 FROM n ` +
          `WHERE i >= ${String(start)} AND i < ${String(start + size)}`,
      )
    }
    graphBack()
  })()
}

const turn = () => new Promise((resolve) => setImmediate(resolve))

/** A formula row of `typed` under `parent`. */
function formulaRow(ctx: Ctx, parent: string, typed: string, at: string): string {
  const f = createBlock(ctx, '', null, parent, at).block.id
  setBlockKind(ctx, f, FORMULA_KIND)
  updateBlock(ctx, f, storedFormula(typed), null)
  return f
}

interface Took {
  runs: number
  ms: number
  changed: number
  sources: string[]
}

interface Spread extends Took {
  median: number
}

/** The fastest of some tries, with the most statements any of them ran. */
function fastest<T extends { runs: number; ms: number }>(tries: readonly T[]): T {
  const best = tries.reduce((a, b) => (b.ms < a.ms ? b : a))
  return { ...best, runs: Math.max(...tries.map((t) => t.runs)) }
}

/** An act's statements and its time, the fastest of five, warm. */
function timed(act: () => unknown): { runs: number; ms: number } {
  act()
  return fastest(
    [0, 1, 2, 3, 4].map(() => {
      const t0 = performance.now()
      const run = counted(db, act)
      return { runs: run.runs, ms: performance.now() - t0 }
    }),
  )
}

/** The index with a keeper beside it, opened and settled, and each write's change set taken by it. */
async function kept(keeper: FormulaKeeper) {
  const ctx: Ctx = { db, requestOrgSync: () => {}, formulas: keeper }
  const changes = new ChangeSets(db)
  changes.install()
  keeper.open(ctx)
  await keeper.settled()
  const take = (write: () => void): Took => {
    write()
    const body = changes.drain() ?? { blocks: [], places: [], lists: [] }
    const t0 = performance.now()
    const taken = counted(db, () => keeper.take(ctx, { ...body, results: [] }))
    return { runs: taken.runs, ms: performance.now() - t0, changed: taken.result.length, sources: taken.sources }
  }
  /** The fastest of five, warm. */
  const best = (write: (k: number) => void): Took =>
    fastest(
      [0, 1, 2, 3, 4].map((k) =>
        take(() => {
          write(k)
        }),
      ),
    )
  /** Fifteen of one write, warm: the fastest, and the median beside it. */
  const spread = (write: (k: number) => void): Spread => {
    const tries = Array.from({ length: 15 }, (_, k) =>
      take(() => {
        write(k)
      }),
    )
    const sorted = tries.map((t) => t.ms).sort((a, b) => a - b)
    return { ...fastest(tries), median: sorted[Math.floor(sorted.length / 2)] ?? 0 }
  }
  const done = (): void => {
    changes.uninstall()
  }
  return { ctx, take, best, spread, done }
}

/** How long each task run with `setImmediate` took while `act` ran and what it started settled: a sliced column's slices. */
async function slicesOf(keeper: FormulaKeeper, act: () => void): Promise<{ ms: number; slices: number[] }> {
  const slices: number[] = []
  const plain = globalThis.setImmediate
  const watched = (fn: (...args: unknown[]) => void, ...args: unknown[]) =>
    plain(() => {
      const from = performance.now()
      fn(...args)
      slices.push(performance.now() - from)
    })
  globalThis.setImmediate = watched as typeof setImmediate
  const start = performance.now()
  try {
    act()
    await keeper.settled()
  } finally {
    globalThis.setImmediate = plain
  }
  return { ms: performance.now() - start, slices }
}

interface Sliced {
  ms: number
  slices: number
  longest: number
  median: number
  past8: number
}

function sliced({ ms, slices }: { ms: number; slices: number[] }): Sliced {
  const sorted = [...slices].sort((a, b) => a - b)
  return {
    ms,
    slices: slices.length,
    longest: sorted.at(-1) ?? 0,
    median: sorted[Math.floor(sorted.length / 2)] ?? 0,
    past8: slices.filter((s) => s > 8).length,
  }
}

const slicesShown = (s: Sliced) =>
  `${s.ms.toFixed(0)} ms, ${String(s.slices)} slices, median ${s.median.toFixed(2)} ms, longest ${s.longest.toFixed(2)} ms, ${String(s.past8)} past 8 ms`

const number = (keeper: FormulaKeeper, f: string): number => {
  const fact = keeper.fact(f)
  return fact !== undefined && 'value' in fact && fact.value.kind === 'number' ? fact.value.value : NaN
}

const listOf = (keeper: FormulaKeeper, f: string): FormulaListValue | null => {
  const fact = keeper.fact(f)
  return fact !== undefined && 'value' in fact && fact.value.kind === 'list' ? fact.value : null
}

/** Each line as it is measured: to the terminal, and to the file `ALEPH_PERF_LINES` names. */
function line(blocks: number, what: string, value: string, target: string): void {
  const text = `${blocks.toLocaleString('en')} blocks, ${what}: ${value} (target ${target})\n`
  // Straight to the terminal: the run's console is shown only for a test that fails.
  process.stdout.write(text)
  const file = process.env['ALEPH_PERF_LINES']
  if (file !== undefined) appendFileSync(file, text)
}

const took = (t: { runs: number; ms: number }) => `${String(t.runs)} statements, ${t.ms.toFixed(3)} ms`

interface Graphed {
  long: number
  quiet: Took
  referrer: Took
  /** Whether the keystroke in a referrer read the list of its node's referrers again. */
  referrerReadAgain: boolean
  descendant: Took
  link: Took
  /** The read of the hub's referrers alone, as a link added runs it. */
  linkRead: { runs: number; ms: number }
  /** A keystroke in one of the long list's referrers: the take on the main process, and the thread's read it posts. */
  referrerLong: Took
  referrerLongThread: number
  referrerLongReads: number
  linkLong: Took
  linkLongThread: number
  linkLongLanding: number
  row: Took
  rowLong: Took
  rowLongThread: number
  items: { runs: number; ms: number }
  rowsEach: { runs: number; ms: number }
  rowsTogether: { runs: number; ms: number }
  days: Sliced
}

/** The workspace grown to `blocks` around the hub, the depot and the two trees, and each line of the graph lists measured. */
async function graphed(blocks: number): Promise<Graphed> {
  const long = longOf(blocks)
  const plain: Ctx = { db, requestOrgSync: () => {} }
  for (let d = 0; d < DAYS; d++) getOrCreateDate(plain, 2026, 1 + (d % 12), 1 + (Math.floor(d / 12) % 28))
  grow('h1', SHORT, linkSql(quoted(HUB)), DAY_SQL)
  grow('h2', long, linkSql(quoted(DEPOT)), DAY_SQL)
  growTree('t1', TREE, SHORT)
  growTree('t2', FOREST, long)
  grow('f1', blocks - 2 * SHORT - 2 * long, 'CAST(i % 97 AS TEXT)', quoted(FILLER))
  const hubCount = formulaRow(plain, HUB, '=COUNTA(REFS(PARENT))', 'z1')
  const hubList = formulaRow(plain, HUB, '=REFS(PARENT)', 'z2')
  const depotCount = formulaRow(plain, DEPOT, '=COUNTA(REFS(PARENT))', 'z1')
  const treeCount = formulaRow(plain, TREE, '=COUNTA(DESCENDANTS(PARENT))', 'z1')
  const forestCount = formulaRow(plain, FOREST, '=COUNTA(DESCENDANTS(PARENT))', 'z1')
  // The long lists are read whole on the search thread: read here, a turn later, and timed.
  const thread: number[] = []
  const keeper = new FormulaKeeper({
    graphRows: async (key, mark) => {
      await turn()
      const t0 = performance.now()
      const read = readGraphColumns(db, key, mark)
      thread.push(performance.now() - t0)
      return read
    },
  })
  const { ctx, take, best, done } = await kept(keeper)
  expect(number(keeper, hubCount)).toBe(SHORT)
  expect(number(keeper, depotCount)).toBe(long)
  // A tree's formula is a row under it, left out of its own list.
  expect(number(keeper, treeCount)).toBe(SHORT)
  expect(number(keeper, forestCount)).toBe(long)
  expect(listOf(keeper, hubList)?.length).toBe(SHORT)
  const hubLink = formatOrgLink(HUB, 'the hub')
  const depotLink = formatOrgLink(DEPOT, 'the depot')

  const quiet = best((k) => updateBlock(ctx, rowId('f1', 5), String(10 + k), null))
  const referrer = best((k) => updateBlock(ctx, rowId('h1', 7), `Met ${formatOrgLink(HUB, 'someone')} at ${String(k)}`, null))
  const descendant = best((k) => updateBlock(ctx, rowId('t1', 500), `Row ${String(500 + k)} again`, null))

  const before = number(keeper, hubCount)
  const link = best((k) => createBlock(ctx, `Also ${hubLink}, ${String(k)}`, null, LOG, `h${String(k)}`))
  expect(number(keeper, hubCount)).toBe(before + 5)
  const linkRead = timed(() => readGraphUpTo(db, formulaSourceKey({ kind: 'refs', of: HUB }), '.', rowHash, 5_000))

  /** A write whose list is read on the thread: the take on the main process, the thread's read, and the landing after it. */
  const late = async (write: () => void) => {
    thread.length = 0
    const taken = take(write)
    const t0 = performance.now()
    await keeper.settled()
    const read = thread.reduce((a, b) => a + b, 0)
    return { taken, read, reads: thread.length, landing: performance.now() - t0 - read }
  }
  const referrerLong = await late(() => updateBlock(ctx, rowId('h2', 7), `Met ${formatOrgLink(DEPOT, 'someone')} at one`, null))
  expect(number(keeper, depotCount)).toBe(long)
  const linkLong = await late(() => createBlock(ctx, `Also ${depotLink}`, null, LOG, 'h9'))
  expect(number(keeper, depotCount)).toBe(long + 1)

  const row = best((k) => createBlock(ctx, `A row more, ${String(k)}`, null, rowId('t1', 3), `z${String(k)}`))
  expect(number(keeper, treeCount)).toBe(SHORT + 5)
  const rowLong = await late(() => createBlock(ctx, 'A row more', null, rowId('t2', 3), 'z0'))
  expect(number(keeper, forestCount)).toBe(long + 1)

  // A window opening the list formula's fold: the first page from the summary, then each node's row, one a call.
  const page = keeper.readItems(ctx, hubList, 0, PAGE)
  const ids = 'ids' in page ? [...page.ids] : []
  expect(ids.length).toBe(PAGE)
  const items = timed(() => keeper.readItems(ctx, hubList, 0, PAGE))
  const rowsEach = timed(() => ids.map((one) => getBlockRow(ctx, one)))
  const rowsTogether = timed(() => getBlockRows(ctx, ids))

  // The day each of the depot's referrers sits in, as `DAYOF(REFS(…))` reads it: a column of the kept list, filled in slices.
  const depotRefs = keeper.keptList(formulaSourceKey({ kind: 'refs', of: DEPOT }))
  if (depotRefs === undefined) throw new Error("the depot's referrers are not kept")
  const days = sliced(await slicesOf(keeper, () => keeper.builtIn(ctx, depotRefs, FORMULA_BUILT_IN_FIELDS.day)))
  expect(depotRefs.columns.get(FORMULA_BUILT_IN_FIELDS.day)?.stale).toBe(0)
  const last = formulaRow(ctx, DEPOT, '=MAX(DAYOF(REFS(PARENT)))', 'z3')
  take(() => {})
  await keeper.settled()
  expect(keeper.fact(last)).toEqual({ value: { kind: 'date', day: '2026-12-28' } })
  done()
  return {
    long,
    quiet,
    referrer,
    referrerReadAgain: referrer.sources.some((sql) => sql.includes('block_links')),
    descendant,
    link,
    linkRead,
    referrerLong: referrerLong.taken,
    referrerLongThread: referrerLong.read,
    referrerLongReads: referrerLong.reads,
    linkLong: linkLong.taken,
    linkLongThread: linkLong.read,
    linkLongLanding: linkLong.landing,
    row,
    rowLong: rowLong.taken,
    rowLongThread: rowLong.read,
    items,
    rowsEach,
    rowsTogether,
    days,
  }
}

interface Valued {
  length: number
  evaluation: Took
  keystroke: Spread
  /** The same two with the filter on the property: one evaluation, and a digit typed in one item's Hours. */
  byProperty: Took
  digit: Spread
  more: { runs: number; ms: number }
  head: number
  nodes: number
  bytesPerList: number
  /** The snapshot's read of every list at a quit: its time, and how many lists it read. */
  quit: { ms: number; read: number }
  /** The same in turns: its time, its statements, and the longest turn of the main process's loop. */
  turns: { ms: number; runs: number; longest: number; read: number }
}

/** The workspace grown to `blocks` around one list of `ITEMS` number rows, and each line of a list as a value measured. */
async function valued(blocks: number): Promise<Valued> {
  const plain: Ctx = { db, requestOrgSync: () => {} }
  grow('l1', ITEMS, 'CAST(i % 97 AS TEXT)', quoted(LONG))
  growHours('l1', 'v1', ITEMS, 'CAST(i % 97 AS TEXT)')
  grow('f1', blocks - 2 * ITEMS, 'CAST(i % 97 AS TEXT)', quoted(FILLER))
  const under = `DESCENDANTS(${formatOrgLink(LONG, 'Long')})`
  const filter = (over: number) => `=LET(r; ${under}; FILTER(r; r > ${String(over)}))`
  const onHours = (over: number) => `=LET(r; ${under}; FILTER(r; r[${formatOrgLink(HOURS, 'Hours')}] > ${String(over)}))`
  const f = formulaRow(plain, COUNTER, filter(48), 'a0')
  // The list and its Hours are read whole on the search thread: read here, a turn later.
  const keeper = new FormulaKeeper({
    graphRows: async (key, mark) => {
      await turn()
      return readGraphColumns(db, key, mark)
    },
    fieldRows: async (req) => {
      await turn()
      return readFieldRows(db, req)
    },
  })
  const { ctx, take, best, spread, done } = await kept(keeper)
  /** A write whose reads run on the thread, settled. */
  const settled = async (write: () => void) => {
    take(write)
    await keeper.settled()
  }
  // Of every 97 rows, the 48 holding 49 to 96 pass; the first item holds 12.
  const passing = Math.floor(ITEMS / 97) * 48 + Math.max(0, (ITEMS % 97) - 49)
  expect(listOf(keeper, f)?.length).toBe(passing)

  const evaluation = best((k) => updateBlock(ctx, f, storedFormula(filter(40 + k)), null))
  take(() => updateBlock(ctx, f, storedFormula(filter(48)), null))
  const keystroke = spread((k) => updateBlock(ctx, rowId('l1', ITEMS / 2), String(50 + k), null))

  // The same formula row, its filter on the property.
  await settled(() => updateBlock(ctx, f, storedFormula(onHours(48)), null))
  expect(listOf(keeper, f)?.length).toBe(passing)
  const byProperty = best((k) => updateBlock(ctx, f, storedFormula(onHours(40 + k)), null))
  take(() => updateBlock(ctx, f, storedFormula(onHours(48)), null))
  const digit = spread((k) => updateBlock(ctx, rowId('v1', ITEMS / 2), String(50 + k), null))
  const summary = listOf(keeper, f)
  if (summary === null) throw new Error('the FILTER gives no list')
  const more = timed(() => keeper.readItems(ctx, f, PAGE, 200))

  // More formulas giving the same list: what the keeper holds for each, measured over the second batch.
  const listsMore = (batch: string, n: number) =>
    Array.from({ length: n }, (_, k) => formulaRow(ctx, COUNTER, onHours(48), `${batch}${String(k).padStart(2, '0')}`))
  const others = listsMore('b', LISTS - 1)
  await settled(() => {})
  const heapBefore = await dataHeap()
  const spare = listsMore('c', SPARE)
  await settled(() => {})
  const bytesPerList = ((await dataHeap()) - heapBefore) / spare.length
  for (const other of [...others, ...spare]) expect(listOf(keeper, other)?.length).toBe(summary.length)

  // The snapshot's read of the lists (step 10): at a quit, for a quarter second at most; else a list a turn.
  const all = [f, ...others]
  const t0 = performance.now()
  const now = snapshotListsNow(keeper, ctx, all)
  const quit = { ms: performance.now() - t0, read: now.size }
  await letGo()
  const delay = monitorEventLoopDelay({ resolution: 1 })
  delay.enable()
  const t1 = performance.now()
  const inTurns = await countedAsync(db, () => snapshotLists(keeper, ctx, all, () => false))
  const turnsMs = performance.now() - t1
  delay.disable()
  done()
  return {
    length: summary.length,
    evaluation,
    keystroke,
    byProperty,
    digit,
    more,
    head: summary.head.length,
    nodes: summary.nodes?.length ?? 0,
    bytesPerList,
    quit,
    turns: { ms: turnsMs, runs: inTurns.runs, longest: delay.max / 1e6, read: inTurns.result?.size ?? 0 },
  }
}

interface Columned {
  built: Sliced
  builtRuns: number
  keystrokeRuns: number
  staleAfter: number
  keystroke: { median: number; p90: number; longest: number }
  quiet: Took
}

/** The workspace grown to `blocks` around `CARRIERS` #person nodes, `EACH` nodes linking each, and the column lines measured. */
async function columned(blocks: number): Promise<Columned> {
  grow('p1', CARRIERS, "'Person ' || i", quoted(PEOPLE), 'person')
  grow('m1', CARRIERS * EACH, linkSql(blockSql('p1', `i % ${String(CARRIERS)}`)), quoted(LOG))
  grow('f1', blocks - CARRIERS * (EACH + 1), 'CAST(i % 97 AS TEXT)', quoted(FILLER))
  expect(readGraphColumns(db, formulaSourceKey({ kind: 'refs', of: rowId('p1', 3) }), '.').columns?.rowids.length).toBe(EACH)
  const keeper = new FormulaKeeper()
  const { ctx, take, best, done } = await kept(keeper)
  // The snapshot keeps the carriers' list and its column, with no formula reading them.
  keeper.holdLists(new Set([PERSON]))
  const list = keeper.listFor(ctx, PERSON)
  await keeper.settled()
  expect(list.length).toBe(CARRIERS)
  const built = await countedAsync(db, () => slicesOf(keeper, () => keeper.columnAcross(ctx, PERSON, MEETINGS)))
  const column = list.columns.get(MEETINGS)
  expect(column?.stale).toBe(0)

  // A keystroke in a node linking to one carrier; the row worked out again before the next, as a reader of the column would.
  const meeting = (k: number) => `Met ${formatOrgLink(rowId('p1', (k * 7) % CARRIERS), 'someone')} at ${String(k)}`
  const first = take(() => updateBlock(ctx, rowId('m1', 0), meeting(0), null))
  const staleAfter = column?.stale ?? -1
  keeper.columnAcross(ctx, PERSON, MEETINGS)
  const times: number[] = []
  for (let k = 1; k <= 300; k++) {
    times.push(take(() => updateBlock(ctx, rowId('m1', k * 7), meeting(k), null)).ms)
    keeper.columnAcross(ctx, PERSON, MEETINGS)
    if (k % 100 === 0) await letGo()
  }
  times.sort((a, b) => a - b)
  const at = (q: number) => times[Math.floor(times.length * q)] ?? 0
  const quiet = best((k) => updateBlock(ctx, rowId('f1', 5), String(10 + k), null))
  done()
  return {
    built: sliced(built.result),
    builtRuns: built.runs,
    keystrokeRuns: first.runs,
    staleAfter,
    keystroke: { median: at(0.5), p90: at(0.9), longest: times.at(-1) ?? 0 },
    quiet,
  }
}

/** The backlog items of the lines that miss, each line held by a test of its own that fails until its item ships. */
const OPEN = {
  referrer: 'macedotavares/aleph-backlog#1711',
  reads: 'macedotavares/aleph-backlog#1712',
}

describe.skipIf(!process.env['ALEPH_PERF'])('formulas reading the graph, and lists as values, meet their lines (pnpm test:perf formula-perf)', () => {
  const graphs = new Map<number, Graphed>()
  const values = new Map<number, Valued>()
  const columns = new Map<number, Columned>()

  for (const blocks of SIZES) {
    const at = `at ${blocks.toLocaleString('en')} blocks`
    const short = SHORT.toLocaleString('en')

    it(`the graph lists ${at}`, async () => {
      const m = await graphed(blocks)
      graphs.set(blocks, m)
      const long = m.long.toLocaleString('en')
      const again = m.referrerReadAgain ? 'the list read again' : 'the cell set in place'
      line(blocks, 'a keystroke in a row no graph list holds', took(m.quiet), '0 statements')
      line(blocks, `a keystroke in one of ${short} referrers a kept REFS list holds`, `${took(m.referrer)}, ${again}`, 'the cell set in place, 0.2 ms')
      line(
        blocks,
        `the same in one of ${long} referrers, on the main process`,
        `${took(m.referrerLong)}; the thread’s ${String(m.referrerLongReads)} reads ${m.referrerLongThread.toFixed(1)} ms`,
        'the cell set in place, 0.2 ms',
      )
      line(blocks, `a keystroke in one of ${short} rows a kept DESCENDANTS list holds`, took(m.descendant), 'the cell set in place, 0.2 ms')
      line(blocks, `a link added to a node with ${short} referrers, the keeper’s take`, took(m.link), 'the list read again under 2 ms')
      line(blocks, 'the same, the list’s read alone', took(m.linkRead), '2 ms')
      line(blocks, `a link added to a node with ${long} referrers, on the main process`, took(m.linkLong), 'nothing beyond posting the read')
      line(blocks, 'the same, the thread’s read', `${m.linkLongThread.toFixed(1)} ms; the landing ${m.linkLongLanding.toFixed(1)} ms`, '150 ms')
      line(blocks, `a row added under a node whose DESCENDANTS list holds ${short} rows`, took(m.row), '2 ms')
      line(blocks, `the same at ${long} rows, on the main process`, took(m.rowLong), 'on the thread')
      line(blocks, 'the same, the thread’s read', `${m.rowLongThread.toFixed(1)} ms`, '200 ms')
      line(blocks, `a list formula’s first ${String(PAGE)} node items read by a window`, took(m.items), 'one statement, 1 ms')
      line(blocks, `the ${String(PAGE)} rows the window then reads, one a call`, took(m.rowsEach), 'no line')
      line(blocks, 'the same rows in one call', took(m.rowsTogether), 'no line')
      line(blocks, `@day across ${long} rows, built`, slicesShown(m.days), 'in 8 ms slices, none past 8 ms')
      expect.soft(m.quiet.runs, 'a keystroke in a row no graph list holds').toBe(0)
      expect.soft(m.descendant.ms, 'a keystroke in a row a DESCENDANTS list holds').toBeLessThan(0.2)
      // The long lists are read on the thread: the main process runs no statement that reads one.
      expect.soft(m.linkLong.runs, 'a link added to a node with the long list’s referrers, on the main process').toBeLessThanOrEqual(1)
      expect.soft(m.rowLong.runs, 'a row added under the long tree, on the main process').toBeLessThanOrEqual(1)
      expect.soft(m.items.runs, 'a list formula’s first items').toBeLessThanOrEqual(1)
      expect.soft(m.items.ms, 'a list formula’s first items').toBeLessThan(1)
      // The slices fill the column in step with the main process's loop: 16 ms is a frame.
      expect.soft(m.days.longest, '@day across the long list, its longest slice').toBeLessThanOrEqual(16)
    }, 900_000)

    it(`a keystroke in a referrer sets its cell in place under 0.2 ms ${at} (open: ${OPEN.referrer})`, () => {
      const m = graphs.get(blocks)
      expect(m).toBeDefined()
      expect.soft(m?.referrerReadAgain, 'the list read again').toBe(false)
      expect.soft(m?.referrer.ms, `a keystroke in one of ${short} referrers`).toBeLessThan(0.2)
      expect.soft(m?.referrerLongThread, 'the thread’s read a keystroke in one of the long list’s referrers posts').toBe(0)
    })

    it(`a graph list of ${short} nodes is read again under 2 ms ${at} (open: ${OPEN.reads})`, () => {
      const m = graphs.get(blocks)
      expect(m).toBeDefined()
      expect.soft(m?.link.ms, `a link added to a node with ${short} referrers, the keeper’s take`).toBeLessThan(2)
      expect.soft(m?.linkRead.ms, 'the same, the list’s read alone').toBeLessThan(2)
      expect.soft(m?.row.ms, `a row added under a DESCENDANTS list of ${short} rows`).toBeLessThan(2)
    })

    it(`a list of ${longOf(blocks).toLocaleString('en')} nodes is read again on the thread in its time ${at} (open at 100,000 nodes: ${OPEN.reads})`, () => {
      const m = graphs.get(blocks)
      expect(m).toBeDefined()
      // Posting the read is the main process's whole part: a millisecond at most.
      expect.soft(m?.linkLong.ms, 'a link added to a node with the long list’s referrers, on the main process').toBeLessThan(1)
      expect.soft(m?.linkLongThread, 'the thread’s read of the long list’s referrers').toBeLessThan(150)
      expect.soft(m?.rowLong.ms, 'a row added under the long tree, on the main process').toBeLessThan(1)
      expect.soft(m?.rowLongThread, 'the thread’s read of the long tree').toBeLessThan(200)
    })

    it(`no slice of @day’s column runs past 8 ms ${at}`, () => {
      expect(graphs.get(blocks)?.days.longest).toBeLessThanOrEqual(8)
    })

    it(`a list as a value ${at}`, async () => {
      const m = await valued(blocks)
      values.set(blocks, m)
      const items = ITEMS.toLocaleString('en')
      line(
        blocks,
        `FILTER with a comparison over ${items} items, one evaluation`,
        `${took(m.evaluation)}, ${m.length.toLocaleString('en')} items pass`,
        '50 ms',
      )
      line(blocks, `a keystroke in one of those ${items} items`, `${took(m.keystroke)}, median ${m.keystroke.median.toFixed(3)} ms`, '16 ms in take')
      line(blocks, 'the same FILTER comparing a property of each item, one evaluation', took(m.byProperty), '50 ms')
      line(blocks, 'a digit typed in that property of one item', `${took(m.digit)}, median ${m.digit.median.toFixed(3)} ms`, '16 ms in take')
      line(blocks, 'the 200 items after the first page, read by a window', took(m.more), 'no line')
      line(
        blocks,
        'the keeper’s memory for a list result',
        `${String(m.head)} values and ${String(m.nodes)} ids, ${(m.bytesPerList / 1024).toFixed(1)} KB a list`,
        '50 values and 50 ids at most',
      )
      line(
        blocks,
        `the snapshot’s read of ${String(LISTS)} such lists at a quit`,
        `${m.quit.ms.toFixed(0)} ms, ${String(m.quit.read)} lists read`,
        'no line: a quarter second and one list more',
      )
      line(
        blocks,
        'the same in turns',
        `${String(m.turns.runs)} statements, ${m.turns.ms.toFixed(0)} ms, ${String(m.turns.read)} lists read; the longest turn ${m.turns.longest.toFixed(1)} ms`,
        'no line: a list a turn',
      )
      expect.soft(m.evaluation.ms, 'FILTER over 100,000 items, one evaluation').toBeLessThan(50)
      expect.soft(m.byProperty.ms, 'FILTER on a property over 100,000 items, one evaluation').toBeLessThan(50)
      expect.soft(m.head, 'the values a list result keeps').toBeLessThanOrEqual(PAGE)
      expect.soft(m.nodes, 'the ids a list result keeps').toBeLessThanOrEqual(PAGE)
      // A list kept whole would hold eight bytes an item or more.
      expect.soft(m.bytesPerList, 'the bytes a list result keeps').toBeLessThan(m.length * 2)
      expect.soft(m.turns.read, 'the lists the snapshot reads in turns').toBe(LISTS)
      // A quarter second, and the list under way when it ran out.
      expect.soft(m.quit.ms, 'the snapshot’s read at a quit').toBeLessThan(250 + 50)
    }, 900_000)

    // The plan's stop condition 5 (section 12): past 16 ms, how a long list formula is worked out goes back to the plan.
    it(`a keystroke in one of the items a FILTER reads stays under 16 ms in take ${at}`, () => {
      const m = values.get(blocks)
      expect(m).toBeDefined()
      expect.soft(m?.keystroke.ms, 'a keystroke in one of the 100,000 items, the filter on its text').toBeLessThan(16)
      expect.soft(m?.digit.ms, 'a digit typed in a property of one of the 100,000 items, the filter on the property').toBeLessThan(16)
    })

    it(`a property’s formula reading the graph ${at}`, async () => {
      const m = await columned(blocks)
      columns.set(blocks, m)
      const carriers = CARRIERS.toLocaleString('en')
      const typing = `median ${m.keystroke.median.toFixed(3)} ms, p90 ${m.keystroke.p90.toFixed(3)} ms, longest ${m.keystroke.longest.toFixed(3)} ms`
      line(
        blocks,
        `a column of =COUNT(REFS(THIS)) over ${carriers} carriers, built`,
        `${String(m.builtRuns)} statements, ${slicesShown(m.built)}`,
        '500 ms in 8 ms slices, none past 8 ms',
      )
      line(
        blocks,
        'a keystroke in a node linking to one carrier of that column',
        `${String(m.keystrokeRuns)} statements, ${String(m.staleAfter)} row stale, ${typing}`,
        'one statement, the one row stale, 0.2 ms',
      )
      line(blocks, 'a keystroke in a row that links nothing, the column kept', took(m.quiet), 'one statement at most (D22)')
      // Each carrier's list is read by a statement of its own.
      expect.soft(m.builtRuns, 'the statements the column’s build runs').toBeGreaterThanOrEqual(CARRIERS)
      expect.soft(m.built.ms, 'the column over 10,000 carriers, built').toBeLessThan(500)
      expect.soft(m.built.longest, 'the column over 10,000 carriers, its longest slice').toBeLessThanOrEqual(16)
      expect.soft(m.keystrokeRuns, 'a keystroke in a node linking to one carrier').toBe(1)
      expect.soft(m.staleAfter, 'the rows a keystroke in a node linking to one carrier makes stale').toBe(1)
      expect.soft(m.keystroke.median, 'a keystroke in a node linking to one carrier').toBeLessThan(0.2)
      expect.soft(m.quiet.runs, 'a keystroke in a row that links nothing').toBeLessThanOrEqual(1)
    }, 900_000)

    it(`no slice of the column runs past 8 ms ${at}`, () => {
      expect(columns.get(blocks)?.built.longest).toBeLessThanOrEqual(8)
    })
  }

  it('runs as many statements for the same writes at every size', () => {
    /** Each line's statements at a size; undefined for a workspace that was not measured. */
    const runsAt = (size: number) => {
      const graph = graphs.get(size)
      const value = values.get(size)
      const column = columns.get(size)
      return {
        quiet: graph?.quiet.runs,
        referrer: graph?.referrer.runs,
        descendant: graph?.descendant.runs,
        link: graph?.link.runs,
        referrerLong: graph?.referrerLong.runs,
        linkLong: graph?.linkLong.runs,
        rowLong: graph?.rowLong.runs,
        items: graph?.items.runs,
        rowsEach: graph?.rowsEach.runs,
        rowsTogether: graph?.rowsTogether.runs,
        evaluation: value?.evaluation.runs,
        keystroke: value?.keystroke.runs,
        byProperty: value?.byProperty.runs,
        digit: value?.digit.runs,
        more: value?.more.runs,
        columnKeystroke: column?.keystrokeRuns,
        columnQuiet: column?.quiet.runs,
      }
    }
    const counts = SIZES.map(runsAt)
    for (const count of counts) expect(count).toEqual(counts[0])
  })
})
