// What the open drops reaches the shared record (backlog #114,
// docs/plans/open-drops-reach-the-record.md): a block the files leave out,
// which an open that keeps the index drops (`compactUnwritten`), goes from
// the record between computers too, its trash row with it, so a computer
// that joins the record later doesn't bring it back.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { present } from '@aleph/shared'
import { WorkspaceDocument } from './document/document.js'
import { DOCUMENT_DB, BucketStore } from './document/store.js'
import { documentState } from './document/test-support.js'
import { writeFolderText } from './org-sync/test-support.js'
import { createBlock, updateBlock } from './services/block-edits.js'
import { positionAfterLast } from './services/positions.js'
import { trashBlock } from './services/trash.js'
import { workspaceIndexDir } from './workspace-index.js'
import { createWorkspaceSession } from './workspace-session.js'
import { removed } from '../../test-support/reload-harness.js'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const HOME = '00000000-0000-0000-0000-000000000008'
const NOTE = 'aa000000-0000-4000-a000-000000000001'
const ANOTHER = 'aa000000-0000-4000-a000-000000000002'
const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-10-05 Mon 09:00]\n:END:\n`
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer(HOME)}*** A note worth keeping
${drawer(NOTE)}*** Another note
${drawer(ANOTHER)}`

let root: string
let folder: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-open-drops-'))
  folder = join(root, 'workspace')
  mkdirSync(folder, { recursive: true })
  writeFolderText(folder, ORG)
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

const turn = () => new Promise<void>((resolve) => setImmediate(resolve))
const status = () => ({ path: join(folder, 'home.org'), dir: folder, status: 'ready' as const })

/** The record as the document's store holds it, read with no session open. */
function record(): ReturnType<typeof documentState> {
  const store = new BucketStore(join(workspaceIndexDir(join(root, 'app'), folder), DOCUMENT_DB), 5n)
  try {
    return documentState(store)
  } finally {
    store.close()
  }
}

describe('what the open drops (#114)', () => {
  it('goes from the record between computers, its trash row with it', async () => {
    const opened = vi.spyOn(WorkspaceDocument.prototype, 'open')
    // A row trashed and then emptied, as an empty row was trashed before
    // 2026-12-01: the Trash never shows it, so the files leave it out.
    const first = createWorkspaceSession(join(root, 'app'), 'build-1')
    first.open(status())
    // The document's seed, in ticks of its own.
    const doc = opened.mock.contexts[0] as WorkspaceDocument
    for (let i = 0; i < 20_000 && doc.store.meta('seeded') !== '1'; i++) await turn()
    const ctx = present(first.getCtx())
    const row = createBlock(ctx, 'Soon empty', null, HOME, positionAfterLast(ctx.db, HOME)).block.id
    trashBlock(ctx, row)
    updateBlock(ctx, row, '', null)
    first.close()
    expect(record().blocks[row]).toBeDefined()
    expect(record().settings['trash']?.[row]).toBeDefined()

    // The next open keeps the index and drops the row.
    const second = createWorkspaceSession(join(root, 'app'), 'build-1')
    second.open(status())
    expect(present(second.getCtx()).db.prepare('SELECT 1 FROM blocks WHERE id = ?').get(row)).toBeUndefined()
    second.close()
    expect(record().blocks[row]).toBeUndefined()
    expect(record().settings['trash']?.[row]).toBeUndefined()
    for (const list of Object.values(record().lists)) expect(list.map((e) => e.b)).not.toContain(row)
  })

  it('a heading deleted outside Aleph while it was closed goes from the record at the next rebuild (#2031)', async () => {
    const opened = vi.spyOn(WorkspaceDocument.prototype, 'open')
    const first = createWorkspaceSession(join(root, 'app'), 'build-1')
    first.open(status())
    const doc = opened.mock.contexts[0] as WorkspaceDocument
    for (let i = 0; i < 20_000 && doc.store.meta('seeded') !== '1'; i++) await turn()
    first.close()
    expect(record().blocks[ANOTHER]).toBeDefined()

    // Deleted in another editor, then an open that builds the index again.
    const home = join(folder, 'home.org')
    writeFileSync(home, removed(ANOTHER)({ text: readFileSync(home, 'utf8'), trash: '' }).text)
    const second = createWorkspaceSession(join(root, 'app'), 'build-1')
    second.open(status(), { rebuild: true })
    second.close()
    expect(record().blocks[ANOTHER]).toBeUndefined()
    expect(record().blocks[NOTE]).toBeDefined()
  })

  it('a row taken out of its file while Aleph was closed goes from the record too', async () => {
    const opened = vi.spyOn(WorkspaceDocument.prototype, 'open')
    const first = createWorkspaceSession(join(root, 'app'), 'build-1')
    first.open(status())
    const doc = opened.mock.contexts[0] as WorkspaceDocument
    for (let i = 0; i < 20_000 && doc.store.meta('seeded') !== '1'; i++) await turn()
    first.close()
    expect(record().blocks[NOTE]).toBeDefined()

    // Taken out in another editor: the open reads the file again by heading.
    const home = join(folder, 'home.org')
    const text = readFileSync(home, 'utf8')
    expect(text).toContain('A note worth keeping')
    writeFileSync(home, text.replace(/\*+ A note worth keeping\n:PROPERTIES:\n(?:.*\n)*?:END:\n/, ''))
    expect(readFileSync(home, 'utf8')).not.toContain('A note worth keeping')
    const second = createWorkspaceSession(join(root, 'app'), 'build-1')
    second.open(status())
    expect(present(second.getCtx()).db.prepare('SELECT 1 FROM blocks WHERE id = ?').get(NOTE)).toBeUndefined()
    second.close()
    expect(record().blocks[NOTE]).toBeUndefined()
    for (const list of Object.values(record().lists)) expect(list.map((e) => e.b)).not.toContain(NOTE)
  })
})
