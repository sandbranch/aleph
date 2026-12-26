// A large save's render in the jobs process (EA15b part 3,
// docs/plans/ea15-the-budgets.md, `save-job.ts`): from what the writer's
// triggers recorded (`OrgWriter.away`), the job answers what a full render
// writes to every file the writes reached, by blob id, with those texts
// staged; the trash file's render; and what the files leave out. Each of
// the writer's cases (`test-support/writer-workspace.ts`) is driven on one
// index, and after each step the job's answer is held to a full render and
// to what the save's own path gives for the same record, handed back
// (`giveBack`). The job runs in this process, over a connection of its own.
//
// The job's render and the full render are one serializer, so a change to
// what it writes, made alike on both sides, passes these cases (test audit
// MD11). What it writes is held by the cases that write an expected text:
// org's round trips (leaner-files, properties-outline, drawer-times in
// packages/org), and serialize-canonical, bare-link-lines, row-ids-and-times
// and emacs-roundtrip in org-sync. org-writer.test.ts's check of every file
// holds the saves to the same full render, and none of the render itself.

import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { hostTimeZone, present } from '@aleph/shared'
import { DAY_ROW, DIRECTOR, HOME, PROJECT, SOURCE, STATUS, placementOf, type Check } from '../../test-support/writer-workspace.js'
import { SCENARIOS } from '../../test-support/scenarios.js'
import { openDatabase } from './db/index.js'
import { blobId, leftOut, recordUnwritten, unwrittenBlocks, type Unwritten } from './org-file-state.js'
import { loadWorkspace } from './org-sync/load.js'
import { OrgWriter, STEP_COSTS, type RenderedOrg, type SaveAsk } from './org-sync/org-writer.js'
import { renderFolder } from './org-sync/sync.js'
import { throughFolder } from './org-sync/test-support.js'
import { renderTrash, type RenderedTrash } from './org-sync/trash-render.js'
import { getOrCreateDate } from './services/calendar-dates.js'
import { addTag } from './services/tag-edits.js'
import { createBlock, updateBlock } from './services/block-edits.js'
import { addPropertyValue } from './services/block-properties.js'
import { hideBlockField } from './services/value-removal.js'
import { fieldRowId } from './services/tag-fields.js'
import { deferredLabelsFrom, settleLabels } from './services/labels.js'
import type { Ctx } from './services/context.js'
import { trashBlock } from './services/trash.js'
import { SAVE_GROUP_FILES, runSaveJob, type SavedAway } from './save-job.js'
import { TrashFile, unwrittenAfter, unwrittenBeside } from './workspace-trash.js'

// A counter on `renderFiles`: the job calls it once a group.
const groups = vi.hoisted(() => ({ calls: [] as string[][] }))
vi.mock('./org-sync/file-scope.js', async importOriginal => {
  const real = await importOriginal<typeof import('./org-sync/file-scope.js')>()
  return {
    ...real,
    renderFiles: (db: Database, paths: Iterable<string>) => {
      const asked = [...paths]
      groups.calls.push(asked)
      return real.renderFiles(db, asked)
    },
  }
})

/** The checks the job answered, those the main process renders whole, and the writer's cases run to their end. */
const tally = { away: 0, whole: 0, cases: 0 }

/** What the files leave out once `unwritten` is recorded, the record left as it was. */
function leftOutWith(db: Database, unwritten: Unwritten): string[] {
  db.exec('SAVEPOINT save_job_test')
  try {
    recordUnwritten(db, unwritten)
    return unwrittenBlocks(db).sort()
  } finally {
    db.exec('ROLLBACK TO save_job_test')
    db.exec('RELEASE save_job_test')
  }
}

interface Workspace {
  ctx: Ctx
  dir: string
  writer: OrgWriter
  /** The job on what the writer hands over, `writes` as given; the ask goes back to the writer after. */
  away(writes?: boolean): SavedAway
  /** The folder as the saves leave it. */
  folder: Map<string, string>
  /** After a step: the job's answer held to a full render and to the save's own path, which then lands. */
  check: Check
}

/** `fn` on SOURCE's workspace, with a writer recording and the folder the saves leave. */
async function withWorkspace(fn: (ws: Workspace) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-save-job-'))
  const staging = join(dir, 'org-write')
  const db = openDatabase(dir)
  try {
    const zone = hostTimeZone()
    loadWorkspace(db, throughFolder(SOURCE, zone), { zone })
    const start = renderFolder(db)
    const folder = new Map<string, string>(start.files)
    const writer = new OrgWriter(db, null, path => folder.get(path) ?? null, undefined, { costs: { ...STEP_COSTS, maxHolders: 1, firstHolders: 1 } })
    writer.install()
    const record = (path: string, text: string | null) => {
      if (text === null) db.prepare('DELETE FROM org_files WHERE path = ?').run(path)
      else {
        db.prepare(
          'INSERT INTO org_files (path, blob, size, mtime_ms) VALUES (?, ?, ?, 0) ON CONFLICT(path) DO UPDATE SET blob = excluded.blob, size = excluded.size',
        ).run(path, blobId(text), Buffer.byteLength(text))
      }
    }
    for (const [path, text] of start.files) record(path, text)
    const trashFile = new TrashFile(db, dir)
    let trash: RenderedTrash = trashFile.render(start.written, { blocks: [], parents: [], globals: true })
    recordUnwritten(db, { all: unwrittenBeside(db, leftOut(db, start.written), trash) })
    let jobs = 0
    /** A render landed as the session lands a save. */
    const land = (saved: RenderedOrg) => {
      for (const [path, text] of saved.files) {
        if (text === null) folder.delete(path)
        else folder.set(path, String(text))
        record(path, text === null ? null : String(text))
      }
      if (saved.whole) {
        for (const path of [...folder.keys()]) {
          if (saved.files.has(path)) continue
          folder.delete(path)
          record(path, null)
        }
      }
      const before = trash
      trash = trashFile.render(saved.carries, saved.touched)
      recordUnwritten(db, unwrittenAfter(db, saved, trash, before))
      writer.landed(saved.labels)
    }
    const job = (ask: SaveAsk, writes: boolean): SavedAway => runSaveJob({ kind: 'save', dir, staging, label: `j${++jobs}`, ...ask, writes })
    /** A rename's holders, written to their end, so the next step starts from the names the index holds. */
    const catchUp = (label: string) => {
      for (let step = 0; writer.stepLabels() !== null; step++) if (step > 1000) expect.fail(`${label}: the catch-up doesn't end`)
      if (writer.ahead()) land(writer.render())
    }
    /**
     * The folder as the saves left it, every file, against a full render: the files the job reached and those it
     * didn't, as the writer's check holds them (org-writer.test.ts). Without it a file neither the job nor the
     * save's own path reached was never compared (ME8, docs/test-audit.md).
     */
    const sameAsFull = (label: string) => {
      const full = renderFolder(db)
      const extra = [...folder.keys()].filter(path => !full.files.has(path))
      const differ = [...full.files].filter(([path, text]) => folder.get(path) !== text).map(([path]) => path)
      expect({ label, extra, differ }).toEqual({ label, extra: [], differ: [] })
    }
    const check: Check = label => {
      const behind = (db.prepare('SELECT COUNT(*) FROM labels_behind').pluck().get() as number) > 0
      const ask = writer.away()
      const saved = ask === null ? null : job(ask, true)
      // A render that takes the folder whole, or files a render alone can't
      // scope: the save is the main process's, whole.
      if (ask === null || saved === null || saved.files === null) {
        tally.whole++
        if (ask !== null) {
          expect(existsSync(staging) ? readdirSync(staging) : [], `${label}: staged with nothing to land`).toEqual([])
          writer.giveBack(ask)
          writer.reset("a file a render alone can't scope")
        }
        land(writer.render())
        catchUp(label)
        sameAsFull(label); return
      }
      tally.away++
      const full = renderFolder(db)
      // Every reached path: the blob of the full render's text, and whether the record names another.
      const records = new Map((db.prepare('SELECT path, blob FROM org_files').all() as Array<{ path: string; blob: string }>).map(r => [r.path, r.blob]))
      const staged = new Map(saved.staged?.files ?? [])
      const copies = new Map(saved.staged?.copies ?? [])
      for (const file of present(saved.files)) {
        const text = full.files.get(file.path)
        expect(file.blob, `${label}: ${file.path}`).toBe(text === undefined ? null : blobId(text))
        expect(file.changed, `${label}: whether ${file.path} changed`).toBe((records.get(file.path) ?? null) !== file.blob)
        // Staged when its text moved, the file and Aleph's copy of it.
        if (file.changed && file.blob !== null) {
          expect(readFileSync(present(staged.get(file.path)), 'utf8'), `${label}: ${file.path} as staged`).toBe(text)
          expect(readFileSync(present(copies.get(file.path)), 'utf8'), `${label}: the copy of ${file.path} as staged`).toBe(text)
        } else expect(staged.has(file.path), `${label}: ${file.path} staged with nothing to write`).toBe(false)
      }
      expect(saved.rendered).toBe(present(saved.files).length)
      // The trash file and what the files leave out, as a full render gives them.
      const fullTrash = renderTrash(db, full.written)
      expect(present(saved.trash).text, `${label}: the trash file`).toBe(fullTrash.text)
      expect(leftOutWith(db, present(saved.unwritten)), `${label}: what the files leave out`).toEqual(unwrittenBeside(db, leftOut(db, full.written), fullTrash).sort())
      rmSync(staging, { recursive: true, force: true })

      // The save's own path for the same record: the files the job reached,
      // and, with no rename's holders behind, the same trash file and the
      // same record of what the files leave out.
      writer.giveBack(ask)
      const own = writer.render()
      if (own.full === null) expect([...own.files.keys()].sort(), `${label}: the files reached`).toEqual(present(saved.files).map(f => f.path).sort())
      const leftByJob = leftOutWith(db, present(saved.unwritten))
      land(own)
      if (!behind) {
        expect(present(saved.trash).text, `${label}: the trash file, against the save's own`).toBe(trash.text)
        expect(leftByJob, `${label}: what the files leave out, against the save's own`).toEqual(unwrittenBlocks(db).sort())
      }
      catchUp(label)
      sameAsFull(label)
    }
    await fn({
      ctx: { db, requestOrgSync: () => {} },
      dir,
      writer,
      folder,
      check,
      away: (writes = true) => {
        const ask = writer.away()
        if (ask === null) throw new Error('the writer asked for a whole render')
        const saved = job(ask, writes)
        writer.giveBack(ask)
        return saved
      },
    })
    writer.uninstall()
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

describe("a large save's render in the jobs process gives what a full render writes", () => {
  for (const [name, run] of SCENARIOS) {
    it(name, async () => {
      const checked = tally.away + tally.whole
      await withWorkspace(ws => { run(ws.ctx, ws.check) })
      expect(tally.away + tally.whole, 'the case checked at least one save').toBeGreaterThan(checked)
      tally.cases++
    })
  }

  // The job answered nearly every step of the cases: checked once every case has run, so a case run alone by its
  // name, or a run that cuts the file, leaves the check out. As a case of its own it read a tally of none whenever it
  // ran before the cases or without them (MD12, docs/test-audit.md).
  afterAll(() => {
    if (tally.cases < SCENARIOS.length) return
    expect(tally.away).toBeGreaterThan(50)
    expect(tally.whole).toBeLessThan(tally.away / 10)
  })
})

describe('what the job answers', () => {
  it('a file gone answers null, and its year with it', () =>
    withWorkspace(ws => {
      // The day's only row: the day, its month and its year say nothing more.
      trashBlock(ws.ctx, DAY_ROW)
      const saved = ws.away()
      const full = renderFolder(ws.ctx.db)
      expect(full.files.has('calendar/2026-09.org')).toBe(false)
      expect(ws.folder.has('calendar/2026-09.org')).toBe(true)
      const month = present(saved.files).find(f => f.path === 'calendar/2026-09.org')
      expect(month).toEqual({ path: 'calendar/2026-09.org', blob: null, changed: true })
      // Its year's file, which the month's going may take with it (`yearsOf`): asked about too.
      const year = present(saved.files).find(f => f.path === 'calendar/2026.org')
      expect(year).toEqual({ path: 'calendar/2026.org', blob: null, changed: ws.folder.has('calendar/2026.org') })
      // Neither is staged: a file gone lands as a removal.
      expect(new Map(saved.staged?.files ?? []).has('calendar/2026-09.org')).toBe(false)
      expect(new Map(saved.staged?.files ?? []).has('calendar/2026.org')).toBe(false)
    }))

  it('with nine months touched it renders in two groups', () =>
    withWorkspace(ws => {
      for (let m = 1; m <= 9; m++) {
        const { dayId } = getOrCreateDate(ws.ctx, 2027, m, 15)
        createBlock(ws.ctx, `A row in month ${m}`, null, dayId, 'a0')
      }
      groups.calls.length = 0
      const saved = ws.away()
      const months = present(saved.files).filter(f => /^calendar\/2027-\d{2}\.org$/u.test(f.path))
      expect(months).toHaveLength(9)
      expect(present(saved.files).length).toBeGreaterThan(SAVE_GROUP_FILES)
      expect(present(saved.files).length).toBeLessThanOrEqual(2 * SAVE_GROUP_FILES)
      // A call a group: eight files, then the rest.
      expect(groups.calls.map(paths => paths.length)).toEqual([SAVE_GROUP_FILES, present(saved.files).length - SAVE_GROUP_FILES])
      // Each group staged under a label of its own, and every text as a full render writes it.
      const staged = new Map(present(saved.staged).files)
      expect(new Set([...staged.values()].map(file => /\/(j\d+g\d+)-\d+\.org$/u.exec(file)?.[1])).size).toBe(2)
      const full = renderFolder(ws.ctx.db)
      for (const file of present(saved.files)) {
        const text = full.files.get(file.path)
        expect(file.blob, file.path).toBe(text === undefined ? null : blobId(text))
      }
      for (const [path, at] of staged) expect(readFileSync(at, 'utf8'), path).toBe(full.files.get(path))
    }))

  // A field hidden on a row that holds no value of it changes the row's mark of what it hides and nothing else, so
  // the job reaches the row's file by that mark alone (ME8, docs/test-audit.md; Table 2.1, row 14).
  it('a field hidden on a row with no value of it reaches the row’s file', () =>
    withWorkspace(ws => {
      addTag(ws.ctx, PROJECT, 'task')
      ws.check('tagged')
      // No value row to take away: the mark is the hide's one write.
      expect(hideBlockField(ws.ctx, PROJECT, STATUS)).toMatchObject({ row: null, hidden: true })
      ws.check('hidden, with no value')
    }))

  // A typing defers a rename's labels in the main process (`deferLabels`), so a value written meanwhile takes the
  // name from before the typing; the job reads the index over a connection of its own, where no typing is
  // deferred, and wrote the half-typed name (backlog #1789).
  it('a value written while its node’s name is typed takes the name from before the typing, as the main process writes it', () =>
    withWorkspace(ws => {
      const typed = createBlock(ws.ctx, 'Wo', null, HOME, 'zz').block.id
      addPropertyValue(ws.ctx, { id: 'e9', blockId: PROJECT, propertyId: DIRECTOR }, '', typed)
      ws.check('a row on Home taken as a value')
      updateBlock(ws.ctx, typed, 'Wong', null, { labels: 'later' })
      expect(deferredLabelsFrom(ws.ctx.db, typed)).toBe('Wo')
      ws.check('its name typed on, the typing not ended')
      settleLabels(ws.ctx, typed)
      ws.check('the typing ended')
    }))

  // A node with no row of its own stands under its holder, so a row's last place outside the rows under it can be
  // the one under such a value: with that place taken, the row, the rows under it and its values leave the files
  // together. The record of what the files leave out asked about the rows under the row and passed by the values
  // that live in their fields, so the next open kept nodes no load reads (#1930, the widened walk's seed 1).
  it('a row whose last place is under a value its own row holds leaves the files with its values, and the record names them', () =>
    withWorkspace(ws => {
      const shelf = createBlock(ws.ctx, 'Shelf', null, HOME, 'zz').block.id
      const box = createBlock(ws.ctx, 'Box', null, shelf, 'a0').block.id
      const field = { id: fieldRowId(box, DIRECTOR), blockId: box, propertyId: DIRECTOR }
      const lid = createBlock(ws.ctx, 'Lid', null, null, '').block.id
      addPropertyValue(ws.ctx, field, 'Lid', lid)
      const hinge = createBlock(ws.ctx, 'Hinge', null, null, '').block.id
      addPropertyValue(ws.ctx, field, 'Hinge', hinge)
      const screw = createBlock(ws.ctx, 'Screw', null, hinge, 'a0').block.id
      // One computer refuses this place (#1981); a merge of two computers' steps, each allowed on its own, can still leave it.
      ws.ctx.db
        .prepare('INSERT INTO placements (id, block_id, parent_id, position, created_at, is_reference) VALUES (?, ?, ?, ?, ?, 0)')
        .run(randomUUID(), shelf, lid, 'a0', Date.now())
      ws.check('a row placed again under a value its own row holds, beside another value with a row under it')
      // And the other computer's removal of its first place lands through a take, where no delete's rule runs.
      ws.ctx.db.prepare('DELETE FROM placements WHERE id = ?').run(placementOf(ws.ctx.db, shelf, HOME))
      ws.check('its first place taken away')
      expect(unwrittenBlocks(ws.ctx.db)).toEqual(expect.arrayContaining([shelf, box, lid, hinge, screw]))
    }))

  it('a computer that does not write the files stages nothing', () =>
    withWorkspace(ws => {
      createBlock(ws.ctx, 'A new row', null, HOME, 'zz')
      const saved = ws.away(false)
      expect(present(saved.files).some(f => f.changed)).toBe(true)
      expect(saved.staged).toBeNull()
      const staging = join(ws.dir, 'org-write')
      expect(existsSync(staging) ? readdirSync(staging) : []).toEqual([])
    }))
})
