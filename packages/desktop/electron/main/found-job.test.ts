// The files changed outside Aleph as the jobs process reads them (EA15b part 4).

// The git is the one the app ships, from dugite's download, as
// `history/version-scan.test.ts` runs it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readInPart, writtenMarkLine } from '@aleph/org'
import { runFoundJob, type FoundJob } from './found-job.js'
import { createGit } from './history/git.js'
import { blobId } from './org-file-state.js'
import { GIT } from '../../test-support/session-waits.js'
import { readEverything, refuseReads } from '../../test-support/unreadable-files.js'
import { present } from '@aleph/shared'

// A file whose reads fail for any user (`unreadable-files.ts`), for the unread case (#1345).
vi.mock('node:fs', async (original) =>
  (await import('../../test-support/unreadable-files.js')).withUnreadable(await original<typeof import('node:fs')>()),
)

const row = (stars: number, id: string, text: string) => `${'*'.repeat(stars)} ${text}\n:PROPERTIES:\n:ID: ${id}\n:END:\n`
const month = (pages: number) => Array.from({ length: pages }, (_, i) => row(1, `p${i}`, `Page ${i}`) + row(2, `p${i}-a`, `a row of ${i}`)).join('')

let root: string
let job: FoundJob

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-found-'))
  for (const dir of ['folder/library', 'copies/library']) mkdirSync(join(root, dir), { recursive: true })
  job = { kind: 'found', folder: join(root, 'folder'), copies: join(root, 'copies'), staging: join(root, 'staging'), label: 'f1', files: [], history: null }
})

afterEach(() => {
  readEverything()
  rmSync(root, { recursive: true, force: true })
})

const put = (path: string, was: string | null, is: string | null) => {
  if (was !== null) writeFileSync(join(root, 'copies', path), was)
  if (is !== null) writeFileSync(join(root, 'folder', path), is)
}

describe('the files changed outside Aleph, read for a reload', () => {
  it('answers a file only touched with its record, and one gone as gone', () => {
    const text = month(3)
    put('library/2026-10.org', text, text)
    const found = runFoundJob({ ...job, files: [{ path: 'library/2026-10.org', blob: blobId(text), inPart: true }, { path: 'library/2026-09.org', blob: 'x', inPart: true }] })
    expect(found.map(f => f.state)).toEqual(['same', 'gone'])
    expect(found[0]).toMatchObject({ record: { blob: blobId(text), size: Buffer.byteLength(text) } })
  })

  // #1345: only a missing file is gone. A read that fails otherwise answers unread, with its code.
  it('answers a recorded file it can’t read as unread with the read’s code, and one removed as gone', () => {
    const text = month(3)
    put('library/2026-10.org', text, text)
    put('library/2026-09.org', text, text)
    refuseReads(join(root, 'folder', 'library/2026-10.org'), 'EIO')
    rmSync(join(root, 'folder', 'library/2026-09.org'))
    const found = runFoundJob({
      ...job,
      files: [
        { path: 'library/2026-10.org', blob: 'x', inPart: true },
        { path: 'library/2026-09.org', blob: 'x', inPart: true },
      ],
    })
    expect(found).toEqual([
      { path: 'library/2026-10.org', state: 'unread', code: 'EIO' },
      { path: 'library/2026-09.org', state: 'gone' },
    ])
  })

  it('cuts a changed file against Aleph’s copy, stages its bytes, and keeps no text', () => {
    const was = month(40)
    const is = was.replace('a row of 17', 'a row of 17 — edited')
    put('library/2026-10.org', was, is)
    const [found] = runFoundJob({ ...job, files: [{ path: 'library/2026-10.org', blob: blobId(was), inPart: true }] })
    if (found?.state !== 'found') throw new Error('not found')
    expect(found.record.blob).toBe(blobId(is))
    expect(found.ended).toBe(true)
    expect(found.part).toEqual(readInPart(was, is))
    expect(present(found.part).kept).toEqual({ before: 2, after: 2 })
    expect(found.text).toBeNull()
    expect(readFileSync(present(found.copy), 'utf8')).toBe(is)
    expect(found.stored).toBe(false)
  })

  it('reads whole a file with no copy, or one never read in part, and says when its last line is unfinished', () => {
    const is = `${month(2)}* A line still being wri`
    put('tags.org', month(2), is)
    put('library/2026-11.org', null, is)
    const found = runFoundJob({ ...job, files: [{ path: 'tags.org', blob: 'x', inPart: false }, { path: 'library/2026-11.org', blob: null, inPart: true }] })
    expect(found.map(f => (f.state === 'found' ? [f.part, f.ended] : null))).toEqual([[null, false], [null, false]])
  })

  it('keeps the texts and stages nothing in the session’s own process', () => {
    const was = month(4)
    const is = was.replace('Page 2', 'Page two')
    put('library/2026-10.org', was, is)
    const [found] = runFoundJob({ ...job, here: true, files: [{ path: 'library/2026-10.org', blob: blobId(was), inPart: true }] })
    expect(found).toMatchObject({ state: 'found', text: is, base: was, copy: null })
  })

  it('stores the text found in History’s repository, under its blob', () => {
    const repo = join(root, 'history.git')
    const git = createGit(GIT, repo)
    git.runSync(['init', '--bare', '--quiet', '--template=', '--initial-branch=main'])
    const was = month(4)
    const is = was.replace('Page 2', 'Page two')
    put('library/2026-10.org', was, is)
    const [found] = runFoundJob({ ...job, history: { gitPath: GIT, repo }, files: [{ path: 'library/2026-10.org', blob: blobId(was), inPart: true }] })
    if (found?.state !== 'found') throw new Error('not found')
    expect(found.stored).toBe(true)
    expect(git.runSync(['cat-file', 'blob', found.record.blob])).toBe(is)
  })

  it('gives bytes that are no UTF-8 the blob of the text they read as, and stages that text', () => {
    const was = month(2)
    // A byte no UTF-8 text holds, after the first page's name.
    const bytes = Buffer.concat([Buffer.from('* Page 0', 'utf8'), Buffer.from([0xff]), Buffer.from(was.slice('* Page 0'.length), 'utf8')])
    writeFileSync(join(root, 'copies', 'library/2026-10.org'), was)
    writeFileSync(join(root, 'folder', 'library/2026-10.org'), bytes)
    const [found] = runFoundJob({ ...job, files: [{ path: 'library/2026-10.org', blob: blobId(was), inPart: true }] })
    if (found?.state !== 'found') throw new Error('not found')
    const text = bytes.toString('utf8')
    expect(found.record.blob).toBe(blobId(text))
    expect(readFileSync(present(found.copy), 'utf8')).toBe(text)
    // Read again against that blob, it is no change.
    const again = runFoundJob({ ...job, label: 'f2', files: [{ path: 'library/2026-10.org', blob: blobId(text), inPart: true }] })
    expect(again.map(f => f.state)).toEqual(['same'])
  })
})

describe("a file's written mark, taken off as the jobs process reads it (#1845)", () => {
  const MONTH = 'library/2026-10.org'
  const marked = (text: string) => text + writtenMarkLine(blobId(text))

  it('reads as the text without it: its blob, its cut, its text in hand and its staged copy, which holds no mark', () => {
    const was = month(4)
    const is = was.replace('Page 2', 'Page two')
    put(MONTH, was, marked(is))
    const [found] = runFoundJob({ ...job, files: [{ path: MONTH, blob: blobId(was), inPart: true }] })
    if (found?.state !== 'found') throw new Error('not found')
    expect(found.record.blob).toBe(blobId(is))
    expect(found.part).toEqual(readInPart(was, is, { window: true }))
    expect(readFileSync(present(found.copy), 'utf8')).toBe(is)
    const [here] = runFoundJob({ ...job, label: 'f2', here: true, files: [{ path: MONTH, blob: blobId(was), inPart: true }] })
    expect(here).toMatchObject({ state: 'found', text: is, base: was, copy: null })
  })

  it('is no change where the file only gained a mark that names its text', () => {
    const text = month(3)
    put(MONTH, text, marked(text))
    const found = runFoundJob({ ...job, files: [{ path: MONTH, blob: blobId(text), inPart: true }] })
    expect(found).toEqual([{ path: MONTH, state: 'same', record: { blob: blobId(text), size: Buffer.byteLength(marked(text)), mtimeMs: expect.any(Number) as number } }])
  })

  it('says a changed file is a write of Aleph’s where its mark names its text', () => {
    const was = month(3)
    const is = was.replace('Page 1', 'Page one')
    put(MONTH, was, marked(is))
    const [found] = runFoundJob({ ...job, files: [{ path: MONTH, blob: blobId(was), inPart: true }] })
    expect(found).toMatchObject({ state: 'found', mark: { base: blobId(is), valid: true } })
  })

  it('says a marked file edited after was edited outside Aleph, from the version its mark names', () => {
    const was = month(3)
    const is = was.replace('Page 1', 'Page one')
    put(MONTH, was, `${marked(is)}* Added in Emacs\n`)
    const [found] = runFoundJob({ ...job, files: [{ path: MONTH, blob: blobId(was), inPart: true }] })
    if (found?.state !== 'found') throw new Error('not found')
    expect(found.record.blob).toBe(blobId(`${is}* Added in Emacs\n`))
    expect(found.mark).toEqual({ base: blobId(is), valid: false })
    expect(readFileSync(present(found.copy), 'utf8')).toBe(`${is}* Added in Emacs\n`)
  })
})
