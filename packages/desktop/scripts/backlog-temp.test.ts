// The backlog script leaves nothing in the temporary folder (macedotavares/aleph-backlog#1933):
// its index is held in memory, and a staging folder a killed write left is swept at the next write.

import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { sweepStaging, withIndex } from './backlog.js'

// The index's folder was `mkdtempSync('aleph-backlog-')`: the prefix and six characters. Other
// tests make `aleph-backlog-script-*` folders at the same time, so only that exact form counts.
const left = () => readdirSync(tmpdir()).filter((n) => /^aleph-backlog-[A-Za-z0-9]{6}$/.test(n))
const made: string[] = []
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('the backlog script and the temporary folder', () => {
  it('makes no folder for its index, whether the job returns or throws', () => {
    const before = new Set(left())
    const files = { org: new Map<string, string>(), trash: '', zone: 'UTC' }
    // While the job runs is when a killed process would leave its folder.
    withIndex(files, () => {
      expect(left().filter((n) => !before.has(n))).toEqual([])
    })
    expect(() =>
      withIndex(files, () => {
        throw new Error('stopped')
      }),
    ).toThrow('stopped')
    expect(left().filter((n) => !before.has(n))).toEqual([])
  })

  it('sweeps a staging folder older than an hour and keeps a newer one', () => {
    const root = mkdtempSync(join(tmpdir(), 'aleph-sweep-test-'))
    made.push(root)
    const old = join(root, 'aleph-backlog-write-old')
    const fresh = join(root, 'aleph-backlog-write-fresh')
    const other = join(root, 'something-else')
    for (const d of [old, fresh, other]) mkdirSync(d)
    const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000)
    utimesSync(old, twoHoursAgo, twoHoursAgo)
    utimesSync(other, twoHoursAgo, twoHoursAgo)
    sweepStaging(root)
    expect(readdirSync(root).sort()).toEqual(['aleph-backlog-write-fresh', 'something-else'])
  })
})
