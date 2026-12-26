// A value's node its field stops holding, and the shared record (backlog
// #2016). A node made for a field's value has no place: the files write it
// under its holder's field, and nowhere once no field holds it. A removal
// that leaves it holding nothing else (an empty value left, an undo's
// removal, a node made for a pick to land on) keeps it in the index for the
// session's undo. The open that keeps the index kept it too, read as a stub
// a link names, and so did the record; a rebuild then built the index
// without it, and the record kept it alone. 63 records on copies of a real
// workspace were in no file, no trash and no index that way.
//
// The gestures (`test-support/values-left.ts`) run in one session, which
// saves as it closes. The next session opens the index as kept, or rebuilds
// it, and closes. After it, a node the files write nowhere is in neither the
// index nor the record, and one that went to the Trash is in both.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { present } from '@aleph/shared'
import { WorkspaceDocument } from './document/document.js'
import { DOCUMENT_DB, BucketStore } from './document/store.js'
import { documentState } from './document/test-support.js'
import { writeFolderText } from './org-sync/test-support.js'
import type { Ctx } from './services/context.js'
import { workspaceIndexDir } from './workspace-index.js'
import { createWorkspaceSession } from './workspace-session.js'
import { VALUE_GESTURES } from '../../test-support/values-left.js'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const PERSON = 'ab000000-0000-4000-a000-000000000001'
const DIRECTOR = 'ab000000-0000-4000-a000-000000000002'
/** The row whose director field gesture `n` acts on. */
const holder = (n: number) => `ab100000-0000-4000-a000-${String(n).padStart(12, '0')}`
const drawer = (id: string, extra = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-10-05 Mon 09:00]\n${extra}:END:\n`

const ORG =
  `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}` +
  `** Home\n${drawer('00000000-0000-0000-0000-000000000008')}` +
  `*** Ana\n${drawer(PERSON)}` +
  VALUE_GESTURES.map((_, n) => `*** A film ${String(n)}\n${drawer(holder(n))}`).join('') +
  `** Properties\n${drawer('00000000-0000-0000-0000-000000000005')}` +
  `*** director\n${drawer(DIRECTOR, ':TYPE: free\n:MULTI: false\n')}`

let root: string
let folder: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-values-left-'))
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

/** Every gesture in one session, its document seeded first, and the session closed: the node each took out of its field. */
async function gesturesRun(): Promise<string[]> {
  const opened = vi.spyOn(WorkspaceDocument.prototype, 'open')
  const first = createWorkspaceSession(join(root, 'app'), 'build-1')
  first.open(status())
  const doc = opened.mock.contexts[0] as WorkspaceDocument
  for (let i = 0; i < 20_000 && doc.store.meta('seeded') !== '1'; i++) await turn()
  const ctx = present(first.getCtx())
  const nodes = VALUE_GESTURES.map(({ run }, n) => run(ctx, { row: holder(n), field: DIRECTOR, picked: PERSON }))
  first.close()
  return nodes
}

/** Where each gesture's node stands in the index: whether it holds it, and its trash. Read before the session closes. */
function inIndex(nodes: readonly string[], db: Ctx['db']): Array<{ index: boolean; trash: boolean }> {
  return nodes.map((node) => ({
    index: db.prepare('SELECT 1 FROM blocks WHERE id = ?').get(node) !== undefined,
    trash: db.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(node) !== undefined,
  }))
}

/** Where each gesture's node stands after the next session: in the index and its trash, read before it closed, and in the record and its trash. */
function standing(nodes: readonly string[], index: ReadonlyArray<{ index: boolean; trash: boolean }>): Record<string, Record<string, boolean>> {
  const kept = record()
  return Object.fromEntries(
    VALUE_GESTURES.map(({ what }, n) => {
      const node = present(nodes[n])
      return [what, { ...present(index[n]), record: kept.blocks[node] !== undefined, recordTrash: kept.settings['trash']?.[node] !== undefined }]
    }),
  )
}

/** Where each node should stand: in the Trash, the index and the record, or in none. */
const expected = () =>
  Object.fromEntries(VALUE_GESTURES.map(({ what, trashed }) => [what, { index: trashed, trash: trashed, record: trashed, recordTrash: trashed }]))

/** The next session, opened as `request` asks and closed: where each node stands in its index as it closes. */
function nextSession(nodes: readonly string[], request: { rebuild?: boolean }): Array<{ index: boolean; trash: boolean }> {
  const second = createWorkspaceSession(join(root, 'app'), 'build-1')
  second.open(status(), request)
  const index = inIndex(nodes, present(second.getCtx()).db)
  second.close()
  return index
}

describe("a value's node its field stops holding, after the next open (#2016)", () => {
  it('an open that keeps the index leaves it in the Trash, or in neither the index nor the record', async () => {
    const nodes = await gesturesRun()
    expect(standing(nodes, nextSession(nodes, {}))).toEqual(expected())
  }, 120_000)

  it('a rebuild leaves it in the Trash, or in neither the index nor the record', async () => {
    const nodes = await gesturesRun()
    expect(standing(nodes, nextSession(nodes, { rebuild: true }))).toEqual(expected())
  }, 120_000)
})
