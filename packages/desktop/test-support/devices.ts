// Two devices over one folder, for the tests that cross them (devices.test.ts,
// devices-cases.test.ts): each with its own index, document and app data,
// seeded from the same files.

import { expect } from 'vitest'
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostTimeZone, present } from '@aleph/shared'
import { openDatabase } from '../electron/main/db/index.js'
import { loadWorkspace } from '../electron/main/org-sync/load.js'
import { renderWorkspace } from '../electron/main/org-sync/sync.js'
import { renderTrash } from '../electron/main/org-sync/trash-render.js'
import type { WorkspaceTexts } from '../electron/main/org-sync/reload-types.js'
import { droppedBy, readLocalState } from '../electron/main/local-state.js'
import { nameDropped } from '../electron/main/document/triggers.js'
import { throughFolder } from '../electron/main/org-sync/test-support.js'
import type { Ctx } from '../electron/main/services/context.js'
import { WorkspaceDocument } from '../electron/main/document/document.js'
import { differences, documentState, indexState } from '../electron/main/document/test-support.js'
import { SOURCE } from './writer-workspace.js'
import { listRowsApart } from './list-rows.js'
import { actAs } from './seeded-sources.js'

export interface Device {
  ctx: Ctx
  doc: WorkspaceDocument
  clock: { now: number }
  /** Whether it writes the files, which settles what a merge leaves (§6). */
  role: { writes: boolean }
  /** Its index folder in app data, where its `document.db` lives (part 8c's import job opens it). */
  dir?: string
}

/**
 * Two devices over one folder, each seeded from the walk's workspace, or
 * `source`, as Aleph saves it: a load gives a heading the file names no id
 * for a new one each time (a tag's `Fields`), and a seed is a function of
 * the files Aleph saved. Everything goes after `fn`. Each writes the files
 * unless `writes` says otherwise.
 */
export async function withDevices(
  fn: (a: Device, b: Device) => void | Promise<void>,
  writes: readonly [boolean, boolean] = [true, true],
  source = SOURCE,
): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'aleph-devices-'))
  try {
    await devicesUnder(root, fn, writes, loadedAndSaved(root, source))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/**
 * Sets the two devices up under `image` as `withDevices` does, and closes
 * them: their folder and app data stay there for `withSavedDevices`, and the
 * caller removes them (#1962).
 */
export async function saveDevices(image: string): Promise<void> {
  await devicesUnder(image, () => {}, [true, true], loadedAndSaved(image, SOURCE))
}

/**
 * `withDevices`, started from a copy of what `saveDevices` left under
 * `image`: each device opens its index and document as they stand, as at a
 * later launch, with no load and no seed. A file of many cases makes the pair
 * once, since a pair costs three new indexes and two documents (#1962).
 */
export async function withSavedDevices(image: string, fn: (a: Device, b: Device) => void | Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'aleph-devices-'))
  try {
    cpSync(image, root, { recursive: true })
    await devicesUnder(root, fn, [true, true], null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/** The text Aleph saves once it has loaded `source`, which both devices load. */
function loadedAndSaved(root: string, source: string): string {
  const zone = hostTimeZone()
  const first = openDatabase(join(root, 'source'))
  loadWorkspace(first, throughFolder(source, zone), { zone })
  const text = renderWorkspace(first).text
  first.close()
  return text
}

/** The two devices under `root`: each loads `text`, or, with none, opens the index `root` holds. Closed after `fn`. */
async function devicesUnder(
  root: string,
  fn: (a: Device, b: Device) => void | Promise<void>,
  writes: readonly [boolean, boolean],
  text: string | null,
): Promise<void> {
  const zone = hostTimeZone()
  const folder = join(root, 'folder')
  // A workspace folder holds `home.org`: no write lands in one that doesn't (#1694).
  // A saved pair's copy already has both.
  mkdirSync(folder, { recursive: true })
  if (!existsSync(join(folder, 'home.org'))) writeFileSync(join(folder, 'home.org'), '')
  const made: Device[] = []
  try {
    for (const [i, name] of ['a', 'b'].entries()) {
      const dir = join(root, name)
      // In a seeded walk, its device id and its peer come from its own stream.
      actAs(name)
      const db = openDatabase(dir)
      if (text !== null) loadWorkspace(db, text, { zone })
      const clock = { now: Date.UTC(2026, 10, 5, 12) }
      const role = { writes: writes[i] ?? true }
      const doc = new WorkspaceDocument(db, { dir, folder, zone, later: () => {}, now: () => clock.now, writes: () => role.writes })
      doc.open()
      doc.settle()
      doc.store.takeOutbox()
      made.push({ ctx: { db, requestOrgSync: () => {} }, doc, clock, role, dir })
    }
    const [left, right] = made
    if (left === undefined || right === undefined) throw new Error('the two devices did not open')
    await fn(left, right)
  } finally {
    for (const d of made) {
      d.doc.close()
      d.ctx.db.close()
    }
  }
}

/** `d` closed, `between` run, and opened again on the same index and app data. */
export function reopened(d: Device, between: () => void = () => {}): void {
  const folder = d.doc.folder.folder
  d.doc.close()
  between()
  d.doc = new WorkspaceDocument(d.ctx.db, {
    dir: present(d.dir),
    folder,
    zone: hostTimeZone(),
    later: () => {},
    now: () => d.clock.now,
    writes: () => d.role.writes,
  })
  d.doc.open()
  d.doc.settle()
}

/** What `d` wrote reaches its document and its log. */
export function settled(d: Device): void {
  d.doc.changed()
  d.doc.settle()
  d.doc.saved()
}

/** Each takes the other's, and what that writes back, until neither writes. */
export function exchange(both: readonly Device[]): void {
  for (let pass = 0; pass < 6; pass++) {
    let wrote = false
    for (const d of both) if (d.doc.take() !== null) wrote = true
    for (const d of both) settled(d)
    if (!wrote) return
  }
  throw new Error('the devices still write after six passes')
}

/** Both devices read alike: their documents and their indexes. */
export function same(a: Device, b: Device, label: string): void {
  expect(differences(documentState(b.doc.store), documentState(a.doc.store)), label).toEqual([])
  expect(differences(indexState(b.ctx.db), indexState(a.ctx.db)), label).toEqual([])
  for (const d of [a, b]) expect(listRowsApart(d.ctx.db, label)).toBe('')
}

/**
 * How a load of the files `db` saves reads otherwise than `db`, the
 * folder's `.aleph/` copies apart, which load apart from the files.
 */
export function loadsAsSaved(db: Ctx['db']): string[] {
  const saved = renderWorkspace(db)
  const root = mkdtempSync(join(tmpdir(), 'aleph-devices-load-'))
  const loaded = openDatabase(join(root, 'index'))
  try {
    loadWorkspace(loaded, saved.text, { zone: hostTimeZone(), trash: renderTrash(db, saved.written).text })
    return differences(indexState(loaded), indexState(db)).filter(
      (l) => !/^settings (graph_node_positions|asset_widths|cover_positions|workspace_settings):/.test(l),
    )
  } finally {
    loaded.close()
    rmSync(root, { recursive: true, force: true })
  }
}

let builds = 0

/** What `d` would write now: its files' text and its trash file's, as a rebuild reads them. */
export function savedTexts(d: Device): WorkspaceTexts {
  const saved = renderWorkspace(d.ctx.db)
  return { text: saved.text, trash: renderTrash(d.ctx.db, saved.written).text }
}

/**
 * `d`'s index built again from `texts`, as a rebuild loads the folder, the
 * document reading it whole, or read into it with `intoIndex`: what the old
 * index held that the new one lacks is named for the record (`droppedBy`,
 * `nameDropped`), as the session names a rebuild's drops (#2031). `written`
 * keeps the names to Aleph's last write, as a rebuild that can't vouch for
 * the old index does (`lastWriteIds`).
 */
export function rebuiltFrom(
  d: Device,
  texts: WorkspaceTexts,
  { intoIndex = false, written = null }: { intoIndex?: boolean; written?: ReadonlySet<string> | null } = {},
): void {
  const old = d.ctx.db
  const was = present(readLocalState(old))
  const db = openDatabase(join(present(d.dir), `rebuilt-${String(builds++)}`))
  loadWorkspace(db, texts.text, { zone: hostTimeZone(), trash: texts.trash })
  d.doc.flush()
  d.ctx = { ...d.ctx, db }
  d.doc.reopened(db, intoIndex)
  nameDropped(db, droppedBy(db, was, written))
  old.close()
  settled(d)
}

/** The blocks `d`'s record keeps that its index holds no row of. */
export function recordsOnly(d: Device): string[] {
  const held = new Set(d.ctx.db.prepare('SELECT id FROM blocks').pluck().all() as string[])
  return Object.keys(documentState(d.doc.store).blocks).filter((id) => !held.has(id))
}

/** Whether `d`'s index holds a row of `id`. */
export const indexHolds = (d: Device, id: string) => d.ctx.db.prepare('SELECT 1 FROM blocks WHERE id = ?').get(id) !== undefined
