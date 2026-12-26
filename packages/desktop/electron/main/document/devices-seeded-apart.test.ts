// A computer new to the workspace that finds no `.aleph/document/` while another device's folder is there
// (backlog #1368, #1378). With no base to join, it seeds its own document from the files it loaded. A seed's peer comes
// from the files' signature, so two computers that seed the same files make the same operations; `withDevices` seeds
// both of its devices that way. Here the files changed between the first computer's seed and the new one's, as they do
// in a workspace in use, so the two seeds differ: each one's edits build on its own seed, which no log carries, so the
// other holds them pending. The new computer's document is newer: it is apart (`lineage.ts`), takes no role, and once
// the first computer's base is whole again it joins it, its own edits since its seed made again (`rejoin.ts`). These
// tests hold the fix of #1378.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { hostTimeZone, present } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { blobId, recordOrgFiles } from '../org-file-state.js'
import { loadWorkspace } from '../org-sync/load.js'
import { renderWorkspace } from '../org-sync/sync.js'
import { renderTrash } from '../org-sync/trash-render.js'
import { createBlock, updateBlock } from '../services/block-edits.js'
import { positionAfterLast } from '../services/positions.js'
import { WorkspaceDocument } from './document.js'
import { oldestLineage } from './lineage.js'
import { loro } from './loro.js'
import { importAsJob } from '../../../test-support/take-job.js'
import { decideRole } from './role.js'
import { assetHold } from '../session/asset-hold.js'
import { assetStorageStats, trashUnusedAssets } from '../services/assets.js'
import { differences, indexState } from './test-support.js'
import { exchange, settled, withDevices, type Device } from '../../../test-support/devices.js'
import { PERSON, PROJECT, STEP } from '../../../test-support/writer-workspace.js'
import { listRowsApart } from '../../../test-support/list-rows.js'
import { download, evict } from '../../../test-support/icloud-placeholders.js'
import { askCloudForFile } from '../platform.js'

// iCloud asked for a file it keeps online only (#1392).
vi.mock('../platform.js', async (original) => ({ ...(await original<typeof import('../platform.js')>()), askCloudForFile: vi.fn() }))

afterEach(() => {
  vi.mocked(askCloudForFile).mockReset()
})

const content = (d: Device, id: string) => d.ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id)
const withContent = (d: Device, text: string) => d.ctx.db.prepare('SELECT count(*) FROM blocks WHERE content = ?').pluck().get(text) as number
const childrenOf = (d: Device, parent: string) =>
  d.ctx.db
    .prepare('SELECT b.content FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? ORDER BY p.position')
    .pluck()
    .all(parent) as string[]

const FIRST = 'Written on the first, after the new one came'
const SECOND = 'Written on the new computer'

interface Apart {
  a: Device
  c: Device & { dir: string }
  /** The first computer's base, put back where the new computer finds it. */
  putBack: () => string
}

/**
 * The first computer writes after its seed and saves; the new one loads those files with no base there, its document
 * made a minute later and not yet opened. `putBack` puts the first computer's base back where the new one finds it.
 */
function apartComputer(a: Device, writes = false): { c: Apart['c']; putBack: () => string; close: () => void } {
  // A write after the first computer's seed: the files change, and so would a seed of them.
  updateBlock(a.ctx, PROJECT, 'Written after the first seed', null)
  settled(a)
  const base = a.doc.folder.latestBase()
  expect(base, 'the first computer wrote a base').not.toBeNull()
  const version = base?.version ?? ''
  const saved = renderWorkspace(a.ctx.db)
  const trash = renderTrash(a.ctx.db, saved.written).text
  // The base has not arrived on the new computer: sync brought the devices' folders first.
  const documentDir = join(a.doc.folder.folder, '.aleph', 'document')
  const aside = join(a.doc.folder.folder, '..', 'held-base')
  cpSync(documentDir, aside, { recursive: true })
  rmSync(documentDir, { recursive: true, force: true })
  const dir = join(a.doc.folder.folder, '..', 'c')
  const db = openDatabase(dir)
  const zone = hostTimeZone()
  loadWorkspace(db, saved.text, { zone, trash })
  // The files it loaded, recorded as an open records them: what its seed's peer comes from.
  recordOrgFiles(db, new Map([['home.org', { blob: blobId(saved.text), size: saved.text.length, mtimeMs: 0 }]]), [], { all: [] }, 'test')
  // Its seed is later than the first computer's: its document is the newer.
  const clock = { now: a.clock.now + 60_000 }
  const doc = new WorkspaceDocument(db, { dir, folder: a.doc.folder.folder, zone, later: () => {}, now: () => clock.now, writes: () => writes })
  const c = { ctx: { db, requestOrgSync: () => {} }, doc, clock, role: { writes }, dir }
  return {
    c,
    putBack: () => {
      cpSync(aside, documentDir, { recursive: true })
      return version
    },
    close: () => {
      c.doc.close()
      db.close()
    },
  }
}

/**
 * The first computer writes and saves; the new one loads those files with no base there, seeds a minute later, and
 * each writes once (the first PERSON, the new one STEP) and the two exchange. Then `check`.
 */
async function seededApart(check: (x: Apart) => void | Promise<void>): Promise<void> {
  await withDevices(
    async (a) => {
      const { c, putBack, close } = apartComputer(a)
      try {
        c.doc.open()
        c.doc.settle()
        expect(c.doc.joined, 'no base to join: it seeded its own').toBeNull()
        expect(c.doc.store.meta('seed'), 'a seed apart from the first computer’s').not.toBe(a.doc.store.meta('seed'))
        expect(differences(indexState(c.ctx.db), indexState(a.ctx.db)), 'its index, from the files').toEqual([])
        // A write on each after the new computer came, each taking the other's.
        updateBlock(a.ctx, PERSON, FIRST, null, { at: a.clock.now })
        settled(a)
        updateBlock(c.ctx, STEP, SECOND, null, { at: c.clock.now })
        settled(c)
        exchange([a, c])
        await check({ a, c, putBack })
      } finally {
        close()
      }
    },
    [true, false],
  )
}

/** The role `c` takes beside `a`, both seen now and `a` used nine seconds before. */
function roleBeside(c: Device, a: Device): ReturnType<typeof decideRole> {
  const mine = c.doc.lineage()
  const theirs = a.doc.lineage()
  const now = c.clock.now
  const state = { kind: 'desktop' as const, seen: now, used: now, writes: null }
  return decideRole(
    c.doc.identity.id,
    { ...state, lineage: mine },
    new Map([[a.doc.identity.id, { ...state, used: now - 9000, lineage: theirs }]]),
    now,
    oldestLineage([mine, theirs]),
  )
}

/** The rejoin as the session runs it with no jobs host: the import, then the landing a part a step. */
function rejoinThroughRecord(c: Apart['c'], version: string, between?: () => void): void {
  expect(importAsJob(c, version), 'the rejoin imported').toBe(true)
  expect(c.doc.beginTakeApply()).toBe(true)
  between?.()
  for (let i = 0; i < 100_000 && !c.doc.takeStep(1, 0).done; i++) {
    // A part a step.
  }
  settled(c)
}

/** What Settings › Storage lists as unused on `d`, writing the files, and what Clean up moves there. */
async function cleanUp(d: Device): Promise<{ held: string | null; unused: string[]; moved: string[] }> {
  const folder = d.doc.folder.folder
  const held = assetHold({ writing: true, apart: false }, d.doc, d.clock.now)
  const unused = assetStorageStats(folder, d.ctx.db, held).unused.map((u) => u.name)
  const moved: string[] = []
  const trash = (file: string) => {
    moved.push(file)
    return Promise.resolve()
  }
  await trashUnusedAssets(folder, d.ctx.db, trash, ['plan.png'], held)
  return { held, unused, moved }
}

/** A picture added on `d`: its file in the folder, and the node that names it. */
function addPicture(d: Device): void {
  const assets = join(d.doc.folder.folder, 'assets')
  mkdirSync(assets, { recursive: true })
  writeFileSync(join(assets, 'plan.png'), Buffer.alloc(40))
  createBlock(d.ctx, '[[file:assets/plan.png][plan.png]]', null, PROJECT, positionAfterLast(d.ctx.db, PROJECT))
  settled(d)
}

describe('Clean up beside a computer that is apart (#1952)', () => {
  it.each(['the newer', 'the older'] as const)(
    'lists and moves nothing the other names, with the other %s',
    async (which) => {
      await withDevices(
        async (a) => {
          const { c, putBack, close } = apartComputer(a)
          try {
            c.doc.open()
            c.doc.settle()
            const [writer, other] = which === 'the newer' ? [a, c] : [c, a]
            addPicture(other)
            exchange([a, c])
            expect(writer.doc.inStep(), 'it has nothing of the other to hear').toBe(true)
            expect(await cleanUp(writer)).toEqual({ held: 'other-apart', unused: [], moved: [] })
            // Joined, its edits heard: the picture is used, and nothing holds Clean up.
            rejoinThroughRecord(c, putBack())
            exchange([a, c])
            expect(existsSync(join(a.doc.folder.folder, 'assets', 'plan.png'))).toBe(true)
            expect(await cleanUp(writer)).toEqual({ held: null, unused: [], moved: [] })
          } finally {
            close()
          }
        },
        [true, false],
      )
    },
    120_000,
  )
})

describe('Clean up once a computer that was apart has joined (#1952)', () => {
  it('waits until what it wrote while apart is heard, whichever of its files sync brings first', async () => {
    await seededApart(async ({ a, c, putBack }) => {
      const { folder } = c.doc
      const facts = join(folder.deviceDir, 'device.json')
      addPicture(c)
      exchange([a])
      const apartFacts = readFileSync(facts)
      const waits = async (why: string) => {
        exchange([a])
        expect(a.doc.inStep(), 'it hears every log that is here').toBe(true)
        expect(await cleanUp(a), why).toEqual({ held: 'other-apart', unused: [], moved: [] })
      }
      expect(importAsJob(c, putBack())).toBe(true)
      expect(c.doc.beginTakeApply()).toBe(true)
      while (!c.doc.takeStep(1, 0).done) {
        // A part a step.
      }
      expect(folder.readDevice(c.doc.identity.id), 'landed, its log still to take the edits').toMatchObject({ seed: a.doc.lineage()?.seed, rejoined: null })
      const log = present(folder.logs().at(-1)).path
      const emptied = readFileSync(log)
      await waits('landed, and its log not written')
      settled(c)
      const joinedFacts = readFileSync(facts)
      const joinedLog = readFileSync(log)
      expect(folder.readDevice(c.doc.identity.id)?.rejoined).toEqual({ day: present(folder.logs().at(-1)).day, end: joinedLog.length })
      writeFileSync(log, emptied)
      await waits('its facts here, its log still to come')
      writeFileSync(facts, apartFacts)
      writeFileSync(log, joinedLog)
      await waits('its log here, its facts still to come')
      writeFileSync(facts, joinedFacts)
      expect(await cleanUp(a), 'both here: the picture is used').toEqual({ held: null, unused: [], moved: [] })
      // A write after it leaves the mark as it was.
      updateBlock(c.ctx, STEP, 'Written after the join', null, { at: c.clock.now })
      settled(c)
      expect(readFileSync(facts)).toEqual(joinedFacts)
    })
  }, 120_000)

  it('waits for nothing from one that wrote nothing while apart', async () => {
    await withDevices(
      async (a) => {
        const { c, putBack, close } = apartComputer(a)
        try {
          c.doc.open()
          c.doc.settle()
          rejoinThroughRecord(c, putBack())
          exchange([a, c])
          expect(c.doc.folder.readDevice(c.doc.identity.id)).not.toHaveProperty('rejoined')
          expect((await cleanUp(a)).held).toBeNull()
        } finally {
          close()
        }
      },
      [true, false],
    )
  }, 120_000)
})

/** The app closed in the middle of a rejoin's landing, its log taking what the rejoin made again, and opened again: the landing begins from its start. */
function closedMidLanding(c: Apart['c']): void {
  const { folder } = c.doc.folder
  c.doc.close()
  c.doc = new WorkspaceDocument(c.ctx.db, { dir: c.dir, folder, zone: hostTimeZone(), later: () => {}, now: () => c.clock.now, writes: () => false })
  c.doc.open()
  if (!c.doc.beginTakeApply()) throw new Error('no rejoin was left to land')
}

describe('a computer new to the workspace that finds no base, seeding apart from the others', () => {
  it('seeds apart from the first computer, from the files it loaded, and each keeps its own write', async () => {
    await seededApart(({ a, c }) => {
      expect(content(a, PERSON)).toBe(FIRST)
      expect(content(c, STEP)).toBe(SECOND)
    })
  }, 120_000)

  it('is apart while the base is away: it takes no role, and has no base to join', async () => {
    await seededApart(({ a, c }) => {
      expect(c.doc.lineage()).not.toBeNull()
      expect(a.doc.lineage()).not.toBeNull()
      expect(roleBeside(c, a)).toEqual({ do: 'none' })
      expect(c.doc.rejoinDue()).toBeNull()
    })
  }, 120_000)

  it('names its lineage as its seed begins: apart, with no role, before its seed ends (#1390)', async () => {
    await withDevices(
      (a) => {
        const held = a.doc.store.meta('base')
        const { c, close } = apartComputer(a)
        try {
          // Opened with no settle: its seed is still to run.
          c.doc.open()
          const lineage = c.doc.lineage()
          expect(typeof lineage?.seed, 'a lineage named before the seed ends').toBe('string')
          expect(lineage?.at, 'the seed’s start').toBe(c.clock.now)
          expect(lineage?.seed, 'a seed apart from the first computer’s').not.toBe(a.doc.lineage()?.seed)
          expect(c.doc.folder.readDevice(c.doc.identity.id)).toMatchObject({ seed: lineage?.seed, seededAt: c.clock.now })
          // The device file names the base its document holds (#1435): none yet here, the one it wrote on the first.
          expect(c.doc.folder.readDevice(c.doc.identity.id)?.base, 'no base held yet').toBeUndefined()
          expect(held, 'the first computer holds a base').not.toBeNull()
          expect(a.doc.folder.readDevice(a.doc.identity.id)?.base, 'the base it wrote').toBe(held)
          expect(roleBeside(c, a)).toEqual({ do: 'none' })
          c.doc.settle()
          expect(c.doc.lineage(), 'the seed’s end keeps the lineage its start fixed').toEqual(lineage)
        } finally {
          close()
        }
      },
      [true, false],
    )
  }, 120_000)

  it("takes the others' writes, and they take its own, once the base is back (#1378)", async () => {
    await seededApart(({ a, c, putBack }) => {
      const version = putBack()
      expect(c.doc.rejoinDue()?.version).toBe(version)
      expect(a.doc.rejoinDue(), 'the first computer is of the older lineage').toBeNull()
      rejoinThroughRecord(c, version)
      expect(c.doc.joined).toBe('rejoined')
      expect(c.doc.lineage()).toEqual(a.doc.lineage())
      exchange([a, c])
      expect(content(c, PERSON), "the first computer's write, on the new one").toBe(FIRST)
      expect(content(a, STEP), "the new computer's write, on the first").toBe(SECOND)
      expect(differences(indexState(c.ctx.db), indexState(a.ctx.db)), 'the two indexes').toEqual([])
      for (const d of [a, c]) expect(listRowsApart(d.ctx.db, 'after')).toBe('')
    })
  }, 120_000)

  it("keeps its own edits since its seed and the first computer's", async () => {
    await seededApart(({ a, c, putBack }) => {
      createBlock(a.ctx, 'A child made on the first', null, PROJECT, positionAfterLast(a.ctx.db, PROJECT))
      settled(a)
      createBlock(c.ctx, 'A child made on the new one', null, PROJECT, positionAfterLast(c.ctx.db, PROJECT))
      settled(c)
      exchange([a, c])
      rejoinThroughRecord(c, putBack())
      exchange([a, c])
      for (const d of [a, c]) {
        expect(childrenOf(d, PROJECT)).toEqual(expect.arrayContaining(['A child made on the first', 'A child made on the new one']))
        expect(content(d, PERSON)).toBe(FIRST)
        expect(content(d, STEP)).toBe(SECOND)
        expect(listRowsApart(d.ctx.db, 'after')).toBe('')
      }
      expect(differences(indexState(c.ctx.db), indexState(a.ctx.db)), 'the two indexes').toEqual([])
    })
  }, 120_000)

  it('keeps both texts when both changed one row, the later in the row and the other beside it', async () => {
    await seededApart(({ a, c, putBack }) => {
      // The new computer's edit of PERSON a minute after the first's.
      updateBlock(c.ctx, PERSON, 'Changed on the new one, a minute later', null, { at: c.clock.now + 60_000 })
      settled(c)
      rejoinThroughRecord(c, putBack())
      exchange([a, c])
      for (const d of [a, c]) {
        expect(content(d, PERSON)).toBe('Changed on the new one, a minute later')
        expect(withContent(d, FIRST), "the first computer's text, kept beside the row").toBe(1)
      }
      expect(differences(indexState(c.ctx.db), indexState(a.ctx.db)), 'the two indexes').toEqual([])
    })
  }, 120_000)

  it('keeps a row typed while the rejoin lands, and the first computer’s text beside it', async () => {
    await seededApart(({ a, c, putBack }) => {
      rejoinThroughRecord(c, putBack(), () => {
        updateBlock(c.ctx, PERSON, 'Typed on the new one while it lands', null, { at: c.clock.now + 60_000 })
      })
      expect(content(c, PERSON)).toBe('Typed on the new one while it lands')
      expect(withContent(c, FIRST), "the first computer's text, kept beside the row").toBe(1)
      exchange([a, c])
      expect(content(a, PERSON)).toBe('Typed on the new one while it lands')
      expect(differences(indexState(c.ctx.db), indexState(a.ctx.db)), 'the two indexes').toEqual([])
      for (const d of [a, c]) expect(listRowsApart(d.ctx.db, 'after')).toBe('')
    })
  }, 120_000)

  it('holds no operation of the other lineage pending, on either computer, before the rejoin or after (#1391)', async () => {
    await seededApart(({ a, c, putBack }) => {
      const pendingIn = (d: Device) => d.doc.store.stored().filter((b) => d.doc.store.snapshot(b)?.pending !== undefined)
      expect(pendingIn(a), 'buckets pending on the first computer').toEqual([])
      expect(pendingIn(c), 'buckets pending on the new computer').toEqual([])
      const day = c.doc.folder.logs()[0]?.day ?? ''
      expect(a.doc.store.heard(c.doc.identity.id, day)?.offset, "the new computer's log, heard with nothing taken").toBe(0)
      rejoinThroughRecord(c, putBack())
      exchange([a, c])
      expect(pendingIn(a), 'buckets pending on the first computer, after the rejoin').toEqual([])
      expect(pendingIn(c), 'buckets pending on the new computer, after the rejoin').toEqual([])
      expect(content(a, STEP)).toBe(SECOND)
    })
  }, 120_000)

  it('waits to join again while a log past the base is kept online only, and asks for it (#1392)', async () => {
    await seededApart(({ a, c, putBack }) => {
      const version = putBack()
      const log = a.doc.folder.logs().at(-1)?.path ?? ''
      evict(log)
      expect(c.doc.rejoinDue(), 'a log past the base still to come').toBeNull()
      download(log)
      expect(c.doc.rejoinDue()?.version).toBe(version)
    })
    await Promise.resolve()
    expect(askCloudForFile).toHaveBeenCalled()
  }, 120_000)

  it('retires its old log, and the first computer takes the edit it made again', async () => {
    await seededApart(({ a, c, putBack }) => {
      const before = new Set([c.doc.store.meta('seed'), c.doc.store.peer.toString()])
      rejoinThroughRecord(c, putBack())
      const logs = c.doc.folder.logs()
      expect(logs).toHaveLength(1)
      for (const log of logs) {
        for (const [, bytes] of c.doc.folder.readLog(log.path).records) {
          const meta = loro.decodeImportBlobMeta(bytes, false)
          const peers = [...meta.partialEndVersionVector.toJSON().keys()]
          meta.partialStartVersionVector.free()
          meta.partialEndVersionVector.free()
          expect(
            peers.filter((p) => before.has(p)),
            'a peer of its document from before the rejoin',
          ).toEqual([])
        }
      }
      exchange([a, c])
      expect(content(a, STEP)).toBe(SECOND)
    })
  }, 120_000)

  it.each([
    ['before the rejoin', false],
    ['as the app closed in the middle of the landing', true],
  ])(
    "sends an edit whose log couldn't be written %s (#1921)",
    async (_when, atClose) => {
      await seededApart(({ a, c, putBack }) => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
        const refuse = vi.spyOn(c.doc.folder, 'append').mockImplementation(() => {
          throw new Error('ENOSPC: no space left on device')
        })
        updateBlock(c.ctx, PROJECT, 'Changed while the log could not be written', null, { at: c.clock.now + 60_000 })
        settled(c)
        expect(c.doc.store.owesLog()).toBe(true)
        const version = putBack()
        expect(importAsJob(c, version)).toBe(true)
        expect(c.doc.beginTakeApply()).toBe(true)
        c.doc.takeStep(1, 0)
        if (atClose) {
          refuse.mockRestore()
          closedMidLanding(c)
        }
        for (let i = 0; i < 100_000 && !c.doc.takeStep(1, 0).done; i++) {
          // A part a step.
        }
        settled(c)
        refuse.mockRestore()
        settled(c)
        exchange([a, c])
        for (const d of [a, c]) {
          expect(content(d, PROJECT)).toBe('Changed while the log could not be written')
          expect(content(d, STEP)).toBe(SECOND)
          expect(content(d, PERSON)).toBe(FIRST)
        }
        expect(differences(indexState(c.ctx.db), indexState(a.ctx.db)), 'the two indexes').toEqual([])
        errors.mockRestore()
      })
    },
    120_000,
  )

  it("a computer back with an older lineage no base holds joins the base written while it was away: each one's edits stand, and what it had saved makes no copy (#1435)", async () => {
    await withDevices(
      (a) => {
        // The new computer writes the files and its base: the first one's base is gone, and the first is away.
        const { c, close } = apartComputer(a, true)
        try {
          c.doc.open()
          c.doc.settle()
          const written = c.doc.folder.latestBase()
          expect(written?.seed, 'the base the new computer wrote, of its own lineage').toBe(c.doc.lineage()?.seed)
          updateBlock(a.ctx, PERSON, FIRST, null, { at: a.clock.now })
          settled(a)
          updateBlock(c.ctx, STEP, SECOND, null, { at: c.clock.now })
          updateBlock(c.ctx, PROJECT, 'Changed on the new one', null, { at: c.clock.now })
          settled(c)
          exchange([a, c])
          expect(a.doc.rejoinDue()?.version, 'the first computer, back, joins the base written while it was away').toBe(written?.version)
          expect(c.doc.rejoinDue(), 'the new computer holds the whole base').toBeNull()
          rejoinThroughRecord({ ...a, dir: present(a.dir) }, written?.version ?? '')
          exchange([a, c])
          expect(a.doc.lineage()).toEqual(c.doc.lineage())
          for (const d of [a, c]) {
            expect(content(d, PERSON)).toBe(FIRST)
            expect(content(d, STEP)).toBe(SECOND)
            expect(content(d, PROJECT)).toBe('Changed on the new one')
            expect(withContent(d, 'Written after the first seed'), 'what the first computer had saved, kept beside no row').toBe(0)
            expect(listRowsApart(d.ctx.db, 'after')).toBe('')
          }
          expect(differences(indexState(c.ctx.db), indexState(a.ctx.db)), 'the two indexes').toEqual([])
        } finally {
          close()
        }
      },
      [true, false],
    )
  }, 120_000)
})
