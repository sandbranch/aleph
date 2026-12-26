import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeRemoval, publicKeyOf } from '@aleph/identity'
import { FILE_LIMIT, fileAt, readFileAt, writeNew, writeOver } from './folder-file'
import { seedOfText } from './test-support'

// The identity folder's own reader and writer (docs/plans/n1-review2-fixes.md,
// section 4.1, findings 6 and 7): a link, a pipe, a device or a file too large
// at a document's path is never read, and a write never leaves the folder.

const PERSON_SEED = seedOfText('aleph test person 1')
const PERSON = publicKeyOf(PERSON_SEED)
const DEVICE = publicKeyOf(seedOfText('aleph test device 1'))
const T0 = Date.parse('2026-12-23T10:00:00Z')
const REMOVAL_TEXT = `${JSON.stringify(makeRemoval(PERSON_SEED, DEVICE, T0), null, 2)}\n`

const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A workspace folder and, beside it, a folder outside the workspace a planted link can point at. */
function places(): { ws: string; root: string; outside: string } {
  const top = mkdtempSync(join(tmpdir(), 'aleph-identity-file-'))
  roots.push(top)
  const ws = join(top, 'workspace')
  const outside = join(top, 'outside')
  mkdirSync(join(ws, '.aleph'), { recursive: true })
  mkdirSync(outside)
  return { ws, root: join(ws, '.aleph', 'identity'), outside }
}

const removalPath = (root: string): string => join(root, PERSON, 'removals', `${DEVICE}.json`)

describe('the identity folder’s reader', () => {
  it('reads a plain file that holds a document, with the stamp of the file it read', () => {
    const { root } = places()
    const path = removalPath(root)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, REMOVAL_TEXT)
    const at = fileAt(path)
    expect(at).toMatchObject({ kind: 'file', noBlocks: false })
    expect(readFileAt(path)).toEqual({ stamp: at.kind === 'file' ? at.stamp : '', text: REMOVAL_TEXT })
  })

  it('never opens a link at a document’s path, even to a file that holds a valid document', () => {
    const { root, outside } = places()
    const target = join(outside, 'removal.json')
    writeFileSync(target, REMOVAL_TEXT)
    const path = removalPath(root)
    mkdirSync(join(path, '..'), { recursive: true })
    symlinkSync(target, path)
    expect(fileAt(path).kind).toBe('other')
    expect(readFileAt(path)).toBeNull()
  })

  it('answers a link to /dev/zero as nothing', () => {
    const { root } = places()
    const path = removalPath(root)
    mkdirSync(join(path, '..'), { recursive: true })
    symlinkSync('/dev/zero', path)
    expect(readFileAt(path)).toBeNull()
  })

  it.skipIf(process.platform === 'win32')('answers a FIFO at a document’s path in under a second', () => {
    const { root } = places()
    const path = removalPath(root)
    mkdirSync(join(path, '..'), { recursive: true })
    execFileSync('/usr/bin/mkfifo', [path])
    const started = performance.now()
    expect(fileAt(path).kind).toBe('other')
    expect(readFileAt(path)).toBeNull()
    expect(performance.now() - started).toBeLessThan(1000)
  })

  it(`answers a file over ${FILE_LIMIT} bytes as nothing, and one at the limit with its text`, () => {
    const { root } = places()
    const path = removalPath(root)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, ' '.repeat(1024 * 1024))
    expect(fileAt(path).kind).toBe('other')
    expect(readFileAt(path)).toBeNull()
    writeFileSync(path, ' '.repeat(FILE_LIMIT))
    expect(readFileAt(path)?.text).toHaveLength(FILE_LIMIT)
  })

  // iCloud's `.<name>.icloud` (macOS 13), and Nextcloud's `<name>.nextcloud` (#1942).
  for (const [service, placeholder, code] of [
    ['iCloud', `.${DEVICE}.json.icloud`, 'CLOUD_ONLY'],
    ['Nextcloud', `${DEVICE}.json.nextcloud`, 'NEXTCLOUD_ONLY'],
  ] as const) {
    it(`answers an absent file as missing, and ${service}’s placeholder beside it as a placeholder with ${code}`, () => {
      const { root } = places()
      const path = removalPath(root)
      expect(fileAt(path)).toEqual({ kind: 'missing' })
      mkdirSync(join(path, '..'), { recursive: true })
      writeFileSync(join(path, '..', placeholder), ' ')
      expect(fileAt(path)).toMatchObject({ kind: 'placeholder', code })
      expect(readFileAt(path)).toBeNull()
    })
  }
})

describe('the identity folder’s writer', () => {
  it('writes into honest folders, making each level, and answers a file already there as exists', () => {
    const { root } = places()
    const path = removalPath(root)
    expect(writeNew(root, path, REMOVAL_TEXT)).toBe('written')
    expect(readFileSync(path, 'utf8')).toBe(REMOVAL_TEXT)
    expect(writeNew(root, path, 'other')).toBe('exists')
    expect(writeOver(root, path, 'over')).toBe('written')
    expect(readFileSync(path, 'utf8')).toBe('over')
    expect(readdirSync(join(path, '..'))).toEqual([`${DEVICE}.json`])
  })

  it('never writes through a link planted at the staged name it used before', () => {
    const { root, outside } = places()
    const path = removalPath(root)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, '{ "not": "a removal" }')
    const target = join(outside, 'kept.txt')
    writeFileSync(target, 'kept')
    symlinkSync(target, `${path}.${process.pid}.writing`)
    expect(writeOver(root, path, REMOVAL_TEXT)).toBe('written')
    expect(readFileSync(target, 'utf8')).toBe('kept')
    expect(readFileSync(path, 'utf8')).toBe(REMOVAL_TEXT)
  })

  it('replaces a link at the path itself, and leaves its target as it was', () => {
    const { root, outside } = places()
    const path = removalPath(root)
    mkdirSync(join(path, '..'), { recursive: true })
    const target = join(outside, 'kept.txt')
    writeFileSync(target, 'kept')
    symlinkSync(target, path)
    expect(writeNew(root, path, REMOVAL_TEXT)).toBe('exists')
    expect(writeOver(root, path, REMOVAL_TEXT)).toBe('written')
    expect(readFileSync(target, 'utf8')).toBe('kept')
    expect(fileAt(path).kind).toBe('file')
  })

  for (const level of ['person', 'removals', 'identity'] as const) {
    it(`writes nothing when the ${level} folder is a link to a folder outside the workspace`, () => {
      const { ws, root, outside } = places()
      const link = { identity: root, person: join(root, PERSON), removals: join(root, PERSON, 'removals') }[level]
      mkdirSync(join(link, '..'), { recursive: true })
      symlinkSync(outside, link)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      expect(writeNew(root, removalPath(root), REMOVAL_TEXT)).toBe('failed')
      expect(writeOver(root, removalPath(root), REMOVAL_TEXT)).toBe('failed')
      expect(readdirSync(outside)).toEqual([])
      expect(String(warn.mock.calls[0]?.[0])).not.toContain(PERSON)
      expect(existsSync(join(ws, '.aleph'))).toBe(true)
    })
  }

  it('writes nothing when a level is a file', () => {
    const { root } = places()
    mkdirSync(root, { recursive: true })
    writeFileSync(join(root, PERSON), 'a file named like a person')
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    expect(writeNew(root, removalPath(root), REMOVAL_TEXT)).toBe('failed')
  })

  it('writes nothing outside the root for a path that leaves it', () => {
    const { ws, root } = places()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    expect(writeNew(root, join(ws, 'keep.json'), 'x')).toBe('failed')
    expect(existsSync(join(ws, 'keep.json'))).toBe(false)
  })

  it('walks a folder it has checked once a pass', () => {
    const { root } = places()
    const checked = new Set<string>()
    expect(writeNew(root, removalPath(root), REMOVAL_TEXT, checked)).toBe('written')
    expect(checked).toEqual(new Set([join(root, PERSON, 'removals')]))
  })
})
