// Live reload (LR1, docs/plans/live-reload.md): an edit made to the org file
// outside Aleph while it runs reaches the index within a second, with no
// question. Nothing pending: the index reloads from the file in place.
// Aleph holding an unsaved edit: the two merge by heading. Aleph's own saves
// and the phone's snapshot reload nothing, and a file still being written
// waits. The launch cases are in open-workspace.test.ts.
//
// The save after a reload (EA15b part 4, E50,
// docs/plans/ea15-the-budgets.md): it renders the headings the reload wrote,
// from the text Aleph's last save wrote, and a file it needs no write for
// has its copy marked the writer's render again. On the watch's path it may
// fly; a quit lands it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { present, type WorkspaceReload } from '@aleph/shared'
import { splitWrittenMark, writtenMarkLine } from '@aleph/org'
import { blobId, readOrgFileState } from './org-file-state.js'
import { serializeWorkspace } from './org-sync/sync.js'
import { readFolderText, writeFolderText } from './org-sync/test-support.js'
import { updateBlock } from './services/block-edits.js'
import { restoreBlock, trashBlock } from './services/trash.js'
import { openDatabase } from './db/index.js'
import { loadFiles } from './org-sync/load-files.js'
import { renderFolder } from './org-sync/sync.js'
import { renderTrash } from './org-sync/trash-render.js'
import { TRASH_FILE } from './workspace-trash.js'
import { hostTimeZone } from '@aleph/shared'
import { lastWrittenDir } from './workspace-folder.js'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'
import { sleep, waitUntil as until, watchArmed } from '../../test-support/session-waits.js'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const NOTE = 'aa000000-0000-4000-a000-000000000001'
const OTHER = 'aa000000-0000-4000-a000-000000000002'
const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-10-05 Mon 09:00]\n:END:\n`
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** A note worth keeping
${drawer(NOTE)}*** Another note
${drawer(OTHER)}`

let root: string
/** The workspace folder, and its home.org, where these rows live (EA12a). */
let folder: string
let org: string
let session: WorkspaceSession | null = null
let heard: WorkspaceReload[] = []
/** Called as a reload is heard, in the reload's own tick. */
let onHeard: (() => void) | null = null
let pool: string | undefined

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-live-reload-'))
  mkdirSync(join(root, 'workspace'), { recursive: true })
  folder = join(root, 'workspace')
  writeFolderText(folder, ORG)
  org = join(folder, 'home.org')
  heard = []
  onHeard = null
  pool = process.env['ALEPH_SAVE_POOL_BYTES']
})

afterEach(() => {
  session?.close()
  session = null
  vi.restoreAllMocks()
  if (pool === undefined) delete process.env['ALEPH_SAVE_POOL_BYTES']
  else process.env['ALEPH_SAVE_POOL_BYTES'] = pool
  rmSync(root, { recursive: true, force: true })
})

function start(): WorkspaceSession {
  const s = createWorkspaceSession(join(root, 'app'), 'build-1', undefined, r => {
    heard.push(r)
    onHeard?.()
  })
  s.open({ path: org, dir: folder, status: 'ready' })
  session = s
  return s
}

/** Open, and let the watch start: macOS can drop an event that close to it. */
async function started(): Promise<WorkspaceSession> {
  const s = start()
  await watchArmed(folder)
  return s
}

const ctxOf = (s: WorkspaceSession) => present(s.getCtx())
const contentOf = (s: WorkspaceSession, id: string) =>
  ctxOf(s).db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string | undefined
const contentsOf = (s: WorkspaceSession) =>
  ctxOf(s).db.prepare('SELECT content FROM blocks').pluck().all() as string[]
/** An edit made in another editor: the whole file written in place. */
const editOutside = (from: string, to: string) => { writeFileSync(org, readFileSync(org, 'utf8').replace(from, to)) }

/**
 * A case that holds "nothing reloads" ends with an edit made outside: the windows hear it, so the watch was live
 * through the case, and it is the one reload they heard, so nothing reloaded before it. A watch that hears nothing,
 * or a wrong reload later than the case's wait, passed the wait alone (MD10, docs/test-audit.md).
 */
async function onlyTheEditOutside(s: WorkspaceSession): Promise<void> {
  editOutside('Another note', 'Edited in another editor')
  await until(() => heard.length > 0)
  expect(heard).toHaveLength(1)
  expect(heard[0]).toMatchObject({ changed: [OTHER] })
  expect(contentOf(s, OTHER)).toBe('Edited in another editor')
}

describe('live reload', () => {
  it('reloads an edit made outside Aleph with nothing pending, and tells the windows', async () => {
    const s = await started()
    editOutside('A note worth keeping', 'Edited in Emacs')
    await until(() => heard.length > 0)
    expect(contentOf(s, NOTE)).toBe('Edited in Emacs')
    expect(heard[0]).toMatchObject({ changed: [NOTE], headings: 1, conflicts: 0 })
    // The index renders what the files hold, as a load of them would.
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
    expect(readOrgFileState(ctxOf(s).db)?.dirty).toBe(false)
  })

  // A reload takes its statements from `db/statements.ts`, so it calls `prepare` for each once per open index
  // (backlog #1980). SQLite still compiles them again after `runPlan`'s `foreign_keys` pragma, which this count
  // does not see. The rows carry a tag and a value, and one is a task, so the load's repair passes have something
  // to run over.
  it('prepares none of a reload’s statements again at the next one', async () => {
    writeFolderText(folder, `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** A project
${drawer(NOTE)}**** TODO The first milestone  :work:
:PROPERTIES:
:ID: ${OTHER}
:CREATED: [2026-10-05 Mon 09:00]
:status: Draft
:END:
** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** work
${drawer('cc000000-0000-4000-a000-000000000001')}`)
    const s = await started()
    // A tagged row is filed in the Library: its heading is in a file of the month, not in home.org.
    const month = present(
      readdirSync(join(folder, 'library'))
        .map((name) => join(folder, 'library', name))
        .find((path) => readFileSync(path, 'utf8').includes(`:ID: ${OTHER}\n`)),
    )
    const editRow = (from: string, to: string) => {
      writeFileSync(month, readFileSync(month, 'utf8').replace(from, to))
    }
    const db = ctxOf(s).db
    const prepare = db.prepare.bind(db)
    let prepared: string[] = []
    ;(db as { prepare: unknown }).prepare = (sql: string) => {
      prepared.push(sql)
      return prepare(sql)
    }
    try {
      editRow('The first milestone', 'The first milestone, moved')
      await until(() => heard.length === 1)
      const first = new Set(prepared)
      prepared = []
      editRow('The first milestone, moved', 'The first milestone, moved again')
      await until(() => heard.length === 2)
      // A statement the first reload never ran (the trash file's, read only once it has been rendered) is new here.
      expect(prepared.filter((sql) => first.has(sql))).toEqual([])
      expect(first.size).toBeGreaterThan(50)
    } finally {
      ;(db as { prepare: unknown }).prepare = prepare
    }
    expect(contentOf(s, OTHER)).toBe('The first milestone, moved again')
  })

  it('reloads nothing for Aleph’s own saves', async () => {
    const s = await started()
    updateBlock(ctxOf(s), NOTE, 'Typed in Aleph', null)
    await until(() => readFileSync(org, 'utf8').includes('Typed in Aleph'))
    await sleep(800)
    expect(heard).toHaveLength(0)
    await onlyTheEditOutside(s)
  })

  it('reloads nothing for the phone’s snapshot, written in the folder’s .aleph/', async () => {
    const s = await started()
    // The open's snapshot, 10 s after it (M2).
    const snapshot = join(root, 'workspace', '.aleph', 'snapshot.json')
    await until(() => existsSync(snapshot), 12_000)
    await sleep(800)
    expect(heard).toHaveLength(0)
    await onlyTheEditOutside(s)
  }, 20_000)

  // EA15b part 2d: the note is the writer's own, in the folder's `.aleph/`,
  // and no file of the layout.
  it("reloads nothing for the note of a rename's catch-up", async () => {
    const s = await started()
    mkdirSync(join(folder, '.aleph'), { recursive: true })
    writeFileSync(join(folder, '.aleph', 'labels-behind.json'), `{\n  "${NOTE}": {"name":"A note worth keeping","was":["A note"]}\n}\n`)
    await sleep(800)
    expect(heard).toHaveLength(0)
    await onlyTheEditOutside(s)
  })

  it('merges an edit Aleph holds unsaved with one made outside in the same second', async () => {
    const s = await started()
    updateBlock(ctxOf(s), NOTE, 'Typed in Aleph', null)
    // Claude appends a heading while the save waits.
    appendFileSync(org, '* Appended by Claude\n')
    await until(() => heard.length > 0)
    expect(contentOf(s, NOTE)).toBe('Typed in Aleph')
    expect(contentsOf(s)).toContain('Appended by Claude')
    const text = readFileSync(org, 'utf8')
    expect(text).toContain('* Typed in Aleph\n')
    expect(text).toMatch(/^\* Appended by Claude\n:PROPERTIES:\n:ID: /m)
    expect(present(heard[0]).conflicts).toBe(0)
    // Nothing more waits: the merge was the save.
    expect(readOrgFileState(ctxOf(s).db)?.dirty).toBe(false)
  })

  it('keeps Aleph’s text on a heading both changed, and the file’s beside it as a copy', async () => {
    const s = await started()
    updateBlock(ctxOf(s), NOTE, 'Typed in Aleph', null)
    editOutside('A note worth keeping', 'Edited in Emacs')
    await until(() => heard.length > 0)
    expect(present(heard[0]).conflicts).toBe(1)
    expect(contentOf(s, NOTE)).toBe('Typed in Aleph')
    const contents = contentsOf(s)
    expect(contents).toContain('Edited in Emacs')
    expect(contents.some(c => /^Changed outside Aleph at \d\d:\d\d\. The node above keeps the edit made in Aleph\.$/.test(c))).toBe(true)
  })

  it('waits for a file still being written, and loads it once whole', async () => {
    const s = await started()
    appendFileSync(org, '* Half wr')
    await sleep(500)
    expect(heard).toHaveLength(0)
    appendFileSync(org, 'itten\n')
    await until(() => heard.length > 0)
    expect(contentsOf(s)).toContain('Half written')
  })

  it('keeps editing after a reload, into the reloaded index', async () => {
    const s = await started()
    editOutside('Another note', 'Another note, from Emacs')
    await until(() => heard.length > 0)
    updateBlock(ctxOf(s), NOTE, 'Typed after the reload', null)
    await until(() => readFileSync(org, 'utf8').includes('Typed after the reload'))
    expect(readFileSync(org, 'utf8')).toContain('Another note, from Emacs')
  })

  it('merges at quit; the next open loads the merge', () => {
    // The quit comes before the watcher's quiet stretch.
    const s = start()
    updateBlock(ctxOf(s), NOTE, 'Typed a second before quitting', null)
    editOutside('Another note', 'Another note, from Emacs')
    s.close()
    session = null
    const text = readFileSync(org, 'utf8')
    expect(text).toContain('Typed a second before quitting')
    expect(text).toContain('Another note, from Emacs')
    const again = start()
    expect(contentOf(again, NOTE)).toBe('Typed a second before quitting')
    expect(contentOf(again, OTHER)).toBe('Another note, from Emacs')
  })

  // EA15b part 4 (E50). A page of 300 rows, so a render of the whole file
  // reads them all and one by heading a handful.
  const ROW = (n: number) => `ab000000-0000-4000-a000-${(n + 1).toString(16).padStart(12, '0')}`
  const PAGE = ORG + Array.from({ length: 300 }, (_, i) => `**** Row ${i}\n${drawer(ROW(i))}`).join('')
  /** The copies marked as the writer's render, as the list beside them names them. */
  const marks = (s: WorkspaceSession): string[] => {
    try {
      return JSON.parse(readFileSync(join(lastWrittenDir(present(ctxOf(s).indexDir)), '.rendered.json'), 'utf8')) as string[]
    } catch {
      return []
    }
  }
  /** The rows each save since `log` began read from the index, by its line. */
  const rowsRead = (log: { mock: { calls: unknown[][] } }): number[] =>
    log.mock.calls.flatMap(call => {
      const read = /^\[org\] (?:saved \d+ files?|nothing to write) .* (\d+) rows read\)$/.exec(String(call[0]))
      return read === null ? [] : [Number(read[1])]
    })

  it('the save after a reload reads the headings it wrote; a file it needs no write for is marked the writer’s again', async () => {
    writeFolderText(folder, PAGE)
    // A save of Aleph's own first: the copy of home.org is its render.
    const first = await started()
    updateBlock(ctxOf(first), ROW(3), 'Typed in Aleph', null)
    await until(() => readFileSync(org, 'utf8').includes('Typed in Aleph'))
    expect(marks(first)).toContain('home.org')
    first.close()
    session = null
    // A new session holds no file: its saves start from the copies marked.
    const s = await started()
    const log = vi.spyOn(console, 'log')
    editOutside('Row 7\n', 'Row 7, in Emacs\n')
    const found = readFileSync(org, 'utf8')
    await until(() => heard.length > 0)
    expect(contentOf(s, ROW(7))).toBe('Row 7, in Emacs')
    // Aleph writes nothing back: the file is its render already.
    expect(readFileSync(org, 'utf8')).toBe(found)
    // The reload's save rendered the row and the headings above it, from the copy taken before it moved.
    expect(rowsRead(log)).toHaveLength(1)
    expect(rowsRead(log)[0]).toBeLessThan(20)
    // The copy is the file as found, and the writer's render: marked.
    expect(readFileSync(join(lastWrittenDir(present(ctxOf(s).indexDir)), 'home.org'), 'utf8')).toBe(splitWrittenMark(found).body)
    expect(marks(s)).toContain('home.org')
    // A row typed in that file saves by heading.
    updateBlock(ctxOf(s), ROW(9), 'Typed after the reload', null)
    await until(() => readFileSync(org, 'utf8').includes('Typed after the reload'))
    expect(rowsRead(log)).toHaveLength(2)
    expect(rowsRead(log)[1]).toBeLessThan(20)
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
  })

  it('a session opened after such a reload starts its save from the copy marked', async () => {
    writeFolderText(folder, PAGE)
    const first = await started()
    updateBlock(ctxOf(first), ROW(3), 'Typed in Aleph', null)
    await until(() => readFileSync(org, 'utf8').includes('Typed in Aleph'))
    first.close()
    session = null
    const second = await started()
    editOutside('Row 7\n', 'Row 7, in Emacs\n')
    await until(() => heard.length > 0)
    expect(marks(second)).toContain('home.org')
    second.close()
    session = null
    const s = await started()
    const log = vi.spyOn(console, 'log')
    updateBlock(ctxOf(s), ROW(9), 'Typed in the next session', null)
    await until(() => readFileSync(org, 'utf8').includes('Typed in the next session'))
    expect(rowsRead(log)).toHaveLength(1)
    expect(rowsRead(log)[0]).toBeLessThan(20)
    expect(readFileSync(org, 'utf8')).toContain('Row 7, in Emacs')
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
  })

  it('a reload that Aleph writes back for leaves its copy to the save that writes it', async () => {
    const s = await started()
    appendFileSync(org, '* Appended by Claude\n')
    await until(() => heard.length > 0)
    await until(() => /^\* Appended by Claude\n:PROPERTIES:\n:ID: /m.test(readFileSync(org, 'utf8')))
    // The copy is what the save wrote, marked as any save's.
    expect(readFileSync(join(lastWrittenDir(present(ctxOf(s).indexDir)), 'home.org'), 'utf8')).toBe(splitWrittenMark(readFileSync(org, 'utf8')).body)
    expect(marks(s)).toContain('home.org')
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
  })

  it('a quit right after an outside edit, its save still flying, leaves the folder holding the edit and Aleph’s write-back', async () => {
    // Every save's bytes through the thread pool: the watch's reload flies its save.
    process.env['ALEPH_SAVE_POOL_BYTES'] = '0'
    const s = await started()
    let atReload: string | null = null
    let quit = false
    onHeard = () => {
      atReload = readFileSync(org, 'utf8')
      // The quit, once the reload's own task ends and before the save lands.
      process.nextTick(() => {
        s.close()
        session = null
        quit = true
      })
    }
    appendFileSync(org, '* Appended by Claude\n')
    await until(() => quit)
    // As the reload ended the folder held the edit alone: the save was on its way.
    expect(atReload).toContain('* Appended by Claude\n')
    expect(atReload).not.toMatch(/^\* Appended by Claude\n:PROPERTIES:/m)
    const text = readFileSync(org, 'utf8')
    expect(text).toMatch(/^\* Appended by Claude\n:PROPERTIES:\n:ID: /m)
    // The next open finds the folder as its index holds it.
    onHeard = null
    const again = start()
    expect(contentsOf(again)).toContain('Appended by Claude')
    expect(readOrgFileState(ctxOf(again).db)?.dirty).toBe(false)
    expect(serializeWorkspace(ctxOf(again).db)).toBe(readFolderText(folder))
    expect(readFileSync(org, 'utf8')).toBe(text)
  })

  // EA15b part 4 (E52). An unsaved edit counts only where it reaches: a row
  // typed in home.org, and a page's heading changed outside in its Library
  // month. The month is read as Aleph last wrote it and as found, cut down
  // to the heading that differs, with no render of it from the index and no
  // merge; the save after writes the row.
  it('a row typed in one file and a heading changed outside in another, in the same second, both survive with no merge', async () => {
    const PAGE_ID = 'aa000000-0000-4000-a000-000000000003'
    writeFolderText(folder, `${ORG}** Library\n${drawer('00000000-0000-0000-0000-000000000002')}*** A page of October\n${drawer(PAGE_ID)}`)
    const month = join(folder, 'library', '2026-10.org')
    const s = await started()
    const log = vi.spyOn(console, 'log')
    updateBlock(ctxOf(s), NOTE, 'Typed in Aleph', null)
    writeFileSync(month, readFileSync(month, 'utf8').replace('A page of October', 'A page, edited in Emacs'))
    await until(() => heard.length > 0)
    expect(contentOf(s, NOTE)).toBe('Typed in Aleph')
    expect(contentOf(s, PAGE_ID)).toBe('A page, edited in Emacs')
    expect(heard[0]).toMatchObject({ changed: [PAGE_ID], headings: 1, conflicts: 0 })
    const lines = log.mock.calls.map(call => String(call[0]))
    expect(lines.filter(line => /^\[org\] read 1 changed file in part in \d+ ms: 1 of 1 headings$/.test(line))).toHaveLength(1)
    const reloaded = lines.filter(line => line.startsWith('[org] reloaded 1 file by heading '))
    expect(reloaded).toHaveLength(1)
    expect(reloaded[0]).toMatch(/\(1 of \d+ files read, 0 whole, in 1 try, /)
    expect(reloaded[0]).not.toContain('merged with an unsaved edit')
    await until(() => readFileSync(org, 'utf8').includes('* Typed in Aleph\n'))
    expect(readFileSync(month, 'utf8')).toContain('* A page, edited in Emacs\n')
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
    expect(readOrgFileState(ctxOf(s).db)?.dirty).toBe(false)
  })

  it('leaves a file changed outside alone at a quit with nothing pending; the next open loads it', () => {
    const s = start()
    editOutside('A note worth keeping', 'Edited in Emacs')
    s.close()
    session = null
    expect(readFileSync(org, 'utf8')).toContain('Edited in Emacs')
    const again = start()
    expect(contentOf(again, NOTE)).toBe('Edited in Emacs')
  })
  // 2026-11-22: `pnpm backlog` trashed a row while Aleph ran. The reload
  // took the folder's trash file in, but its record still named Aleph's last
  // write, so every trash write after it was refused as "changed outside
  // Aleph" until the next open: rows trashed in Aleph reached the index alone,
  // and the folder stopped being what a load builds.
  it('a trash file an outside writer changed is taken in, and Aleph’s next trash is written', async () => {
    const s = await started()
    const trashPath = join(folder, '.aleph', TRASH_FILE)
    // Aleph writes the trash file first, so its record names its own write.
    trashBlock(ctxOf(s), NOTE)
    await until(() => existsSync(trashPath) && readFileSync(trashPath, 'utf8').includes(NOTE))
    await sleep(300)
    const errors = vi.spyOn(console, 'error')
    // An outside writer trashes OTHER as the backlog's tool does: a load of
    // the folder, the trash, then the trash file first and the org file after.
    const scratch = mkdtempSync(join(tmpdir(), 'aleph-live-reload-outside-'))
    try {
      const db = openDatabase(scratch)
      loadFiles(db, readFolderText(folder), { zone: hostTimeZone(), trash: readFileSync(trashPath, 'utf8') })
      trashBlock({ db, requestOrgSync: () => {} }, OTHER)
      const { files, written } = renderFolder(db)
      const trash = renderTrash(db, written).text
      db.close()
      writeFileSync(trashPath, trash)
      for (const [path, text] of files) if (text !== null && text !== readFileSync(join(folder, path), 'utf8')) writeFileSync(join(folder, path), text)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
    await until(() => heard.length > 0)
    const trashed = () => ctxOf(s).db.prepare('SELECT block_id FROM trash').pluck().all() as string[]
    expect(trashed()).toContain(OTHER)
    // Aleph's own change to the Trash next: the trash file follows it.
    restoreBlock(ctxOf(s), NOTE)
    // Its entry goes (OTHER's place still names it, as the row it stood after).
    await until(() => !readFileSync(trashPath, 'utf8').includes(`:ID: ${NOTE}`))
    expect(readFileSync(trashPath, 'utf8')).toContain(`:ID: ${OTHER}`)
    expect(errors.mock.calls.map(c => String(c[0])).filter(m => m.includes('changed outside Aleph'))).toEqual([])
  }, 15_000)

  // Backlog #92. A line typed outside Aleph under a row, naming a node that lived in a field alone: the reload
  // places the node there, the Library files it, and the save after the reload writes its heading once.
  const VALUE_FILM = 'ac920000-0000-4000-a000-000000000001'
  const VALUE_TYPED = 'ac920000-0000-4000-a000-000000000002'
  const VALUE_LIST = 'ac920000-0000-4000-a000-000000000003'
  const VALUE_SUMMARY = 'ac920000-0000-4000-a000-000000000004'
  const VALUE_ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** A film
${drawer(VALUE_FILM)}**** Properties
:PROPERTIES:
:KIND: properties
:END:
***** [[id:${VALUE_SUMMARY}][summary]]
****** A slow first act
${drawer(VALUE_TYPED)}*** A list
${drawer(VALUE_LIST)}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** summary
${drawer(VALUE_SUMMARY)}`

  it('a line typed under a row naming a value’s node places the node there, and the save after the reload writes its heading once (backlog #92)', async () => {
    writeFolderText(folder, VALUE_ORG)
    const s = await started()
    const before = readFileSync(org, 'utf8')
    const end = before.indexOf(':END:\n', before.indexOf(`:ID: ${VALUE_LIST}`)) + ':END:\n'.length
    writeFileSync(org, `${before.slice(0, end)}** [[id:${VALUE_TYPED}]]\n${before.slice(end)}`)
    await until(() => heard.length > 0)
    const places = ctxOf(s).db.prepare('SELECT parent_id FROM placements WHERE block_id = ? ORDER BY parent_id').pluck().all(VALUE_TYPED)
    expect(places).toEqual(['00000000-0000-0000-0000-000000000002', VALUE_LIST])
    // The save after the reload has landed once the folder holds what the index renders.
    await until(() => serializeWorkspace(ctxOf(s).db) === readFolderText(folder))
    const text = readFolderText(folder)
    expect(text).not.toContain(`[[id:${VALUE_TYPED}]]`)
    expect([...text.matchAll(new RegExp(`^:ID: ${VALUE_TYPED}$`, 'gmu'))]).toHaveLength(1)
    expect(text).toMatch(new RegExp(`^\\*{4} \\[\\[id:${VALUE_TYPED}\\]\\[A slow first act\\]\\]$`, 'mu'))
    expect(text).toMatch(new RegExp(`^\\*{6} \\[\\[id:${VALUE_TYPED}\\]\\[A slow first act\\]\\]$`, 'mu'))
  })
})

// The written mark (backlog #1845, docs/plans/sync-order.md): a file whose mark names its text is an Aleph's write,
// whose content comes by that computer's log; one whose mark no longer does was edited outside Aleph.
describe('the written mark', () => {
  /** A save of a row typed in Aleph, marked. */
  async function saved(s: WorkspaceSession): Promise<string> {
    updateBlock(ctxOf(s), NOTE, 'Typed in Aleph', null)
    await until(() => readFileSync(org, 'utf8').includes('Typed in Aleph'))
    const { body, mark } = splitWrittenMark(readFileSync(org, 'utf8'))
    expect(mark).toBe(blobId(body))
    return body
  }

  it('a file another Aleph wrote is never read as an edit made outside', async () => {
    const s = await started()
    const body = await saved(s)
    // Another Aleph's write, which lacks a row this computer holds: the row comes by that computer's log, never by the file.
    const lacking = body.replace(/^\*+ Another note\n:PROPERTIES:\n(?::[^\n]*\n)*?:END:\n/mu, '')
    expect(lacking).not.toBe(body)
    writeFileSync(org, lacking + writtenMarkLine(blobId(lacking)))
    const end = Date.now() + 3000
    while (Date.now() < end) {
      expect(contentOf(s, OTHER)).toBe('Another note')
      await sleep(100)
    }
    // Written again from the index.
    await until(() => readFileSync(org, 'utf8').includes('Another note'), 5000)
    expect(contentOf(s, OTHER)).toBe('Another note')
    expect(heard).toHaveLength(0)
  })

  it('a file another Aleph wrote, taken in by the computer that writes the files, is named in its device file', async () => {
    // Another computer running beside this one, which writes nothing: this one keeps its own device file. Its id
    // sorts last, so it is never due the role before this one.
    const devices = join(folder, '.aleph', 'devices')
    const other = 'ffffffff-ffff-4fff-bfff-ffffffffffff'
    mkdirSync(join(devices, other), { recursive: true })
    writeFileSync(join(devices, other, 'device.json'), JSON.stringify({ name: 'Another computer', kind: 'desktop', seen: Date.now(), used: 0, writes: null }))
    const s = await started()
    await until(() => s.writesFiles(), 5000)
    const named = () => {
      const mine = readdirSync(devices).find(d => d !== other)
      if (mine === undefined || !existsSync(join(devices, mine, 'device.json'))) return undefined
      return (JSON.parse(readFileSync(join(devices, mine, 'device.json'), 'utf8')) as { writes?: { files?: Record<string, string | null> } }).writes?.files?.['home.org']
    }
    const body = await saved(s)
    await until(() => named() === blobId(body), 5000)
    // The other computer's write of the same edit arrives before this one's save: the file holds what the index
    // renders, so the save after the take writes nothing, and the take alone names it (#1845).
    const again = body.replace('Typed in Aleph', 'Typed again')
    expect(again).not.toBe(body)
    updateBlock(ctxOf(s), NOTE, 'Typed again', null)
    writeFileSync(org, again + writtenMarkLine(blobId(again)))
    await until(() => named() === blobId(again), 5000).catch(() => undefined)
    expect(named()).toBe(blobId(again))
    expect(readFileSync(org, 'utf8')).toBe(again + writtenMarkLine(blobId(again)))
    expect(heard).toHaveLength(0)
   }, 20_000)

  // Backlog #1635: the date's own file is another one, and the file typed in is written again without the second heading, so no later load meets it.
  it('a date typed in calendar.org beside its month’s file joins that day, and the file typed in lets go of it', async () => {
    mkdirSync(join(folder, 'calendar'), { recursive: true })
    const month = join(folder, 'calendar', '2026-05.org')
    writeFileSync(month, '* 2026-05-03 Sunday\n** Walked to the pier\n')
    const s = await started()
    const calendar = join(folder, 'calendar.org')
    writeFileSync(
      calendar,
      `${existsSync(calendar) ? readFileSync(calendar, 'utf8') : ''}* 2026\n** 2026-05 May\n*** 2026-05-03 Sunday\n**** Lunch at the harbour\n`,
    )
    await until(() => readFileSync(month, 'utf8').includes('Lunch at the harbour'))
    await until(() => !existsSync(calendar) || !readFileSync(calendar, 'utf8').includes('2026-05'))
    expect(contentsOf(s).filter((c) => c === '2026-05-03 Sunday' || c === '2026')).toHaveLength(2)
    const text = readFileSync(month, 'utf8')
    expect(text.match(/^\* 2026-05-03 Sunday$/gmu)).toHaveLength(1)
    expect(text.indexOf('Walked to the pier')).toBeLessThan(text.indexOf('Lunch at the harbour'))
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
  })

  it('a date typed in calendar.org while Aleph is closed joins its day at the next open', async () => {
    mkdirSync(join(folder, 'calendar'), { recursive: true })
    const month = join(folder, 'calendar', '2026-05.org')
    const calendar = join(folder, 'calendar.org')
    writeFileSync(month, '* 2026-05-03 Sunday\n** Walked to the pier\n')
    start().close()
    session = null
    writeFileSync(calendar, '* 2026\n** 2026-05 May\n*** 2026-05-03 Sunday\n**** Lunch at the harbour\n')
    const s = start()
    await until(() => readFileSync(month, 'utf8').includes('Lunch at the harbour') && !existsSync(calendar))
    expect(contentsOf(s).filter((c) => c === '2026-05-03 Sunday' || c === 'Lunch at the harbour')).toHaveLength(2)
    expect(serializeWorkspace(ctxOf(s).db)).toBe(readFolderText(folder))
  })

  it('a marked file edited outside is read by heading', async () => {
    const s = await started()
    await saved(s)
    // Emacs keeps the mark's line, which no longer names the text.
    editOutside('Another note', 'Edited in another editor')
    expect(splitWrittenMark(readFileSync(org, 'utf8')).mark).not.toBeNull()
    await until(() => heard.length > 0)
    expect(heard[0]).toMatchObject({ changed: [OTHER] })
    expect(contentOf(s, OTHER)).toBe('Edited in another editor')
  })
})
