// The versions the open's job makes (macedotavares/aleph-backlog#1322,
// docs/plans/first-version-at-a-million.md): the job ends by closing History,
// so its versions hold the process, and each is kept and names what it
// changed when git can't answer every text of the folder in one call. The cap
// stands in for a million blocks, where two Library months before and after
// pass git's 512 MB (E120).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HOME_BLOCK_ID as HOME, LIBRARY_BLOCK_ID as LIBRARY, ROOT_BLOCK_ID as ROOT } from '@aleph/org'
import { hostTimeZone, present } from '@aleph/shared'
import { createGit } from './history/git.js'
import { HISTORY_REPO } from './history/workspace-history.js'
import { runOpenJob } from './open-job.js'
import { writeFolderText } from './org-sync/test-support.js'
import { GIT } from '../../test-support/session-waits.js'

const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-01-05 Mon 09:00]\n:END:\n`
const page = (month: number, n: number) => `ab000000-0000-4000-a00${month}-${String(n).padStart(12, '0')}`
/** Two Library months of 300 pages, some 600 KB each. */
const months = [1, 2]
  .flatMap((month) =>
    Array.from(
      { length: 300 },
      (_, n) => `*** Page ${month}.${n} ${'with a long title '.repeat(110)}\n${drawer(page(month, n)).replace('2026-01', `2026-0${month}`)}`,
    ),
  )
  .join('')
const ORG = `* Root\n${drawer(ROOT)}** Home\n${drawer(HOME)}** Library\n${drawer(LIBRARY)}${months}`
const MONTHS = ['library/2026-01.org', 'library/2026-02.org']
/** Above each month's text, below the two together. */
const CAP = 1024 * 1024

let root: string
let folder: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-open-job-'))
  folder = join(root, 'workspace')
  mkdirSync(folder, { recursive: true })
  writeFolderText(folder, ORG)
})
afterEach(() => {
  delete process.env['ALEPH_GIT_MAX_OUTPUT']
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

const open = () => runOpenJob({ kind: 'open', dir: join(root, 'app'), folder, zone: hostTimeZone(), build: 'b1', gitPath: GIT, rebuild: true }, () => {})
const git = () => createGit(GIT, join(root, 'app', HISTORY_REPO))
const versions = () => Number(git().runSync(['rev-list', '--count', 'main']))
const last = () => git().runSync(['log', '-1', '--format=%B', 'main'])
const named = () => /^Blocks: (.*)$/m.exec(last())?.[1]?.split(' ').sort()
const edit = (path: string, from: string, to: string) => {
  const file = join(folder, path)
  const text = readFileSync(file, 'utf8')
  expect(text).toContain(from)
  writeFileSync(file, text.replace(from, to))
}

describe("the versions of the open's job", () => {
  it('a first open keeps what it wrote as a version, with texts git cannot answer in one call', () => {
    // Drawers in an order Aleph does not write: the open rewrites both months.
    for (const path of MONTHS) {
      const file = join(folder, path)
      writeFileSync(file, readFileSync(file, 'utf8').replaceAll(/^(:ID: .*\n)(:CREATED: .*\n)/gmu, '$2$1'))
    }
    const errors = vi.spyOn(console, 'error')
    process.env['ALEPH_GIT_MAX_OUTPUT'] = String(CAP)
    open()
    delete process.env['ALEPH_GIT_MAX_OUTPUT']
    expect(errors.mock.calls.filter((call) => String(call[0]).startsWith('[history]'))).toEqual([])
    expect(versions()).toBe(2)
    expect(last()).toContain('Writer: aleph')
    expect(named()).toEqual(expect.arrayContaining([page(1, 7), page(2, 9)]))
    for (const path of MONTHS) expect(git().runSync(['cat-file', 'blob', `main:${path}`])).toBe(readFileSync(join(folder, path), 'utf8'))
  }, 60_000)

  it('files changed outside before a rebuild are a version that names their blocks', () => {
    open()
    const before = versions()
    edit(present(MONTHS[0]), 'Page 1.7 ', 'Page 1.7, edited ')
    edit(present(MONTHS[1]), 'Page 2.9 ', 'Page 2.9, edited ')
    const errors = vi.spyOn(console, 'error')
    process.env['ALEPH_GIT_MAX_OUTPUT'] = String(CAP)
    open()
    delete process.env['ALEPH_GIT_MAX_OUTPUT']
    expect(errors.mock.calls.filter((call) => String(call[0]).startsWith('[history]'))).toEqual([])
    expect(versions()).toBe(before + 1)
    expect(named()).toEqual([page(1, 7), page(2, 9)])
    for (const path of MONTHS) expect(git().runSync(['cat-file', 'blob', `main:${path}`])).toBe(readFileSync(join(folder, path), 'utf8'))
  }, 60_000)
})
