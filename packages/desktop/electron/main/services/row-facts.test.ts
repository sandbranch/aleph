// A row's facts (EA6, ./row-facts.ts) are the reads they replace: over the
// org writer's cases and its random walk (`test-support/writer-workspace.ts`),
// every row each live parent lists carries the places `getPlaceCount` counts
// and the fields its bullet reads from `getBlockProperties`. And every entry
// a list of entries brings (References, inverse relations, unlinked
// mentions, a tag's page, the pinned rows, the Trash) carries what its row would read for
// itself: its block, its counts, its clone mark and its facts.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { CODE_KIND, FORMULA_KIND, generateKeyBetween, inlineCellKey, present } from '@aleph/shared'
import { DIRECTOR, HOME, PROJECT, SOURCE, STATUS, STEP, WRITE, seeded, storedFormula, walkOps, type Check } from '../../../test-support/writer-workspace.js'
import { SCENARIOS } from '../../../test-support/scenarios.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import type { BlockWithPlacement } from '@aleph/shared'
import { getBlock, getPlaceCount, getReferenceCount, getRenderingCount } from './block-reads.js'
import { createBlock, setTaskState } from './block-edits.js'
import { addTagProperty } from './tag-schema.js'
import { getBlockProperties, removePropertyValue } from './block-properties.js'
import { hideBlockField } from './value-removal.js'
import { updatePropertyDefinition } from './property-definitions.js'
import { readTaggedWindow } from './tagged-window.js'
import type { Ctx } from './context.js'
import { getPinnedBlocks } from './favorites.js'
import { getUnlinkedMentions } from './unlinked-mentions.js'
import { getBlockReferences, getInverseRelations } from './references.js'
import { getChildren, getChildrenOf } from './child-rows.js'
import { isListedClonePlacement } from './complete-rows.js'
import { stampMadeAt } from './places.js'
import { linkTags, listCounts, ROW_FACTS_CAP } from './row-facts.js'
import { addTag } from './tag-edits.js'
import { serializeWorkspace } from '../org-sync/sync.js'
import { repeatTask } from './task-repeat.js'
import { setBlockView } from './views.js'
import { FormulaKeeper } from './formula-kept.js'
import { setBlockKind } from './search.js'
import { readTrashWindows } from './trash-view.js'
import { countTasks } from '../../../src/lib/task.js'
import { counted } from '../../../test-support/counted.js'

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-row-facts-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

const ctxOf = (): Ctx => ({ db, requestOrgSync: () => {} })

/** The kinds of fields the rows checked carried, so a walk that met none of one fails. */
const seen = new Set<string>()

/**
 * Each node `id`'s text links to, by the text itself, with its tags in the
 * order it carries them; null for one in the trash or no block.
 */
function linksRead(id: string): Record<string, string[] | null> {
  const text = db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string
  const targets = [...new Set([...text.matchAll(/\[\[id:([0-9a-f-]{36})\]/g)].map(m => present(m[1])))].sort()
  const out: Record<string, string[] | null> = {}
  for (const target of targets) {
    const live = db.prepare('SELECT 1 FROM blocks WHERE id = ? AND id NOT IN (SELECT block_id FROM trash)').get(target) !== undefined
    out[target] = live
      ? (db.prepare('SELECT tag FROM block_tags WHERE block_id = ? ORDER BY tag').pluck().all(target) as string[])
      : null
  }
  return out
}

/**
 * Whether a tick would move the task's dates on and leave it open: what
 * `repeatTask` does to it, run on a copy of its row that is rolled back.
 */
function repeatsRead(ctx: Ctx, id: string): boolean {
  const open = db.prepare("SELECT 1 FROM blocks WHERE id = ? AND task_state = 'todo'").get(id) !== undefined
  if (!open) return false
  db.exec('SAVEPOINT repeats_read')
  try {
    return repeatTask(db, id, Date.now()) !== null
  } finally {
    db.exec('ROLLBACK TO repeats_read')
    db.exec('RELEASE repeats_read')
  }
}

/** A row's facts as the per-block reads give them. */
function factsRead(ctx: Ctx, id: string) {
  const props = getBlockProperties(ctx, id)
  const fields = props.some(p => p.values.length > 0) ? 'held' : props.some(p => p.source === 'tag') ? 'shown' : 'none'
  const own = getChildren(ctx, id)
  return {
    places: getPlaceCount(ctx, id),
    fields,
    ...(props.some(p => p.source === 'tag' && p.hidden !== true && p.values.length === 0 && p.propertyId !== null && fillsAsTagged(p.propertyId)) ? { fills: true } : {}),
    children: own.length,
    tasks: countTasks(own),
    links: linksRead(id),
    ...(repeatsRead(ctx, id) ? { repeats: true } : {}),
    ...(datedRead(id) ? { dated: true } : {}),
    ...originRead(id),
  }
}

/**
 * Whether a field fills as a tag comes, by its definition's own row: from
 * the row above where switched on, or a default, neither when a variable
 * sets it (`fillFromParent`, `applyFieldDefaults`).
 */
function fillsAsTagged(propertyId: string): boolean {
  const def = db.prepare('SELECT from_parent, default_value, set_by FROM property_definitions WHERE id = ?').get(propertyId) as { from_parent: number; default_value: string | null; set_by: string | null } | undefined
  return def?.set_by === null && (def.from_parent === 1 || (def.default_value !== null && def.default_value !== ''))
}

/** Where the block came from, who changed it (F6), and the place it was made in, by its own row. */
function originRead(id: string): { origin?: string; changedBy?: string; madeAt?: string } {
  const row = db.prepare('SELECT origin, changed_by, made_at FROM blocks WHERE id = ?').get(id) as { origin: string | null; changed_by: string | null; made_at: string | null }
  return {
    ...(row.origin ? { origin: row.origin } : {}),
    ...(row.changed_by ? { changedBy: row.changed_by } : {}),
    ...(row.made_at ? { madeAt: row.made_at } : {}),
  }
}

/** Whether the block has a planning line or a repeat done, by its own row. */
function datedRead(id: string): boolean {
  const row = db.prepare('SELECT planning, last_repeat FROM blocks WHERE id = ?').get(id) as { planning: string | null; last_repeat: number | null }
  return (row.planning !== null && row.planning !== '') || row.last_repeat !== null
}

/**
 * Every entry whose row differs from what the row would read for itself as
 * it mounts (`OutlineItem`): its block, its counts and clone mark, its facts.
 */
function wrongEntries(ctx: Ctx): string[] {
  const live = db.prepare('SELECT id FROM blocks WHERE id NOT IN (SELECT block_id FROM trash) ORDER BY rowid').pluck().all() as string[]
  const lists: Array<[string, BlockWithPlacement[]]> = []
  for (const id of live) {
    const r = getBlockReferences(ctx, id, 1000, 0, 1000, 0, 1000, 0, null)
    lists.push([`References of ${id}`, [
      ...r.mentionedIn,
      ...r.clonedIn.map(c => c.parent),
      ...r.appearsAsProperty.flatMap(g => g.entries),
      ...r.usedByTags,
      ...r.extendedBy,
      ...r.clippings,
    ]])
    lists.push([`inverse relations of ${id}`, getInverseRelations(ctx, id).flatMap(rel => rel.entries)])
    lists.push([`unlinked mentions of ${id}`, getUnlinkedMentions(ctx, id, 1000, 0).entries])
  }
  for (const tag of db.prepare('SELECT DISTINCT tag FROM block_tags').pluck().all() as string[]) {
    lists.push([`the page of #${tag}`, readTaggedWindow(ctx, tag, 0, 200).rows])
  }
  // The sidebar's rows (R4); Recent's read the activity log, which a test has none of.
  lists.push(['the pinned rows', getPinnedBlocks(ctx)])
  // The Trash's entries, each the row of a trashed block (TV1).
  lists.push(['the Trash', present(readTrashWindows(ctx, [[0, 1000]])[0]).rows.map(t => t.entry)])
  const out: string[] = []
  for (const [label, entries] of lists) {
    for (const e of entries) {
      const id = e.block.id
      // A node's look is read with the node alone: a row draws its icon from the window's one map of icons (docs/plans/page-icons-and-covers.md).
      const { view: _view, icon: _icon, cover: _cover, ...block } = getBlock(ctx, id)
      const { templateTag: _tag, view: _own, ...carried } = e.block
      const want = {
        block,
        // A listing's row reads as the node's rows do (docs/plans/exact-clones.md).
        counts: [getRenderingCount(ctx, id), getReferenceCount(ctx, id), isListedClonePlacement(ctx, e.placement.id)],
        facts: factsRead(ctx, id),
      }
      const got = {
        block: carried,
        counts: [e.placementCount + (e.propValueRefCount ?? 0), e.referenceCount, e.isClone ?? false],
        facts: e.facts,
      }
      if (JSON.stringify(got) !== JSON.stringify(want)) out.push(`${label}, ${id}: ${JSON.stringify(got)}, read ${JSON.stringify(want)}`)
    }
  }
  return out
}

/** Every listed row whose facts differ from the per-block reads. */
function wrongFacts(ctx: Ctx): string[] {
  const parents = db.prepare('SELECT id FROM blocks WHERE id NOT IN (SELECT block_id FROM trash) ORDER BY rowid').pluck().all() as string[]
  const out: string[] = []
  getChildrenOf(ctx, parents).forEach(rows => {
    for (const row of rows) {
      const id = row.block.id
      const want = factsRead(ctx, id)
      seen.add(want.fields)
      if (JSON.stringify(row.facts) !== JSON.stringify(want)) out.push(`${id}: ${JSON.stringify(row.facts)}, read ${JSON.stringify(want)}`)
    }
  })
  return out
}

describe("a row's facts are the reads they replace", () => {
  for (const [name, run] of SCENARIOS) {
    it(name, () => {
      const ctx = ctxOf()
      const check: Check = (label) => {
        const wrong = [...wrongFacts(ctx), ...wrongEntries(ctx)]
        expect(wrong, label).toEqual([])
      }
      run(ctx, check)
    })
  }

  it('over a random walk of the writer\'s operations', async () => {
    const ctx = ctxOf()
    const random = seeded(0xfac7)
    const { ops, at, pick } = walkOps(ctx, random)
    for (at.n = 0; at.n < 300; at.n++) {
      // A turn every ten steps: a hundred held the worker 55 s in the cloud,
      // near vitest's minute (docs/testing.md, Memory).
      if (at.n % 10 === 0) await new Promise(resolve => setImmediate(resolve))
      try {
        pick(ops)()
      } catch {
        // A refused operation changes nothing, or rolls back what it began.
      }
      const wrong = [...wrongFacts(ctx), ...wrongEntries(ctx)]
      expect(wrong, `step ${at.n}`).toEqual([])
    }
    expect([...seen].sort()).toEqual(['held', 'none', 'shown'])
  }, 300_000)

  // A field empty beside one holding a value, which fills as a tag comes
  // (`RowFacts.fills`): a Duplicate at the key leaves the row to the main
  // process, whose copy fills it (docs/plans/every-paste-at-the-key.md).
  it('when a field that fills as a tag comes is empty beside one holding a value', () => {
    const ctx = ctxOf()
    const fills = () => present(getChildrenOf(ctx, [HOME])[0]).find(r => r.block.id === WRITE)?.facts?.fills
    const check = (label: string) => {
      const wrong = [...wrongFacts(ctx), ...wrongEntries(ctx)]
      expect(wrong, label).toEqual([])
    }
    // #task binds status, which the row holds, and director, empty.
    addTagProperty(ctx, 'task', DIRECTOR)
    expect(fills()).toBeUndefined()
    check('director bound, empty, no default')
    updatePropertyDefinition(ctx, DIRECTOR, { defaultValue: 'Wong' })
    expect(fills()).toBe(true)
    check('director with a default')
    hideBlockField(ctx, WRITE, DIRECTOR)
    expect(fills()).toBeUndefined()
    check('director taken off the row')
    // Status switched on to take the row above's, and emptied.
    updatePropertyDefinition(ctx, STATUS, { fromParent: true })
    expect(fills()).toBeUndefined()
    check('status switched on, holding a value')
    const status = present(getBlockProperties(ctx, WRITE).find(p => p.propertyId === STATUS))
    for (const v of status.values) removePropertyValue(ctx, v.id)
    expect(fills()).toBe(true)
    check('status switched on, empty')
  })

  it('after a row is stamped with the place it was made in', () => {
    const ctx = ctxOf()
    const place = createBlock(ctx, 'Casa', null, null, 'a0').block.id
    stampMadeAt(ctx, [STEP], place)
    expect(present(getChildrenOf(ctx, [PROJECT])[0]).find(r => r.block.id === STEP)?.facts?.madeAt).toBe(place)
    const wrong = [...wrongFacts(ctx), ...wrongEntries(ctx)]
    expect(wrong).toEqual([])
  })
})

// A row's tags keep one order, by name as the file writes them, whether the
// index is kept or rebuilt (#1799): a tag's time isn't in the files.
describe("a row's tags", () => {
  it('list by name, as kept and after a rebuild from the files', () => {
    const ctx = ctxOf()
    const id = createBlock(ctx, 'Tagged twice', null, HOME, 'zz').block.id
    addTag(ctx, id, 'zebra')
    addTag(ctx, id, 'apple')
    expect(linkTags(ctx, [id])[id]).toEqual(['apple', 'zebra'])
    const dir2 = mkdtempSync(join(tmpdir(), 'aleph-row-facts-'))
    const rebuilt = openDatabase(dir2)
    try {
      loadWorkspace(rebuilt, serializeWorkspace(db))
      expect(linkTags({ db: rebuilt, requestOrgSync: () => {} }, [id])[id]).toEqual(['apple', 'zebra'])
    } finally {
      rebuilt.close()
      rmSync(dir2, { recursive: true, force: true })
    }
  })
})

// A formula row draws its value from its facts (FX2, `formula-kept.ts`): the
// keeper's value, pending while the keeper works it out, and none where no
// keeper runs (a past version).
describe("a formula row's facts", () => {
  it("carry the keeper's value, pending until the keeper has it, and nothing without a keeper", async () => {
    const plain = ctxOf()
    createBlock(plain, '12', null, HOME, 'zx')
    const total = createBlock(plain, storedFormula('=SUM(ABOVE)'), null, HOME, 'zy').block.id
    setBlockKind(plain, total, FORMULA_KIND)
    const factOf = (c: Ctx) => present(getChildrenOf(c, [HOME])[0]).find(r => r.block.id === total)?.facts?.formula
    expect(factOf(plain)).toBeUndefined()
    const keeper = new FormulaKeeper()
    const ctx: Ctx = { ...plain, formulas: keeper }
    expect(factOf(ctx)).toEqual({ pending: true })
    keeper.open(ctx)
    await keeper.settled()
    expect(factOf(ctx)).toEqual({ value: { kind: 'number', value: 12 } })
    // Every other row carries none.
    expect(present(getChildrenOf(ctx, [HOME])[0]).filter(r => r.facts?.formula !== undefined).map(r => r.block.id)).toEqual([total])
  })
})

// A row whose text holds formulas draws their values from its facts (FX5,
// `formula-inline.ts`): each by its key, on those rows alone, for the two
// statements the plan's 2.14 gives a list's first read and none after.
describe("a sentence's facts", () => {
  it('carry the value of each formula in the text, on the rows that hold one alone, in two statements the first time and none after', async () => {
    const plain = ctxOf()
    const list = createBlock(plain, 'Stock', null, HOME, 'zx').block.id
    const left = createBlock(plain, '40', null, list, 'a').block.id
    const one = createBlock(plain, `We have {=[[id:${left}][Left]]*2} left`, null, list, 'b').block.id
    const two = createBlock(plain, 'Both {=1+1} and {=2+2}', null, list, 'c').block.id
    createBlock(plain, 'An open brace {= and no more', null, list, 'd')
    const code = createBlock(plain, '{=1+1}', null, list, 'e').block.id
    setBlockKind(plain, code, CODE_KIND)
    const inlineOf = (c: Ctx) => Object.fromEntries(present(getChildrenOf(c, [list])[0]).flatMap(r => (r.facts?.inline === undefined ? [] : [[r.block.id, r.facts.inline]])))
    // No keeper (a past version), and a keeper not open yet: none.
    expect(inlineOf(plain)).toEqual({})
    const keeper = new FormulaKeeper()
    const ctx: Ctx = { ...plain, formulas: keeper }
    expect(inlineOf(ctx)).toEqual({})
    keeper.open(ctx)
    await keeper.settled()
    const own = counted(db, () => getChildrenOf(plain, [list])).runs
    const first = counted(db, () => inlineOf(ctx))
    const num = (value: number) => ({ value: { kind: 'number', value } })
    expect(first.result).toEqual({
      [one]: { [inlineCellKey(one, `[[id:${left}][Left]]*2`)]: num(80) },
      [two]: { [inlineCellKey(two, '1+1')]: num(2), [inlineCellKey(two, '2+2')]: num(4) },
    })
    // Which of the rows have a place, and the linked node's cell: two statements beyond the list's own.
    expect(first.runs).toBe(own + 2)
    const again = counted(db, () => inlineOf(ctx))
    expect(again.result).toEqual(first.result)
    expect(again.runs).toBe(own)
  })
})

describe("a long list's facts", () => {
  it('come with its first rows in the order its view shows them, and the rest read their own', () => {
    const ctx = ctxOf()
    const list = createBlock(ctx, 'A long list', null, HOME, 'zz').block.id
    let key: string | null = null
    for (let i = 0; i < ROW_FACTS_CAP + 20; i++) {
      key = generateKeyBetween(key, null)
      createBlock(ctx, `row ${String(i).padStart(4, '0')}`, null, list, key)
    }
    setBlockView(ctx, list, { sort: { by: 'text', propertyId: null, desc: true }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false })
    const rows = getChildren(ctx, list)
    expect(rows.length).toBe(ROW_FACTS_CAP + 20)
    // The list keeps your order; its view shows the last row made first.
    const shown = [...rows].sort((a, b) => present(a.view).rank - present(b.view).rank)
    expect(present(shown[0]).block.content).toBe(`row ${String(ROW_FACTS_CAP + 19).padStart(4, '0')}`)
    expect(shown.slice(0, ROW_FACTS_CAP).every(r => r.facts !== undefined)).toBe(true)
    expect(shown.slice(ROW_FACTS_CAP).every(r => r.facts === undefined)).toBe(true)
  })
})

describe('listCounts', () => {
  it("counts each list's rows and tasks, and answers none for a node with no list", () => {
    const own = ctxOf()
    const counts = listCounts(own, [PROJECT, STEP, 'no-such-block'])
    expect(counts[PROJECT]?.children).toBe(getChildren(own, PROJECT).length)
    expect(counts[PROJECT]?.children).toBeGreaterThan(0)
    expect(counts['no-such-block']).toEqual({ children: 0, tasks: { done: 0, total: 0 } })
    expect(Object.keys(counts)).toEqual([PROJECT, STEP, 'no-such-block'])
  })

  it('counts the tasks in a list and how many are done', () => {
    const own = ctxOf()
    expect(listCounts(own, [HOME])[HOME]?.tasks).toEqual({ done: 0, total: 1 })
    setTaskState(own, WRITE, 'done')
    expect(listCounts(own, [HOME])[HOME]?.tasks).toEqual({ done: 1, total: 1 })
    expect(listCounts(own, [HOME])[HOME]?.children).toBe(getChildren(own, HOME).length)
  })
})
