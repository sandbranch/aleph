import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeDeviceStatement, publicKeyOf } from '@aleph/identity'
import { NAME_BUDGET, READ_BUDGET } from './folder-carrier'
import { closeScans, keptScans, type Scan } from './folder-scan'
import { personOf, setUp, testComputer, viewIn } from './test-support'

// What a tick costs over a folder flooded by someone who can write to it:
// every read of a file of the identity folder goes through `readFileAt`, and
// every name a listing gives through a `Scan`, which this test counts, by pass
// (a carrier is one pass).

/** One pass: the names its listings gave, the files it read, and whether it listed at all. */
interface Pass {
  names: number
  reads: number
  listed: boolean
}
const reads = vi.hoisted(() => ({ count: 0, passes: [] as Pass[] }))
vi.mock('./folder-file.js', async (original) => {
  const real = await original<typeof import('./folder-file.js')>()
  return {
    ...real,
    readFileAt: (...args: Parameters<typeof real.readFileAt>) => {
      reads.count += 1
      const pass = reads.passes.at(-1)
      if (pass !== undefined) pass.reads += 1
      return real.readFileAt(...args)
    },
  }
})
vi.mock('./folder-carrier.js', async (original) => {
  const real = await original<typeof import('./folder-carrier.js')>()
  return {
    ...real,
    folderCarrier: (folder: string) => {
      reads.passes.push({ names: 0, reads: 0, listed: false })
      return real.folderCarrier(folder)
    },
  }
})
vi.mock('./folder-scan.js', async (original) => {
  const real = await original<typeof import('./folder-scan.js')>()
  return {
    ...real,
    openScan: (dir: string, resume: boolean): Scan => {
      const scan = real.openScan(dir, resume)
      const pass = reads.passes.at(-1)
      if (pass !== undefined) pass.listed = true
      return {
        next: () => {
          const entry = scan.next()
          if (entry !== null && pass !== undefined) pass.names += 1
          return entry
        },
        back: (entry) => {
          scan.back(entry)
        },
        done: () => {
          scan.done()
        },
        get ended() {
          return scan.ended
        },
      }
    },
  }
})

// Fixed test values: hashes of fixed texts, never a real key.
const seedOfText = (text: string): Uint8Array => new Uint8Array(createHash('sha256').update(text).digest())
const T0 = Date.parse('2026-12-23T10:00:00Z')
const PERSONS = 4
const RECORDS = 200

const roots: string[] = []
afterEach(() => {
  reads.passes.length = 0
  closeScans()
  expect(keptScans()).toBe(0)
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A workspace whose identity folder holds `PERSONS` person folders of `RECORDS` signed records each, every one under a key the attacker made. */
function flooded(): { root: string; ws: string } {
  const root = mkdtempSync(join(tmpdir(), 'aleph-identity-flood-'))
  roots.push(root)
  const ws = join(root, 'workspace')
  for (let p = 0; p < PERSONS; p++) {
    const person = seedOfText(`aleph test flood person ${p}`)
    const dir = join(ws, '.aleph', 'identity', publicKeyOf(person), 'devices')
    mkdirSync(dir, { recursive: true })
    for (let d = 0; d < RECORDS; d++) {
      const device = publicKeyOf(seedOfText(`aleph test flood device ${p} ${d}`))
      const statement = makeDeviceStatement(person, device, T0)
      writeFileSync(join(dir, `${device}.json`), JSON.stringify({ v: 1, statement, name: 'Mallory’s desktop', platform: 'mac', seal: null }))
    }
  }
  return { root, ws }
}

describe('a flooded folder', () => {
  it(`reads at most ${READ_BUDGET} files a pass at first, and next to none once it has read the folder unchanged`, async () => {
    const { root, ws } = flooded()
    const computer = testComputer({ root, name: 'Ana’s laptop', workspace: () => ws, clock: () => T0 })
    reads.count = 0
    await computer.service.tick()
    // The pass's budget, and one lookup by path of a removal that isn't there for each person found.
    expect(reads.count).toBeLessThanOrEqual(READ_BUDGET + PERSONS)
    for (let tick = 0; tick < (PERSONS * RECORDS) / READ_BUDGET; tick++) await computer.service.tick()
    reads.count = 0
    await computer.service.tick()
    expect(reads.count).toBeLessThanOrEqual(PERSONS)
    // Several people's records compete, so the folder names no computer.
    expect(viewIn(await computer.service.view(), 'none').folderIdentity).toEqual({ person: null, madeOn: null })
  })

  it(`makes at most two passes that list in a tick of a computer of the person, each within ${NAME_BUDGET} names and ${READ_BUDGET} reads of its listings`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'aleph-identity-flood-'))
    roots.push(root)
    const ws = join(root, 'workspace')
    mkdirSync(ws)
    const desk = testComputer({ root, name: 'Ana’s desktop', workspace: () => ws, clock: () => T0 })
    await setUp(desk)
    // Names that need a read, and more names than a pass examines.
    const devices = join(ws, '.aleph', 'identity', personOf(desk), 'devices')
    for (let n = 0; n < NAME_BUDGET; n++) writeFileSync(join(devices, `${createHash('sha256').update(String(n)).digest('hex')}.json`), '{}')
    for (let n = 0; n < NAME_BUDGET; n++) writeFileSync(join(devices, `x${n}`), '')
    for (let tick = 0; tick < 3; tick++) {
      reads.passes.length = 0
      await desk.service.tick()
      const listing = reads.passes.filter((pass) => pass.listed)
      expect(listing.length).toBeLessThanOrEqual(2)
      // A lookup by path spends nothing of the allowance: the desktop's own removal and holder statement are the two here.
      for (const pass of listing) expect([pass.names <= NAME_BUDGET, pass.reads <= READ_BUDGET + 2]).toEqual([true, true])
    }
    // Some seconds go to planting 8,192 files.
  }, 30_000)
})
