// A folder that holds its first read at launch (backlog #34): the read is
// made off the main thread, the window's status says opening meanwhile with
// no folder handed to what would read it, and the workspace opens on the
// answer unless another was opened first.

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WorkspaceStatus } from '@aleph/shared'
import { answeredWithin, folderAnswer } from './folder-answer.js'
import { writeFolderText } from './org-sync/test-support.js'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-10-05 Mon 09:00]\n:END:\n`
const ORG = `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer('00000000-0000-0000-0000-000000000008')}`

let root: string
let session: WorkspaceSession
const heard: WorkspaceStatus[] = []

const folder = (name: string): string => {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  writeFolderText(dir, ORG)
  return dir
}
const ready = (dir: string): WorkspaceStatus => ({ path: join(dir, 'home.org'), dir, status: 'ready' })

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-folder-answer-'))
  heard.length = 0
  const unset = undefined
  session = createWorkspaceSession(
    join(root, 'app'),
    'build-1',
    () => null,
    unset,
    unset,
    null,
    unset,
    unset,
    unset,
    unset,
    unset,
    unset,
    unset,
    (s) => {
      heard.push(s)
    },
  )
})

afterEach(() => {
  session.close()
  rmSync(root, { recursive: true, force: true })
})

it('a folder that reads answers, and so does one that is gone', async () => {
  expect(await answeredWithin(folderAnswer(folder('notes')), 5000)).toBe(true)
  expect(await answeredWithin(folderAnswer(join(root, 'nowhere')), 5000)).toBe(true)
})

it('a folder holding its read has not answered in time', async () => {
  // A read that waits, as a pipe with no writer makes a real one do in e2e/startup-screens.spec.ts.
  const held = new Promise<void>(() => {})
  expect(await answeredWithin(held, 50)).toBe(false)
})

it('the window hears opening, with no folder to read, and the workspace opens on the answer', async () => {
  const dir = folder('notes')
  let answered = () => {}
  const answer = new Promise<void>((resolve) => {
    answered = resolve
  })
  session.openOnceAnswered(dir, answer, () => ready(dir))
  expect(session.getStatus()).toMatchObject({ dir, status: 'opening' })
  expect(session.getFolder()).toBeNull()
  answered()
  await vi.waitFor(() => {
    expect(heard.at(-1)).toMatchObject({ dir, status: 'ready' })
  })
  expect(session.getFolder()).toBe(dir)
  expect(session.getCtx()).not.toBeNull()
})

it('another workspace opened meanwhile stays open when the first folder answers', async () => {
  const other = folder('other')
  let answered = () => {}
  const answer = new Promise<void>((resolve) => {
    answered = resolve
  })
  const next = vi.fn(() => ready(folder('notes')))
  session.openOnceAnswered(join(root, 'notes'), answer, next)
  session.open(ready(other))
  answered()
  await new Promise((r) => setTimeout(r, 20))
  expect(next).not.toHaveBeenCalled()
  expect(session.getStatus()).toMatchObject({ dir: other, status: 'ready' })
})

it('an open that fails after the answer says the workspace is unreadable', async () => {
  const dir = folder('notes')
  session.openOnceAnswered(dir, Promise.resolve(), () => {
    throw new Error('no such luck')
  })
  await vi.waitFor(() => {
    expect(heard.at(-1)).toMatchObject({ dir, status: 'unreadable' })
  })
})
