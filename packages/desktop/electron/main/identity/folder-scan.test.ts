import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { closeScans, keptScans, openScan, type Scan } from './folder-scan'

// A listing kept between passes: what it gives, what it gives again, and
// when it is closed.

const roots: string[] = []
afterEach(() => {
  closeScans()
  expect(keptScans()).toBe(0)
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A folder holding `count` empty files. */
function folderOf(count: number): string {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-identity-scan-'))
  roots.push(dir)
  for (let n = 0; n < count; n++) writeFileSync(join(dir, `f${String(n).padStart(5, '0')}`), '')
  return dir
}

/** The names `scan` gives, at most `most`. */
function namesOf(scan: Scan, most = Infinity): string[] {
  const names: string[] = []
  while (names.length < most) {
    const entry = scan.next()
    if (entry === null) break
    names.push(entry.name)
  }
  return names
}

describe('a listing that resumes', () => {
  it('goes on where the last pass stopped, gives each name once, and is closed at the end', () => {
    const dir = folderOf(1000)
    const seen: string[] = []
    for (let pass = 0; pass < 2; pass++) {
      const scan = openScan(dir, true)
      seen.push(...namesOf(scan, 500))
      scan.done()
    }
    expect(seen).toHaveLength(1000)
    expect(new Set(seen).size).toBe(1000)
    expect(keptScans()).toBe(1)
    const last = openScan(dir, true)
    expect(namesOf(last)).toEqual([])
    expect(last.ended).toBe(true)
    last.done()
    expect(keptScans()).toBe(0)
  })

  it('gives an entry handed back again, first, at the next pass', () => {
    const dir = folderOf(10)
    const first = openScan(dir, true)
    namesOf(first, 3)
    const left = first.next()
    if (left === null) throw new Error('the folder ended early')
    first.back(left)
    first.done()
    const second = openScan(dir, true)
    expect(second.next()?.name).toBe(left.name)
    expect(namesOf(second)).toHaveLength(6)
    second.done()
  })

  it('ends without throwing when its folder is removed while it is kept', () => {
    const dir = folderOf(3000)
    const first = openScan(dir, true)
    namesOf(first, 1)
    first.done()
    rmSync(dir, { recursive: true, force: true })
    const second = openScan(dir, true)
    expect(() => namesOf(second)).not.toThrow()
    expect(second.ended).toBe(true)
    second.done()
    expect(keptScans()).toBe(0)
  })

  it('keeps at most four listings, and closes the oldest to keep a fifth', () => {
    const dirs = Array.from({ length: 5 }, () => folderOf(20))
    const firstNames: string[] = []
    for (const dir of dirs) {
      const scan = openScan(dir, true)
      firstNames.push(...namesOf(scan, 1))
      scan.done()
    }
    expect(keptScans()).toBe(4)
    // The first folder's listing was closed, so it starts again from its first name.
    const again = openScan(dirs[0] ?? '', true)
    expect(again.next()?.name).toBe(firstNames[0])
    again.done()
  })
})

describe('a listing from the start', () => {
  it('keeps no place, and a folder that won’t open has ended with no entries', () => {
    const dir = folderOf(10)
    const first = openScan(dir, false)
    const names = namesOf(first, 4)
    first.done()
    expect(keptScans()).toBe(0)
    const second = openScan(dir, false)
    expect(namesOf(second, 4)).toEqual(names)
    second.done()
    const missing = openScan(join(dir, 'missing'), false)
    expect([missing.next(), missing.ended]).toEqual([null, true])
    missing.done()
  })

  it('leaves a kept listing of the same folder where it was', () => {
    const dir = folderOf(10)
    mkdirSync(join(dir, 'inner'))
    const kept = openScan(dir, true)
    const before = namesOf(kept, 5)
    kept.done()
    const fresh = openScan(dir, false)
    namesOf(fresh)
    fresh.done()
    const resumed = openScan(dir, true)
    const after = namesOf(resumed)
    resumed.done()
    expect([...before, ...after].sort()).toEqual([...Array.from({ length: 10 }, (_, n) => `f${String(n).padStart(5, '0')}`), 'inner'].sort())
  })
})
