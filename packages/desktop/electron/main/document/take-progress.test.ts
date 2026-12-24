// What the window's quiet line says of a take, from the document (EA15d part
// 5, docs/plans/ea15d-waiting-screens.md, §4.3): the name of the device a
// take is from before its import, and the count of its landing in the ids its
// record names. Two devices over one folder as `devices.test.ts` makes them.

import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostTimeZone } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { renderWorkspace } from '../org-sync/sync.js'
import { throughFolder } from '../org-sync/test-support.js'
import type { Ctx } from '../services/context.js'
import { SOURCE, seeded, walkOps } from '../../../test-support/writer-workspace.js'
import { WorkspaceDocument } from './document.js'
import { runTakeImport } from './take-import.js'

interface Device {
  ctx: Ctx
  doc: WorkspaceDocument
  clock: { now: number }
  dir: string
}

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** Two devices seeded from one workspace, over one folder. */
function twoDevices(): { a: Device; b: Device; close: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'aleph-take-progress-'))
  roots.push(root)
  // A workspace folder holds `home.org`: no write lands in one that doesn't (#1694).
  mkdirSync(join(root, 'folder'))
  writeFileSync(join(root, 'folder', 'home.org'), '')
  const zone = hostTimeZone()
  const first = openDatabase(join(root, 'source'))
  loadWorkspace(first, throughFolder(SOURCE, zone), { zone })
  const text = renderWorkspace(first).text
  first.close()
  const made = ['a', 'b'].map((name): Device => {
    const dir = join(root, name)
    const db = openDatabase(dir)
    loadWorkspace(db, text, { zone })
    const clock = { now: Date.UTC(2026, 10, 5, 12) }
    const doc = new WorkspaceDocument(db, { dir, folder: join(root, 'folder'), zone, later: () => {}, now: () => clock.now, writes: () => true })
    doc.open()
    doc.settle()
    doc.store.takeOutbox()
    return { ctx: { db, requestOrgSync: () => {} }, doc, clock, dir }
  })
  const [a, b] = made
  if (a === undefined || b === undefined) throw new Error('two devices were not made')
  return {
    a,
    b,
    close: () => {
      for (const d of made) {
        d.doc.close()
        d.ctx.db.close()
      }
    },
  }
}

/** `d` makes `n` writes of a seeded walk, each reaching its document and its log. */
function write(d: Device, seed: number, n: number): void {
  const walk = walkOps(d.ctx, seeded(seed), { calendar: false })
  for (let k = 0; k < n; k++, walk.at.n++) {
    try {
      walk.pick(walk.ops)()
    } catch {
      // Refused.
    }
    d.doc.changed()
    d.doc.settle()
  }
  d.doc.saved()
}

describe('the take a window shows a quiet line for', () => {
  it('names the device a take is from before its import, and counts the landing in the ids its record names', () => {
    const { a, b, close } = twoDevices()
    try {
      a.doc.folder.writeDevice({ name: 'Studio Mac', kind: 'desktop' })
      write(a, 0x8c1, 40)
      // Before the import: the one device with bytes waiting, by its name; no landing counts yet.
      expect(b.doc.takeImportAsk().from).toBe('Studio Mac')
      expect(b.doc.takeProgress()).toBeNull()
      const ask = b.doc.takeImportAsk()
      expect(runTakeImport({ kind: 'take', dir: b.dir, folder: b.doc.folder.folder, deviceId: ask.deviceId, waiting: ask.waiting }, () => {}).imported).toBe(
        true,
      )
      expect(b.doc.beginTakeApply()).toBe(true)
      const first = b.doc.takeProgress()
      if (first === null) throw new Error('no landing counts')
      expect(first).toMatchObject({ done: 0, from: 'Studio Mac' })
      expect(first.total).toBeGreaterThan(10)
      // Each part moves the count towards its total, never past it, and the landing's end leaves none.
      let last = 0
      let counted = 0
      for (let step = b.doc.takeStep(5, 0); !step.done; step = b.doc.takeStep(5, 0)) {
        const now = b.doc.takeProgress()
        if (now === null) throw new Error('the landing stopped counting before its end')
        expect(now.total).toBe(first.total)
        expect(now.done).toBeGreaterThanOrEqual(last)
        expect(now.done).toBeLessThanOrEqual(now.total)
        if (now.done > last) counted++
        last = now.done
      }
      expect(counted).toBeGreaterThan(1)
      expect(last).toBeGreaterThan(0)
      expect(b.doc.takeProgress()).toBeNull()
    } finally {
      close()
    }
  }, 60_000)

  it('names no device when the one whose bytes wait has no name yet', () => {
    const { a, b, close } = twoDevices()
    try {
      a.doc.folder.writeDevice({ name: ' ', kind: 'desktop' })
      write(a, 0x8c2, 10)
      expect(b.doc.takeBytesWaiting()).toBeGreaterThan(0)
      expect(b.doc.takeImportAsk().from).toBeUndefined()
    } finally {
      close()
    }
  }, 60_000)
})
