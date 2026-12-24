// The backlog script (`pnpm backlog`) on a folder whose files Aleph marked as it saved them (#1845,
// docs/plans/sync-order.md): it reads the text without the mark, and what it writes carries none, so a
// running Aleph reads its write as an edit made outside. Every folder here is a temporary one.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { splitWrittenMark, writtenMarkLine } from '@aleph/org'
import { renderFolder } from '../electron/main/org-sync/sync.js'
import { writeFolderText } from '../electron/main/org-sync/test-support.js'
import { blobId } from '../electron/main/org-file-state.js'
import { readFiles, withIndex } from './backlog.js'

const NOTE = 'aa000000-0000-4000-a000-000000000001'
const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-10-05 Mon 09:00]\n:END:\n`
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** A note worth keeping
${drawer(NOTE)}*** Another note
${drawer('aa000000-0000-4000-a000-000000000002')}`

let folder: string
/** Each org file as Aleph wrote it, its mark included. */
let marked: Map<string, string>

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'aleph-backlog-script-'))
  writeFolderText(folder, ORG)
  // The files as Aleph renders them, each ending with the mark a session's save gives it.
  const files = withIndex(readFiles(folder), ({ db }) => renderFolder(db).files)
  marked = new Map([...files].map(([path, text]) => [path, text + writtenMarkLine(blobId(text))]))
  for (const [path, text] of marked) {
    mkdirSync(dirname(join(folder, path)), { recursive: true })
    writeFileSync(join(folder, path), text)
  }
})

afterEach(() => {
  rmSync(folder, { recursive: true, force: true })
})

describe('the backlog script on a folder Aleph marked', () => {
  it('loads it, reading each file without its mark', () => {
    const files = readFiles(folder)
    expect([...files.org.values()].every((text) => splitWrittenMark(text).mark === null)).toBe(true)
    const rows = withIndex(files, ({ db }) => db.prepare('SELECT content FROM blocks').pluck().all() as string[])
    expect(rows).toContain('A note worth keeping')
  })

  it('writes the files it changes with no mark, and leaves the others as Aleph wrote them', () => {
    const ops = JSON.stringify([{ op: 'text', id: NOTE, text: 'Renamed by the script' }])
    execFileSync(
      join(import.meta.dirname, '..', 'node_modules', '.bin', 'tsx'),
      [join(import.meta.dirname, 'backlog.ts'), 'apply', ops, '--workspace', folder],
      {
        env: { ...process.env, ALEPH_WORKSPACE: '' },
        stdio: 'pipe',
        timeout: 60_000,
      },
    )
    const home = readFileSync(join(folder, 'home.org'), 'utf8')
    expect(home).toContain('Renamed by the script')
    expect(splitWrittenMark(home).mark).toBeNull()
    const others = [...marked].filter(([path]) => path !== 'home.org')
    expect(others.length).toBeGreaterThan(0)
    expect(others.map(([path]) => readFileSync(join(folder, path), 'utf8'))).toEqual(others.map(([, text]) => text))
  }, 60_000)
})
