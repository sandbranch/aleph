// The base in the folder as a computer about to join finds it (backlog #1346): whole only once every pack its
// manifest names is there at the size the manifest gives it; a base whose packs are still arriving reads as none.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLOUD_ONLY_CODE, NEXTCLOUD_ONLY_CODE, ONLINE_ONLY_CODE } from '@aleph/shared'
import { askCloudForFile, downloadByReading, isOnlineOnly } from '../platform.js'
import { download, evict, placeholderOf } from '../../../test-support/icloud-placeholders.js'
import { downloadReads, forgetDataless, isMadeDataless, makeDataless, materialize } from '../../../test-support/dataless-files.js'
import { DocumentFolder, type BaseManifest } from './folder.js'

// A file whose bytes are online only, which a read downloads (#1392, as #1399's).
vi.mock('node:fs', async (original) => (await import('../../../test-support/dataless-files.js')).withDataless(await original<typeof import('node:fs')>()))
vi.mock('../platform.js', async (original) => ({
  ...(await original<typeof import('../platform.js')>()),
  askCloudForFile: vi.fn(),
  isOnlineOnly: vi.fn(),
  downloadByReading: vi.fn(),
}))

const PACKS = 64
/** The services whose placeholder the cases run under: iCloud, which Aleph asks, and Nextcloud, which it can't (#1942). */
const PLACEHOLDER_SERVICES = [
  ['iCloud', CLOUD_ONLY_CODE],
  ['Nextcloud', NEXTCLOUD_ONLY_CODE],
] as const

let root: string
let folder: DocumentFolder

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-document-folder-'))
  // A workspace folder holds `home.org`: no write lands in one that doesn't (#1694).
  writeFileSync(join(root, 'home.org'), '')
  folder = new DocumentFolder(root, 'device-a')
  vi.mocked(isOnlineOnly).mockImplementation(isMadeDataless)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  forgetDataless()
  vi.mocked(askCloudForFile).mockReset()
  vi.mocked(isOnlineOnly).mockReset()
  vi.mocked(downloadByReading).mockReset()
})

/** A turn: `askAway` sends the files met in one turn together. */
const aTurn = () => Promise.resolve()

const documentDir = () => join(root, '.aleph', 'document')
const packPath = (version: string, pack: number) => join(documentDir(), version, `pack-${String(pack).padStart(2, '0')}.loro`)

/** A base of 64 packs written as the writer writes one, each pack holding a bucket of its own, of the lineage `seed` seeded at `seededAt`. */
function writeBase(version: string, seed = '11', seededAt = 1000): BaseManifest {
  folder.beginBase(version)
  const sizes: number[] = []
  for (let p = 0; p < PACKS; p++) sizes.push(folder.writePack(version, p, [[p * PACKS, new Uint8Array([1, 2, 3, p])]]))
  const manifest: BaseManifest = { version, buckets: PACKS * PACKS, packs: PACKS, made: 0, by: 'device-a', logs: {}, sizes, seed, seededAt }
  folder.finishBase(manifest)
  return manifest
}

describe('baseState', () => {
  it('reads a base with every pack at its size as whole', () => {
    const manifest = writeBase('20261101T000000Z-aaaaaaaa')
    expect(folder.baseState()).toEqual({ kind: 'whole', manifest })
    expect(folder.latestBase()).toEqual(manifest)
  })

  it('reads a base whose manifest has not come as arriving', () => {
    writeBase('20261101T000000Z-aaaaaaaa')
    rmSync(join(documentDir(), '20261101T000000Z-aaaaaaaa', 'manifest.json'))
    expect(folder.baseState()).toEqual({ kind: 'arriving', here: 0, total: null })
    expect(folder.latestBase()).toBeNull()
  })

  it('reads a base with one pack of 64 still to come as arriving, and gives no base to join', () => {
    const manifest = writeBase('20261101T000000Z-aaaaaaaa')
    rmSync(packPath(manifest.version, 17))
    expect(folder.baseState()).toEqual({ kind: 'arriving', here: 63, total: 64 })
    expect(folder.latestBase()).toBeNull()
  })

  it('reads a base with a pack short of its size as arriving', () => {
    const manifest = writeBase('20261101T000000Z-aaaaaaaa')
    truncateSync(packPath(manifest.version, 3), 4)
    expect(folder.baseState()).toEqual({ kind: 'arriving', here: 63, total: 64 })
  })

  it('reads a manifest written before the sizes were as not whole', () => {
    const manifest = writeBase('20261101T000000Z-aaaaaaaa')
    writeFileSync(join(documentDir(), manifest.version, 'manifest.json'), JSON.stringify({ ...manifest, sizes: undefined }))
    expect(folder.baseState()).toEqual({ kind: 'arriving', here: 0, total: 64 })
    expect(folder.latestBase()).toBeNull()
  })

  it('joins an older whole base while a newer one is still arriving', () => {
    const older = writeBase('20261101T000000Z-aaaaaaaa')
    // A newer base whose manifest and first pack have come, and nothing else yet.
    const newer = '20261201T000000Z-aaaaaaaa'
    mkdirSync(join(documentDir(), newer), { recursive: true })
    writeFileSync(join(documentDir(), newer, 'manifest.json'), JSON.stringify({ ...older, version: newer }))
    writeFileSync(packPath(newer, 0), Buffer.alloc(older.sizes[0] ?? 0))
    expect(readdirSync(documentDir()).sort()).toEqual([older.version, newer])
    expect(folder.baseState()).toEqual({ kind: 'whole', manifest: older })
  })

  it('reads a manifest that names no lineage as arriving (#1378)', () => {
    const manifest = writeBase('20261101T000000Z-aaaaaaaa')
    writeFileSync(join(documentDir(), manifest.version, 'manifest.json'), JSON.stringify({ ...manifest, seed: undefined, seededAt: undefined }))
    expect(folder.baseState()).toEqual({ kind: 'arriving', here: 64, total: 64 })
    expect(folder.latestBase()).toBeNull()
  })

  it("picks the older lineage's base, even where the newer lineage's version is newer (#1378)", () => {
    const older = writeBase('20261101T000000Z-aaaaaaaa', '11', 1000)
    // A computer that seeded apart later wrote a base of its own, in a version that sorts after.
    const newer = writeBase('20261201T000000Z-bbbbbbbb', '22', 2000)
    expect(readdirSync(documentDir()).sort()).toEqual([older.version, newer.version])
    expect(folder.baseState()).toEqual({ kind: 'whole', manifest: older })
    expect(folder.latestBase()).toEqual(older)
    expect(folder.latestBase({ seed: '22', at: 2000 })).toEqual(newer)
  })

  it("names a lineage's newest whole base (#1378)", () => {
    const first = writeBase('20261101T000000Z-aaaaaaaa', '11', 1000)
    expect(folder.latestBase({ seed: '11', at: 1000 })).toEqual(first)
    const second = writeBase('20261201T000000Z-aaaaaaaa', '11', 1000)
    expect(folder.latestBase({ seed: '11', at: 1000 })).toEqual(second)
    expect(folder.latestBase({ seed: '33', at: 0 })).toBeNull()
  })

  it('reads a folder with no document as none', () => {
    expect(folder.baseState()).toEqual({ kind: 'none' })
    expect(folder.latestBase()).toBeNull()
  })
})

describe('finishBase', () => {
  it("keeps an older lineage's whole base, and removes its own older version and a partial (#1378)", () => {
    const theirs = writeBase('20261101T000000Z-aaaaaaaa', '11', 1000)
    const mineBefore = writeBase('20261102T000000Z-bbbbbbbb', '22', 2000)
    folder.beginBase('20261103T000000Z-cccccccc')
    const mine = writeBase('20261104T000000Z-bbbbbbbb', '22', 2000)
    expect(existsSync(join(documentDir(), mineBefore.version))).toBe(false)
    expect(readdirSync(documentDir()).sort()).toEqual([theirs.version, mine.version])
  })

  it("of the oldest lineage, removes a newer lineage's base", () => {
    const newer = writeBase('20261101T000000Z-bbbbbbbb', '22', 2000)
    const older = writeBase('20261102T000000Z-aaaaaaaa', '11', 1000)
    expect(existsSync(join(documentDir(), newer.version))).toBe(false)
    expect(readdirSync(documentDir())).toEqual([older.version])
  })
})

describe('a base a sync service keeps online only (#1392)', () => {
  for (const [service] of PLACEHOLDER_SERVICES) {
    it(`a base whose packs ${service} keeps as placeholders reads as arriving, counting the packs downloaded, and ${service === 'iCloud' ? 'is asked for' : 'is asked of no one (#1942)'}`, async () => {
      const manifest = writeBase('20261101T000000Z-aaaaaaaa')
      const two = [packPath(manifest.version, 3), packPath(manifest.version, 40)]
      for (const p of two) evict(p, service)
      expect(folder.baseState()).toEqual({ kind: 'arriving', here: PACKS - 2, total: PACKS })
      folder.askForBases(null)
      await aTurn()
      expect(vi.mocked(askCloudForFile).mock.calls).toEqual(service === 'iCloud' ? [two] : [])
      for (const p of two) download(p)
      expect(folder.baseState()).toEqual({ kind: 'whole', manifest })
    })
  }

  it('a dataless pack reads as arriving, is asked for by a read of its own, and nothing here reads it', async () => {
    const manifest = writeBase('20261101T000000Z-aaaaaaaa')
    const pack = packPath(manifest.version, 7)
    makeDataless(pack)
    expect(folder.baseState()).toEqual({ kind: 'arriving', here: PACKS - 1, total: PACKS })
    folder.askForBases(null)
    await aTurn()
    expect(downloadByReading).toHaveBeenCalledWith(pack)
    expect(downloadReads(pack)).toBe(0)
    materialize(pack)
    expect(folder.baseState()).toEqual({ kind: 'whole', manifest })
  })

  for (const [service] of PLACEHOLDER_SERVICES) {
    it(`the writer counts its base ${service} keeps online only as its own, and a newer base keeps an older lineage’s kept one`, () => {
      const older = writeBase('20261101T000000Z-aaaaaaaa', '11', 1000)
      for (let p = 0; p < PACKS; p++) evict(packPath(older.version, p), service)
      expect(folder.latestBase({ seed: '11', at: 1000 })).toEqual(older)
      writeBase('20261102T000000Z-bbbbbbbb', '22', 2000)
      expect(existsSync(join(documentDir(), older.version)), 'the older lineage’s base, kept online only').toBe(true)
    })
  }

  it('a manifest iCloud keeps online only is asked for, and the base reads as arriving with no total', async () => {
    const manifest = writeBase('20261101T000000Z-aaaaaaaa')
    const file = join(documentDir(), manifest.version, 'manifest.json')
    evict(file)
    expect(folder.baseState()).toEqual({ kind: 'arriving', here: 0, total: null })
    await aTurn()
    expect(askCloudForFile).toHaveBeenCalledWith(file)
  })
})

describe('device files and logs a sync service keeps online only (#1392)', () => {
  const zone = 'UTC'
  const today = Date.UTC(2026, 10, 5, 12)

  for (const [service, code] of PLACEHOLDER_SERVICES) {
    it(`a device file ${service} keeps online only reads as none, still counts as facts, ${service === 'iCloud' ? 'is asked for' : 'is asked of no one'}, and is never written over`, async () => {
      const other = new DocumentFolder(root, 'device-b')
      other.writeDevice({ name: 'Another Mac', kind: 'desktop' })
      const theirs = join(root, '.aleph', 'devices', 'device-b', 'device.json')
      evict(theirs, service)
      expect(folder.readDevice('device-b')).toBeNull()
      expect(folder.hasFacts('device-b'), 'a device file kept online only is there, unread').toBe(true)
      await aTurn()
      expect(vi.mocked(askCloudForFile).mock.calls.flat().includes(theirs)).toBe(service === 'iCloud')
      folder.writeDevice({ name: 'Mac', kind: 'desktop' })
      const mine = join(root, '.aleph', 'devices', 'device-a', 'device.json')
      evict(mine, service)
      folder.writeDevice({ name: 'Mac', kind: 'desktop', seed: '42', seededAt: 7 })
      expect(existsSync(mine), 'a device file written beside its placeholder').toBe(false)
      expect(existsSync(placeholderOf(mine, service))).toBe(true)
    })

    it(`a log ${service} keeps as a placeholder is listed away with ${code} at size 0, and removing it removes the placeholder`, () => {
      folder.append([[3, new Uint8Array([1])]], today, zone, '7')
      const { path, day } = folder.logFile(today, zone)
      evict(path, service)
      expect(folder.logs()).toEqual([{ day, path, size: 0, mtime: 0, away: code }])
      folder.removeLog(path)
      expect(existsSync(placeholderOf(path, service))).toBe(false)
      expect(folder.logs()).toEqual([])
    })
  }

  it('a dataless log is listed away at its size and time, and nothing reads it', () => {
    folder.append([[3, new Uint8Array([1])]], today, zone, '7')
    const { path, day } = folder.logFile(today, zone)
    makeDataless(path)
    const { size, mtime } = folder.logFile(today, zone)
    expect(size).toBeGreaterThan(0)
    expect(folder.logs()).toEqual([{ day, path, size, mtime, away: ONLINE_ONLY_CODE }])
    expect(downloadReads(path)).toBe(0)
  })
})

describe('a log whose last append was cut short (#1921)', () => {
  const zone = 'UTC'
  const today = Date.UTC(2026, 10, 5, 12)
  const first: [number, Uint8Array] = [3, new Uint8Array([9, 8])]
  const second: [number, Uint8Array] = [4, new Uint8Array([7])]
  /** The folder as the app opened again finds it, with nothing of its last append in mind. */
  const again = () => new DocumentFolder(root, 'device-a')

  it.each([
    ['in a record’s bytes', [5, 0, 0, 0, 9, 0, 0, 0, 1, 2]],
    ['in a record’s head', [5, 0, 0]],
  ])('takes away a record cut short %s, and writes after the last whole one', (_where, part) => {
    folder.append([first], today, zone, '123')
    const { path, size } = folder.logFile(today, zone)
    appendFileSync(path, Buffer.from(part))
    // Read as it stands: up to the last whole record, where the next read goes on.
    expect(folder.readLogFrom(path, 0)).toMatchObject({ records: [first], end: size })
    again().append([second], today, zone, '123')
    expect(folder.readLogFrom(path, 0)).toEqual({ folded: false, seed: '123', records: [first, second], end: folder.logFile(today, zone).size })
    expect(folder.readLogFrom(path, size).records).toEqual([second])
  })

  it.each([0, 5, 12])('begins the log again when its first bytes were cut short after %i', (kept) => {
    folder.append([first], today, zone, '123')
    const { path } = folder.logFile(today, zone)
    truncateSync(path, kept)
    again().append([second], today, zone, '123')
    expect(folder.readLog(path)).toEqual({ folded: false, seed: '123', records: [second] })
  })

  it('refuses a log that does not start as a log does, and leaves it as it is', () => {
    folder.append([first], today, zone, '123')
    const { path } = folder.logFile(today, zone)
    writeFileSync(path, 'a file of another kind, longer than a header')
    expect(() => {
      again().append([second], today, zone, '123')
    }).toThrow('does not start as a log does')
    expect(readFileSync(path, 'utf8')).toBe('a file of another kind, longer than a header')
  })
})

describe('the device file', () => {
  it('reads the lineage a device names (#1378)', () => {
    folder.writeDevice({ name: 'Mac', kind: 'desktop', seed: '42', seededAt: 7 })
    expect(folder.readDevice('device-a')).toEqual({ name: 'Mac', kind: 'desktop', seed: '42', seededAt: 7 })
    folder.writeDevice({ name: 'Mac', kind: 'desktop' })
    expect(folder.readDevice('device-a')).toEqual({ name: 'Mac', kind: 'desktop' })
  })
})

describe('retireLogs', () => {
  it("removes a past day's log and leaves today's folded with no records (#1378)", () => {
    const zone = 'UTC'
    const yesterday = Date.UTC(2026, 10, 4, 12)
    const today = Date.UTC(2026, 10, 5, 12)
    folder.append([[1, new Uint8Array([1])]], yesterday, zone, '7')
    folder.append([[2, new Uint8Array([2])]], today, zone, '7')
    expect(folder.logs().map((l) => l.day)).toEqual(['2026-11/04', '2026-11/05'])
    folder.retireLogs(today, zone, '7')
    expect(folder.logs().map((l) => l.day)).toEqual(['2026-11/05'])
    const log = folder.logFile(today, zone)
    expect(folder.readLog(log.path)).toEqual({ folded: true, seed: '7', records: [] })
  })
})

describe("a log's lineage (#1391)", () => {
  const zone = 'UTC'
  const today = Date.UTC(2026, 10, 5, 12)

  it('a log names its lineage in its first 16 bytes, and an old one names none (#1391)', () => {
    const { path } = folder.logFile(today, zone)
    folder.append([[3, new Uint8Array([9, 8])]], today, zone, '123')
    folder.append([[4, new Uint8Array([7])]], today, zone, '123')
    expect(readFileSync(path).subarray(0, 4).toString('ascii')).toBe('ALG2')
    expect(folder.logHead(path)).toEqual({ folded: false, seed: '123' })
    expect(folder.readLog(path)).toEqual({
      folded: false,
      seed: '123',
      records: [
        [3, new Uint8Array([9, 8])],
        [4, new Uint8Array([7])],
      ],
    })
    // A log written before #1391: `ALG1`, its flags, then its records.
    const record = Buffer.alloc(9)
    record.writeUInt32LE(5, 0)
    record.writeUInt32LE(1, 4)
    record[8] = 6
    writeFileSync(path, Buffer.concat([Buffer.from('ALG1', 'ascii'), Buffer.alloc(4), record]))
    expect(folder.logHead(path)).toEqual({ folded: false, seed: null })
    expect(folder.readLog(path)).toEqual({ folded: false, seed: null, records: [[5, new Uint8Array([6])]] })
    // A log written under no lineage keeps the old header.
    rmSync(path)
    folder.append([[3, new Uint8Array([1])]], today, zone, null)
    expect(readFileSync(path).subarray(0, 4).toString('ascii')).toBe('ALG1')
    expect(folder.readLog(path)).toEqual({ folded: false, seed: null, records: [[3, new Uint8Array([1])]] })
  })

  it('a fold and a retire keep the seed they are given', () => {
    const { path } = folder.logFile(today, zone)
    folder.append([[3, new Uint8Array([1])]], today, zone, '123')
    folder.writeFolded(path, [[3, new Uint8Array([2])]], '123')
    expect(folder.logHead(path)).toEqual({ folded: true, seed: '123' })
    expect(folder.readLog(path)).toEqual({ folded: true, seed: '123', records: [[3, new Uint8Array([2])]] })
    folder.retireLogs(today, zone, '456')
    expect(folder.readLog(path)).toEqual({ folded: true, seed: '456', records: [] })
  })
})

describe('readPack', () => {
  it('throws for a pack the manifest names that is missing', () => {
    const manifest = writeBase('20261101T000000Z-aaaaaaaa')
    expect(folder.readPack(manifest, 5)).toEqual([[5 * PACKS, new Uint8Array([1, 2, 3, 5])]])
    rmSync(packPath(manifest.version, 5))
    expect(() => folder.readPack(manifest, 5)).toThrow(`pack 5 of base ${manifest.version} is missing`)
  })
})
