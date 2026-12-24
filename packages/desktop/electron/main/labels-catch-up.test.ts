// A rename's catch-up in a session (EA15b part 2c,
// docs/plans/ea15-the-budgets.md, Part 2): the save writes the renamed
// node's own heading at once, and its holders' headings once the writes
// pause: a few files a step, rendered and not written, and one save that
// lands what the steps rendered (part 2e), a write in between going first.
// A quit writes as far as its hold allows and the next launch the rest;
// History's versions, the check at quit and a rebuild from the files wait
// for it, so none of them reads a file half caught up, where the old name
// reads as a label of your own.
//
// A case fails on the app's own check of the saves (`divergence()`, `org-write-divergence.log`): the files the saves
// wrote against a full render of the folder, one serializer on both sides, so a change to what it writes, made alike
// on both, passes the check (test audit MD11). What the serializer writes is held by the cases that write an expected
// text: org's round trips (leaner-files, properties-outline, drawer-times) and org-sync's serialize-canonical,
// bare-link-lines, row-ids-and-times and emacs-roundtrip.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { HOME_BLOCK_ID, LIBRARY_BLOCK_ID, PROPERTIES_BLOCK_ID, ROOT_BLOCK_ID, splitWrittenMark } from '@aleph/org'
import { hostTimeZone, present } from '@aleph/shared'
import { writeFolderText, graphOf, graphDiff } from './org-sync/test-support.js'
import { loadFiles } from './org-sync/load-files.js'
import { LOAD_STAMP } from './org-sync/load-version.js'
import { openWorkspaceIndex } from './open-workspace.js'
import { removeIndex } from './db/index.js'
import { LABELS_NOTE_FILE, readLabelsNote } from './labels-note.js'
import { createBlock, updateBlock } from './services/block-edits.js'
import { addPropertyValue } from './services/block-properties.js'
import { fieldRowId } from './services/tag-fields.js'
import { settleLabels } from './services/labels.js'
import { trashBlock } from './services/trash.js'
import { workspaceIndexDir, workspaceKey } from './workspace-index.js'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'
import { createGit } from './history/git.js'
import { HISTORY_REPO } from './history/workspace-history.js'
import { holderLabels } from '../../test-support/org-text.js'
import { GIT } from '../../test-support/session-waits.js'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

// Each write of a copy into `.aleph/` is told to `copyWritten` first, so a
// case can read the folder as it stands at that write.
const copyWritten = vi.hoisted(() => ({ hook: null as ((name: string, text: string) => void) | null }))
vi.mock('./workspace-files.js', async importOriginal => {
  const real = await importOriginal<typeof import('./workspace-files.js')>()
  return {
    ...real,
    writeCopyText: (folder: string, name: string, text: string) => {
      copyWritten.hook?.(name, text)
      real.writeCopyText(folder, name, text)
    },
  }
})

const NODE = 'ca000000-0000-4000-a000-000000000001'
const FIELD = 'ca000000-0000-4000-a000-000000000002'
const ON_HOME = 'ca000000-0000-4000-a000-000000000003'
const OTHER = 'ca000000-0000-4000-a000-000000000004'
const page = (m: number, n: number) => `ca000000-0000-4000-a${String(m).padStart(3, '0')}-${String(n).padStart(12, '0')}`
const drawer = (id: string, created: string, extra = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${created}\n${extra}:END:\n`
const AT = '[2026-01-05 Mon 09:00]'
const MONTHS = [1, 2, 3, 4, 5, 6].map(m => `library/2026-0${m}.org`)

/**
 * Phase 1, named by a task on Home and by six months of Library pages, three
 * a month: seven files of holders, which the catch-up renders four a step, in
 * the order its holders were made (EA15b part 2d): January's pages, the task
 * on Home, made on 5 January, February's and March's; then the last three
 * months. One save lands them once the steps end (part 2e). Named by
 * values, Phase 1 is filed in the Library, in December's file, with its
 * line on Home.
 */
function source(): string {
  const value = `:fase: [[id:${NODE}][Phase 1]]\n`
  let text = `* Root\n${drawer(ROOT_BLOCK_ID, AT)}** Home\n${drawer(HOME_BLOCK_ID, AT)}`
  text += `*** Phase 1\n${drawer(NODE, '[2025-12-01 Mon 09:00]')}*** A task on Home\n${drawer(ON_HOME, AT, value)}*** Another row\n${drawer(OTHER, AT)}`
  text += `** Library\n${drawer(LIBRARY_BLOCK_ID, AT)}`
  for (let m = 1; m <= 6; m++) for (let n = 0; n < 3; n++) text += `*** Page ${m}.${n}\n${drawer(page(m, n), `[2026-0${m}-0${n + 1} Thu 10:00]`, value)}`
  return text + `** Properties\n${drawer(PROPERTIES_BLOCK_ID, AT)}*** fase\n${drawer(FIELD, AT, ':TYPE: free\n')}`
}

let root: string
let session: WorkspaceSession | null = null

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-labels-catch-up-'))
  mkdirSync(join(root, 'workspace'), { recursive: true })
  writeFolderText(join(root, 'workspace'), source())
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 9, 8, 9, 0, 5))
})

afterEach(() => {
  copyWritten.hook = null
  session?.close()
  session = null
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

const folder = () => join(root, 'workspace')
const app = () => join(root, 'app')

function start(): WorkspaceSession {
  const s = createWorkspaceSession(app(), 'build-1', undefined, undefined, undefined, GIT)
  s.open({ path: join(folder(), 'home.org'), dir: folder(), status: 'ready' })
  session = s
  return s
}

/**
 * The launch's quiet stretch, and a save of Home's file, which the writer
 * then holds: a file it holds renders only the headings the writes reach.
 */
async function settle(s: WorkspaceSession): Promise<void> {
  await vi.advanceTimersByTimeAsync(70_000)
  updateBlock(present(s.getCtx()), OTHER, 'Another row, typed', null)
  await vi.advanceTimersByTimeAsync(1_500)
}

const read = (path: string) => splitWrittenMark(readFileSync(join(folder(), path), 'utf8')).body
/** The labels the holders' lines give the node (docs/plans/fields-as-rows.md). */
const labelsIn = (text: string) => holderLabels(text, 'fase', NODE)
const holderFiles = () => [...MONTHS, 'home.org']
const filesSay = () => Object.fromEntries(holderFiles().map(path => [path, [...new Set(labelsIn(read(path)))]]))
const behind = (s: WorkspaceSession) => present(s.getCtx()).db.prepare('SELECT COUNT(*) FROM labels_behind').pluck().get() as number
const divergence = () => existsSync(join(workspaceIndexDir(app(), folder()), 'org-write-divergence.log'))
/** Whether the folder holds the note of a rename's catch-up (EA15b part 2d). */
const noted = () => existsSync(join(folder(), '.aleph', LABELS_NOTE_FILE))
/** The labels the index stores for the values naming Phase 1: empty for one that follows it. */
const stored = (s: WorkspaceSession) => new Set(present(s.getCtx()).db.prepare('SELECT value FROM block_property_values WHERE ref_block_id = ?').pluck().all(NODE))

const git = () => createGit(GIT, join(app(), 'workspaces', workspaceKey(folder()), HISTORY_REPO))
const settled = (s: WorkspaceSession) => present(present(s.getCtx()).history).settled()
/**
 * Each version that holds a file half caught up: a holder's label that is
 * neither its node's name in that version nor a name it never had.
 */
function halfVersions(): string[] {
  const g = git()
  const half: string[] = []
  for (const commit of g.runSync(['log', '--format=%H', 'main']).split('\n').filter(c => c !== '')) {
    const paths = g.runSync(['ls-tree', '-r', '--name-only', commit]).split('\n').filter(p => p.endsWith('.org'))
    const texts = paths.map(path => g.runSync(['cat-file', 'blob', `${commit}:${path}`]))
    const name = texts.map(t => new RegExp(`^\\*+ (.*)\\n:PROPERTIES:\\n:ID: ${NODE}$`, 'mu').exec(t)?.[1]).find(n => n !== undefined)
    if (name === undefined) continue
    if (texts.some(t => labelsIn(t).some(label => label !== name))) half.push(commit)
  }
  return half
}

describe("a rename's holders in a session (EA15b part 2c)", () => {
  it('writes the node at once and its holders once the writes pause, a few files a step; a write in between goes first', async () => {
    const s = start()
    await settle(s)
    updateBlock(present(s.getCtx()), NODE, 'Phase 1 — Local', null)
    // The save: the node's own heading, its line on Home, and no holder's file.
    await vi.advanceTimersByTimeAsync(1_000)
    expect(read('library/2025-12.org')).toContain('* Phase 1 — Local\n')
    expect(filesSay()).toEqual(Object.fromEntries(holderFiles().map(path => [path, ['Phase 1']])))
    expect(behind(s)).toBe(1)
    // The note names the node, with the names a holder's file may hold
    // (EA15b part 2d): the one from before, which every holder's file still
    // holds, and the new one, which a holder rendered from this save on takes.
    expect([...readLabelsNote(folder())]).toEqual([[NODE, { name: 'Phase 1 — Local', was: ['Phase 1', 'Phase 1 — Local'] }]])
    // A write before the first step: the step waits for its save.
    await vi.advanceTimersByTimeAsync(10)
    updateBlock(present(s.getCtx()), OTHER, 'Typed between', null)
    await vi.advanceTimersByTimeAsync(500)
    expect(filesSay()).toEqual(Object.fromEntries(holderFiles().map(path => [path, ['Phase 1']])))
    // Its save lands, then the steps, which render and write nothing (EA15b
    // part 2e): three months and Home, then the last three.
    await vi.advanceTimersByTimeAsync(500)
    expect(read('home.org')).toContain('Typed between')
    await vi.advanceTimersByTimeAsync(25)
    expect(filesSay()).toEqual(Object.fromEntries(holderFiles().map(path => [path, ['Phase 1']])))
    expect(behind(s)).toBe(1)
    await vi.advanceTimersByTimeAsync(25)
    expect(filesSay()).toEqual(Object.fromEntries(holderFiles().map(path => [path, ['Phase 1']])))
    expect(behind(s)).toBe(1)
    // No holder is left to render: one save lands what the steps rendered.
    await vi.advanceTimersByTimeAsync(25)
    expect(filesSay()).toEqual(Object.fromEntries(holderFiles().map(path => [path, ['Phase 1 — Local']])))
    expect(behind(s)).toBe(0)
    // The note went with the landing that wrote the last holder.
    expect(noted()).toBe(false)
    // And the idle check finds every file as the index would write it.
    await vi.advanceTimersByTimeAsync(40_000)
    expect(divergence()).toBe(false)
  })

  // A field renamed (docs/plans/fields-as-rows.md, decision 7): its holders
  // write its name as their property heading's title, which catches up as a
  // value's label does; the heading's link names it throughout.
  it('writes a field renamed at once, and its holders\' property headings once the writes pause', async () => {
    const outlined = source().replaceAll(
      `:fase: [[id:${NODE}][Phase 1]]\n:END:\n`,
      `:END:\n**** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n***** fase\n:PROPERTIES:\n:PROPERTY: ${FIELD}\n:END:\n****** [[id:${NODE}][Phase 1]]\n`,
    )
    expect(outlined).not.toContain(':fase:')
    rmSync(folder(), { recursive: true, force: true })
    mkdirSync(folder(), { recursive: true })
    writeFolderText(folder(), outlined)
    // A holder's property heading, in either shape: its title over a
    // `:PROPERTY:` drawer, as this source writes it, or one link to the
    // definition, as the writer writes it (docs/plans/leaner-files.md).
    const titles = (path: string) =>
      [...read(path).matchAll(new RegExp(`^\\*+ (?:(.*)\\n:PROPERTIES:\\n:PROPERTY: ${FIELD}\\n|\\[\\[id:${FIELD}\\]\\[(.*)\\]\\]\\n)`, 'gmu'))].map(m => m[1] ?? present(m[2]))
    const headings = () => Object.fromEntries(holderFiles().map(path => [path, [...new Set(titles(path))]]))
    const s = start()
    await settle(s)
    expect(headings()).toEqual(Object.fromEntries(holderFiles().map(path => [path, ['fase']])))
    updateBlock(present(s.getCtx()), FIELD, 'Fase do projecto', null)
    // The save: the definition, and no holder's file.
    await vi.advanceTimersByTimeAsync(1_000)
    expect(read('properties.org')).toContain('* Fase do projecto\n')
    expect(headings()).toEqual(Object.fromEntries(holderFiles().map(path => [path, ['fase']])))
    expect(behind(s)).toBe(1)
    // The steps, then the save that lands them.
    for (let n = 0; n < 40 && behind(s) > 0; n++) await vi.advanceTimersByTimeAsync(25)
    expect(behind(s)).toBe(0)
    expect(headings()).toEqual(Object.fromEntries(holderFiles().map(path => [path, ['Fase do projecto']])))
    // The values are as they were, and the idle check finds every file as the index writes it.
    const values = (path: string) => [...new Set(holderLabels(read(path), 'Fase do projecto', NODE))]
    expect(Object.fromEntries(holderFiles().map(path => [path, values(path)]))).toEqual(Object.fromEntries(holderFiles().map(path => [path, ['Phase 1']])))
    await vi.advanceTimersByTimeAsync(40_000)
    expect(divergence()).toBe(false)
  })

  it('a row left while the holders are behind cuts its version once the catch-up ends: no version holds a file half caught up', { timeout: 30_000 }, async () => {
    const s = start()
    await settled(s)
    await settle(s)
    await vi.advanceTimersByTimeAsync(40_000)
    await settled(s)
    const before = git().runSync(['log', '--format=%H', 'main']).split('\n').filter(c => c !== '').length
    updateBlock(present(s.getCtx()), NODE, 'Phase 1 — Local', null)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(behind(s)).toBe(1)
    present(present(s.getCtx()).cutVersion)()
    await settled(s)
    expect(git().runSync(['log', '--format=%H', 'main']).split('\n').filter(c => c !== '')).toHaveLength(before)
    await vi.advanceTimersByTimeAsync(100)
    expect(behind(s)).toBe(0)
    await settled(s)
    expect(git().runSync(['log', '--format=%H', 'main']).split('\n').filter(c => c !== '')).toHaveLength(before + 1)
    expect(halfVersions()).toEqual([])
    // And opening History, with a rename's holders behind, writes them first.
    updateBlock(present(s.getCtx()), NODE, 'Phase 1 — Local single player', null)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(behind(s)).toBe(1)
    // Its steps take a turn each, which the faked timers give.
    const opened = present(present(s.getCtx()).settleVersion)()
    await vi.advanceTimersByTimeAsync(10)
    await opened
    expect(behind(s)).toBe(0)
    expect(filesSay()).toEqual(Object.fromEntries(holderFiles().map(path => [path, ['Phase 1 — Local single player']])))
    expect(halfVersions()).toEqual([])
  })

  it('a quit mid-catch-up writes a step, and the next launch the rest; the kept index is the one a rebuild of the files makes', { timeout: 30_000 }, async () => {
    let s = start()
    await settled(s)
    await settle(s)
    updateBlock(present(s.getCtx()), NODE, 'Phase 1 — Local', null)
    await vi.advanceTimersByTimeAsync(1_000)
    // A quit with no time to spare: one step, the first three months and Home.
    await s.quit(0)
    session = null
    expect(filesSay()).toEqual({
      ...Object.fromEntries(MONTHS.map((path, i) => [path, [i < 3 ? 'Phase 1 — Local' : 'Phase 1']])),
      'home.org': ['Phase 1 — Local'],
    })
    // Its check left the last three months' files alone, the old name in their holders' lines.
    expect(divergence()).toBe(false)
    expect(halfVersions()).toEqual([])

    s = start()
    expect(behind(s)).toBe(1)
    await vi.advanceTimersByTimeAsync(1_100)
    expect(behind(s)).toBe(0)
    expect(filesSay()).toEqual(Object.fromEntries(holderFiles().map(path => [path, ['Phase 1 — Local']])))
    await settled(s)
    expect(halfVersions()).toEqual([])
    // History's newest version holds what the folder does.
    for (const path of holderFiles()) expect(git().runSync(['cat-file', 'blob', `main:${path}`])).toBe(read(path))
    s.close()
    session = null

    // The kept index, opened again with no load, against a rebuild of the files.
    const zone = hostTimeZone()
    const opts = { load: (db: Database, content: string, trash: string) => { loadFiles(db, content, { zone, trash }) }, loadVersion: LOAD_STAMP, zone }
    const kept = openWorkspaceIndex(workspaceIndexDir(app(), folder()), folder(), opts)
    if (!kept.ok) throw kept.error
    const fresh = openWorkspaceIndex(join(root, 'rebuilt'), folder(), opts)
    if (!fresh.ok) throw fresh.error
    try {
      expect(kept.path).toBe('kept')
      expect(graphDiff(graphOf(kept.db), graphOf(fresh.db))).toBe('')
      const labels = (db: Database) => db.prepare('SELECT value FROM block_property_values WHERE ref_block_id = ?').pluck().all(NODE)
      expect(new Set(labels(fresh.db))).toEqual(new Set(['']))
    } finally {
      kept.db.close()
      fresh.db.close()
    }
  })

  // Case B (EA15b part 2d): a quit mid-catch-up leaves files whose holders
  // still show the old name, and the note beside them. An open that must
  // rebuild from the files (an index that won't open, a time zone changed)
  // read that name as a label of your own on every holder still behind, and
  // took the files as found, half caught up, as a version.
  it('a rebuild from the files after a quit mid-catch-up reads every holder as following (case B)', { timeout: 30_000 }, async () => {
    let s = start()
    await settled(s)
    await settle(s)
    updateBlock(present(s.getCtx()), NODE, 'Phase 1 — Local', null)
    await vi.advanceTimersByTimeAsync(1_000)
    await s.quit(0)
    session = null
    expect(filesSay()).toEqual({
      ...Object.fromEntries(MONTHS.map((path, i) => [path, [i < 3 ? 'Phase 1 — Local' : 'Phase 1']])),
      'home.org': ['Phase 1 — Local'],
    })
    // The note stays with what is still behind.
    expect(readLabelsNote(folder()).get(NODE)?.name).toBe('Phase 1 — Local')
    expect(readLabelsNote(folder()).get(NODE)?.was).toContain('Phase 1')

    // The index gone: the next launch builds it again from the files.
    removeIndex(workspaceIndexDir(app(), folder()))
    s = start()
    expect(stored(s)).toEqual(new Set(['']))
    expect(behind(s)).toBe(1)
    await vi.advanceTimersByTimeAsync(1_100)
    await vi.advanceTimersByTimeAsync(40_000)
    expect(behind(s)).toBe(0)
    expect(filesSay()).toEqual(Object.fromEntries(holderFiles().map(path => [path, ['Phase 1 — Local']])))
    expect(noted()).toBe(false)
    expect(divergence()).toBe(false)
    await settled(s)
    expect(halfVersions()).toEqual([])
  })

  // Case A (EA15b part 2d), in a session: a holder edited in Emacs while its
  // file still holds the old name is read anew by the live reload, and that
  // name was stored as a label of its own.
  it('an edit outside Aleph to a holder still behind keeps following (case A)', { timeout: 30_000 }, async () => {
    const s = start()
    await settle(s)
    // A rename still being typed: the node's heading is saved, and the
    // files keep the old name in its holders while the typing defers it.
    updateBlock(present(s.getCtx()), NODE, 'Phase 1 — Local', null, { labels: 'later' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(filesSay()).toEqual(Object.fromEntries(holderFiles().map(path => [path, ['Phase 1']])))
    const june = join(folder(), 'library/2026-06.org')
    const text = readFileSync(june, 'utf8')
    expect(text).toContain('* Page 6.0\n')
    writeFileSync(june, text.replace('* Page 6.0\n', '* Page 6.0, edited in Emacs\n'))
    // Past the watch's poll.
    await vi.advanceTimersByTimeAsync(6_000)
    const db = present(s.getCtx()).db
    expect(db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(page(6, 0))).toBe('Page 6.0, edited in Emacs')
    expect(stored(s)).toEqual(new Set(['']))
    expect(db.prepare("SELECT COUNT(*) FROM blocks WHERE content LIKE '%(conflict%'").pluck().get()).toBe(0)
    // The edit ends: the files catch up, the edited holder's with them.
    settleLabels(present(s.getCtx()), NODE)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(filesSay()).toEqual(Object.fromEntries(holderFiles().map(path => [path, ['Phase 1 — Local']])))
    expect(behind(s)).toBe(0)
    expect(read('library/2026-06.org')).toContain('* Page 6.0, edited in Emacs\n')
    expect(noted()).toBe(false)
  })

  // F5 (EA15b part 2d): a row in the trash is written in `.aleph/trash.org`
  // with its fields, and no step writes it, since no org file holds it. The
  // trash file kept the old name until the idle check found it lagging.
  // Before the change the name's assertion is the one that fails, and the
  // test stops there; the "lagged" line after it was not seen failing alone.
  it('a row in the trash that names the node takes the new name with the first step', async () => {
    const TRASHED = 'ca000000-0000-4000-a000-000000000005'
    // Last on Home, after a row that holds no value: the trash file names
    // the row it stood after, and would hear a holder there.
    writeFolderText(
      folder(),
      source().replace('** Library\n', `*** A task for the trash\n${drawer(TRASHED, AT, `:fase: [[id:${NODE}][Phase 1]]\n`)}** Library\n`),
    )
    const s = start()
    await settle(s)
    trashBlock(present(s.getCtx()), TRASHED)
    await vi.advanceTimersByTimeAsync(1_500)
    const trashFile = () => readFileSync(join(folder(), '.aleph', 'trash.org'), 'utf8')
    expect(labelsIn(trashFile())).toEqual(['Phase 1'])
    const errors = vi.spyOn(console, 'error')
    try {
      updateBlock(present(s.getCtx()), NODE, 'Phase 1 — Local', null, { labels: 'later' })
      await vi.advanceTimersByTimeAsync(1_000)
      settleLabels(present(s.getCtx()), NODE)
      await vi.advanceTimersByTimeAsync(1_200)
      expect(behind(s)).toBe(0)
      expect(labelsIn(trashFile())).toEqual(['Phase 1 — Local'])
      await vi.advanceTimersByTimeAsync(40_000)
      expect(errors.mock.calls.map(call => call.map(String).join(' ')).filter(line => line.includes('lagged'))).toEqual([])
      expect(divergence()).toBe(false)
    } finally {
      errors.mockRestore()
    }
  })

  // The note goes before the trash file in a save's landing (EA15b part 2d,
  // decision 15): a stop between the two leaves a node noted whose files all
  // hold its name, where the other order left the trash file showing a new
  // name the note didn't name, which a rebuild reads as a label of your own.
  it("the note names the node whenever the trash file holds its new name", async () => {
    const TRASHED = 'ca000000-0000-4000-a000-000000000005'
    writeFolderText(
      folder(),
      source().replace('** Library\n', `*** A task for the trash\n${drawer(TRASHED, AT, `:fase: [[id:${NODE}][Phase 1]]\n`)}** Library\n`),
    )
    const s = start()
    await settle(s)
    trashBlock(present(s.getCtx()), TRASHED)
    await vi.advanceTimersByTimeAsync(1_500)
    // Each write of the trash file that holds the new name, and whether the note named the node then.
    const writes: boolean[] = []
    copyWritten.hook = (name, text) => {
      if (name === 'trash.org' && labelsIn(text).includes('Phase 1 — Local')) writes.push(readLabelsNote(folder()).has(NODE))
    }
    updateBlock(present(s.getCtx()), NODE, 'Phase 1 — Local', null)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(writes).toEqual([true])
    await vi.advanceTimersByTimeAsync(1_200)
    expect(behind(s)).toBe(0)
    expect(noted()).toBe(false)
    expect(labelsIn(readFileSync(join(folder(), '.aleph', 'trash.org'), 'utf8'))).toEqual(['Phase 1 — Local'])
    expect(writes).toEqual([true])
  })

  // A row made, taken as a value while its name is typed (backlog #91): the
  // save writes the holder's line with the name from before the typing,
  // empty, and the trigger that lists a rename saw no write of the node's
  // text after the value came. The save that writes the line lists the
  // node, and the typing's end catches the line up.
  it("a node taken as a value while its name is typed: its holder's line takes the name once the typing ends (backlog #91)", async () => {
    const s = start()
    await settle(s)
    const ctx = present(s.getCtx())
    const made = createBlock(ctx, '', null, HOME_BLOCK_ID, 'zz').block.id
    updateBlock(ctx, made, 'Phase 2', null, { labels: 'later' })
    addPropertyValue(ctx, { id: fieldRowId(OTHER, FIELD), blockId: OTHER, propertyId: FIELD }, '', made)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(holderLabels(read('home.org'), 'fase', made)).toEqual([''])
    expect(behind(s)).toBe(1)
    expect(noted()).toBe(true)
    settleLabels(ctx, made)
    for (let n = 0; n < 40 && behind(s) > 0; n++) await vi.advanceTimersByTimeAsync(100)
    expect(behind(s)).toBe(0)
    expect(holderLabels(read('home.org'), 'fase', made)).toEqual(['Phase 2'])
    await vi.advanceTimersByTimeAsync(40_000)
    expect(divergence()).toBe(false)
  })

  it('Rebuild Index writes the holders first: the rebuilt index reads every label as following its node', async () => {
    const s = start()
    await settle(s)
    updateBlock(present(s.getCtx()), NODE, 'Phase 1 — Local', null)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(behind(s)).toBe(1)
    s.open(s.getStatus(), { rebuild: true })
    expect(filesSay()).toEqual(Object.fromEntries(holderFiles().map(path => [path, ['Phase 1 — Local']])))
    const db = present(s.getCtx()).db
    expect(new Set(db.prepare('SELECT value FROM block_property_values WHERE ref_block_id = ?').pluck().all(NODE))).toEqual(new Set(['']))
    expect(behind(s)).toBe(0)
  })
})
