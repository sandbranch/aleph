// A formula that reads a node's Date edited (a field Set by Date edited, read through a link) takes a time that moved
// alone (backlog #1910, `session/kept.ts`): the change set names the node in `edited` and not in `blocks`, and the
// session hands the formulas' keeper the node with `blocks`. search-time-turns.test.ts sets the pattern: a real
// session on a folder, with the window's channel mocked.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { INV1, INVOICES, WHEN } from '../../test-support/invoice-workspace.js'
import { notifyGraphChanged } from './ipc/graph-changed.js'
import { writeFolderText } from './org-sync/test-support.js'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

let root: string
let session: WorkspaceSession | null = null

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-formula-edited-'))
  const folder = join(root, 'workspace')
  mkdirSync(folder, { recursive: true })
  // The invoices' Made field, read by a formula of Invoice 1, set by Date edited instead of Block created.
  writeFolderText(folder, INVOICES.replace(':SET_BY: created', ':SET_BY: edited'))
  session = createWorkspaceSession(join(root, 'app'), 'build-1', undefined, () => {})
  session.open({ path: join(folder, 'home.org'), dir: folder, status: 'ready' })
})

afterEach(() => {
  session?.close()
  session = null
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

describe('a formula reading a node’s Date edited', () => {
  it('follows a time that moved alone', { timeout: 40_000 }, async () => {
    const ctx = session?.getCtx()
    if (ctx?.formulas === undefined) throw new Error('the session holds no formulas')
    const formulas = ctx.formulas
    const day = () => {
      const fact = formulas.fact(WHEN)
      return fact !== undefined && 'value' in fact && fact.value.kind === 'date' ? fact.value.day : null
    }
    await vi.waitFor(
      () => {
        expect(day()).not.toBeNull()
      },
      { timeout: 20_000 },
    )
    const before = day()
    // A time edited long ago, on a day other than today's or the one before.
    ctx.db.prepare('UPDATE blocks SET updated_at = ? WHERE id = ?').run(new Date(2020, 0, 15, 12, 0).getTime(), INV1)
    // The change set goes out as a service's write would send it.
    notifyGraphChanged()
    await vi.waitFor(
      () => {
        expect(day()).toBe('2020-01-15')
      },
      { timeout: 10_000 },
    )
    expect(before).not.toBe('2020-01-15')
  })
})
