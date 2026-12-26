// The nodes above a formula (#1576, docs/plans/formula-ancestors.md): the
// chain read `readAncestor` walks each node's first place up, skips the
// Library, Favorites and a trashed parent, stops at Root and at the guard,
// and finds a tag at or below the one named by Extends, in one statement at
// any depth. The walk holds the keeper's reverse maps (`formula-ancestors.ts`)
// to a keeper built from scratch after every write: a node moved, trashed or
// brought back (whose children a change set names in `places`, stop condition
// 5), a node tagged or untagged, a tag's Extends changed or the tag trashed.
// The walk's formulas read the lists that hang on the same chains too (FX6
// step 4, docs/plans/fx6-nodes-and-lists.md D9, D10): the rows beside a
// formula (SIBLINGS), the nodes above it (ANCESTORS), and the graph lists of
// its PARENT or an ANCESTOR, which follow the formula to its new place.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { TAGS_BLOCK_ID } from '@aleph/org'
import { FORMULA_KIND, formatOrgLink, present, type KeptFormula } from '@aleph/shared'
import { DIRECTOR, HOME, SOURCE, seeded, storedFormula } from '../../../test-support/writer-workspace.js'
import { counted } from '../../../test-support/counted.js'
import { ChangeSets } from '../change-sets.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { createBlock, updateBlock } from './block-edits.js'
import { addPropertyValue } from './block-properties.js'
import type { Ctx } from './context.js'
import { pinBlock } from './favorites.js'
import { FormulaKeeper } from './formula-kept.js'
import { ANCESTOR_LEVELS, readAncestor, readFormulas } from './formula-world.js'
import { createPlacement, movePlacement } from './placement-edits.js'
import { executeSearchQuery, searchResultIds, setBlockKind } from './search.js'
import { SearchKeeper } from './search-kept.js'
import { getSearchQuery } from './search-queries.js'
import { addTag, removeTag } from './tag-edits.js'
import { fieldRowId } from './tag-fields.js'
import { setTagExtends } from './tag-extends.js'
import { restoreBlock, trashBlock } from './trash.js'
import { TrashHeldWatch } from './trash-held.js'

let dir: string
let db: Database
let ctx: Ctx

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-formula-ancestors-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
  ctx = { db, requestOrgSync: () => {} }
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** A chain of `depth` nodes under Home, each under the last; their ids, the top first. */
function chain(depth: number, under = HOME): string[] {
  const ids: string[] = []
  let parent = under
  for (let i = 0; i < depth; i++) {
    parent = createBlock(ctx, String(i + 1), null, parent, 'a0').block.id
    ids.push(parent)
  }
  return ids
}

const tagId = (name: string) =>
  db
    .prepare('SELECT b.id FROM blocks b JOIN placements p ON p.block_id = b.id WHERE p.parent_id = ? AND b.content = ?')
    .pluck()
    .get(TAGS_BLOCK_ID, name) as string

describe('the chain read', () => {
  it('counts levels up each first place, and finds no node past Root', () => {
    const [a, b, c] = chain(3) as [string, string, string]
    expect(readAncestor(db, c, { levels: 1 }).found).toEqual({ node: b })
    expect(readAncestor(db, c, { levels: 3 }).found).toEqual({ node: HOME })
    // Home's parent is Root, which is no level.
    expect(readAncestor(db, c, { levels: 4 }).found).toEqual({ none: 'top' })
    const read = readAncestor(db, c, { levels: 2 })
    expect(read).toEqual({ found: { node: a }, placed: [c, b], tagged: [], lineage: [] })
  })

  it('skips a place in the Library or the Favorites, and a trashed parent, for the next oldest', () => {
    const [a, b] = chain(2) as [string, string]
    const other = createBlock(ctx, 'Other', null, HOME, 'b0').block.id
    pinBlock(ctx, b)
    createPlacement(ctx, b, other, 'a0')
    expect(readAncestor(db, b, { levels: 1 }).found).toEqual({ node: a })
    trashBlock(ctx, a)
    // Trashed with its parent, the row keeps its own trash state: the walk asks the parent's.
    expect(readAncestor(db, b, { levels: 1 }).found).toEqual({ node: other })
  })

  it('finds the nearest node carrying a tag, or one extending it, and says when none or no tag', () => {
    const [a, b, c] = chain(3) as [string, string, string]
    addTag(ctx, a, 'project')
    addTag(ctx, b, 'phase')
    const project = tagId('project')
    const phase = tagId('phase')
    expect(readAncestor(db, c, { tag: project }).found).toEqual({ node: a })
    setTagExtends(ctx, phase, ['project'])
    const read = readAncestor(db, c, { tag: project })
    expect(read.found).toEqual({ node: b })
    expect(read.tagged).toEqual([b])
    expect([...read.lineage].sort()).toEqual([phase, project].sort())
    expect(readAncestor(db, a, { tag: phase }).found).toEqual({ none: 'untagged' })
    expect(readAncestor(db, c, { tag: c }).found).toEqual({ none: 'not-a-tag' })
    trashBlock(ctx, phase)
    expect(readAncestor(db, c, { tag: phase }).found).toEqual({ none: 'gone' })
  })

  it('stops at the guard, and runs one statement at any depth', () => {
    const deep = chain(ANCESTOR_LEVELS + 5)
    const last = present(deep[deep.length - 1])
    expect(readAncestor(db, last, { levels: ANCESTOR_LEVELS }).found).toEqual({ node: deep[deep.length - 1 - ANCESTOR_LEVELS] })
    expect(readAncestor(db, last, { levels: ANCESTOR_LEVELS + 1 }).found).toEqual({ none: 'top' })
    const near = counted(db, () => readAncestor(db, last, { levels: 1 }))
    const far = counted(db, () => readAncestor(db, last, { tag: last }))
    expect(near.runs).toBe(1)
    expect(far.runs).toBe(1)
  })
})

/** The index with a keeper beside it, each change set given to it as the session's drain gives them. */
function session() {
  const trashHeld = new TrashHeldWatch(db)
  trashHeld.install()
  const changes = new ChangeSets(db)
  changes.install()
  const searches = new SearchKeeper()
  const keeper = new FormulaKeeper({ searchRows: async (c, id) => (getSearchQuery(c, id) === null ? null : await searchResultIds(c, id)) })
  const live: Ctx = {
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
    const named = searches.take(live, body)
    return keeper.take(live, { ...body, results: [...named.now, ...named.later] })
  }
  return { live, keeper, step }
}

async function fromScratch(): Promise<Record<string, KeptFormula | undefined>> {
  const plain: Ctx = { db, requestOrgSync: () => {} }
  const fresh = new FormulaKeeper({
    searchRows: async (c, id) => {
      const query = getSearchQuery(c, id)
      return query === null ? null : (await executeSearchQuery(plain, id, query)).map((r) => r.block.id)
    },
  })
  fresh.open(plain)
  await fresh.settled()
  return Object.fromEntries(readFormulas(db).map(([id]) => [id, fresh.fact(id)]))
}

const kept = (keeper: FormulaKeeper) => Object.fromEntries(readFormulas(db).map(([id]) => [id, keeper.fact(id)]))
const live = (sql: string) => db.prepare(sql).pluck().all() as string[]

describe('the formulas reading the nodes above', () => {
  const STEPS = Number(process.env['ALEPH_WALK_STEPS'] ?? 200)
  for (const seed of [0xa1c5, 0xa1c6]) {
    it(`equal a keeper built from scratch after every write of a ${String(STEPS)}-step walk (seed ${seed.toString(16)})`, async () => {
      const { live: c, keeper, step } = session()
      const nodes = chain(4)
      nodes.push(...chain(3, nodes[0]))
      addTag(c, present(nodes[0]), 'project')
      addTag(c, present(nodes[2]), 'phase')
      const project = tagId('project')
      const phase = tagId('phase')
      const tagLink = (id: string, name: string) => formatOrgLink(id, name)
      const bodies = [
        '=PARENT',
        '=PARENT+1',
        '=ANCESTOR(2)',
        '=ANCESTOR(1+1)*10',
        `=ANCESTOR(${tagLink(project, 'project')})`,
        `=ANCESTOR(${tagLink(phase, 'phase')})&"!"`,
        '=COUNT(PARENT)',
      ]
      const formulas: string[] = []
      for (const [i, parent] of nodes.entries()) {
        const f = createBlock(c, '', null, parent, `f${String(i)}`).block.id
        setBlockKind(c, f, FORMULA_KIND)
        updateBlock(c, f, storedFormula(present(bodies[i % bodies.length])), null)
        formulas.push(f)
      }
      // The lists that hang on the chain: the rows beside, the nodes above, and a graph list of the node a word names.
      // Each is summed and counted, an error in a row it reads the formula's own value, or counted alone, which reads past
      // an error (#1707, `formula-cycles.test.ts`).
      const both = (list: string) => `SUM(${list})+COUNTA(${list})*100`
      const count = (list: string) => `COUNTA(${list})*100`
      const listBodies = [
        `=${both('SIBLINGS')}`,
        `=${both('ANCESTORS')}`,
        `=SUM(SIBLINGS[${tagLink(DIRECTOR, 'director')}])+${count('ANCESTORS')}`,
        `=${both('DESCENDANTS(PARENT)')}`,
        `=${count('REFS(ANCESTOR(2))')}+${both('PLACES(PARENT)')}`,
        `=${both(`DESCENDANTS(ANCESTOR(${tagLink(project, 'project')}))`)}`,
        `=LET(p; PARENT; ${both('DESCENDANTS(p)')}+${both('LINKS(p)')})`,
      ]
      const lists: string[] = []
      for (const [i, parent] of nodes.entries()) {
        const f = createBlock(c, '', null, parent, `g${String(i)}`).block.id
        setBlockKind(c, f, FORMULA_KIND)
        updateBlock(c, f, storedFormula(present(listBodies[i % listBodies.length])), null)
        formulas.push(f)
        lists.push(f)
      }
      keeper.open(c)
      await keeper.settled()
      step()
      const first = await fromScratch()
      expect(kept(keeper)).toEqual(first)
      // The walk starts from values each read found: a number above, a tagged node's text.
      expect(first[present(formulas[0])]).toEqual({ value: { kind: 'number', value: 1 } })
      expect(first[present(formulas[6])]).toEqual({ value: { kind: 'number', value: 1 } })
      // Beside the first: the nodes 2 and 1 and the formula reading 1 above. Above the second: its node 2, the first, 1, and Home.
      expect(first[present(lists[0])]).toEqual({ value: { kind: 'number', value: 304 } })
      expect(first[present(lists[1])]).toEqual({ value: { kind: 'number', value: 303 } })
      const random = seeded(seed)
      const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)] as T
      const placed = () => [...nodes, ...formulas].filter((n) => !live('SELECT block_id FROM trash').includes(n))
      const ops: Array<(n: number) => void> = [
        // A node or a formula moved under another node, its first place moving.
        (n) => {
          const what = pick(placed())
          const to = pick([HOME, ...placed().filter((p) => p !== what)])
          const placement = db.prepare('SELECT id FROM placements WHERE block_id = ? ORDER BY created_at, rowid LIMIT 1').pluck().get(what) as
            | string
            | undefined
          try {
            if (placement !== undefined) movePlacement(c, placement, to, `m${String(n).padStart(4, '0')}`)
          } catch {
            // why: a move into its own subtree is refused, as the gesture's is.
          }
        },
        // A node trashed with what is under it, and brought back.
        () => {
          trashBlock(c, pick(nodes.filter((x) => !live('SELECT block_id FROM trash').includes(x))))
        },
        () => {
          const root = live('SELECT block_id FROM trash WHERE root_id IS NULL ORDER BY rowid')
          if (root.length > 0) restoreBlock(c, pick(root))
        },
        // A node tagged and untagged; the value of a node read changed.
        () => addTag(c, pick(nodes), pick(['project', 'phase'])),
        () => removeTag(c, pick(nodes), pick(['project', 'phase'])),
        (n) => updateBlock(c, pick(nodes), String(n % 9), null),
        // A node's text linking to another, and a property's value typed: who links to a node, and a property across a list.
        (n) => updateBlock(c, pick(nodes), `Note ${String(n)} on ${formatOrgLink(pick(nodes), 'a node')}`, null),
        (n) => {
          const holder = pick(nodes)
          addPropertyValue(c, { id: fieldRowId(holder, DIRECTOR), blockId: holder, propertyId: DIRECTOR }, String(n % 7), null)
        },
        // #phase extending #project, or no longer; the tag trashed and brought back.
        () => {
          const names = pick([['project'], []])
          // why: a tag in the Trash is no tag to extend.
          if (names.length === 0 || !live('SELECT block_id FROM trash').includes(project)) setTagExtends(c, phase, names)
        },
        () => {
          if (live('SELECT block_id FROM trash').includes(project)) restoreBlock(c, project)
          else trashBlock(c, project)
        },
        // A second place, younger, and pinned: neither is the first place.
        (n) => {
          const what = pick(placed())
          const to = pick([HOME, ...placed().filter((p) => p !== what)])
          try {
            createPlacement(c, what, to, `p${String(n).padStart(4, '0')}`)
          } catch {
            // why: a place inside itself is refused.
          }
        },
        () => pinBlock(c, pick(placed())),
      ]
      for (let n = 0; n < STEPS; n++) {
        pick(ops)(n)
        step()
        await keeper.settled()
        expect(kept(keeper), `step ${String(n)}`).toEqual(await fromScratch())
      }
    }, 120_000)
  }
})
