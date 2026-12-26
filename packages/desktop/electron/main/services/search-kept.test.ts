// EA8's kept search results (docs/plans/ea8-search-kept-current.md, §2 to
// §4): search nodes holding a clause of every kind, alone and combined, some
// with a window so small their lists run past it; then the writer's cases and
// a random walk over its operations. After each step's change set, every
// node's results as kept equal its query run whole, row for row.
//
// The kept results and the run whole both come from the same clauses
// (`executeSearchQuery`), so a change to what a clause finds, made alike on
// both sides, passes every case here (test audit MB6). What each clause finds
// is held by fixed cases with their answers written out: the Shape clause by
// shape-search.test.ts, the Task clause by task-search.test.ts, the Text
// clause by text-search.test.ts, a clause naming this node by
// this-node.test.ts, a clause on the day it sits on by this-day.test.ts,
// the Part of clause by part-of.test.ts, and the Tag
// clause, a tag another extends among them, by tag-inheritance.test.ts's "a
// child's blocks are the parent's".

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { now as clockNow, present, type FilterNode, type SearchQuery, type SemanticHit } from '@aleph/shared'
import { DAY, DAY_ROW, DETAIL, DIRECTOR, DONE, HOME, MENTION, NOTE_TAG, PERSON, PROJECT, SOURCE, STATUS, STEP, TODO, seeded, walkOps } from '../../../test-support/writer-workspace.js'
import { scenarioSteps } from '../../../test-support/scenario-steps.js'
import { ChangeSets, type ChangeSetBody } from '../change-sets.js'
import { DB_FILENAME, openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { OrgWriter } from '../org-sync/org-writer.js'
import { renameTag } from './tag-edits.js'
import { getOrCreateDate } from './calendar-dates.js'
import { createBlock, updateBlock } from './block-edits.js'
import { addPropertyValue, removePropertyValue } from './block-properties.js'
import { createPropertyDefinition, updatePropertyDefinition } from './property-definitions.js'
import { deferredLabelsFrom, settleLabels } from './labels.js'
import type { Ctx } from './context.js'
import { movePlacement } from './placement-edits.js'
import { positionAfterLast } from './positions.js'
import { executeSearchQuery, setBlockKind } from './search.js'
import { setSearchQuery } from './search-queries.js'
import { SearchKeeper } from './search-kept.js'
import { setTagExtends } from './tag-extends.js'
import { fieldRowId } from './tag-fields.js'
import { trashBlock } from './trash.js'
import { setBlockView } from './views.js'
import { TrashHeldWatch } from './trash-held.js'
import { mergeChanges, relinkedBy } from '../../../src/lib/land-changes.js'
import { throughLine, throughLineAt } from '../../../test-support/through-line.js'
import { changedOutside, reloadInSlices, rowsToChange } from '../../../test-support/outside-reload.js'

let dir: string
let db: Database

const newFolder = () => mkdtempSync(join(tmpdir(), 'aleph-search-kept-'))

/** This folder's index closed, and the folder removed. */
function removeIndex(): void {
  db.close()
  rmSync(dir, { recursive: true, force: true })
}

/** A folder of its own for each test of a group; the test opens its index there (`openIndex`, `session`). */
function aFolderForEachTest(): void {
  beforeEach(() => { dir = newFolder() })
  afterEach(removeIndex)
}

/** The folder's index: the image a session starts from (below), or, with none, a new one with the fixture loaded. */
function openIndex(image?: Buffer): void {
  if (image !== undefined) writeFileSync(join(dir, DB_FILENAME), image)
  db = openDatabase(dir)
  if (image === undefined) loadWorkspace(db, SOURCE)
}

/** Thrown by a case's check to end the case after the step it names. */
class StoppedAfterStep extends Error {}

const node = (id: string, raw = 'a node') => ({ type: 'free' as const, raw, refBlockId: id })

/** A query of every kind of clause, and where its search node sits; a window of 2 runs most lists past it. */
const QUERIES: Array<[name: string, filter: FilterNode, limit?: number | undefined, under?: string]> = [
  ['a tag, its extension included', { kind: 'tag', op: 'has-any', tags: ['task'] }],
  ['two tags, all', { kind: 'tag', op: 'has-all', tags: ['task', 'note'] }],
  ['any tag, two at most', { kind: 'tag', op: 'exists' }, 2],
  ['no tag but note, two at most', { kind: 'not', child: { kind: 'tag', op: 'has-any', tags: ['note'] } }, 2],
  ['a field is an option', { kind: 'property', key: 'status', op: 'eq', values: [node(TODO)] }],
  ['a field is any of two options', { kind: 'property', key: 'status', op: 'has-any', values: [node(TODO), node(DONE)] }],
  ['a field mentions a node beside text', { kind: 'property', key: 'director', op: 'eq', values: [node(PERSON)] }],
  ['a field reads as text', { kind: 'property', key: 'director', op: 'eq', values: [{ type: 'free', raw: 'Directed by Ana' }] }],
  ['a field reads as text, any case', { kind: 'property', key: 'director', op: 'eq', values: [{ type: 'free', raw: 'directed BY ana' }] }],
  // Is not takes a row with no value: a write that empties a field brings it in.
  ['a field is not an option, two at most', { kind: 'property', key: 'status', op: 'neq', values: [node(TODO)] }, 2],
  ['tasks whose field is not an option', { kind: 'all', children: [{ kind: 'tag', op: 'has-any', tags: ['task'] }, { kind: 'property', key: 'status', op: 'neq', values: [node(TODO)] }] }],
  ['a field set', { kind: 'property', key: 'status', op: 'exists', values: [] }],
  ['tasks with no status', { kind: 'all', children: [{ kind: 'tag', op: 'has-any', tags: ['task'] }, { kind: 'property', key: 'status', op: 'not-exists', values: [] }] }],
  ['open tasks', { kind: 'task', state: 'todo' }],
  ['any task, two at most', { kind: 'task', state: 'any' }, 2],
  ['not done', { kind: 'not', child: { kind: 'task', state: 'done' } }, 3],
  ['words', { kind: 'text', text: 'Text' }, 2],
  ['a phrase', { kind: 'text', text: 'Row 1', exact: true }],
  ['a kind', { kind: 'block-kind', is: 'link' }],
  ['a formula kind', { kind: 'block-kind', is: 'formula' }],
  ['not a formula kind', { kind: 'not', child: { kind: 'block-kind', is: 'formula' } }, 3],
  ['child of Home, two at most', { kind: 'relation', relation: 'child-of', target: HOME }, 2],
  ['child of the project', { kind: 'relation', relation: 'child-of', target: PROJECT }],
  ['parent of the step', { kind: 'relation', relation: 'parent-of', target: STEP }],
  ['links to Ana', { kind: 'relation', relation: 'links-to', target: PERSON }],
  ['references Ana', { kind: 'relation', relation: 'references', target: PERSON }],
  ['references the project', { kind: 'relation', relation: 'references', target: PROJECT }],
  ['child of this node', { kind: 'relation', relation: 'child-of', target: 'this' }, undefined, PROJECT],
  ['has rows', { kind: 'shape', shape: 'children' }],
  ['in more than one place', { kind: 'shape', shape: 'multi-placed' }],
  ['made after a day', { kind: 'time', field: 'created', op: 'after', date: '2026-01-01' }, 3],
  ['edited this week', { kind: 'time', field: 'edited', op: 'within', days: 7 }, 3],
  ['under Home, at any depth', { kind: 'relation', relation: 'descendant-of', target: HOME }, 3],
  ['a tag or a child of the project', { kind: 'any', children: [{ kind: 'tag', op: 'has-any', tags: ['task'] }, { kind: 'relation', relation: 'child-of', target: PROJECT }] }],
  ['an option or a child of the step', { kind: 'any', children: [{ kind: 'property', key: 'status', op: 'eq', values: [node(TODO)] }, { kind: 'relation', relation: 'child-of', target: STEP }] }],
  ['tasks not done', { kind: 'all', children: [{ kind: 'tag', op: 'has-any', tags: ['task'] }, { kind: 'not', child: { kind: 'task', state: 'done' } }] }],
  // Relations read past a block (P5): kept, and run whole when a write
  // changes what they read of it.
  ['above the detail', { kind: 'relation', relation: 'ancestor-of', target: DETAIL }],
  ['linked from the lunch', { kind: 'relation', relation: 'linked-from', target: MENTION }],
  ['done under the project', { kind: 'all', children: [{ kind: 'relation', relation: 'descendant-of', target: PROJECT }, { kind: 'task', state: 'done' }] }],
  ['under the project', { kind: 'relation', relation: 'descendant-of', target: PROJECT }],
  // Each relation negated (2026-11-13): a row leaves when it takes the
  // relation, and enters when it drops it.
  ['not part of the project, three at most', { kind: 'not', child: { kind: 'relation', relation: 'part-of', target: PROJECT } }, 3],
  ['tasks not under the project', { kind: 'all', children: [{ kind: 'tag', op: 'has-any', tags: ['task'] }, { kind: 'not', child: { kind: 'relation', relation: 'descendant-of', target: PROJECT } }] }],
  ['not a child of Home, three at most', { kind: 'not', child: { kind: 'relation', relation: 'child-of', target: HOME } }, 3],
  ['tasks that do not link to Ana', { kind: 'all', children: [{ kind: 'tag', op: 'has-any', tags: ['task'] }, { kind: 'not', child: { kind: 'relation', relation: 'links-to', target: PERSON } }] }],
  ['not above the detail, three at most', { kind: 'not', child: { kind: 'relation', relation: 'ancestor-of', target: DETAIL } }, 3],
  ['not linked from the lunch, three at most', { kind: 'not', child: { kind: 'relation', relation: 'linked-from', target: MENTION } }, 3],
  ['tasks without the words', { kind: 'all', children: [{ kind: 'tag', op: 'has-any', tags: ['task'] }, { kind: 'not', child: { kind: 'text', text: 'Text' } }] }],
  // By meaning (P5): kept with the pool it ran with, run whole when a pass
  // names its text.
  ['by meaning, three', { kind: 'meaning', text: 'rows', count: 3 }],
  ['tasks by meaning', { kind: 'all', children: [{ kind: 'tag', op: 'has-any', tags: ['task'] }, { kind: 'meaning', text: 'tasks' }] }],
  ['by meaning or open', { kind: 'any', children: [{ kind: 'meaning', text: 'rows', count: 2 }, { kind: 'task', state: 'todo' }] }, 4],
  ['by meaning, two at most', { kind: 'meaning', text: 'tasks' }, 2],
  // The day the search sits on (#1587): resolved to its date before the query
  // is kept, so a re-test keeps it as any date does.
  ['due on this day', { kind: 'property', key: 'deadline', op: 'eq', values: [{ type: 'date', raw: '', dateConstant: 'this-day' }] }, undefined, DAY],
  ['due before this day', { kind: 'property', key: 'deadline', op: 'lt', values: [{ type: 'date', raw: '', dateConstant: 'this-day' }] }, undefined, DAY],
  ['created on this day', { kind: 'time', field: 'created', op: 'on', date: 'this-day' }, 3, DAY],
]

/** The texts the queries by meaning ask for. */
const TEXTS = ['rows', 'tasks']

/** A stand-in for a vector's closeness: a fixed number for a text and a block. */
function closeness(text: string, id: string): number {
  let h = 2166136261
  for (const c of `${text}:${id}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  return (h >>> 0) / 2 ** 32
}

/**
 * The semantic index as a pass leaves it: each text's pool, the eight blocks
 * out of the Trash it scores highest. It changes at a pass alone, as the
 * worker's kept pools do.
 */
function passOver(db: Database): Map<string, SemanticHit[]> {
  const ids = db.prepare('SELECT id FROM blocks WHERE id NOT IN (SELECT block_id FROM trash) ORDER BY rowid').pluck().all() as string[]
  return new Map(
    TEXTS.map((text) => [text, ids.map((blockId) => ({ blockId, score: closeness(text, blockId) })).sort((a, b) => b.score - a.score).slice(0, 8)]),
  )
}

/** The fixture's part-of field, made in each session with a chain of parts under Home, each part of the one before. */
let PART_OF = ''

const partOfValue = (ctx: Ctx, holder: string, whole: string) =>
  addPropertyValue(ctx, { id: fieldRowId(holder, PART_OF), blockId: holder, propertyId: PART_OF }, 'a part', whole)

type Nodes = Array<[string, string, SearchQuery]>

/**
 * The fixture's fields and chain of parts, and a search node for each query with a row of its own to sit in. The
 * writes go through `ctx`, as a person's would.
 */
function setUp(ctx: Ctx): { parts: string[]; nodes: Nodes } {
  PART_OF = createPropertyDefinition(ctx, 'part of', 'node', false).id
  updatePropertyDefinition(ctx, PART_OF, { partOf: true })
  const parts = ['A whole', 'A part', 'A part of a part', 'A last part'].map((text) => createBlock(ctx, text, null, HOME, positionAfterLast(db, HOME)).block.id)
  for (let i = 1; i < parts.length; i++) partOfValue(ctx, present(parts[i]), present(parts[i - 1]))
  // A Date field, its values on the fixture's day, across it, and after it;
  // a scenario makes a field named "due" of its own.
  const due = createPropertyDefinition(ctx, 'deadline', 'date', false).id
  for (const [holder, value] of [[STEP, '2026-09-30'], [DETAIL, '2026-09-29/2026-10-01'], [PROJECT, '2026-10-01'], [DAY_ROW, '2026-09-30T09:00']] as const) {
    addPropertyValue(ctx, { id: fieldRowId(holder, due), blockId: holder, propertyId: due }, value, null)
  }
  const queries: typeof QUERIES = [
    ...QUERIES,
    ['part of the whole', { kind: 'relation', relation: 'part-of', target: present(parts[0]) }],
    ['a direct part of the part', { kind: 'relation', relation: 'part-of', target: present(parts[1]), depth: 1 }, 2],
  ]
  const nodes = queries.map(([name, filter, limit, under]): [string, string, SearchQuery] => {
    const parent = under ?? HOME
    const id = createBlock(ctx, name, null, parent, positionAfterLast(db, parent)).block.id
    setBlockKind(ctx, id, 'search')
    const query: SearchQuery = limit === undefined ? { filter } : { filter, limit }
    setSearchQuery(ctx, id, query)
    return [name, id, query]
  })
  return { parts, nodes }
}

/**
 * What `setUp` made, as the file's first session left it: the index's image (the fixture's rows, the fields, the
 * chain of parts and the sixty search nodes) with the ids and the pools it chose. Making the nodes takes about two
 * seconds, and a scenario starts a session for each step it writes (below), so the set-up is made once for
 * the file and every later session starts from the image (#1947). What the keeper, the writer and the change sets
 * hold in memory starts empty in each session, as it did on an index made afresh.
 */
let made: { image: Buffer; pools: Map<string, SemanticHit[]>; partOf: string; parts: string[]; nodes: Nodes } | null = null

/** The index as a session holds it, its search results kept as the change sets come. */
function session(): {
  ctx: Ctx
  nodes: Nodes
  parts: string[]
  pass: () => void
  check: (label: string) => Promise<void>
  slice: () => void
} {
  const kept = made
  openIndex(kept?.image)
  const writer = new OrgWriter(db)
  writer.install()
  // The image was taken after this render, and holds the writes since it.
  if (kept === null) writer.render()
  const trashHeld = new TrashHeldWatch(db)
  trashHeld.install()
  const changes = new ChangeSets(db)
  changes.install()
  // A move of more than three rows runs a Descendant of whole.
  const searches = new SearchKeeper({ margin: 2, movedRows: 3 })
  const poolsAtStart = kept?.pools ?? passOver(db)
  let pools = poolsAtStart
  const semantic = { pool: async (text: string, limit: number) => (pools.get(text) ?? []).slice(0, limit) } as unknown as NonNullable<Ctx['semantic']>
  const whole: Ctx = { db, requestOrgSync: () => { trashHeld.settle() }, semantic }
  const ctx: Ctx = { ...whole, searches }
  // A semantic pass: the pools as the index stands now, and the nodes whose
  // texts it names, which the session sends as a change set of their own.
  const passed = new Set<string>()
  const pass = () => {
    pools = passOver(db)
    for (const node of searches.byMeaning(TEXTS)) passed.add(node)
  }
  let parts: string[]
  let nodes: Nodes
  if (kept === null) {
    ;({ parts, nodes } = setUp(ctx))
    made = { image: db.serialize(), pools: poolsAtStart, partOf: PART_OF, parts, nodes }
  } else {
    ;({ parts, nodes } = kept)
    PART_OF = kept.partOf
  }
  // What each node read last: a node whose read changes must be read again
  // by the window, where the change set names it (`results`), or names a
  // block it shows or retags a node its rows link to, as a list of entries
  // registers them (`useShowBlocks`, `landingFor`).
  const reads = new Map<string, { json: string; blocks: string[]; links: string[] }>()
  // A slice of a large write (EA15b part 3): its change set taken as the
  // session takes it, before the write commits, and kept for the check
  // after the write, which reads what every slice named.
  const sliced: ChangeSetBody[] = []
  const slice = () => {
    const body = changes.drain()
    if (body === null) return
    const named = searches.take(ctx, body)
    for (const id of [...named.now, ...named.later]) passed.add(id)
    sliced.push(body)
  }
  const check = async (label: string) => {
    const body = changes.drain()
    const named = body === null ? { now: [], later: [] } : searches.take(ctx, body)
    const told = new Set([...named.now, ...named.later, ...passed])
    passed.clear()
    const bodies = [...sliced.splice(0), ...(body === null ? [] : [body])]
    if (bodies.length > 0) {
      const c = mergeChanges(bodies.map(b => ({ ...b, seq: 0, from: [] })))
      const rows = new Set([...c.blocks, ...c.tags, ...c.places, ...c.refs, ...c.fields, ...[...c.lists].filter(k => k !== 'null')])
      const relinked = relinkedBy(c)
      for (const [id, shown] of reads) {
        if (shown.blocks.some(b => rows.has(b)) || shown.links.some(l => relinked.has(l))) told.add(id)
      }
    }
    const misses: string[] = []
    for (const [name, id, query] of nodes) {
      const rows = await executeSearchQuery(ctx, id, query)
      const kept = rows.map(r => r.block.id)
      const run = (await executeSearchQuery(whole, id, query)).map(r => r.block.id)
      if (JSON.stringify(kept) !== JSON.stringify(run)) misses.push(`${name}:\n  kept ${kept.join(' ')}\n  run  ${run.join(' ')}`)
      // A row's edited time is shown by the row's own title, which reads it apart (#1910): a time that moves names the
      // node only where it moves a row in its results or out of them, which the ids above hold.
      const read = JSON.stringify(rows.map((r) => ({ ...r, block: { ...r.block, updatedAt: null } })))
      const was = reads.get(id)
      if (was !== undefined && was.json !== read && !told.has(id)) misses.push(`${name}: its results changed, and the change set named it nowhere`)
      reads.set(id, { json: read, blocks: rows.map(r => r.block.id), links: [...new Set(rows.flatMap(r => Object.keys(r.facts?.links ?? {})))] })
    }
    expect(misses.join('\n'), label).toBe('')
  }
  return { ctx, nodes, parts, pass, check, slice }
}

describe('a search node\'s kept results', () => {
  aFolderForEachTest()

  it('equal a run of its query once asked, and find rows for most queries', async () => {
    const { ctx, nodes, check } = session()
    await check('asked')
    let found = 0
    for (const [, id, query] of nodes) if ((await executeSearchQuery(ctx, id, query)).length > 0) found++
    expect(found).toBeGreaterThan(nodes.length * 0.6)
  })

  // A test for each step of each case: the case's writes on a session of its own, stopped after the step, and the
  // kept results compared there, so a step that leaves them wrong fails, though a later step repairs them. The check
  // reads through promises, which the case's own steps cannot wait for, so each step is compared by a run of its own.
  // A session starts from the image of the first one's set-up, so each costs its writes and its checks. Its searches
  // are asked before the writes: a session asked nothing keeps nothing, and its check would compare two fresh runs of
  // each query (#1947). The last step's test runs the case to its end.
  for (const { name, run, steps } of scenarioSteps()) {
    // A case that wrote no step still has its test, which fails.
    for (let stopAt = 1; stopAt <= Math.max(steps.length, 1); stopAt++) {
      it(`follow the writes: ${name}, step ${stopAt}: ${steps[stopAt - 1] ?? 'none'}`, async () => {
        const { ctx, check } = session()
        await check('asked')
        const seen: string[] = []
        try {
          run(ctx, label => {
            seen.push(label)
            if (seen.length === stopAt && stopAt < steps.length) throw new StoppedAfterStep()
          })
        } catch (err) {
          if (!(err instanceof StoppedAfterStep)) throw err
        }
        await check(`after ${seen.join(', ')}`)
        expect(seen.length, 'the case wrote at least one step').toBeGreaterThan(0)
        expect(seen, 'the steps the case was read to write').toEqual(steps.slice(0, stopAt))
      })
    }
  }

  it('reaches a query that needs a node through that node, never through a list the node sits in', async () => {
    openIndex()
    const writer = new OrgWriter(db)
    writer.install()
    const changes = new ChangeSets(db)
    changes.install()
    const searches = new SearchKeeper()
    const ctx: Ctx = { db, requestOrgSync: () => {}, searches }
    // Twenty queries, each needing a row of its own under Home, as a tag's
    // Template copies each need their block.
    for (let i = 0; i < 20; i++) {
      const row = createBlock(ctx, `Row ${i}`, null, HOME, positionAfterLast(db, HOME)).block.id
      const node = createBlock(ctx, `Under row ${i}`, null, HOME, positionAfterLast(db, HOME)).block.id
      setBlockKind(ctx, node, 'search')
      const query: SearchQuery = { filter: { kind: 'relation', relation: 'child-of', target: row } }
      setSearchQuery(ctx, node, query)
      await executeSearchQuery(ctx, node, query)
    }
    changes.drain()
    // A row more under Home names Home's list: none of the twenty is re-tested.
    const proto = Object.getPrototypeOf(db.prepare('SELECT 1')) as { all: (...args: unknown[]) => unknown }
    const all = proto.all
    let retests = 0
    proto.all = function (this: { source: string }, ...args: unknown[]) {
      if (this.source.startsWith('SELECT b.id, b.updated_at, b.rowid FROM (SELECT DISTINCT value AS id FROM json_each(?))')) retests++
      return all.apply(this, args)
    }
    try {
      createBlock(ctx, 'One more', null, HOME, positionAfterLast(db, HOME))
      searches.take(ctx, present(changes.drain()))
    } finally {
      proto.all = all
    }
    expect(retests).toBe(0)
  })

  it('keep a query by meaning with its pool, until a semantic pass names its text (P5)', async () => {
    openIndex()
    let pool: SemanticHit[] = [PROJECT, PERSON, STEP].map((blockId, i) => ({ blockId, score: 0.9 - i / 10 }))
    const semantic = { pool: async () => pool } as unknown as NonNullable<Ctx['semantic']>
    const ctx: Ctx = { db, requestOrgSync: () => {}, semantic }
    const keeper = new SearchKeeper()
    const node = createBlock(ctx, 'By meaning', null, HOME, positionAfterLast(db, HOME)).block.id
    const other = createBlock(ctx, 'Tagged and by meaning', null, HOME, positionAfterLast(db, HOME)).block.id
    const travel: SearchQuery = { filter: { kind: 'meaning', text: 'travel', count: 2 } }
    expect(await keeper.ids(ctx, node, travel)).toEqual([PROJECT, PERSON])
    const both: FilterNode = { kind: 'all', children: [{ kind: 'tag', op: 'has-any', tags: ['task'] }, { kind: 'meaning', text: 'cooking' }] }
    expect(await keeper.ids(ctx, other, { filter: both })).toEqual([])
    // The pool changes at a pass alone: until one names the text, the list stands.
    pool = [STEP, PERSON].map((blockId, i) => ({ blockId, score: 0.9 - i / 10 }))
    expect(await keeper.ids(ctx, node, travel)).toEqual([PROJECT, PERSON])
    expect(keeper.byMeaning(['gardening'])).toEqual([])
    expect(keeper.byMeaning(['travel'])).toEqual([node])
    expect(await keeper.ids(ctx, node, travel)).toEqual([STEP, PERSON])
    expect(keeper.byMeaning(['cooking', 'travel']).sort()).toEqual([node, other].sort())
    // A query that no longer ranks by meaning leaves.
    expect(await keeper.ids(ctx, node, { filter: { kind: 'tag', op: 'has-any', tags: ['task'] } })).not.toBeNull()
    expect(keeper.byMeaning(['travel'])).toEqual([])
  })

  it('follow a row moved under a block or out of it, with the rows under it (P5)', async () => {
    const { ctx, check } = session()
    await check('asked')
    const make = (text: string, parent: string) => createBlock(ctx, text, null, parent, positionAfterLast(db, parent)).block.id
    const placement = (id: string) => db.prepare('SELECT id FROM placements WHERE block_id = ?').pluck().get(id) as string
    const small = make('A small subtree', HOME)
    for (const text of ['One', 'Two']) make(text, small)
    const large = make('A large subtree', HOME)
    for (const text of ['One', 'Two', 'Three', 'Four', 'Five']) make(text, large)
    await check('made')
    movePlacement(ctx, placement(small), PROJECT, 'z0')
    await check('two rows moved in with the row above them')
    movePlacement(ctx, placement(large), PROJECT, 'z1')
    await check('five rows moved in, past the rows a re-test takes')
    movePlacement(ctx, placement(small), HOME, 'z2')
    await check('moved out')
    expect(db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().get(small)).toBe(HOME)
    expect(db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().get(large)).toBe(PROJECT)
  })

  // Backlog #97 (docs/plans/descendant-through-fields.md): a value typed in a
  // field of a row under the project lives in that field, and the row under it
  // is under the project, as Descendant of walks it.
  it('follow a value typed in a field under the project, a row under it, and the value taken away (#97)', async () => {
    const { ctx, nodes, check } = session()
    await check('asked')
    const value = addPropertyValue(ctx, { id: fieldRowId(STEP, DIRECTOR), blockId: STEP, propertyId: DIRECTOR }, 'A typed director', null)
    const node = present(value.refBlockId)
    await check('a value typed in the step’s field')
    const row = createBlock(ctx, 'A row under the value', null, node, positionAfterLast(db, node)).block.id
    await check('a row made under the value')
    const under = nodes.find(([name]) => name === 'under the project')
    const [, id, query] = present(under)
    expect((await executeSearchQuery(ctx, id, query)).map((r) => r.block.id)).toContain(row)
    removePropertyValue(ctx, value.id)
    await check('the value taken away')
    expect((await executeSearchQuery(ctx, id, query)).map((r) => r.block.id)).not.toContain(row)
  })

  // #1587: a node reading the day it sits on is named when that day's
  // heading changes (a reload of a file written outside Aleph, which the app
  // itself refuses) and when it moves to another day.
  it('follow a search reading this day through its day\'s heading changed outside Aleph, and its node moved to another day', async () => {
    const { ctx, nodes, check } = session()
    await check('asked')
    db.prepare("UPDATE blocks SET content = '2026-09-29 Tuesday' WHERE id = ?").run(DAY)
    await check('heading changed')
    const [, id] = present(nodes.find(([name]) => name === 'due on this day'))
    const placement = db.prepare('SELECT id FROM placements WHERE block_id = ?').pluck().get(id) as string
    const next = getOrCreateDate(ctx, 2026, 10, 1).dayId
    movePlacement(ctx, placement, next, 'z0')
    await check('moved')
    expect((await executeSearchQuery(ctx, id, present(nodes.find(([name]) => name === 'due on this day'))[2])).map((r) => r.block.id).sort()).toEqual([DETAIL, PROJECT].sort())
  })

  it('names at midnight the nodes whose query reads the clock, and runs them again', async () => {
    const { ctx, nodes } = session()
    for (const [, id, query] of nodes) await executeSearchQuery(ctx, id, query)
    const clock = nodes.filter(([name]) => name === 'edited this week').map(([, id]) => id)
    expect(clock).toHaveLength(1)
    expect(present(ctx.searches).midnight()).toEqual(clock)
  })

  // A reload of many headings lands in slices (EA15b part 4, step 7): each
  // slice's change set is taken on an index where a heading whose rows were
  // dropped is not yet written again.
  it('follow a change of many headings made outside Aleph, landed in slices', async () => {
    const { ctx, check, slice } = session()
    const rows = rowsToChange(ctx)
    await check('rows made')
    const { size, slices } = await reloadInSlices(db, text => changedOutside(text, rows), slice)
    ctx.requestOrgSync()
    expect(size).toBeGreaterThanOrEqual(50)
    expect(slices).toBeGreaterThan(50)
    await check('reloaded in slices')
  })
})

/** The walk, begun: a session, its searches asked, and `to`, which takes it on to a step. */
async function startWalk(): Promise<{ to: (end: number) => Promise<void>; taken: () => number }> {
  const { ctx, nodes, parts, pass, check, slice } = session()
  await check('asked')
  const random = seeded(Number(process.env['ALEPH_WALK_SEED'] ?? 0x5ea8))
  const { ops, at, pick } = walkOps(ctx, random)
  const live = () =>
    db
      .prepare("SELECT id FROM blocks WHERE id NOT IN (SELECT block_id FROM trash) AND kind IS NULL AND id NOT LIKE '00000000-0000-0000-0000-%' ORDER BY rowid")
      .pluck()
      .all() as string[]
  ops.push(
    () => { trashBlock(ctx, pick(live())) },
    () => setTagExtends(ctx, NOTE_TAG, random() < 0.5 ? [] : ['task']),
    () => { renameTag(ctx, pick(['idea', 'thought']), pick(['idea', 'thought'])) },
    () => updatePropertyDefinition(ctx, STATUS, { name: pick(['status', 'state']) }),
    () => updatePropertyDefinition(ctx, DIRECTOR, { name: pick(['director', 'directed by']) }),
    // A semantic pass over what the writes changed (P5).
    pass,
    // A chain of parts joined or cut (P5).
    () => partOfValue(ctx, pick([...parts, ...live()]), pick([...parts, ...parts, ...live()])),
    () => {
      const values = db
        .prepare('SELECT v.id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.property_id = ? ORDER BY v.rowid')
        .pluck()
        .all(PART_OF) as string[]
      if (values.length > 0) removePropertyValue(ctx, pick(values))
    },
    // A word typed in a node values name, its labels deferred to the
    // edit's end, and the edit ended (EA15b part 2): a clause on its
    // field reads the node, and no holder's row changes.
    () => {
      const named = db.prepare('SELECT DISTINCT ref_block_id FROM block_property_values WHERE ref_block_id IS NOT NULL ORDER BY rowid').pluck().all() as string[]
      const id = pick(named)
      const content = db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string | undefined
      if (content !== undefined) updateBlock(ctx, id, pick([`${content} ${at.n}`, `Directed by Ana ${at.n}`, 'Directed by Ana', '']), null, { labels: 'later' })
    },
    () => {
      const typed = db.prepare('SELECT id FROM blocks ORDER BY rowid').pluck().all() as string[]
      for (const id of typed) if (deferredLabelsFrom(db, id) !== undefined) settleLabels(ctx, id)
    },
    // A search node moved: its "this node" is another.
    () => {
      const [, id] = pick(nodes)
      const placement = db.prepare('SELECT id FROM placements WHERE block_id = ? ORDER BY rowid LIMIT 1').pluck().get(id) as string | undefined
      if (placement !== undefined) db.prepare('UPDATE placements SET parent_id = ? WHERE id = ?').run(pick([HOME, PROJECT, STEP]), placement)
    },
  )
  // A step that fails stops the walk there, and every later stretch fails with it.
  let failed: { error: unknown } | null = null
  const to = async (end: number) => {
    if (failed !== null) throw failed.error
    try {
      for (; at.n < end; at.n++) {
        if (at.n % 100 === 0) await new Promise(resolve => setImmediate(resolve))
        const write = () => {
          try {
            pick(ops)()
          } catch {
            // A refused operation changes nothing, or rolls back what it began.
          }
        }
        // One step in ten is a large write of three (EA15b part 3): in slices,
        // inside one transaction, the keeper taking each slice's change set.
        if (throughLineAt(at.n)) await throughLine(db, [write, write, write], slice)
        else write()
        await check(`step ${at.n}`)
      }
    } catch (error) {
      failed = { error }
      throw error
    }
  }
  return { to, taken: () => at.n }
}

// A random walk over the writer's operations, taken a stretch of steps to a test, so no test's time grows with the
// walk's length (#1947). The stretches are one walk: one session and one draw of random numbers, each going on from
// where the last stopped. A stretch run alone (`-t`) takes the steps before it first.
const WALK_STEPS = Number(process.env['ALEPH_WALK_STEPS'] ?? 300)
const STRETCH = 10

describe(`a search node's kept results over a random walk of ${WALK_STEPS} steps`, () => {
  let walk: ReturnType<typeof startWalk> | undefined
  // One folder for the whole walk, since its stretches share their session.
  beforeAll(() => { dir = newFolder() })
  afterAll(removeIndex)

  for (let from = 0; from < WALK_STEPS; from += STRETCH) {
    const end = Math.min(from + STRETCH, WALK_STEPS)
    it(`equal a run after each of steps ${from} to ${end - 1}`, async () => {
      const { to, taken } = await (walk ??= startWalk())
      await to(end)
      expect(taken()).toBe(end)
    })
  }
})

// A write that moves only a row's edited time names it in `edited` (#1910, docs/plans/field-edit-refresh.md): the
// queries it could change test it again, and a search node is named only where its results changed, or where its
// own view reads the time.
describe('a search node and its rows whose edited time alone moved', () => {
  aFolderForEachTest()

  const MARCH = Date.parse('2026-03-18T10:00:00')
  const LONG_AGO = Date.parse('2025-06-01T10:00:00')

  /** A keeper taking the change sets, three rows under a list of their own, and their times set by hand. */
  function edited() {
    openIndex()
    const writer = new OrgWriter(db)
    writer.install()
    writer.render()
    const changes = new ChangeSets(db)
    changes.install()
    const searches = new SearchKeeper()
    const ctx: Ctx = { db, requestOrgSync: () => {}, searches }
    const list = createBlock(ctx, 'Reading list', null, HOME, positionAfterLast(db, HOME)).block.id
    const [alpha, beta, gamma] = ['Alpha', 'Beta', 'Gamma'].map((text) => createBlock(ctx, text, null, list, positionAfterLast(db, list)).block.id) as [string, string, string]
    const at = (id: string, time: number) => db.prepare('UPDATE blocks SET updated_at = ? WHERE id = ?').run(time, id)
    at(alpha, MARCH + 3_000)
    at(beta, MARCH + 2_000)
    at(gamma, MARCH + 1_000)
    const node = (name: string, filter: FilterNode): [string, SearchQuery] => {
      const id = createBlock(ctx, name, null, HOME, positionAfterLast(db, HOME)).block.id
      setBlockKind(ctx, id, 'search')
      const query: SearchQuery = { filter }
      setSearchQuery(ctx, id, query)
      changes.drain()
      return [id, query]
    }
    const take = () => {
      const body = present(changes.drain())
      expect(body.blocks, 'a write of the time alone names no row').toEqual([])
      const named = searches.take(ctx, body)
      return [...named.now, ...named.later]
    }
    const ids = ([id, query]: [string, SearchQuery]) => searches.ids(ctx, id, query)
    return { ctx, list, alpha, beta, gamma, at, node, take, ids, changes }
  }

  it('a query on the edited time takes a row in, and lets it go, when only its time moves', async () => {
    const s = edited()
    const week = s.node('Edited this week', { kind: 'time', field: 'edited', op: 'within', days: 7 })
    const since = s.node('Edited since March', { kind: 'time', field: 'edited', op: 'after', date: '2026-03-01' })
    s.at(s.beta, LONG_AGO)
    s.changes.drain()
    expect(await s.ids(week)).not.toContain(s.beta)
    expect(await s.ids(since)).not.toContain(s.beta)
    s.at(s.beta, clockNow())
    expect(s.take()).toEqual(expect.arrayContaining([week[0], since[0]]))
    expect(await s.ids(week)).toContain(s.beta)
    expect(await s.ids(since)).toContain(s.beta)
    s.at(s.beta, LONG_AGO)
    expect(s.take()).toEqual(expect.arrayContaining([week[0], since[0]]))
    expect(await s.ids(week)).not.toContain(s.beta)
    expect(await s.ids(since)).not.toContain(s.beta)
  })

  it('a query kept newest edit first puts a row whose time moved in its new place, and names its node', async () => {
    const s = edited()
    const rows = s.node('The reading list', { kind: 'relation', relation: 'child-of', target: s.list })
    expect(await s.ids(rows)).toEqual([s.alpha, s.beta, s.gamma])
    s.at(s.gamma, MARCH + 4_000)
    expect(s.take()).toContain(rows[0])
    expect(await s.ids(rows)).toEqual([s.gamma, s.alpha, s.beta])
  })

  it('a query whose results a time leaves as they were is not named, nor one that never held the row', async () => {
    const s = edited()
    const rows = s.node('The reading list', { kind: 'relation', relation: 'child-of', target: s.list })
    const beta = s.node('Beta alone', { kind: 'text', text: 'Beta' })
    const alpha = s.node('Alpha alone', { kind: 'text', text: 'Alpha' })
    expect(await s.ids(rows)).toEqual([s.alpha, s.beta, s.gamma])
    expect(await s.ids(beta)).toEqual([s.beta])
    expect(await s.ids(alpha)).toEqual([s.alpha])
    // Beta's time moves, and it stays between Alpha and Gamma.
    s.at(s.beta, MARCH + 2_500)
    expect(s.take()).toEqual([])
    expect(await s.ids(rows)).toEqual([s.alpha, s.beta, s.gamma])
  })

  it("a node whose own view sorts by the edited time is named when a row it holds moves its time", async () => {
    const s = edited()
    const beta = s.node('Beta alone', { kind: 'text', text: 'Beta' })
    expect(await s.ids(beta)).toEqual([s.beta])
    setBlockView(s.ctx, beta[0], { sort: { by: 'edited', propertyId: null, desc: true }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false })
    s.changes.drain()
    s.at(s.beta, MARCH + 2_500)
    expect(s.take()).toEqual([beta[0]])
  })
})

// The kept searches let go of the tenth asked least lately past 20,000 (MB14, docs/test-audit.md).
describe('the kept searches past their number', () => {
  let runs = 0
  const keeper = new SearchKeeper({
    runs: () => {
      runs++
      return Promise.resolve([])
    },
  })
  let ctx: Ctx
  let node = ''
  let asked = 0
  const ask = (n: number) => keeper.ids(ctx, node, { filter: { kind: 'text', text: `word${String(n)}` } })
  /** Asks the searches not yet asked, up to the `to`th. */
  const fill = async (to: number) => {
    for (; asked < to; asked++) await ask(asked)
  }

  // One keeper for the group, filled a part to a test, so no test takes the whole of the filling (#1947). A test
  // run alone (`-t`) asks the parts before it first.
  beforeAll(() => {
    dir = newFolder()
    openIndex()
    ctx = { db, requestOrgSync: () => {}, searches: keeper }
    node = createBlock(ctx, 'Asked many ways', null, HOME, positionAfterLast(db, HOME)).block.id
  })
  afterAll(removeIndex)

  // 20,000 kept: the most the keeper holds.
  for (const to of [5_000, 10_000, 15_000, 20_000]) {
    it(`keep each of the first ${String(to)} asked`, async () => {
      await fill(to)
      expect(runs).toBe(to)
    })
  }

  it('let go of the least recently asked, and keep the rest', async () => {
    await fill(20_000)
    expect(runs).toBe(20_000)
    // The first asked again, so it is the newest; the next ask goes over the number.
    await ask(0)
    expect(runs).toBe(20_000)
    await ask(20_000)
    expect(runs).toBe(20_001)
    // The tenth asked least lately went with it: 1 to 1,999, and the one made last.
    await ask(0)
    await ask(2_000)
    await ask(10_000)
    expect(runs).toBe(20_001)
    await ask(1)
    expect(runs).toBe(20_002)
    await ask(1_999)
    expect(runs).toBe(20_003)
  })
})
