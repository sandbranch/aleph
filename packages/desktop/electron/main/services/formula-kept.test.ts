// Every formula's value kept as the writes come (FX2, docs/plans/fx2-formula-rows.md
// 2.4, `formula-kept.ts`). Over the writer's walk, with steps that write number
// rows, make formulas reading links, CHILDREN, ABOVE and a search node, make
// mention rows, make a cycle and break it, and trash and restore formulas (the
// walk itself places clones, moves rows, trashes and restores them and edits
// text), every kept value equals a keeper built from scratch after each write:
// with the lists short, and with them past the keeper's lengths, read whole on
// a thread that answers late and placed row by row. Then a formula never sums
// itself, a cycle shows on each formula in it, TODAY changes at midnight, a
// change set naming nothing a formula reads runs no statement, and a window's
// read of values.
//
// The walk reads the graph too (FX6 step 4, docs/plans/fx6-nodes-and-lists.md
// D9 to D14): formulas over who links to a node, what it links to, where it
// is placed, what sits under it, and the rows beside and above them, with
// steps that type a link to a node they read and take it away, set a
// property's value naming one and clear it, trash a referrer, and add, move
// and trash a row under a node whose DESCENDANTS are read. Then the single
// cases: a count of who links to a node following a link typed elsewhere, and
// a list leaving THIS out when THIS is a sentence's row or a cell's holder.
//
// And the day a node sits in (FX6 step 5, D16, D17, D23): after every fourth
// step the walk takes one about days, which makes a formula over DAYOF of one
// node or of a list, makes a row in a day, or moves a row to a day or the
// page it sits in to another. `formula-built-ins.test.ts` holds the single
// cases.
//
// The oracle is a second keeper, opened on the index as it stands: the same
// evaluator over the same reads, so what is held is that each change set
// reaches every value it changes. The evaluator's own answers are held by
// `packages/shared/src/formula/evaluate.test.ts`; `formula-world.test.ts`
// holds what a row yields.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { FORMULA_KIND, formulaCellKey, inlineCellKey, type KeptFormula } from '@aleph/shared'
import { DIRECTOR, FILM, HOME, MENTION, PERSON, PROJECT, SEARCH, SOURCE, seeded, storedFormula, walkOps } from '../../../test-support/writer-workspace.js'
import { counted } from '../../../test-support/counted.js'
import { letGo } from '../../../test-support/let-go.js'
import { ChangeSets } from '../change-sets.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { createBlock, setBlockNote, updateBlock } from './block-edits.js'
import { addPropertyValue, removePropertyValue } from './block-properties.js'
import { getOrCreateDate } from './calendar-dates.js'
import { movePlacement } from './placement-edits.js'
import type { Ctx } from './context.js'
import { createFieldFormula } from './field-formula.js'
import { rowHash, type RowHash } from './formula-columns.js'
import { columnKey, columnKeyParts } from './formula-field-columns.js'
import { readGraphColumns } from './formula-graph-lists.js'
import { FormulaKeeper } from './formula-kept.js'
import { readFormulas, readListColumns } from './formula-world.js'
import { executeSearchQuery, searchResultIds, setBlockKind } from './search.js'
import { SearchKeeper } from './search-kept.js'
import { getSearchQuery } from './search-queries.js'
import { updatePropertyDefinition } from './property-definitions.js'
import { fieldRowId } from './tag-fields.js'
import { restoreBlock, trashBlock } from './trash.js'
import { TrashHeldWatch } from './trash-held.js'

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-formula-kept-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/**
 * The walk's index with a keeper beside it and the kept searches before it,
 * each change set given to both as the session's drain gives them. `late`:
 * a long list, of a node's rows or read from the graph, is read on a thread
 * that answers once the writes made right after have gone. `short`: the
 * keeper's lengths lowered, so the walk's lists take the long path.
 */
function session(options: { late?: boolean; short?: boolean; hash?: RowHash } = {}) {
  const hash = options.hash ?? rowHash
  const trashHeld = new TrashHeldWatch(db)
  trashHeld.install()
  const changes = new ChangeSets(db)
  changes.install()
  const searches = new SearchKeeper()
  const heard: Array<readonly string[] | 'all'> = []
  const keeper = new FormulaKeeper({
    searchRows: async (c, id) => (getSearchQuery(c, id) === null ? null : await searchResultIds(c, id)),
    wholeRows:
      options.late === true
        ? async (parent, mark) => {
            const columns = readListColumns(db, parent, mark, hash)
            await new Promise((resolve) => setImmediate(resolve))
            return { columns }
          }
        : null,
    graphRows:
      options.late === true
        ? async (key, mark) => {
            const read = readGraphColumns(db, key, mark, hash)
            await new Promise((resolve) => setImmediate(resolve))
            return read
          }
        : null,
    heard: (ids) => heard.push(ids),
    ...(options.short === true ? { limits: { whole: 3, moved: 4, thread: 6 } } : {}),
    hash,
  })
  const ctx: Ctx = {
    db,
    requestOrgSync: () => {
      trashHeld.settle()
    },
    searches,
    formulas: keeper,
  }
  const step = (): string[] => {
    const body = changes.drain()
    if (body === null) return []
    const named = searches.take(ctx, body)
    return keeper.take(ctx, { ...body, results: [...named.now, ...named.later] })
  }
  return { ctx, keeper, step, heard, changes }
}

/** Every live formula's value as a keeper opened now works it out. */
async function fromScratch(): Promise<Record<string, KeptFormula | undefined>> {
  const fresh = await freshKeeper()
  return Object.fromEntries(readFormulas(db).map(([id]) => [id, fresh.fact(id)]))
}

/** Each live formula's readers, sorted, as a keeper reads them. */
function dependents(keeper: FormulaKeeper): Record<string, string[]> {
  return Object.fromEntries(readFormulas(db).map(([id]) => [id, [...keeper.dependentsOf(id)].sort()]))
}

/** A keeper opened on the index as it stands, its values worked out. */
async function freshKeeper(): Promise<FormulaKeeper> {
  const plain: Ctx = { db, requestOrgSync: () => {} }
  const fresh = new FormulaKeeper({
    searchRows: async (c, id) => {
      const query = getSearchQuery(c, id)
      return query === null ? null : (await executeSearchQuery(plain, id, query)).map((r) => r.block.id)
    },
  })
  fresh.open(plain)
  await fresh.settled()
  return fresh
}

function kept(keeper: FormulaKeeper): Record<string, KeptFormula | undefined> {
  return Object.fromEntries(readFormulas(db).map(([id]) => [id, keeper.fact(id)]))
}

const formulaIds = () =>
  db.prepare(`SELECT id FROM blocks WHERE kind = '${FORMULA_KIND}' AND id NOT IN (SELECT block_id FROM trash) ORDER BY rowid`).pluck().all() as string[]

/** A hash as weak as can be: every id in one of three. */
const weakHash: RowHash = (id) => id.charCodeAt(id.length - 1) % 3

/** `id` made a formula of `typed`, as the gesture and the typing do. */
function asFormula(ctx: Ctx, id: string, typed: string): void {
  setBlockKind(ctx, id, FORMULA_KIND)
  updateBlock(ctx, id, storedFormula(typed), null)
}

describe('the kept formulas', () => {
  const STEPS = Number(process.env['ALEPH_WALK_STEPS'] ?? 300)
  const runs = [
    { seed: 0xf02a, late: false, short: false, weak: false },
    { seed: 0xf02b, late: true, short: true, weak: false },
    // Every id in one of three hashes: each row a change set names is found among others, and its read picks it out.
    { seed: 0xf02c, late: true, short: true, weak: true },
  ] as const
  for (const { seed, late, short, weak } of runs) {
    it(`equal a keeper built from scratch after every write of a ${String(STEPS)}-step walk (seed ${seed.toString(16)}${short ? ', lists past the keeper’s lengths, read late' : ''}${weak ? ', ids sharing three hashes' : ''})`, async () => {
      const { ctx, keeper, step } = session({ late, short, ...(weak ? { hash: weakHash } : {}) })
      const random = seeded(seed)
      const { ops, at, pick, live } = walkOps(ctx, random, { calendar: false })
      const any = () => pick([...live(), ...formulaIds()])
      const home = new Set(db.prepare('SELECT block_id FROM placements WHERE parent_id = ?').pluck().all(HOME) as string[])
      const homeRows = () =>
        live().filter((id) => home.has(id) || db.prepare('SELECT 1 FROM placements WHERE block_id = ? AND parent_id = ?').get(id, HOME) !== undefined)
      ops.push(
        // Number rows, written and made, Home's most of all, whose rows many formulas read.
        () => updateBlock(ctx, pick(live()), String(Math.floor(random() * 100) / 4), null),
        () => updateBlock(ctx, pick(homeRows()), String(Math.floor(random() * 100) / 4), null),
        () => createBlock(ctx, String(at.n % 17), null, pick([HOME, ...live()]), `f${String(at.n).padStart(5, '0')}`),
        // Formulas over their rows, over links, over a search node's results, over the clock.
        () => {
          asFormula(ctx, pick(live()), `Sum ${String(at.n)} =SUM(CHILDREN)`)
        },
        () => {
          asFormula(ctx, pick(live()), `=[[id:${any()}][a]]+[[id:${any()}][b]]*2`)
        },
        () => {
          asFormula(ctx, pick(live()), `=COUNT([[id:${SEARCH}][Open tasks]])+SUM([[id:${pick([HOME, ...live()])}][x]])`)
        },
        () => {
          asFormula(ctx, pick(live()), `=IF(TODAY()>0;SUM(ABOVE);0)`)
        },
        // A row that is one link, which reads as its node.
        () => updateBlock(ctx, pick(live()), `[[id:${any()}][m]]`, null),
        // A cycle made, and broken.
        () => {
          const [a, b] = [pick(formulaIds()), pick(formulaIds())]
          updateBlock(ctx, a, storedFormula(`=[[id:${b}][b]]+1`), null)
          updateBlock(ctx, b, storedFormula(`=[[id:${a}][a]]`), null)
        },
        () => updateBlock(ctx, pick(formulaIds()), storedFormula(`=${String(at.n)}`), null),
        // A formula trashed, and brought back.
        () => {
          trashBlock(ctx, pick(formulaIds()))
        },
        () => restoreBlock(ctx, pick(db.prepare('SELECT block_id FROM trash ORDER BY rowid').pluck().all() as string[])),
      )
      // The graph (FX6 step 4). The nodes most of its formulas read, so a write to one reaches several.
      const hub = () => pick([PROJECT, PERSON, HOME, pick(live())])
      const graphs = new Set<string>()
      const values: string[] = []
      const referrers = (node: string) =>
        db
          .prepare(
            "SELECT b.id FROM block_links l JOIN blocks b ON b.id = l.source_id WHERE l.target = ? AND l.kind = 'id' AND l.source_kind = 'block' " +
              'AND b.id NOT IN (SELECT block_id FROM trash) ORDER BY b.rowid',
          )
          .pluck()
          .all(node) as string[]
      const below = (node: string) =>
        db
          .prepare(
            'WITH RECURSIVE u(id) AS (SELECT block_id FROM placements WHERE parent_id = ? ' +
              'UNION SELECT p.block_id FROM placements p JOIN u ON p.parent_id = u.id) ' +
              'SELECT b.id FROM u JOIN blocks b ON b.id = u.id WHERE b.id NOT IN (SELECT block_id FROM trash) ORDER BY b.rowid',
          )
          .pluck()
          .all(node) as string[]
      const firstPlace = (row: string) =>
        db.prepare('SELECT id FROM placements WHERE block_id = ? ORDER BY created_at, rowid LIMIT 1').pluck().get(row) as string
      /** A row made a formula of `body`, one of the graph's. */
      const graph = (body: (of: string) => string) => () => {
        const id = pick(live())
        asFormula(ctx, id, body(`[[id:${hub()}][x]]`))
        graphs.add(id)
      }
      // Each list is summed and counted, an error in a row it reads the formula's own value, or counted alone, which reads
      // past an error: a cycle through one shows on the same formulas in any order (#1707, `formula-cycles.test.ts`).
      const both = (list: string) => (random() < 0.5 ? `SUM(${list})+COUNTA(${list})*100` : `COUNTA(${list})*100`)
      ops.push(
        // Formulas over who links to a node, what it links to, where it is placed, what sits under it, and the rows beside and above.
        graph((of) => `=${both(`REFS(${of})`)}`),
        graph((of) => `=${both(`REFS(${of}; [[[id:${DIRECTOR}][director]]])`)}`),
        graph((of) => `=${both(`LINKS(${of})`)}+${both(`PLACES(${of})`)}`),
        graph((of) => `=${both(`DESCENDANTS(${of})`)}`),
        graph(() => `=${both('REFS(THIS)')}+${both('REFS(PARENT)')}`),
        graph(() => `=${both('SIBLINGS')}`),
        graph(() => `=${both('ANCESTORS')}+${both('DESCENDANTS(PARENT)')}`),
        graph(() => `=LET(n; ANCESTOR(2); ${both('LINKS(n)')}+${both('PLACES(n)')})`),
        // A link added to a node they read, and removed.
        () => updateBlock(ctx, pick(live()), `See [[id:${hub()}][x]] ${String(at.n)}`, null),
        () => updateBlock(ctx, pick([...referrers(PROJECT), ...referrers(PERSON), ...referrers(HOME)]), `No link ${String(at.n)}`, null),
        // A property's value naming one set, and cleared.
        () => {
          const holder = pick(live())
          values.push(addPropertyValue(ctx, { id: fieldRowId(holder, DIRECTOR), blockId: holder, propertyId: DIRECTOR }, '', hub()).id)
        },
        () => {
          const value = values.pop()
          if (value !== undefined) removePropertyValue(ctx, value)
        },
        // A referrer trashed; the walk's own step restores it.
        () => {
          trashBlock(ctx, pick([...referrers(PROJECT), ...referrers(PERSON), ...referrers(HOME)]))
        },
        // A row added, moved and trashed under a node whose DESCENDANTS are read.
        () => createBlock(ctx, String(at.n % 13), null, pick([PROJECT, ...below(PROJECT)]), `g${String(at.n).padStart(5, '0')}`),
        () => movePlacement(ctx, firstPlace(pick(below(pick([PROJECT, HOME])))), pick([HOME, PROJECT, ...below(PROJECT)]), `h${String(at.n).padStart(5, '0')}`),
        () => {
          trashBlock(ctx, pick(below(PROJECT)))
        },
      )
      // The day a node sits in (FX6 step 5). DAYOF reads no value, so none of these stands in a cycle.
      const days = new Set<string>()
      const october = () => getOrCreateDate(ctx, 2026, 10, 1 + Math.floor(random() * 5)).dayId
      const pageOf = (row: string) =>
        db.prepare('SELECT parent_id FROM placements WHERE block_id = ? AND parent_id IS NOT NULL ORDER BY created_at, rowid LIMIT 1').pluck().get(row) as
          | string
          | undefined
      /** A formula of `body`, one reading days, made in a day or under a row, which a step moves to one. */
      const dayOf = (body: (of: string) => string) => () => {
        const parent = random() < 0.4 ? october() : pick(live())
        const id = createBlock(ctx, '', null, parent, `k${String(at.n).padStart(5, '0')}`).block.id
        asFormula(ctx, id, body(`[[id:${hub()}][x]]`))
        days.add(id)
      }
      // A row moved to a day: any row, or one of the nodes the formulas read, with everything under it.
      const toDay = () => {
        movePlacement(ctx, firstPlace(pick([PROJECT, PERSON, pick(live()), pick(live())])), october(), `i${String(at.n).padStart(5, '0')}`)
      }
      // The page above a formula reading days as often as any other, or the page above that one, so the days it reads
      // change with no row of its lists named.
      const pageToDay = () => {
        const near = pageOf(random() < 0.5 ? pick([...days]) : pick(live()))
        const page = near !== undefined && random() < 0.35 ? (pageOf(near) ?? near) : near
        if (page !== undefined && page !== HOME && live().includes(page)) movePlacement(ctx, firstPlace(page), october(), `j${String(at.n).padStart(5, '0')}`)
      }
      // The steps about days, one following every fourth step of the walk: picked among the others they would come too seldom to meet.
      const dayOps = [
        // One node's day: the formula's own, its parent's, a node's it links.
        dayOf(() => '=DAYOF(THIS)'),
        dayOf(() => '=DAYOF(PARENT)'),
        dayOf((of) => `=DAYOF(${of})`),
        // The days across a list: of who links to a node, of what it links to and where it is placed, of what sits
        // under it, of the rows beside the formula.
        dayOf((of) => `=MAX(DAYOF(REFS(${of})))`),
        dayOf((of) => `=MAX(DAYOF(LINKS(${of})))`),
        dayOf((of) => `=MAX(DAYOF(PLACES(${of})))`),
        dayOf((of) => `=COUNT(DAYOF(DESCENDANTS(${of})))`),
        dayOf(() => '=MAX(DAYOF(SIBLINGS))'),
        dayOf(() => '=MIN(DAYOF(DESCENDANTS(PARENT)))'),
        // And of a search node's results, a list kept by its blocks that a move reads again no part of.
        dayOf(() => `=MAX(DAYOF(SORT([[id:${SEARCH}][Open tasks]])))`),
        // A row made in a day, linking to a node they read.
        () => createBlock(ctx, `Met [[id:${hub()}][x]] ${String(at.n)}`, null, october(), `l${String(at.n).padStart(5, '0')}`),
        // A row moved to a day, and the page it sits in moved to another: every row under the page changes.
        toDay,
        toDay,
        toDay,
        pageToDay,
        pageToDay,
        pageToDay,
      ]
      keeper.open(ctx)
      await keeper.settled()
      let changed = 0
      let numbers = 0
      let graphChanged = 0
      let daysChanged = 0
      let dated = 0
      /** One of `from` run, its change set given to the keeper, and every kept value held to a keeper built now. */
      const walk = async (from: ReadonlyArray<() => void>, label: string) => {
        try {
          pick(from)()
        } catch {
          // A refused operation changes nothing, or rolls back what it began.
        }
        const named = step()
        if (named.length > 0) changed++
        if (named.some((id) => graphs.has(id))) graphChanged++
        if (named.some((id) => days.has(id))) daysChanged++
        await keeper.settled()
        const now = kept(keeper)
        const fresh = await freshKeeper()
        expect(now, label).toEqual(Object.fromEntries(readFormulas(db).map(([id]) => [id, fresh.fact(id)])))
        // Who reads each formula, as the picker leaves them out (FX3 2.4): the same as a keeper built now says.
        expect(dependents(keeper), label).toEqual(dependents(fresh))
        if (Object.values(now).some((v) => v !== undefined && 'value' in v && v.value.kind === 'number')) numbers++
        if (Object.values(now).some((v) => v !== undefined && 'value' in v && v.value.kind === 'date')) dated++
      }
      for (at.n = 0; at.n < STEPS; at.n++) {
        await walk(ops, `step ${String(at.n)}`)
        if (at.n % 4 === 3) await walk(dayOps, `step ${String(at.n)}, its step about days`)
        if (at.n % 10 === 9) await letGo()
      }
      // The walk made formulas, its writes changed their values often (46 and 52 steps of 300
      // when written), and most steps held a formula whose value is a number.
      expect(formulaIds().length).toBeGreaterThan(3)
      expect(changed).toBeGreaterThan(STEPS / 20)
      expect(numbers).toBeGreaterThan(STEPS / 2)
      // It made formulas reading the graph (16 to 22 when written), and a write changed one's value in 46 or 47 steps of 300.
      expect(graphs.size).toBeGreaterThan(STEPS / 40)
      expect(graphChanged).toBeGreaterThan(STEPS / 20)
      // It made formulas reading days (39 to 47 when written), a write changed one's value in 66 to 117 of the 375
      // writes, and most of them held a formula whose value is a day (225 to 363).
      expect(days.size).toBeGreaterThan(STEPS / 20)
      expect(daysChanged).toBeGreaterThan(STEPS / 20)
      expect(dated).toBeGreaterThan(STEPS / 4)
    }, 240_000)
  }
})

/** Home's rows: `12`, `8`, a formula, a row that is no number. */
function budget(ctx: Ctx) {
  const row = (text: string, n: number) => createBlock(ctx, text, null, HOME, `z${String(n).padStart(3, '0')}`).block.id
  const twelve = row('12', 1)
  const eight = row('8', 2)
  const total = row('', 3)
  asFormula(ctx, total, 'Total =SUM(ABOVE)')
  const words = row('Some words', 4)
  return { twelve, eight, total, words }
}

describe('a formula', () => {
  it('sums the rows above it and follows a number typed in one, in the change set that typed it', async () => {
    const { ctx, keeper, step } = session()
    const { twelve, total } = budget(ctx)
    step()
    keeper.open(ctx)
    await keeper.settled()
    expect(keeper.fact(total)).toEqual({ value: { kind: 'number', value: 20 } })
    updateBlock(ctx, twelve, '15', null)
    expect(step()).toEqual([total])
    expect(keeper.fact(total)).toEqual({ value: { kind: 'number', value: 23 } })
  })

  it('never sums itself: a list of its own node’s rows leaves it out', async () => {
    const { ctx, keeper, step } = session()
    const { eight } = budget(ctx)
    const parent = createBlock(ctx, 'Parent', null, HOME, 'zz').block.id
    createBlock(ctx, '5', null, parent, 'a')
    const own = createBlock(ctx, '', null, parent, 'b').block.id
    asFormula(ctx, own, `=SUM([[id:${parent}][Parent]])+[[id:${eight}][8]]`)
    step()
    keeper.open(ctx)
    await keeper.settled()
    expect(keeper.fact(own)).toEqual({ value: { kind: 'number', value: 13 } })
  })

  it('works a list out item by item over its kept rows and follows a write in one; a result that is a list is kept as its summary (FX6 steps 1 and 6)', async () => {
    const { ctx, keeper, step } = session()
    const { twelve } = budget(ctx)
    const row = (n: number) => createBlock(ctx, '', null, HOME, `z${String(n).padStart(3, '0')}`).block.id
    const doubled = row(5)
    // The rows above: 12, 8, Total (20) and a row of words, whose item is an error of its own.
    asFormula(ctx, doubled, '=SUM(IFERROR(ABOVE * 2; 0))')
    const list = row(6)
    asFormula(ctx, list, '=ABOVE * 2')
    step()
    keeper.open(ctx)
    await keeper.settled()
    expect(keeper.fact(doubled)).toEqual({ value: { kind: 'number', value: 80 } })
    // The list is kept as its summary (FX6 step 6): every row above, doubled, a row of words an error of its own.
    const kept = keeper.fact(list)
    expect(kept).toMatchObject({ value: { kind: 'list', of: 'values' } })
    const head = kept !== undefined && 'value' in kept && kept.value.kind === 'list' ? kept.value.head : []
    expect(head.slice(-5).map((item) => (item.kind === 'number' ? item.value : item.kind))).toEqual([24, 16, 40, 'error', 160])
    updateBlock(ctx, twelve, '15', null)
    expect(step()).toContain(doubled)
    expect(keeper.fact(doubled)).toEqual({ value: { kind: 'number', value: 92 } })
    expect(keeper.fact(doubled)).toEqual((await freshKeeper()).fact(doubled))
  })

  for (const short of [false, true]) {
    it(`filters and sorts its kept rows, a list function’s list given to the function around it, and follows a write in one (FX6 step 2${short ? ', lists past the keeper’s lengths, read late' : ''})`, async () => {
      const { ctx, keeper, step } = session(short ? { late: true, short: true } : {})
      const parent = createBlock(ctx, 'Parent', null, HOME, 'zz').block.id
      const under = (text: string, of: string, at: string) => createBlock(ctx, text, null, of, at).block.id
      under('6', parent, 'a')
      const over = under('', parent, 'b')
      const two = under('2', over, 'a')
      for (const [text, at] of [
        ['5', 'b'],
        ['9', 'c'],
        ['4', 'd'],
      ] as const) {
        under(text, over, at)
      }
      under('1', parent, 'c')
      // It sits among the rows it sorts: the list leaves it out.
      const sorted = under('', parent, 'd')
      under('30', parent, 'e')
      asFormula(ctx, over, '=SUM(FILTER(CHILDREN; CHILDREN > 3))')
      asFormula(ctx, sorted, `=TEXTJOIN("|"; FALSE; SORT([[id:${parent}][Parent]]; 1; -1))`)
      step()
      keeper.open(ctx)
      await keeper.settled()
      // By hand: 5 + 9 + 4; then 6, that 18, 1 and 30, largest first.
      expect(keeper.fact(over)).toEqual({ value: { kind: 'number', value: 18 } })
      expect(keeper.fact(sorted)).toEqual({ value: { kind: 'text', value: '30|18|6|1' } })
      updateBlock(ctx, two, '7', null)
      expect(step()).toEqual(expect.arrayContaining([over, sorted]))
      await keeper.settled()
      expect(keeper.fact(over)).toEqual({ value: { kind: 'number', value: 25 } })
      expect(keeper.fact(sorted)).toEqual({ value: { kind: 'text', value: '30|25|6|1' } })
      const fresh = await freshKeeper()
      expect(keeper.fact(over)).toEqual(fresh.fact(over))
      expect(keeper.fact(sorted)).toEqual(fresh.fact(sorted))
    })
  }

  it('in a cycle shows #REF! on every formula in it, and its value again once the cycle is broken', async () => {
    const { ctx, keeper, step } = session()
    const { total } = budget(ctx)
    const a = createBlock(ctx, '', null, HOME, 'za').block.id
    const b = createBlock(ctx, '', null, HOME, 'zb').block.id
    asFormula(ctx, a, `=[[id:${b}][b]]+1`)
    asFormula(ctx, b, `=IFERROR([[id:${a}][a]];7)`)
    step()
    keeper.open(ctx)
    await keeper.settled()
    const cycle = { value: { kind: 'error', code: '#REF!', why: 'cycle' } }
    expect(keeper.fact(a)).toEqual(cycle)
    expect(keeper.fact(b)).toEqual(cycle)
    expect(keeper.fact(total)).toEqual({ value: { kind: 'number', value: 20 } })
    updateBlock(ctx, a, storedFormula('=2'), null)
    expect(step().sort()).toEqual([a, b].sort())
    expect(keeper.fact(b)).toEqual({ value: { kind: 'number', value: 2 } })
  })

  it('reading the clock changes at midnight, and only those formulas are named', async () => {
    const { ctx, keeper, step } = session()
    const { total } = budget(ctx)
    const day = createBlock(ctx, '', null, HOME, 'zd').block.id
    asFormula(ctx, day, '=TODAY()')
    step()
    keeper.open(ctx, new Date(2026, 11, 9, 23, 59))
    await keeper.settled()
    expect(keeper.fact(day)).toEqual({ value: { kind: 'date', day: '2026-12-09' } })
    expect(keeper.midnight(ctx, new Date(2026, 11, 10, 0, 0, 1))).toEqual([day])
    expect(keeper.fact(day)).toEqual({ value: { kind: 'date', day: '2026-12-10' } })
    expect(keeper.fact(total)).toEqual({ value: { kind: 'number', value: 20 } })
  })

  it('a change set naming nothing a formula reads runs no statement', async () => {
    const { ctx, keeper, step, changes } = session()
    budget(ctx)
    // A row under a node no formula reads: Home's rows are read, the Project's are not.
    const other = createBlock(ctx, 'Elsewhere', null, PROJECT, 'zq').block.id
    step()
    keeper.open(ctx)
    await keeper.settled()
    setBlockNote(ctx, other, 'A note')
    const body = changes.drain()
    expect(body?.blocks).toContain(other)
    const taken = counted(db, () => keeper.take(ctx, { ...(body ?? { blocks: [], places: [], lists: [], results: [] }), results: [] }))
    expect(taken.result).toEqual([])
    expect(taken.runs).toBe(0)
  })

  it('gives a window each value as a link yields it: a formula’s kept result, any other node’s own', async () => {
    const { ctx, keeper, step } = session()
    const { twelve, total, words } = budget(ctx)
    step()
    keeper.open(ctx)
    expect(keeper.valuesOf(ctx, [total])).toEqual({ [total]: { pending: true } })
    await keeper.settled()
    expect(keeper.valuesOf(ctx, [total, twelve, words])).toEqual({
      [total]: { value: { kind: 'number', value: 20 } },
      [twelve]: { value: { kind: 'number', value: 12 } },
      [words]: { value: { kind: 'text', value: 'Some words' } },
    })
  })

  it('is worked out again whole when the numbers settings change, and the windows hear every value', async () => {
    const { ctx, keeper, step, heard } = session()
    const { eight, total } = budget(ctx)
    updateBlock(ctx, eight, '8,5', null)
    step()
    keeper.open(ctx)
    await keeper.settled()
    // A point workspace: "8,5" is no number, and SUM leaves it out.
    expect(keeper.fact(total)).toEqual({ value: { kind: 'number', value: 12 } })
    expect(keeper.numbersChanged(ctx)).toBe(false)
    db.prepare('INSERT OR REPLACE INTO workspace_settings (key, value, updated_at) VALUES (?, ?, 0), (?, ?, 0)').run(
      JSON.stringify(['numbers', 'decimalMark']),
      JSON.stringify(','),
      JSON.stringify(['numbers', 'separator']),
      JSON.stringify(';'),
    )
    heard.length = 0
    expect(keeper.numbersChanged(ctx)).toBe(true)
    expect(keeper.fact(total)).toEqual({ pending: true })
    await keeper.settled()
    expect(keeper.fact(total)).toEqual({ value: { kind: 'number', value: 20.5 } })
    expect(heard).toEqual(['all'])
  })
})

// The lists a formula reads from the graph, and the rows beside it (FX6 step 4,
// docs/plans/fx6-nodes-and-lists.md D9 to D14). THIS is the formula row
// itself, so a row under a node counts who links to that node with PARENT;
// COUNT counts numbers, as in a spreadsheet, and COUNTA every node.
describe('a formula reading the graph', () => {
  const num = (value: number): KeptFormula => ({ value: { kind: 'number', value } })
  const row = (ctx: Ctx, text: string, at: string, parent = HOME) => createBlock(ctx, text, null, parent, at).block.id
  const formulaRow = (ctx: Ctx, typed: string, at: string, parent = HOME) => {
    const id = row(ctx, '', at, parent)
    asFormula(ctx, id, typed)
    return id
  }
  const director = (holder: string) => ({ id: fieldRowId(holder, DIRECTOR), blockId: holder, propertyId: DIRECTOR })
  const ana = `[[id:${PERSON}][Ana]]`

  for (const short of [false, true]) {
    it(`counts who links to a node and follows a link typed elsewhere, a value set and cleared, a referrer trashed and restored${short ? ' (lists past the keeper’s lengths, read late)' : ''}`, async () => {
      const { ctx, keeper, step } = session(short ? { late: true, short: true } : {})
      // Under Ana, whom a row mentions and a film names in its Director.
      const linked = formulaRow(ctx, '=COUNTA(REFS(PARENT))', 'a', PERSON)
      const numbers = formulaRow(ctx, '=COUNT(REFS(PARENT))', 'b', PERSON)
      const own = formulaRow(ctx, '=COUNTA(REFS(THIS))', 'z900')
      const other = row(ctx, 'A meeting', 'z901')
      const seven = row(ctx, '7', 'z902')
      step()
      keeper.open(ctx)
      await keeper.settled()
      const read = async () => {
        await keeper.settled()
        return [linked, numbers, own].map((f) => keeper.fact(f))
      }
      expect(await read()).toEqual([num(2), num(0), num(0)])
      // A link typed elsewhere, and one to the formula row itself.
      updateBlock(ctx, other, `A meeting with ${ana}`, null)
      expect(step()).toContain(linked)
      expect(await read()).toEqual([num(3), num(0), num(0)])
      updateBlock(ctx, other, `A meeting about [[id:${own}][the count]]`, null)
      expect(step()).toEqual(expect.arrayContaining([linked, own]))
      expect(await read()).toEqual([num(2), num(0), num(1)])
      // A number row naming Ana in a property: one more node, and the one COUNT counts.
      const value = addPropertyValue(ctx, director(seven), '', PERSON)
      expect(step()).toEqual(expect.arrayContaining([linked, numbers]))
      expect(await read()).toEqual([num(3), num(1), num(1)])
      removePropertyValue(ctx, value.id)
      expect(step()).toEqual(expect.arrayContaining([linked, numbers]))
      expect(await read()).toEqual([num(2), num(0), num(1)])
      // A referrer in the Trash, and back.
      trashBlock(ctx, MENTION)
      expect(step()).toContain(linked)
      expect(await read()).toEqual([num(1), num(0), num(1)])
      restoreBlock(ctx, MENTION)
      expect(step()).toContain(linked)
      expect(await read()).toEqual([num(2), num(0), num(1)])
      expect(kept(keeper)).toEqual(await fromScratch())
    })
  }

  it('follows a row added, moved and trashed under a node whose DESCENDANTS it reads, at any depth', async () => {
    const { ctx, keeper, step } = session()
    const shelf = row(ctx, 'Shelf', 'z900')
    const box = row(ctx, 'Box', 'a', shelf)
    row(ctx, '3', 'a', box)
    const total = formulaRow(ctx, `=SUM(DESCENDANTS([[id:${shelf}][Shelf]]))`, 'z901')
    const elsewhere = row(ctx, 'Elsewhere', 'z902')
    step()
    keeper.open(ctx)
    await keeper.settled()
    expect(keeper.fact(total)).toEqual(num(3))
    const four = row(ctx, '4', 'b', box)
    expect(step()).toEqual([total])
    expect(keeper.fact(total)).toEqual(num(7))
    movePlacement(ctx, db.prepare('SELECT id FROM placements WHERE block_id = ?').pluck().get(four) as string, elsewhere, 'a')
    expect(step()).toEqual([total])
    expect(keeper.fact(total)).toEqual(num(3))
    movePlacement(ctx, db.prepare('SELECT id FROM placements WHERE block_id = ?').pluck().get(four) as string, shelf, 'b')
    expect(step()).toEqual([total])
    expect(keeper.fact(total)).toEqual(num(7))
    trashBlock(ctx, box)
    expect(step()).toEqual([total])
    expect(keeper.fact(total)).toEqual(num(4))
    expect(kept(keeper)).toEqual(await fromScratch())
  })

  it('reads the rows beside it and the nodes above it, and hears its row moved', async () => {
    const { ctx, keeper, step } = session()
    const shelf = row(ctx, 'Shelf', 'z900')
    row(ctx, '3', 'a', shelf)
    row(ctx, '4', 'b', shelf)
    const beside = formulaRow(ctx, '=SUM(SIBLINGS)', 'c', shelf)
    const above = formulaRow(ctx, '=COUNTA(ANCESTORS)', 'd', shelf)
    const box = row(ctx, 'Box', 'z901')
    row(ctx, '10', 'a', box)
    const deep = row(ctx, 'Deep', 'b', box)
    step()
    keeper.open(ctx)
    await keeper.settled()
    // Shelf and Home are above; the other formula row beside it holds 2, then 7.
    expect([beside, above].map((f) => keeper.fact(f))).toEqual([num(9), num(2)])
    const place = (id: string) => db.prepare('SELECT id FROM placements WHERE block_id = ?').pluck().get(id) as string
    movePlacement(ctx, place(beside), box, 'c')
    expect(step()).toContain(beside)
    expect(keeper.fact(beside)).toEqual(num(10))
    movePlacement(ctx, place(above), deep, 'a')
    expect(step()).toContain(above)
    expect(keeper.fact(above)).toEqual(num(3))
    expect(kept(keeper)).toEqual(await fromScratch())
  })

  // D14 and D9, held for every formula: a list never holds the node its formula stands on.
  it('leaves THIS out of a list when THIS is a sentence’s row or a cell’s holder, as a keeper built from scratch does', async () => {
    const { ctx, keeper, step } = session()
    const shelf = row(ctx, 'Shelf', 'z900')
    row(ctx, '3', 'a', shelf)
    row(ctx, '4', 'b', shelf)
    const bodies = { beside: 'COUNTA(SIBLINGS)', under: 'COUNTA(DESCENDANTS(PARENT))', linking: `COUNTA(REFS(${ana}))` }
    // A sentence among the rows it counts, which links to the node whose referrers it counts.
    const said = row(ctx, `With ${ana}: {=${bodies.beside}} beside, {=${bodies.under}} under, {=${bodies.linking}} linking`, 'c', shelf)
    // A row holding 5, with a property set by a formula.
    const five = row(ctx, '5', 'd', shelf)
    addPropertyValue(ctx, director(five), '', PERSON)
    updatePropertyDefinition(ctx, DIRECTOR, { setBy: 'formula' })
    const formula = createFieldFormula(ctx, DIRECTOR)?.block.id ?? ''
    updateBlock(ctx, formula, storedFormula('=SUM(SIBLINGS)*100+SUM(DESCENDANTS(PARENT))'), null)
    // A formula row elsewhere counts every row of the Shelf, the sentence and the holder among them.
    const all = formulaRow(ctx, `=COUNTA(DESCENDANTS([[id:${shelf}][Shelf]]))`, 'z901')
    step()
    keeper.open(ctx)
    await keeper.settled()
    const keys = [...Object.values(bodies).map((body) => inlineCellKey(said, body)), formulaCellKey(five, DIRECTOR)]
    const read = async (from: FormulaKeeper) => {
      from.inlineFacts(ctx, [{ id: said, content: db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(said) as string }])
      from.valuesOf(ctx, keys)
      await from.settled()
      return keys.map((key) => from.valuesOf(ctx, [key])[key])
    }
    expect(keeper.fact(all)).toEqual(num(4))
    // The sentence: 3, 4 and 5 beside it and under the Shelf; the mention row links to Ana beside it
    // (the film's Director, set by a formula now, names nobody).
    // The holder: 3 + 4 beside it, the sentence adding nothing, and the same under the Shelf.
    expect(await read(keeper)).toEqual([num(3), num(3), num(1), num(707)])
    expect(await read(await freshKeeper())).toEqual([num(3), num(3), num(1), num(707)])
    // A row written beside them reaches both.
    row(ctx, '10', 'e', shelf)
    expect(step()).toEqual(expect.arrayContaining(keys.filter((key) => key !== inlineCellKey(said, bodies.linking))))
    expect(await read(keeper)).toEqual([num(4), num(4), num(1), num(1717)])
    expect(await read(await freshKeeper())).toEqual([num(4), num(4), num(1), num(1717)])
  })

  it('works a body reading the graph out for the picker and keeps nothing', async () => {
    const { ctx, keeper, step } = session()
    const { total } = budget(ctx)
    step()
    keeper.open(ctx)
    await keeper.settled()
    const before = { sizes: keeper.sizes(), values: kept(keeper) }
    expect(await keeper.preview(ctx, total, `COUNTA(REFS(${ana}))`)).toEqual(num(2))
    // The mention row links to Ana; Ana is placed under Home.
    expect(await keeper.preview(ctx, total, `COUNTA(LINKS([[id:${MENTION}][Lunch]]))+COUNTA(PLACES(${ana}))`)).toEqual(num(2))
    // A step and a detail under the Project; Home above Total.
    expect(await keeper.preview(ctx, total, `COUNTA(DESCENDANTS([[id:${PROJECT}][Project]]))+COUNTA(ANCESTORS)`)).toEqual(num(3))
    // The rows beside Total: 12, 8 and the words, with Home's own.
    expect(await keeper.preview(ctx, total, 'COUNTA(SIBLINGS)')).toEqual(await keeper.preview(ctx, total, `COUNTA([[id:${HOME}][Home]])`))
    expect(keeper.sizes()).toEqual(before.sizes)
    expect(kept(keeper)).toEqual(before.values)
  })

  it('splits a column’s key at its last space, a list read from the graph by a property holding one', () => {
    const list = `refs:${PERSON} ${DIRECTOR}`
    expect(columnKeyParts(columnKey(list, FILM))).toEqual({ list, def: FILM })
    expect(columnKeyParts(columnKey(HOME, DIRECTOR))).toEqual({ list: HOME, def: DIRECTOR })
  })
})

// A rebuild (a rollback, a take, the index built again) comes with a change
// set that has every window read everything (`sendEverything`): the keeper
// names only the values that differ from before it, and the ones it answered
// pending meanwhile (backlog #1638).
describe('a rebuild of the keeper', () => {
  it('names nothing in a workspace with no formula', async () => {
    const { ctx, keeper, heard } = session()
    keeper.open(ctx)
    await keeper.settled()
    heard.length = 0
    keeper.rebuild(() => ctx)
    await keeper.settled()
    expect(heard).toEqual([])
  })

  it('names nothing when no value changed', async () => {
    const { ctx, keeper, step, heard } = session()
    budget(ctx)
    step()
    keeper.open(ctx)
    await keeper.settled()
    heard.length = 0
    keeper.rebuild(() => ctx)
    await keeper.settled()
    expect(heard).toEqual([])
  })

  it('names the formulas whose values changed, and those made or gone with it', async () => {
    const { ctx, keeper, step, heard, changes } = session()
    const { twelve, total } = budget(ctx)
    const other = createBlock(ctx, '', null, PROJECT, 'zo').block.id
    asFormula(ctx, other, '=1+1')
    step()
    keeper.open(ctx)
    await keeper.settled()
    heard.length = 0
    // Written with no change set given the keeper, as a rolled-back write or a take leaves the index.
    updateBlock(ctx, twelve, '15', null)
    const made = createBlock(ctx, '', null, PROJECT, 'zp').block.id
    asFormula(ctx, made, '=3')
    trashBlock(ctx, other)
    changes.drain()
    keeper.rebuild(() => ctx)
    await keeper.settled()
    expect(keeper.fact(total)).toEqual({ value: { kind: 'number', value: 23 } })
    expect(heard.length).toBe(1)
    expect([...(heard[0] as string[])].sort()).toEqual([total, made, other].sort())
  })

  it('names a value it answered pending while it was out, though it ends as it was', async () => {
    const { ctx, keeper, step, heard } = session()
    const { total } = budget(ctx)
    step()
    keeper.open(ctx)
    await keeper.settled()
    heard.length = 0
    keeper.rebuild(() => ctx)
    // The window's whole read, landing before the keeper opened again.
    expect(keeper.valuesOf(ctx, [total])).toEqual({ [total]: { pending: true } })
    await keeper.settled()
    expect(heard).toEqual([[total]])
  })
})

// Two ids sharing a 32-bit hash (FX2, 2.4 as built): the keeper's columns keep
// no ids, so a change set's id finds both rows by its hash, and the read of
// its cell confirms which is its own by the row's placement.
describe('two rows whose ids share a hash', () => {
  it('keep each its own value when one is written, and when one moves out of a long list', async () => {
    const ctx0: Ctx = { db, requestOrgSync: () => {} }
    const list = createBlock(ctx0, 'Shared', null, HOME, 'zl').block.id
    const a = createBlock(ctx0, '12', null, list, 'a0').block.id
    const b = createBlock(ctx0, '8', null, list, 'a1').block.id
    for (let i = 0; i < 6; i++) createBlock(ctx0, '1', null, list, `a${String(i + 2)}`)
    const hash: RowHash = (id) => (id === a || id === b ? 7 : rowHash(id))
    const { ctx, keeper, step } = session({ short: true, hash })
    const total = createBlock(ctx, '', null, HOME, 'zm').block.id
    asFormula(ctx, total, `=SUM([[id:${list}][Shared]])`)
    step()
    keeper.open(ctx)
    await keeper.settled()
    expect(keeper.fact(total)).toEqual({ value: { kind: 'number', value: 26 } })
    // A written, B found beside it by the hash: B keeps its 8.
    updateBlock(ctx, a, '15', null)
    expect(step()).toEqual([total])
    expect(keeper.fact(total)).toEqual({ value: { kind: 'number', value: 29 } })
    // B moved out of the list, placed row by row past the short lengths: A stays.
    movePlacement(ctx, db.prepare('SELECT id FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(b, list) as string, PROJECT, 'zz')
    step()
    expect(keeper.fact(total)).toEqual({ value: { kind: 'number', value: 21 } })
    expect(kept(keeper)).toEqual(await fromScratch())
  })
})

// The picker's readings of the keeper (FX3, docs/plans/fx3-picking-and-pointing.md
// 2.4): who reads a formula, and a body worked out as a formula's, keeping
// nothing.
describe('the formula picker’s readings', () => {
  it('name who reads a formula: by a link, through a list, and through ABOVE only from below', async () => {
    const { ctx, keeper, step } = session()
    const { twelve, total } = budget(ctx)
    const double = createBlock(ctx, '', null, HOME, 'z005').block.id
    asFormula(ctx, double, `Double =[[id:${total}][Total]]*2`)
    const above = createBlock(ctx, '', null, HOME, 'z000').block.id
    asFormula(ctx, above, '=7')
    const below = createBlock(ctx, '', null, HOME, 'z006').block.id
    asFormula(ctx, below, '=1')
    const grand = createBlock(ctx, '', null, PROJECT, 'zg').block.id
    asFormula(ctx, grand, `=SUM([[id:${HOME}][Home]])`)
    step()
    keeper.open(ctx)
    await keeper.settled()
    // Total sums what is above it; Grand sums all of Home's rows, Total and Double among them.
    expect([...keeper.dependentsOf(above)].sort()).toEqual([double, grand, total].sort())
    expect([...keeper.dependentsOf(total)].sort()).toEqual([double, grand].sort())
    expect([...keeper.dependentsOf(below)]).toEqual([grand])
    expect([...keeper.dependentsOf(grand)]).toEqual([])
    // A number row is read by value, not as a formula row: its readers are those of its value.
    expect(keeper.dependentsOf(twelve).size).toBe(0)
  })

  it('work out a body as a formula’s and keep nothing: no list, no cell, no reader, no value', async () => {
    const { ctx, keeper, step } = session()
    const { twelve, total, words } = budget(ctx)
    const parent = createBlock(ctx, 'Groceries', null, PROJECT, 'zp').block.id
    for (const [i, n] of ['12.40', '8.15', '23.00'].entries()) createBlock(ctx, n, null, parent, `a${String(i)}`)
    const own = createBlock(ctx, '', null, parent, 'b')
    asFormula(ctx, own.block.id, '=1')
    step()
    keeper.open(ctx)
    await keeper.settled()
    const before = { sizes: keeper.sizes(), values: kept(keeper) }
    expect(await keeper.preview(ctx, total, `SUM([[id:${parent}][Groceries]])`)).toEqual({ value: { kind: 'number', value: 44.55 } })
    expect(await keeper.preview(ctx, total, `[[id:${twelve}][12]]*2`)).toEqual({ value: { kind: 'number', value: 24 } })
    expect(await keeper.preview(ctx, total, `SUM([[id:${words}][w]])`)).toEqual({ value: { kind: 'number', value: 0 } })
    expect(await keeper.preview(ctx, total, `COUNT([[id:${SEARCH}][Open tasks]])`)).toMatchObject({ value: { kind: 'number' } })
    expect(keeper.sizes()).toEqual(before.sizes)
    expect(kept(keeper)).toEqual(before.values)
    // A formula read by the body as the keeper holds it; the formula itself read, a cycle.
    expect(await keeper.preview(ctx, own.block.id, `[[id:${total}][Total]]+1`)).toEqual({ value: { kind: 'number', value: 21 } })
    expect(await keeper.preview(ctx, total, `[[id:${total}][Total]]+1`)).toMatchObject({ value: { kind: 'error', code: '#REF!' } })
    expect(keeper.sizes()).toEqual(before.sizes)
  })

  it('equal the formula’s own value once made, for SUM(CHILDREN) and SUM(ABOVE)', async () => {
    const { ctx, keeper, step } = session()
    budget(ctx)
    const parent = createBlock(ctx, '', null, PROJECT, 'zp').block.id
    for (const [i, n] of ['4', '5.5', 'x', '6'].entries()) createBlock(ctx, n, null, parent, `a${String(i)}`)
    step()
    keeper.open(ctx)
    await keeper.settled()
    const children = await keeper.preview(ctx, parent, 'SUM(CHILDREN)')
    const last = createBlock(ctx, '', null, HOME, 'z009').block.id
    step()
    const above = await keeper.preview(ctx, last, 'SUM(ABOVE)')
    asFormula(ctx, parent, '=SUM(CHILDREN)')
    asFormula(ctx, last, '=SUM(ABOVE)')
    step()
    await keeper.settled()
    expect(children).toEqual({ value: { kind: 'number', value: 15.5 } })
    expect(children).toEqual(keeper.fact(parent))
    expect(above).toEqual(keeper.fact(last))
  })

  it('refuse a list of more than 5,000 rows not kept, after one statement', async () => {
    const { ctx, keeper, step } = session()
    budget(ctx)
    const big = createBlock(ctx, 'Big', null, PROJECT, 'zb').block.id
    const rows = 'WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 5999)'
    db.exec(`${rows} INSERT INTO blocks (id, content, created_at, updated_at) SELECT printf('bb000000-0000-4000-a000-%012d', i), '1', 0, 0 FROM n`)
    db.exec(
      `${rows} INSERT INTO placements (id, block_id, parent_id, position, created_at) ` +
        `SELECT printf('bb100000-0000-4000-a000-%012d', i), printf('bb000000-0000-4000-a000-%012d', i), '${big}', printf('a%08d', i), 0 FROM n`,
    )
    step()
    keeper.open(ctx)
    await keeper.settled()
    const before = keeper.sizes()
    const self = readFormulas(db)[0]?.[0] ?? ''
    let answer: Promise<unknown> = Promise.resolve()
    const ran = counted(db, () => {
      answer = keeper.preview(ctx, self, `SUM([[id:${big}][Big]])`)
    })
    expect(await answer).toEqual({ tooLong: true })
    expect(ran.runs).toBe(1)
    // The same for the nodes under it, read from the graph (FX6 step 4).
    expect(await keeper.preview(ctx, self, `COUNT(DESCENDANTS([[id:${big}][Big]]))`)).toEqual({ tooLong: true })
    expect(keeper.sizes()).toEqual(before)
  })
})
