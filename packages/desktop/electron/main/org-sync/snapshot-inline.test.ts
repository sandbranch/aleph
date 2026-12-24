// A formula in a sentence in the phone's snapshot (FX5,
// docs/plans/fx5-formulas-in-a-sentence.md 2.17, ./snapshot-inline.ts): a
// `text` run whose `s` is the formula as plain text and whose `formula` holds
// what the Mac's keeper worked out, a value or an error, and neither while it
// is still being worked out. The row's `title` stays its runs joined, so a
// reader that draws no value shows the formula. The values cross to the
// snapshot's thread with the write, and a write with no time to wait carries
// them too.

import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Database } from 'better-sqlite3'
import { hostTimeZone, present, snapshotProblems, type GraphSnapshot, type SnapshotRun } from '@aleph/shared'
import { openWorkspaceIndex } from '../open-workspace.js'
import { DB_FILENAME } from '../db/index.js'
import { loadWorkspace } from './load.js'
import { buildSnapshot, SnapshotWriter } from './snapshot.js'
import { snapshotsHere, startSnapshotThread } from './snapshot-builds.js'
import { inlineNodesOf, inlineValues, inlineValuesNow, withInline, type InlineRead } from './snapshot-inline.js'
import { loadSerializeData } from './serialize-data.js'
import { writeFolderText } from './test-support.js'
import { updateBlock } from '../services/block-edits.js'
import type { Ctx } from '../services/context.js'
import { FormulaKeeper } from '../services/formula-kept.js'
import { INVOICES, id, link } from '../../../test-support/invoice-workspace.js'

const SAYS = id(40)
const BOTH = id(41)
const PLAIN = id(42)
const STAMP = '[2026-11-24 Tue 10:00]'
const head = (title: string, at: string) => `*** ${title}\n:PROPERTIES:\n:ID: ${at}\n:CREATED: ${STAMP}\n:END:\n`
/** The invoices, and under Home: a sentence reading Invoice 2's Price of 10, one in bold holding two formulas, the second dividing by zero, and a plain row. */
const SENTENCES = INVOICES.replace(
  '** Tags\n',
  head(`We have {=${link(id(32), 'Price')}*2} left`, SAYS) + head('*Both* {=1+1} and {=1/0}', BOTH) + head('No formula here', PLAIN) + '** Tags\n',
)

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** The workspace opened from its folder, with a keeper; `open` false leaves the keeper closed, as a rebuild does until its open. */
async function sentences(open = true): Promise<{ folder: string; index: string; db: Database; ctx: Ctx; keeper: FormulaKeeper }> {
  const root = mkdtempSync(join(tmpdir(), 'aleph-snapshot-inline-'))
  dirs.push(root)
  const folder = join(root, 'w')
  writeFolderText(folder, SENTENCES)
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
  if (open) {
    keeper.open(ctx)
    await keeper.settled()
  }
  return { folder, index: join(root, 'index', DB_FILENAME), db: opened.db, ctx, keeper }
}

const writerOf = ({ folder, db, ctx, keeper }: Awaited<ReturnType<typeof sentences>>) =>
  new SnapshotWriter({
    folder,
    ctx: () => ctx,
    builds: () => snapshotsHere(folder, () => db),
    pending: () => false,
    web: () => ({}),
    formulas: (ids) => keeper.snapshotOf(ids),
    inline: (c, ids) => keeper.inlineSnapshotOf(c, ids),
  })
const written = (folder: string) => JSON.parse(readFileSync(join(folder, '.aleph', 'snapshot.json'), 'utf8')) as GraphSnapshot
const runsOf = (snapshot: GraphSnapshot, node: string): SnapshotRun[] => present(present(snapshot.nodes[node]).runs)
const joined = (runs: readonly SnapshotRun[]) => runs.map((r) => r.s).join('')

const SAYS_RUNS = [
  { t: 'text', s: 'We have ' },
  { t: 'text', s: '{=Price*2}', formula: { value: '20', links: [id(32)] } },
  { t: 'text', s: ' left' },
]
const BOTH_RUNS = [
  { t: 'text', s: 'Both', em: ['bold'] },
  { t: 'text', s: ' ' },
  { t: 'text', s: '{=1+1}', formula: { value: '2' } },
  { t: 'text', s: ' and ' },
  { t: 'text', s: '{=1/0}', formula: { error: { token: '#DIV/0!', words: 'This formula divides by zero.' } } },
]

describe('a formula in a sentence in the snapshot', () => {
  it('is a text run holding its value or its error, the title its runs joined', async () => {
    const opened = await sentences()
    const writer = writerOf(opened)
    try {
      writer.saved()
      await writer.finish(10_000)
      const snapshot = written(opened.folder)
      expect(runsOf(snapshot, SAYS)).toEqual(SAYS_RUNS)
      expect(present(snapshot.nodes[SAYS]).title).toBe('We have {=Price*2} left')
      expect(joined(runsOf(snapshot, SAYS))).toBe(present(snapshot.nodes[SAYS]).title)
      expect(runsOf(snapshot, BOTH)).toEqual(BOTH_RUNS)
      expect(joined(runsOf(snapshot, BOTH))).toBe(present(snapshot.nodes[BOTH]).title)
      // A row with no formula and no markup has no runs, and no run of another row holds a formula.
      expect(present(snapshot.nodes[PLAIN]).runs).toBeUndefined()
      expect(inlineNodesOf(snapshot).sort()).toEqual([SAYS, BOTH].sort())
      expect(snapshotProblems(snapshot)).toEqual([])
      // The number it reads changes: the next snapshot carries the new value.
      updateBlock(opened.ctx, id(32), '11', null)
      opened.keeper.take(opened.ctx, { blocks: [id(32)], places: [], lists: [], results: [] })
      writer.saved()
      writer.flush()
      expect(runsOf(written(opened.folder), SAYS)[1]).toEqual({ t: 'text', s: '{=Price*2}', formula: { value: '22', links: [id(32)] } })
    } finally {
      writer.close()
      opened.db.close()
    }
  })

  it('still being worked out holds neither, and the format takes it', async () => {
    // A keeper not open yet, as between a rebuild and its open, answers nothing: every run stays as the build wrote it.
    const opened = await sentences(false)
    const writer = writerOf(opened)
    try {
      writer.saved()
      writer.flush()
      const snapshot = written(opened.folder)
      expect(runsOf(snapshot, SAYS)[1]).toEqual({ t: 'text', s: '{=Price*2}', formula: { links: [id(32)] } })
      expect(runsOf(snapshot, BOTH).filter((r) => r.t === 'text' && r.formula !== undefined)).toEqual([
        { t: 'text', s: '{=1+1}', formula: {} },
        { t: 'text', s: '{=1/0}', formula: {} },
      ])
      expect(joined(runsOf(snapshot, SAYS))).toBe(present(snapshot.nodes[SAYS]).title)
      expect(snapshotProblems(snapshot)).toEqual([])
    } finally {
      writer.close()
      opened.db.close()
    }
  })

  it('takes a value only while its text is the formula the keeper worked out', async () => {
    const opened = await sentences()
    try {
      const built = present(buildSnapshot(opened.ctx, loadSerializeData(opened.db)))
      // The row's text changed after the build: the first formula is another, the second the same.
      updateBlock(opened.ctx, BOTH, '*Both* {=2+2} and {=1/0}', null)
      const worked = opened.keeper.inlineSnapshotOf(opened.ctx, inlineNodesOf(built))
      expect(worked.get(BOTH)?.map((f) => f.s)).toEqual(['{=2+2}', '{=1/0}'])
      const filled = withInline(built, worked)
      expect(runsOf(filled, SAYS)).toEqual(SAYS_RUNS)
      // From the first run that differs, none is filled: the snapshot after the row's save brings them.
      expect(runsOf(filled, BOTH).map((r) => (r.t === 'text' ? r.formula : undefined))).toEqual([undefined, undefined, {}, undefined, {}])
      // A node the snapshot does not hold, and one with fewer formulas than its runs, change nothing.
      expect(() =>
        withInline(
          built,
          new Map([
            ['gone', [{ s: '{=1}', formula: { value: '1' } }]],
            [SAYS, []],
          ]),
        ),
      ).not.toThrow()
      expect(runsOf(built, SAYS)).toEqual(SAYS_RUNS)
    } finally {
      opened.db.close()
    }
  })

  it('is read in slices, each a turn of the main process’s loop, and a stop ends it', async () => {
    const opened = await sentences()
    try {
      // Sliced or read now, the keeper's answer is the one a whole read gives.
      const whole = opened.keeper.inlineSnapshotOf(opened.ctx, [SAYS, BOTH, PLAIN])
      const read: InlineRead = (c, ids) => opened.keeper.inlineSnapshotOf(c, ids)
      expect(await inlineValues(opened.ctx, [SAYS, BOTH, PLAIN], read)).toEqual(whole)
      expect(inlineValuesNow(opened.ctx, [SAYS, BOTH, PLAIN], read)).toEqual(whole)
      expect(inlineValuesNow(opened.ctx, [SAYS, BOTH, PLAIN], read, 0)).toEqual(new Map())
      expect(await inlineValues(opened.ctx, [SAYS], undefined)).toEqual(new Map())
      // A read of 3 ms a batch, over 20 batches: the turns of the loop are counted beside it.
      let turn = 0
      let counting = true
      const count = () => {
        turn++
        if (counting) setImmediate(count)
      }
      setImmediate(count)
      const turns: number[] = []
      const slow: InlineRead = (_c, ids) => {
        turns.push(turn)
        const until = performance.now() + 3
        while (performance.now() < until) turn += 0
        return new Map(ids.map((id) => [id, [{ s: '{=1}', formula: { value: '1' } }]]))
      }
      const ids = Array.from({ length: 128 * 20 }, (_, i) => `row ${String(i)}`)
      const all = await inlineValues(opened.ctx, ids, slow)
      expect(all?.size).toBe(ids.length)
      const perTurn = [...new Set(turns)].map((t) => turns.filter((u) => u === t).length)
      // 8 ms a slice: three reads of 3 ms, the third past the clock, and the next in a turn of its own.
      expect(Math.max(...perTurn)).toBeLessThanOrEqual(3)
      expect(perTurn.length).toBeGreaterThanOrEqual(7)
      // Stopped after the fourth read: nothing more is read, and the run gives nothing.
      turns.length = 0
      expect(await inlineValues(opened.ctx, ids, slow, () => turns.length >= 4)).toBeNull()
      expect(turns.length).toBe(4)
      counting = false
    } finally {
      opened.db.close()
    }
  })

  it('crosses to the snapshot’s thread with the write, which writes what the main process does', async () => {
    const opened = await sentences()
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
      expect([...built.inlineNodes].sort()).toEqual([SAYS, BOTH].sort())
      const worked = {
        formulas: opened.keeper.snapshotOf(built.formulaNodes),
        inline: opened.keeper.inlineSnapshotOf(opened.ctx, built.inlineNodes),
        computed: [],
      }
      await here.write(new Map(), built.orgSha256, {}, new Map(), worked)
      const fromHere = read()
      await thread.write(new Map(), built.orgSha256, {}, new Map(), worked)
      expect(read()).toEqual(fromHere)
      expect(runsOf(fromHere, SAYS)).toEqual(SAYS_RUNS)
      expect(runsOf(fromHere, BOTH)).toEqual(BOTH_RUNS)
    } finally {
      thread.stop()
      opened.db.close()
    }
  })
})
