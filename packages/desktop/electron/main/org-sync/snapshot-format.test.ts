// The snapshot's and a capture's formats (docs/formats/snapshot-and-captures.md),
// which a port to another phone reads and writes by: the snapshot the desktop
// builds from the load version's corpus, every kind of heading it holds,
// stands to `snapshotProblems`, and the capture the phone writes to
// `captureProblems`.

import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { GraphSnapshot, SnapshotFormula, SnapshotInline, SnapshotList } from '@aleph/shared'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Database } from 'better-sqlite3'
import {
  captureProblems,
  formatOrgLink,
  HOME_BLOCK_ID,
  hostTimeZone,
  LIBRARY_BLOCK_ID,
  present,
  ROOT_BLOCK_ID,
  SNAPSHOT_LIST_ITEMS,
  snapshotProblems,
  SNAPSHOT_VERSION,
} from '@aleph/shared'
import { openWorkspaceIndex } from '../open-workspace.js'
import { loadWorkspace } from './load.js'
import { buildSnapshot } from './snapshot.js'
import { withLists } from './snapshot-formulas.js'
import { loadSerializeData } from './serialize-data.js'
import { corpusText, writeFolderText } from './test-support.js'
import { SnapshotWriter } from './snapshot.js'
import { counted } from '../../../test-support/counted.js'
import { heading } from '../../../test-support/org-headings.js'
import { storedFormula } from '../../../test-support/writer-workspace.js'
import { snapshotList, snapshotLists, snapshotListsNow } from '../services/formula-snapshot-reads.js'
import { snapshotsHere, startSnapshotThread } from './snapshot-builds.js'
import { ComputedReads } from './snapshot-computed.js'
import { DB_FILENAME } from '../db/index.js'
import { FormulaKeeper } from '../services/formula-kept.js'
import type { Ctx } from '../services/context.js'
import { INV1, INV2, INVOICES, LIST, LOOSE, NOTE1, PRICE, TOTAL, id } from '../../../test-support/invoice-workspace.js'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('the formats a port reads and writes', () => {
  it('the snapshot built from the corpus is the format the document names', () => {
    const root = mkdtempSync(join(tmpdir(), 'aleph-snapshot-format-'))
    dirs.push(root)
    const folder = join(root, 'w')
    writeFolderText(folder, corpusText())
    const opened = openWorkspaceIndex(join(root, 'index'), folder, {
      load: (db: Database, content: string, trash: string) => {
        loadWorkspace(db, content, { trash })
      },
      loadVersion: 'b',
      zone: hostTimeZone(),
    })
    if (!opened.ok) throw opened.error
    try {
      const snapshot = buildSnapshot({ db: opened.db, requestOrgSync: () => {} }, loadSerializeData(opened.db))
      expect(snapshot).not.toBeNull()
      expect(present(snapshot).version).toBe(SNAPSHOT_VERSION)
      expect(Object.keys(present(snapshot).nodes).length).toBeGreaterThan(20)
      expect(snapshotProblems(JSON.parse(JSON.stringify(snapshot)))).toEqual([])
      // The corpus's Project has an icon and a cover (docs/plans/page-icons-and-covers.md).
      expect(present(snapshot).nodes['fd000000-0000-4000-a000-000000000001']).toMatchObject({ icon: '🧭', cover: 'assets/ridge-at-dawn.jpg' })
      expect(snapshotProblems({ ...snapshot, version: 2 })).toEqual(['version is 2, not 1'])
    } finally {
      opened.db.close()
    }
  })

  it('the fixture the phones read holds no problem, formula rows included', () => {
    const fixture = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../../shared/fixtures/snapshot.json'), 'utf8')) as {
      nodes: Record<string, { kind?: string; formula?: unknown }>
    }
    expect(snapshotProblems(fixture)).toEqual([])
    const formulas = Object.values(fixture.nodes).filter((n) => n.kind === 'formula')
    expect(formulas.length).toBeGreaterThanOrEqual(7)
    expect(formulas.every((n) => n.formula !== undefined)).toBe(true)
  })

  it('a formula field of the wrong shape is named', () => {
    const base = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../../shared/fixtures/snapshot.json'), 'utf8')) as {
      nodes: Record<string, unknown>
    }
    const id = Object.keys(base.nodes).find((k) => (base.nodes[k] as { kind?: string }).kind === 'formula') ?? ''
    const problems = (formula: unknown): string[] => snapshotProblems({ ...base, nodes: { ...base.nodes, [id]: { ...(base.nodes[id] as object), formula } } })
    const at = `nodes.${id}.formula`
    expect(problems('965')).toEqual([`${at} is not an object`])
    expect(problems({ value: 965 })).toEqual([`${at}.value is not a string`])
    expect(problems({ name: 3, value: '1' })).toEqual([`${at}.name is not a string`])
    expect(problems({ error: { token: '#REF!' } })).toEqual([`${at}.error has no token and words`])
    expect(problems({ value: '1', error: { token: '#REF!', words: 'x' } })).toEqual([`${at} has both a value and an error`])
    expect(problems({ name: 'Rent' })).toEqual([`${at} has neither a value nor an error`])
    expect(problems({ name: 'Rent', value: '800' })).toEqual([])
  })

  it('a formula’s list of the wrong shape is named, and a snapshot written before lists holds no problem (FX6)', () => {
    const base = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../../shared/fixtures/snapshot.json'), 'utf8')) as {
      nodes: Record<string, { kind?: string; title: string }>
    }
    const id = Object.keys(base.nodes).find((k) => base.nodes[k]?.title === 'Rent =800') ?? ''
    const problems = (formula: unknown, more: object = {}): string[] =>
      snapshotProblems({ ...base, nodes: { ...base.nodes, [id]: { ...base.nodes[id], ...more, formula } } })
    const at = `nodes.${id}.formula`
    expect(problems({ value: '5, 4 and 3 more', items: ['5', 4] })).toEqual([`${at}.items is not a list of texts`])
    expect(problems({ value: '5, 4 and 3 more', items: '5' })).toEqual([`${at}.items is not a list of texts`])
    expect(problems({ value: '5, 4 and 3 more', items: ['5', '4'], more: 0 })).toEqual([`${at}.more is not a count above zero`])
    expect(problems({ value: '5, 4 and 3 more', items: ['5', '4'], more: 1.5 })).toEqual([`${at}.more is not a count above zero`])
    expect(problems({ error: { token: '#VALUE!', words: 'x' }, items: ['5'] })).toEqual([`${at} has both a list and an error`])
    expect(problems({ error: { token: '#VALUE!', words: 'x' }, more: 2 })).toEqual([`${at} has both a list and an error`])
    // A list is of nodes or of plain values: the node's results and the formula's items never stand together.
    expect(problems({ value: '5 and 4', items: ['5', '4'] }, { results: [id] })).toEqual([`nodes.${id} lists both results and formula.items`])
    // A result names a node the snapshot holds, on a formula as on a search node.
    expect(problems({ value: 'Gone' }, { results: ['gone'] })).toEqual([`nodes.${id}.results[0] names no node: gone`])
    expect(problems({ value: '5, 4 and 3 more', items: ['5', '4'], more: 3 })).toEqual([])
    expect(problems({ value: 'Rent and Food' }, { results: [id] })).toEqual([])
    // The keys are additions: a formula with none of them, as every snapshot before FX6 wrote it, is the format still.
    expect(problems({ name: 'Rent', value: '800' })).toEqual([])
  })

  it('a capture the phone writes is the format the document names, its example among them', () => {
    const doc = readFileSync(resolve(import.meta.dirname, '../../../../../docs/formats/snapshot-and-captures.md'), 'utf8')
    const example = /```json capture\n([\s\S]*?)```/.exec(doc)?.[1]
    expect(example).toBeDefined()
    expect(captureProblems(JSON.parse(present(example)))).toEqual([])
    expect(captureProblems({ version: 1, day: '2026-02-30', draft: {} })).not.toEqual([])
  })
})

// A property set by a formula on the phone (FX4 2.16): each node of the
// snapshot that has it carries the value the Mac worked out, as a field whose
// one value is the text the Mac shows; what a node held before Set by became
// Formula is left out; a formula value's node carries its result. A node
// carrying a tag that binds the property reads it from the keeper's column
// across the tag (step 11); one holding a row of it alone is worked out
// alone. The values cross to the snapshot's thread as a column a property,
// and a write with no time to wait reads the columns as they stand.
describe('a property set by a formula in the snapshot', () => {
  /** The invoices' workspace opened, its keeper's values worked out: Invoice 1 holding the Total of 99 it held before Total was set by a formula, and Loose, which carries no tag, a row of Total too. */
  async function invoices(): Promise<{ folder: string; index: string; db: Database; ctx: Ctx; keeper: FormulaKeeper }> {
    const root = mkdtempSync(join(tmpdir(), 'aleph-snapshot-computed-'))
    dirs.push(root)
    const folder = join(root, 'w')
    const held = `****** [[id:${TOTAL}][Total]]\n******* 99\n:PROPERTIES:\n:ID: ${id(34)}\n:END:\n`
    const at = INVOICES.indexOf('****** [[id:')
    const alone = `***** [[id:${TOTAL}][Total]]\n****** 5\n:PROPERTIES:\n:ID: ${id(35)}\n:END:\n`
    const loose = INVOICES.indexOf('\n***** [[id:') + 1
    writeFolderText(folder, INVOICES.slice(0, at) + held + INVOICES.slice(at, loose) + alone + INVOICES.slice(loose))
    const opened = openWorkspaceIndex(join(root, 'index'), folder, {
      load: (db: Database, content: string, trash: string) => {
        loadWorkspace(db, content, { trash })
      },
      loadVersion: 'b',
      zone: hostTimeZone(),
    })
    if (!opened.ok) throw opened.error
    const keeper = new FormulaKeeper()
    const ctx: Ctx = { db: opened.db, requestOrgSync: () => {}, formulas: keeper }
    keeper.open(ctx)
    await keeper.settled()
    return { folder, index: join(root, 'index', DB_FILENAME), db: opened.db, ctx, keeper }
  }
  const writerOf = ({ folder, db, ctx, keeper }: Awaited<ReturnType<typeof invoices>>) =>
    new SnapshotWriter({
      folder,
      ctx: () => ctx,
      builds: () => snapshotsHere(folder, () => db),
      pending: () => false,
      web: () => ({}),
      formulas: (ids) => keeper.snapshotOf(ids),
    })
  const written = (folder: string) => JSON.parse(readFileSync(join(folder, '.aleph', 'snapshot.json'), 'utf8')) as GraphSnapshot
  const totalOf = (snapshot: GraphSnapshot, node: string) => present(snapshot.nodes[node]).fields?.filter((f) => f.field === TOTAL) ?? []
  const total = (text: string) => [{ field: TOTAL, values: [text] }]

  it('carries each holder’s value worked out, and leaves out what it held before', async () => {
    const opened = await invoices()
    // The index holds the 99 the file wrote, which Total no longer reads.
    const stale = `SELECT COUNT(*) FROM block_property_values v JOIN block_properties p ON p.id = v.property_id
      WHERE p.block_id = ? AND p.property_id = ? AND v.ref_block_id = ?`
    expect(opened.db.prepare(stale).pluck().get(INV1, TOTAL, id(34))).toBe(1)
    const writer = writerOf(opened)
    try {
      writer.saved()
      await writer.finish(10_000)
      const snapshot = written(opened.folder)
      expect(totalOf(snapshot, INV1)).toEqual(total('36'))
      // No Qty: 10 times empty is 0.
      expect(totalOf(snapshot, INV2)).toEqual(total('0'))
      // A node with a row of Total and no tag binding it: its Price of 7 times no Qty.
      expect(totalOf(snapshot, LOOSE)).toEqual(total('0'))
      // A node with no tag binding Total, and no row of it, has none.
      expect(totalOf(snapshot, LIST)).toEqual([])
      expect(snapshot.fields[TOTAL]?.name).toBe('Total')
      // The Note that is a formula: its node carries its result.
      expect(present(snapshot.nodes[NOTE1]).formula).toEqual({ value: '24', links: [PRICE] })
      expect(snapshotProblems(snapshot)).toEqual([])
    } finally {
      writer.close()
      opened.db.close()
    }
  })

  it('written with no time to wait, carries the values as the keeper’s columns hold them, and none before a first run', async () => {
    const opened = await invoices()
    const writer = writerOf(opened)
    try {
      // A switch before any run: no column is held, and no value is waited for.
      writer.saved()
      writer.flush()
      expect(totalOf(written(opened.folder), INV1)).toEqual([])
      writer.saved()
      await writer.finish(10_000)
      // After a run: the columns it left, and the node no column holds worked out alone.
      writer.saved()
      writer.flush()
      const snapshot = written(opened.folder)
      expect([INV1, INV2, LOOSE].map((node) => totalOf(snapshot, node))).toEqual([total('36'), total('0'), total('0')])
      expect(snapshotProblems(snapshot)).toEqual([])
    } finally {
      writer.close()
      opened.db.close()
    }
  })

  it('with no property asked, answers within the turn it is asked in', async () => {
    // A run of a workspace with no property set by a formula waits on nothing: a quit's
    // last snapshot must not wait for a turn of the loop, which a test's fake timers hold.
    const opened = await invoices()
    try {
      let answered: unknown = null
      void new ComputedReads().values(opened.ctx, []).then((values) => (answered = values))
      for (let i = 0; i < 10; i++) await Promise.resolve()
      expect(answered).toEqual([])
    } finally {
      opened.db.close()
    }
  })

  it('crosses to the snapshot’s thread as a column of texts, which writes what the main process does', async () => {
    const opened = await invoices()
    // The thread's TypeScript runs through tsx, by a shim that registers it.
    process.env['ALEPH_TSX_WORKER_ENTRY'] = resolve(import.meta.dirname, '../snapshot-worker.ts')
    const thread = startSnapshotThread({
      workerPath: resolve(import.meta.dirname, '../../../test-support/tsx-worker.mjs'),
      indexPath: opened.index,
      folder: opened.folder,
      db: () => opened.db,
    })
    const here = snapshotsHere(opened.folder, () => opened.db)
    const read = () => ({ ...written(opened.folder), writtenAt: 0 })
    try {
      const built = present(await thread.build())
      expect(await here.build()).toEqual(built)
      // The nodes are asked by their blocks' rowids; their ids stay with the build.
      expect(built.computedFields.map((f) => [f.def, f.rowids.length])).toEqual([[TOTAL, 3]])
      const computed = present(await new ComputedReads().values(opened.ctx, built.computedFields))
      expect(computed.map((c) => [...c.texts].sort())).toEqual([['0', '0', '36']])
      const worked = { formulas: new Map<string, SnapshotFormula>(), inline: new Map<string, SnapshotInline[]>(), computed }
      await here.write(new Map(), built.orgSha256, {}, new Map(), worked)
      const fromHere = read()
      await thread.write(new Map(), built.orgSha256, {}, new Map(), worked)
      expect(read()).toEqual(fromHere)
      expect([INV1, INV2, LOOSE].map((node) => totalOf(fromHere, node))).toEqual([total('36'), total('0'), total('0')])
      // A write takes the snapshot its build left: values asked of an earlier build are found by their nodes' rowids.
      const turned = computed.map((c) => ({ def: c.def, rowids: c.rowids.slice().reverse(), texts: [...c.texts].reverse() }))
      await thread.build()
      await thread.write(new Map(), built.orgSha256, {}, new Map(), { ...worked, computed: turned })
      expect(read()).toEqual(fromHere)
    } finally {
      thread.stop()
      opened.db.close()
    }
  })
})

// A formula whose value is a list on the phone (FX6,
// docs/plans/fx6-nodes-and-lists.md D30), over an invented choir: a page of
// 230 songs, each a row holding its number, and under it a formula listing
// them all; a second page whose formulas read that list: its three last
// songs, each number doubled, the songs past any number, and their sum.
//
// What is held: a list of nodes goes in the formula node's `results`, the
// first 200 the snapshot holds; a list of plain values in `formula.items`, as
// the Mac shows each; `formula.more` counts what is left out; `formula.value`
// is the list in words; an empty list carries its words alone; a formula of
// one value carries none of it. A list its kept summary holds whole costs no
// statement, and a longer one is worked out again with nothing kept. A write
// with no time to wait carries the same, and the lists cross to the
// snapshot's thread, which writes what the main process does.
describe('a formula whose value is a list in the snapshot (FX6)', () => {
  const at = (n: number) => `01b2fa00-0000-7a00-a000-${n.toString(16).padStart(12, '0')}`
  const SONGS = at(1)
  const EVERY = at(2)
  const NOTES = at(3)
  const LAST = at(4)
  const DOUBLED = at(5)
  const NONE = at(6)
  const SUM = at(7)
  const song = (n: number) => at(1000 + n)
  const every = formatOrgLink(EVERY, 'Every song')
  const formulaRow = (level: number, typed: string, id: string) => heading(level, storedFormula(typed), id, ':KIND: formula\n')
  const CHOIR =
    heading(1, 'Root', ROOT_BLOCK_ID) +
    heading(2, 'Library', LIBRARY_BLOCK_ID) +
    heading(2, 'Home', HOME_BLOCK_ID) +
    heading(3, 'Songs', SONGS) +
    Array.from({ length: 230 }, (_, i) => heading(4, String(i + 1), song(i + 1))).join('') +
    formulaRow(4, 'Every song =FILTER(SIBLINGS; SIBLINGS > 0)', EVERY) +
    heading(3, 'Rehearsal notes', NOTES) +
    formulaRow(4, `Last =FILTER(${every}; ${every} > 227)`, LAST) +
    formulaRow(4, `Doubled =${every} * 2`, DOUBLED) +
    formulaRow(4, `Past the last =FILTER(${every}; ${every} > 999)`, NONE) +
    formulaRow(4, `Sum =SUM(${every})`, SUM)

  /** The choir's workspace opened, its keeper's values worked out. */
  async function choir(): Promise<{ folder: string; index: string; db: Database; ctx: Ctx; keeper: FormulaKeeper }> {
    const root = mkdtempSync(join(tmpdir(), 'aleph-snapshot-lists-'))
    dirs.push(root)
    const folder = join(root, 'w')
    writeFolderText(folder, CHOIR)
    const opened = openWorkspaceIndex(join(root, 'index'), folder, {
      load: (db: Database, content: string, trash: string) => {
        loadWorkspace(db, content, { trash })
      },
      loadVersion: 'b',
      zone: hostTimeZone(),
    })
    if (!opened.ok) throw opened.error
    const keeper = new FormulaKeeper()
    const ctx: Ctx = { db: opened.db, requestOrgSync: () => {}, formulas: keeper }
    keeper.open(ctx)
    await keeper.settled()
    return { folder, index: join(root, 'index', DB_FILENAME), db: opened.db, ctx, keeper }
  }
  const writerOf = ({ folder, db, ctx, keeper }: Awaited<ReturnType<typeof choir>>) =>
    new SnapshotWriter({
      folder,
      ctx: () => ctx,
      builds: () => snapshotsHere(folder, () => db),
      pending: () => false,
      web: () => ({}),
      formulas: (ids) => keeper.snapshotOf(ids),
      lists: (c, ids, stop) => snapshotLists(keeper, c, ids, stop),
      listsNow: (c, ids) => snapshotListsNow(keeper, c, ids),
    })
  const written = (folder: string) => JSON.parse(readFileSync(join(folder, '.aleph', 'snapshot.json'), 'utf8')) as GraphSnapshot
  const songs = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => song(from + i))
  /** The five formulas as a snapshot carries them. */
  const lists = (snapshot: GraphSnapshot) =>
    Object.fromEntries(
      [EVERY, LAST, DOUBLED, NONE, SUM].map((id) => [id, { formula: present(snapshot.nodes[id]).formula, results: present(snapshot.nodes[id]).results }]),
    )
  const expected = {
    [EVERY]: { formula: { name: 'Every song', value: '1, 2 and 228 more', more: 30 }, results: songs(1, 200) },
    // Each with the formula it links to (backlog #1838).
    [LAST]: { formula: { name: 'Last', value: '228, 229 and 230', links: [EVERY] }, results: songs(228, 230) },
    [DOUBLED]: {
      formula: { name: 'Doubled', value: '2, 4 and 228 more', items: Array.from({ length: 200 }, (_, i) => String((i + 1) * 2)), more: 30, links: [EVERY] },
      results: undefined,
    },
    [NONE]: { formula: { name: 'Past the last', value: 'None', links: [EVERY] }, results: undefined },
    [SUM]: { formula: { name: 'Sum', value: '26\u202f565', links: [EVERY] }, results: undefined },
  }

  it('carries a list of nodes as results and a list of values as items, the first 200, with how many more', async () => {
    const opened = await choir()
    const writer = writerOf(opened)
    try {
      expect(SNAPSHOT_LIST_ITEMS).toBe(200)
      const before = opened.keeper.sizes()
      writer.saved()
      await writer.finish(10_000)
      const snapshot = written(opened.folder)
      expect(lists(snapshot)).toEqual(expected)
      expect(snapshotProblems(snapshot)).toEqual([])
      // The long lists were worked out again for it, and the keeper keeps what it kept.
      expect(opened.keeper.sizes()).toEqual(before)
    } finally {
      writer.close()
      opened.db.close()
    }
  })

  it('reads a list its kept summary holds with no statement, and gives none for one value or a node that is no formula', async () => {
    const { db, ctx, keeper } = await choir()
    try {
      const short = counted(db, () => snapshotList(keeper, ctx, LAST))
      expect(short.result).toEqual({ of: 'nodes', ids: songs(228, 230), more: 0 })
      expect(short.runs).toBe(0)
      expect(snapshotList(keeper, ctx, NONE)).toEqual({ of: 'nodes', ids: [], more: 0 })
      expect(snapshotList(keeper, ctx, SUM)).toBeNull()
      expect(snapshotList(keeper, ctx, SONGS)).toBeNull()
      // A keeper not opened yet has worked nothing out: no list, and the snapshot carries the formula's text alone.
      expect(snapshotList(new FormulaKeeper(), ctx, EVERY)).toBeNull()
    } finally {
      db.close()
    }
  })

  it('written with no time to wait, carries the same lists', async () => {
    const opened = await choir()
    const writer = writerOf(opened)
    try {
      writer.saved()
      writer.flush()
      const snapshot = written(opened.folder)
      expect(lists(snapshot)).toEqual(expected)
      expect(snapshotProblems(snapshot)).toEqual([])
      // With no time at all, a list longer than its summary is left for the next snapshot; the short ones are read.
      const none = snapshotListsNow(opened.keeper, opened.ctx, [EVERY, LAST, DOUBLED, NONE, SUM], 0)
      expect([...none.keys()]).toEqual([LAST, NONE])
    } finally {
      writer.close()
      opened.db.close()
    }
  })

  it('written at a quit whose wait ran out, carries the lists read with no time to wait', async () => {
    const opened = await choir()
    const { folder, db, ctx, keeper } = opened
    // The run's lists never come, so the quit's wait ends first.
    const writer = new SnapshotWriter({
      folder,
      ctx: () => ctx,
      builds: () => snapshotsHere(folder, () => db),
      pending: () => false,
      web: () => ({}),
      formulas: (ids) => keeper.snapshotOf(ids),
      lists: () => new Promise(() => {}),
      listsNow: (c, ids) => snapshotListsNow(keeper, c, ids),
    })
    try {
      writer.saved()
      await writer.finish(300)
      expect(lists(written(folder))).toEqual(expected)
    } finally {
      writer.close()
      db.close()
    }
  })

  it('stops between two long lists when the run is over', async () => {
    const { db, ctx, keeper } = await choir()
    try {
      let asked = 0
      // The first long list takes its turn and is read; the run ends before the second.
      const stopped = await snapshotLists(keeper, ctx, [EVERY, LAST, DOUBLED], () => asked++ > 0)
      expect(stopped).toBeNull()
      const whole = present(await snapshotLists(keeper, ctx, [EVERY, LAST, DOUBLED, NONE, SUM, SONGS], () => false))
      expect([...whole.keys()]).toEqual([EVERY, LAST, DOUBLED, NONE])
    } finally {
      db.close()
    }
  })

  it('leaves out an item the snapshot does not hold and counts it among the rest, and gives a formula in error no list', () => {
    const time = { created: 0, updated: 0 }
    const snapshot = (): GraphSnapshot => ({
      version: 1,
      writtenAt: 0,
      orgSha256: '',
      resultsSha256: '',
      roots: { home: 'a', library: 'a', calendar: 'a', tags: 'a', pinned: [] },
      days: {},
      tags: {},
      fields: {},
      nodes: {
        a: { title: 'A', ...time },
        b: { title: 'B', ...time },
        f: { title: 'Open =REFS(THIS)', kind: 'formula', formula: { name: 'Open', value: 'A, B and 1 more' }, ...time },
        e: { title: '=1/0', kind: 'formula', formula: { error: { token: '#DIV/0!', words: 'This formula divides by zero.' } }, ...time },
        p: { title: 'Plain', ...time },
      },
    })
    const nodes: SnapshotList = { of: 'nodes', ids: ['a', 'gone', 'b'], more: 4 }
    const listed = withLists(
      snapshot(),
      new Map([
        ['f', nodes],
        ['e', nodes],
        ['p', nodes],
        ['missing', nodes],
      ]),
    )
    expect(listed.nodes['f']).toMatchObject({ results: ['a', 'b'], formula: { name: 'Open', value: 'A, B and 1 more', more: 5 } })
    expect(listed.nodes['e']).toEqual(snapshot().nodes['e'])
    expect(listed.nodes['p']).toEqual(snapshot().nodes['p'])
    expect(snapshotProblems(listed)).toEqual([])
    // No node of the list held: no results, and every item counted.
    const lost = withLists(snapshot(), new Map([['f', { of: 'nodes', ids: ['gone'], more: 0 }]]))
    expect(lost.nodes['f']).toEqual({ ...snapshot().nodes['f'], formula: { name: 'Open', value: 'A, B and 1 more', more: 1 } })
    // An empty list of values writes no key.
    const empty = withLists(snapshot(), new Map([['f', { of: 'values', items: [], more: 0 }]]))
    expect(empty.nodes['f']).toEqual(snapshot().nodes['f'])
  })

  it('crosses to the snapshot’s thread, which writes what the main process does', async () => {
    const opened = await choir()
    // The thread's TypeScript runs through tsx, by a shim that registers it.
    process.env['ALEPH_TSX_WORKER_ENTRY'] = resolve(import.meta.dirname, '../snapshot-worker.ts')
    const thread = startSnapshotThread({
      workerPath: resolve(import.meta.dirname, '../../../test-support/tsx-worker.mjs'),
      indexPath: opened.index,
      folder: opened.folder,
      db: () => opened.db,
    })
    const here = snapshotsHere(opened.folder, () => opened.db)
    const read = () => ({ ...written(opened.folder), writtenAt: 0 })
    try {
      const built = present(await thread.build())
      expect(await here.build()).toEqual(built)
      const worked = {
        formulas: opened.keeper.snapshotOf(built.formulaNodes),
        inline: new Map<string, SnapshotInline[]>(),
        computed: [],
        lists: present(await snapshotLists(opened.keeper, opened.ctx, built.formulaNodes, () => false)),
      }
      await here.write(new Map(), built.orgSha256, {}, new Map(), worked)
      const fromHere = read()
      expect(lists(fromHere)).toEqual(expected)
      await thread.write(new Map(), built.orgSha256, {}, new Map(), worked)
      expect(read()).toEqual(fromHere)
    } finally {
      thread.stop()
      opened.db.close()
    }
  })
})
