// The walks of devices.test.ts besides the walk apart (`walk-apart.ts`): one
// device's writes taken from its log, a computer new to the workspace joining
// after a while of writes, a walk landed through the record path, and a walk
// on both with one writing while its takes land. Each runs with every random
// source seeded from its seed and the clock pinned (`seeded-sources.ts`,
// backlog #2075, as #61 did for the walk apart), each computer drawing from a
// stream of its own (`actAs`) before it writes, takes or opens. A seed makes
// the same moves at every run, so a failing seed fails the same way and can
// be traced (devices-repeat.test.ts).

import { expect, vi } from 'vitest'
import { join } from 'node:path'
import { HOME_BLOCK_ID, hostTimeZone, present } from '@aleph/shared'
import { openDatabase } from '../electron/main/db/index.js'
import { blobId, recordOrgFiles } from '../electron/main/org-file-state.js'
import { loadWorkspace } from '../electron/main/org-sync/load.js'
import { renderWorkspace } from '../electron/main/org-sync/sync.js'
import { renderTrash } from '../electron/main/org-sync/trash-render.js'
import type { Ctx } from '../electron/main/services/context.js'
import { createBlock, updateBlock } from '../electron/main/services/block-edits.js'
import { setTagChildTag } from '../electron/main/services/tag-children.js'
import { WorkspaceDocument } from '../electron/main/document/document.js'
import { differences, documentState, indexState, layoutOps } from '../electron/main/document/test-support.js'
import { importAsJob } from './take-job.js'
import { loadsAsSaved, same, settled, withDevices, type Device } from './devices.js'
import { listRowsApart } from './list-rows.js'
import { actAs, withSeededSources } from './seeded-sources.js'
import { APART, roundHolds, takeEachOther } from './walk-apart.js'
import { PERSON, PROJECT, STEP, TASK, seeded, walkOps } from './writer-workspace.js'

/** Called at each point a walk compares, with a label and the computers in play, `a` first. */
export type AfterRound = (label: string, devices: readonly Device[]) => void

/** What every walk takes: whether it holds what it checks (off, it only walks), and what it calls after each round. */
export interface WalkOptions {
  holds: boolean
  after?: AfterRound
}

/** Each named computer takes the others' and saves what that writes back, until none writes (`exchange`, seeded). */
function exchangeAs(named: ReadonlyArray<readonly [string, Device]>): void {
  for (let pass = 0; pass < 6; pass++) {
    let wrote = false
    for (const [name, d] of named) {
      actAs(name)
      if (d.doc.take() !== null) wrote = true
    }
    for (const [name, d] of named) {
      actAs(name)
      settled(d)
    }
    if (!wrote) return
  }
  throw new Error('the devices still write after six passes')
}

/** `pick(ops)` once on `d`'s walk, a refused operation changing nothing. */
function step(pick: () => void): void {
  try {
    pick()
  } catch {
    // Refused.
  }
}

/** Steps between the second device's takes in the walk of one device's log. */
const EVERY = 3

/**
 * One device writes `steps` steps of a walk, and the other takes its log
 * every `EVERY` steps: the taker's index and document read as the writer's,
 * and it writes nothing back. Returns how many takes it made.
 */
export async function walkTakes(seed: number, { steps, holds, after }: WalkOptions & { steps: number }): Promise<number> {
  let takes = 0
  await withSeededSources(seed, () =>
    withDevices(async (a, b) => {
      const walk = walkOps(a.ctx, seeded(0xde5 + seed), { calendar: false })
      const { at, pick } = walk
      const ops = [...walk.ops, ...layoutOps(a.ctx, walk)]
      for (at.n = 0; at.n < steps; at.n++) {
        if (at.n % 50 === 0) await new Promise((resolve) => setImmediate(resolve))
        actAs('a')
        step(() => {
          pick(ops)()
        })
        a.doc.changed()
        a.doc.settle()
        a.doc.saved()
        if (at.n % EVERY !== EVERY - 1) continue
        actAs('b')
        b.doc.take()
        b.doc.settle()
        takes++
        const label = `step ${at.n}`
        if (holds) {
          expect(differences(indexState(b.ctx.db), indexState(a.ctx.db)), label).toEqual([])
          expect(differences(documentState(b.doc.store), documentState(a.doc.store)), label).toEqual([])
        }
        const written = b.doc.store.takeOutbox().map(([bucket]) => bucket)
        if (holds) expect(written, `${label}: written back`).toEqual([])
        after?.(label, [a, b])
      }
    }),
  )
  return takes
}

/**
 * How the files the new computer loads stand to what the writer named
 * (EA13d, question 10): as it named them with the base, so the join reads
 * what the logs changed past it; apart from them; or named with a base
 * the writer has since written again. The last two read every block.
 */
export const JOIN_CASES = [
  ['named with the base', 'past the base'],
  ['apart from what the writer named', 'whole'],
  ['named with an older base', 'whole'],
] as const

export type JoinFiles = (typeof JOIN_CASES)[number][0]

/**
 * A while of writes on two computers, each taking the other's, then a third
 * joins the document from the base and the logs and reads as the others
 * once it takes their writes. `load` holds a load of the writer's files to
 * its index at each round. Returns how the new computer read the
 * document as it joined (`joined`).
 */
export async function walkJoin(seed: number, files: JoinFiles, { holds, load, after }: WalkOptions & { load: boolean }): Promise<string | null> {
  const joined = present(JOIN_CASES.find(([f]) => f === files))[1]
  let read: string | null = null
  await withSeededSources(seed, async () => {
    // The app's clock pinned and still, so every write shares one millisecond.
    // The walk read the real clock until #1848: this is the minute the run that
    // failed then stamped its rows with. No moment tried changed its outcome.
    vi.setSystemTime(Date.UTC(2026, 11, 21, 9, 49))
    await withDevices(
      async (a, b) => {
        const ab = [
          ['a', a],
          ['b', b],
        ] as const
        // A while of writes on both, each taking the other's, as before the new one comes.
        const walks = [walkOps(a.ctx, seeded(0x1a1 + seed), { calendar: false }), walkOps(b.ctx, seeded(0x1b1 + seed), { calendar: false })]
        for (const [i, d] of [a, b].entries()) present(walks[i]).ops.push(...layoutOps(d.ctx, present(walks[i])))
        for (let round = 0; round < 6; round++) {
          for (const [i, [name, d]] of ab.entries()) {
            actAs(name)
            const { ops, at, pick } = present(walks[i])
            for (let k = 0; k < 20; k++, at.n++) {
              step(() => {
                pick(ops)()
              })
              d.doc.changed()
              d.doc.settle()
            }
            d.doc.saved()
          }
          exchangeAs(ab)
          // The writer's files load back as its index at each round too, where a merge can leave what the join no
          // longer shows (#1940, #1939). The load's ids come from a stream of its own.
          actAs('load')
          if (holds && load) expect(loadsAsSaved(a.ctx.db), `round ${round}, a load of the writer's files`).toEqual([])
          after?.(`round ${round}`, [a, b])
        }
        // A month on, the writer writes the base again, then saves the files:
        // it names them with that base.
        const rebase = () => {
          actAs('a')
          a.clock.now += 31 * 24 * 3600 * 1000
          // A tag's child tag in the trash, which the walks leave, stays in the
          // index for an undo and out of the files (EA4): files saved with it
          // vouch for no join (`document.test.ts`).
          setTagChildTag(a.ctx, TASK, null)
          updateBlock(a.ctx, PROJECT, `Rebased ${a.clock.now}`, null)
          settled(a)
          a.doc.settle()
        }
        // A row the writer holds that the files it saved leave out, made before the base: the logs
        // name nothing of it past the base, so the join finds it in the document alone (MC9).
        actAs('a')
        const early = createBlock(a.ctx, 'A row the saved files leave out', null, HOME_BLOCK_ID, 'zz').block.id
        settled(a)
        exchangeAs(ab)
        rebase()
        const base = present(a.doc.folder.latestBase()).version
        if (holds) expect(a.doc.held(), 'no files saved since the base').toBeNull()
        // The files as the writer saved them, the trash file beside them.
        actAs('a')
        const saved = renderWorkspace(a.ctx.db)
        const text = saved.text.replace(/^\*+ A row the saved files leave out\n:PROPERTIES:\n(?:.*\n)*?:END:\n/m, '')
        if (holds) expect(text).not.toContain('A row the saved files leave out')
        const trash = renderTrash(a.ctx.db, saved.written).text
        const recordFiles = (db: Ctx['db'], content: string) => {
          recordOrgFiles(db, new Map([['home.org', { blob: blobId(content), size: content.length, mtimeMs: 0 }]]), [], { all: [] }, 'test')
        }
        recordFiles(a.ctx.db, text)
        a.doc.rendered()
        const held = a.doc.held()
        if (holds) expect(held?.base).toBe(base)
        a.doc.folder.writeDevice({
          name: 'a',
          kind: 'desktop',
          seen: a.clock.now,
          used: 0,
          writes: { since: 0, yielded: null, files: {}, trash: null, heard: {}, held: present(held) },
        })
        if (files === 'named with an older base') rebase()
        if (holds) expect(files === 'named with an older base' ? a.doc.held() : null, 'no files saved since the newer base').toBeNull()
        // Writes past those files on both, each taking the other's.
        actAs('a')
        updateBlock(a.ctx, PERSON, 'Written after the save', null)
        settled(a)
        actAs('b')
        updateBlock(b.ctx, STEP, 'Written on the other, after the save', null)
        settled(b)
        exchangeAs(ab)
        // The new computer: an index from the files as the writer saved them, and no document.
        actAs('c')
        const dir = join(a.doc.folder.folder, '..', 'c')
        const db = openDatabase(dir)
        const zone = hostTimeZone()
        loadWorkspace(db, text, { zone, trash })
        recordFiles(db, files === 'apart from what the writer named' ? `${text}\n` : text)
        const clock = { now: a.clock.now }
        const doc = new WorkspaceDocument(db, { dir, folder: a.doc.folder.folder, zone, later: () => {}, now: () => clock.now, writes: () => false })
        const c: Device = { ctx: { db, requestOrgSync: () => {} }, doc, clock, role: { writes: false } }
        try {
          doc.open()
          doc.settle()
          read = doc.joined
          // Nothing of a seed of its own: what it holds is the others'.
          const outbox = doc.store.takeOutbox()
          if (holds) {
            expect(doc.joined).toBe(joined)
            expect(db.prepare('SELECT 1 FROM placements WHERE block_id = ? AND parent_id = ?').get(early, HOME_BLOCK_ID)).toBeDefined()
            expect(outbox).toEqual([])
            expect(differences(documentState(c.doc.store), documentState(a.doc.store))).toEqual([])
            expect(differences(indexState(c.ctx.db), indexState(a.ctx.db))).toEqual([])
          }
          // Its edits reach the others, and theirs reach it.
          updateBlock(c.ctx, PERSON, 'Written on the new computer', null)
          settled(c)
          actAs('a')
          updateBlock(a.ctx, PROJECT, 'Written on the first', null)
          settled(a)
          exchangeAs([...ab, ['c', c]])
          if (holds) {
            for (const d of [b, c]) {
              expect(differences(indexState(d.ctx.db), indexState(a.ctx.db))).toEqual([])
              expect(differences(documentState(d.doc.store), documentState(a.doc.store))).toEqual([])
            }
          }
          // The writer's index reads as a load of its own files: a row the merges left where the files can't write it shows here (#1875).
          actAs('load')
          if (holds) expect(loadsAsSaved(a.ctx.db), "a load of the writer's files").toEqual([])
          after?.('joined', [a, b, c])
        } finally {
          doc.close()
          db.close()
        }
      },
      [true, false],
    )
  })
  return read
}

/** b takes what waits through the record path: the import apart, the apply in slices of `limit`. */
export function takeThroughRecord(b: Device, limit = 7, holds = true): { steps: number } {
  const imported = importAsJob(b)
  if (holds) expect(imported).toBe(true)
  if (holds) expect(b.doc.pendingTake()).toBe(true)
  const begun = b.doc.beginTakeApply()
  if (holds) expect(begun).toBe(true)
  let steps = 1
  while (!b.doc.takeStep(limit, 0).done) steps++
  if (holds) expect(b.doc.pendingTake()).toBe(false)
  settled(b)
  return { steps }
}

/** One device writes 60 steps, and the other takes them through the record path, in slices: both then read alike. Returns the slices. */
export async function walkLanded(seed: number, { holds, after }: WalkOptions): Promise<number> {
  let slices = 0
  await withSeededSources(seed, () =>
    withDevices((a, b) => {
      actAs('a')
      const walk = walkOps(a.ctx, seeded(0x8c1 + seed), { calendar: false })
      for (let k = 0; k < 60; k++, walk.at.n++) {
        step(() => {
          walk.pick(walk.ops)()
        })
        a.doc.changed()
        a.doc.settle()
      }
      a.doc.saved()
      actAs('b')
      const { steps } = takeThroughRecord(b, 7, holds)
      // It ran in slices, and the import never runs again: the logs were heard.
      slices = steps
      const again = b.doc.take()
      if (holds) expect(again).toBeNull()
      after?.('the take through the record', [a, b])
      // What the apply's upkeep wrote back reaches a, and both read alike.
      exchangeAs([
        ['a', a],
        ['b', b],
      ])
      if (holds) same(a, b, 'after the take through the record')
      after?.('after the exchange', [a, b])
    }),
  )
  return slices
}

/**
 * Both write, and `b` between the steps of its landings and as their imports
 * start: once each has taken the other's, they read alike, each document as
 * its own index. The walk leaves the trash out (`walkOps`' `trash`).
 * `writes` says which of the two writes the files. Returns how many takes
 * landed, and how many writes went between their steps.
 */
export async function walkWhileLanding(
  seed: number,
  writes: readonly [boolean, boolean],
  { steps, holds, after }: WalkOptions & { steps: number },
): Promise<{ landed: number; beside: number }> {
  let landed = 0
  let beside = 0
  await withSeededSources(seed, () =>
    withDevices(async (a, b) => {
      actAs('a')
      const walkA = walkOps(a.ctx, seeded(0x7a7 + seed), { calendar: false, trash: false })
      actAs('b')
      const walkB = walkOps(b.ctx, seeded(0x7b7 + seed), { calendar: false, trash: false })
      const write = (d: Device) => {
        actAs(d === a ? 'a' : 'b')
        const { ops, at, pick } = d === a ? walkA : walkB
        step(() => {
          pick(ops)()
        })
        at.n++
        d.doc.changed()
      }
      const both = [a, b]
      for (let round = 0; round * APART < steps; round++) {
        await new Promise((resolve) => setImmediate(resolve))
        for (let k = 0; k < APART; k++) {
          write(a)
          a.doc.settle()
        }
        a.doc.saved()
        // b writes as the import starts, its document yet to read it, and between the landing's steps.
        write(b)
        const imported = importAsJob(b)
        const begun = imported ? b.doc.beginTakeApply() : true
        if (holds) expect(begun).toBe(true)
        if (imported) {
          for (let n = 0; !b.doc.takeStep(2, 0).done; n++) {
            if (n % 3 !== 1) continue
            write(b)
            actAs('b')
            beside++
          }
          landed++
        }
        b.doc.settle()
        b.doc.saved()
        // Then each takes the other's, and what that writes back, until neither writes.
        takeEachOther(both)
        const label = `round ${round}`
        if (holds) {
          roundHolds(a, b, label)
          for (const d of both) expect(listRowsApart(d.ctx.db, label)).toBe('')
        }
        after?.(label, both)
      }
    }, writes),
  )
  return { landed, beside }
}
