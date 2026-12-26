// Formulas reading the nodes above them (#1576) against the lines of
// docs/plans/formula-ancestors.md section 8, at 100,000 and 1,000,000 blocks
// (the rest grown as plain rows under Home):
//
// - a formula reading PARENT, and ANCESTOR(#project) with the tag 5 levels
//   up, worked out: one statement more than the same formula reading a link;
// - a write naming no node a chain read holds (a digit typed in a row, a row
//   moved): no formula reading the nodes above runs again;
// - a page moved with 1,000 formulas under it whose tag reads walk past it,
//   a tag added to that page, and Extends changed on the tag those formulas
//   read: the 1,000 run again, one chain statement each, in 60 ms or less;
// - a property set by `=ANCESTOR(#project)*2` over 100,000 carriers, worked
//   out: within 3 µs a row of the same column with a link in its place;
// - the keeper's maps of the nodes above (`KeptAncestors`) for 10,000
//   formulas each walking 5 levels: 100 bytes a node walked or less;
// - the same writes run as many statements at both sizes.
//
// On demand, with the perf suite: ALEPH_PERF=1 (pnpm test:perf formula-perf),
// on the Mac. `ALEPH_PERF_FORMULA_SIZES` takes other sizes.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { FORMULA_KIND, formatOrgLink } from '@aleph/shared'
import { storedFormula } from '../../../test-support/writer-workspace.js'
import { counted } from '../../../test-support/counted.js'
import { dataHeap } from '../../../test-support/data-heap.js'
import { ChangeSets } from '../change-sets.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { createBlock, updateBlock } from './block-edits.js'
import type { Ctx } from './context.js'
import { KeptAncestors } from './formula-ancestors.js'
import { FormulaKeeper } from './formula-kept.js'
import { restGraphTriggers } from './graph-kept.js'
import { movePlacement } from './placement-edits.js'
import { setBlockKind } from './search.js'
import { addTag } from './tag-edits.js'
import { setTagExtends } from './tag-extends.js'

const SIZES = (process.env['ALEPH_PERF_FORMULA_SIZES'] ?? '100000,1000000').split(',').map(Number)
const CARRIERS = 100_000
const PAGE = 1_000
const HEAP = 10_000

const id = (n: number) => `01b2f800-0000-7a00-a000-${n.toString(16).padStart(12, '0')}`
const ROOT = '00000000-0000-0000-0000-000000000001'
const HOME = '00000000-0000-0000-0000-000000000008'
const PROJECT_TAG = id(1)
const TASK_TAG = id(2)
const COST = id(3)
const COST_FORMULA = id(4)
const PROJECT = id(10)
const OTHER = id(11)
const TASKS = id(12)
const FILLER = id(13)
const AREA_TAG = id(14)

const STAMP = '[2026-12-16 Wed 10:00]'
const head = (lvl: number, title: string, at: string, extra = '') =>
  `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${at}\n:CREATED: ${STAMP}\n${extra}:END:\n`
const PROJECT_LINK = formatOrgLink(PROJECT_TAG, 'project')

/** Two projects, a page of tasks under the first, #task binding Cost, set by a formula reading the project above. */
const SOURCE =
  head(1, 'Root', ROOT) +
  head(2, 'Library', '00000000-0000-0000-0000-000000000002') +
  head(2, 'Home', HOME) +
  head(3, '7  :project:', PROJECT) +
  head(4, 'Tasks', TASKS) +
  head(3, '9  :project:', OTHER) +
  head(3, 'Filler', FILLER) +
  head(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
  head(3, 'project', PROJECT_TAG) +
  head(3, 'area', AREA_TAG) +
  head(3, 'task', TASK_TAG) +
  head(4, 'Fields', id(9), ':KIND: fields\n') +
  `***** [[ref:${COST}][Cost]]\n` +
  head(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  head(3, 'Cost', COST, ':TYPE: number\n:MULTI: false\n:SET_BY: formula\n') +
  head(4, storedFormula('=1'), COST_FORMULA, ':KIND: formula\n')

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-formula-perf-ancestors-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** `n` rows under `parent`, written straight into the index; `tag`, each carrying it. */
function grow(parent: string, prefix: string, n: number, tag: string | null = null): void {
  if (n <= 0) return
  const rows = `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${String(n - 1)})`
  const block = `printf('${prefix}000000-0000-4000-a000-%012d', i)`
  db.transaction(() => {
    const graphBack = restGraphTriggers(db)
    db.exec(`${rows} INSERT INTO blocks (id, content, created_at, updated_at) SELECT ${block}, CAST(i % 97 AS TEXT), 0, 0 FROM n`)
    db.exec(
      `${rows} INSERT INTO placements (id, block_id, parent_id, position, created_at) ` +
        `SELECT printf('${prefix}100000-0000-4000-a000-%012d', i), ${block}, '${parent}', printf('a%08d', i), 0 FROM n`,
    )
    if (tag !== null) {
      db.exec(`${rows} INSERT INTO block_tags (block_id, tag, created_at) SELECT ${block}, '${tag}', 0 FROM n`)
      db.exec(`UPDATE tag_carriers SET count = (SELECT COUNT(*) FROM block_tags WHERE tag = '${tag}') WHERE tag = '${tag}'`)
      db.exec('DELETE FROM count_changes')
    }
    graphBack()
  })()
}

const rowId = (prefix: string, i: number) => `${prefix}000000-0000-4000-a000-${String(i).padStart(12, '0')}`

interface Took {
  runs: number
  ms: number
  changed: number
}

interface Measured {
  parent: Took
  link: Took
  tagged: Took
  tagLink: Took
  digit: Took
  moved: Took
  page: Took
  tagAdded: Took
  extended: Took
  heap: { walked: number; bytesPerNode: number }
}

/** A formula row of `typed` under `parent`. */
function formulaRow(ctx: Ctx, parent: string, typed: string, at: string): string {
  const f = createBlock(ctx, '', null, parent, at).block.id
  setBlockKind(ctx, f, FORMULA_KIND)
  updateBlock(ctx, f, storedFormula(typed), null)
  return f
}

/** A chain of `depth` plain nodes under `parent`; the last's id. */
function chain(ctx: Ctx, parent: string, depth: number): string {
  let at = parent
  for (let i = 0; i < depth; i++) at = createBlock(ctx, `Level ${String(i + 1)}`, null, at, 'a0').block.id
  return at
}

/** The workspace grown to `blocks`, each line of section 8 measured. */
async function measure(blocks: number): Promise<Measured> {
  const ctx: Ctx = { db, requestOrgSync: () => {} }
  grow(FILLER, 'f1', blocks - PAGE - 50)
  // The page: 1,000 formulas, each reading the project four levels and the page above it.
  const page = createBlock(ctx, 'Page', null, PROJECT, 'b0').block.id
  const under = chain(ctx, page, 3)
  for (let i = 0; i < PAGE; i++) formulaRow(ctx, under, `=ANCESTOR(${PROJECT_LINK})+${String(i)}`, `p${String(i).padStart(5, '0')}`)
  const deep = chain(ctx, PROJECT, 4)
  const keeper = new FormulaKeeper()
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
    return { runs: taken.runs, ms: performance.now() - t0, changed: taken.result.length }
  }
  const best = (write: (k: number) => void): Took => {
    const runs = [0, 1, 2, 3, 4].map((k) =>
      take(() => {
        write(k)
      }),
    )
    const fastest = runs.reduce((a, b) => (b.ms < a.ms ? b : a))
    return { ...fastest, runs: Math.max(...runs.map((r) => r.runs)) }
  }
  // A formula row typed again, reading PARENT or a link to the same node; the tag 5 levels up or a link to the project.
  const worked = (typed: (k: number) => string) => {
    const f = formulaRow(kept, deep, '=0', 'zz')
    // Warm: the node it reads is read once, as any formula's first read of a node is.
    take(() => updateBlock(kept, f, storedFormula(typed(9)), null))
    return best((k) => updateBlock(kept, f, storedFormula(typed(k)), null))
  }
  const parent = worked((k) => `=PARENT+${String(k)}`)
  const link = worked((k) => `=${formatOrgLink(deep, 'Level 4')}+${String(k)}`)
  const tagged = worked((k) => `=ANCESTOR(${PROJECT_LINK})+${String(k)}`)
  const tagLink = worked((k) => `=${formatOrgLink(PROJECT, '7')}+${String(k)}`)
  const digit = best((k) => updateBlock(ctx, rowId('f1', 5), String(10 + k), null))
  const fillerRow = db.prepare('SELECT id FROM placements WHERE block_id = ?').pluck().get(rowId('f1', 7)) as string
  const moved = best((k) => movePlacement(ctx, fillerRow, k % 2 === 0 ? HOME : FILLER, `m${String(k)}`))
  const pagePlace = db.prepare('SELECT id FROM placements WHERE block_id = ?').pluck().get(page) as string
  const pageMove = take(() => movePlacement(ctx, pagePlace, OTHER, 'b0'))
  const tagAdded = take(() => addTag(ctx, page, 'project'))
  const extended = take(() => setTagExtends(ctx, PROJECT_TAG, ['area']))
  changes.uninstall()
  return { parent, link, tagged, tagLink, digit, moved, page: pageMove, tagAdded, extended, heap: await ancestorsHeap() }
}

/** The keeper's maps of the nodes above for 10,000 formulas each walking 5 levels to a tagged node: bytes a node walked. */
async function ancestorsHeap(): Promise<{ walked: number; bytesPerNode: number }> {
  const levels = Array.from({ length: 5 }, (_, i) => `level-${String(i)}`)
  const before = await dataHeap()
  const maps = new KeptAncestors()
  for (let i = 0; i < HEAP; i++) {
    const self = `formula-${String(i).padStart(6, '0')}`
    maps.index(self, { placed: new Set([self, ...levels.slice(0, 4)]), tagged: new Set(levels), lineage: new Set([PROJECT_TAG]) }, true)
  }
  const bytes = (await dataHeap()) - before
  const walked = HEAP * 5
  expect(maps.size).toBeGreaterThan(HEAP)
  return { walked, bytesPerNode: bytes / walked }
}

/** A column of `typed` over `CARRIERS` #task nodes under the project, worked out from open: its landing in ms. */
async function column(typed: string): Promise<number> {
  const ctx: Ctx = { db, requestOrgSync: () => {} }
  grow(TASKS, 't1', CARRIERS, 'task')
  updateBlock(ctx, COST_FORMULA, storedFormula(typed), null)
  const sum = formulaRow(ctx, HOME, `=SUM(${formatOrgLink(TASK_TAG, 'task')}[${formatOrgLink(COST, 'Cost')}])`, 'zs')
  const keeper = new FormulaKeeper()
  const t0 = performance.now()
  keeper.open({ ...ctx, formulas: keeper })
  await keeper.settled()
  const ms = performance.now() - t0
  // The project's 7, twice, on every task.
  expect(keeper.fact(sum)).toEqual({ value: { kind: 'number', value: 14 * CARRIERS } })
  return ms
}

describe.skipIf(!process.env['ALEPH_PERF'])('formulas reading the nodes above them meet their targets (pnpm test:perf formula-perf)', () => {
  const results = new Map<number, Measured>()
  for (const blocks of SIZES) {
    it(`at ${blocks.toLocaleString('en')} blocks`, async () => {
      const m = await measure(blocks)
      results.set(blocks, m)
      console.log(`ancestors at ${String(blocks)}: ${JSON.stringify(m)}`)
      expect(m.parent.runs).toBeLessThanOrEqual(m.link.runs + 1)
      expect(m.tagged.runs).toBeLessThanOrEqual(m.tagLink.runs + 1)
      expect(m.parent.ms - m.link.ms).toBeLessThan(0.1)
      expect(m.tagged.ms - m.tagLink.ms).toBeLessThan(0.2)
      expect(m.digit.changed).toBe(0)
      expect(m.moved.changed).toBe(0)
      // Each of the 1,000 read again, one chain statement each; Extends to #area changes no value.
      for (const line of [m.page, m.tagAdded, m.extended]) {
        expect(line.runs).toBeGreaterThanOrEqual(PAGE)
        expect(line.ms).toBeLessThan(60)
      }
      expect(m.page.changed).toBe(PAGE)
      expect(m.heap.bytesPerNode).toBeLessThan(100)
    }, 600_000)
  }

  it('runs as many statements for the same writes at every size', () => {
    const [small, large] = SIZES.map((s) => results.get(s))
    if (small === undefined || large === undefined) return
    for (const line of ['parent', 'tagged', 'digit', 'moved', 'page', 'tagAdded', 'extended'] as const) expect(large[line].runs, line).toBe(small[line].runs)
  })

  it(`works out a column over ${CARRIERS.toLocaleString('en')} carriers reading ANCESTOR within 3 µs a row of one reading a link`, async () => {
    const withLink = await column(`=${formatOrgLink(PROJECT, '7')}*2`)
    db.close()
    rmSync(dir, { recursive: true, force: true })
    dir = mkdtempSync(join(tmpdir(), 'aleph-formula-perf-ancestors-'))
    db = openDatabase(dir)
    loadWorkspace(db, SOURCE)
    const withAncestor = await column(`=ANCESTOR(${PROJECT_LINK})*2`)
    const perRowUs = ((withAncestor - withLink) * 1000) / CARRIERS
    console.log(`ancestors column: link ${withLink.toFixed(0)} ms, ANCESTOR ${withAncestor.toFixed(0)} ms, ${perRowUs.toFixed(2)} µs a row more`)
    expect(perRowUs).toBeLessThan(3)
  }, 600_000)
})
