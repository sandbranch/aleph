// The document in the workspace's folder (EA13, docs/plans/ea13-devices-in-sync.md,
// §4, question 2):
//
//   .aleph/devices/<device>/device.json          its name, its kind, its part in the role (§6)
//   .aleph/devices/<device>/log/2026-11/05.loro  its updates of a day
//   .aleph/document/<version>/manifest.json      the base: the version it holds, its lineage, and each pack's size
//   .aleph/document/<version>/pack-00.loro …     … and the whole document, 64 packs
//
// Every file has one writer: a device writes only into its own folder, and
// the base is written by the computer that writes the files. A day's log is
// appended at each settle, a record a bucket touched, and folded into one
// update a bucket once the day is over. A log or a pack is a run of records,
// each a bucket's number and its bytes' length (32 bits each, little-endian)
// and the bytes; a reader stops at a record cut short, which the next append
// takes away before it writes (#1921). A log starts with `ALG1` and its flags, or since #1391 with `ALG2`,
// its flags and its lineage's seed (64 bits, little-endian): a document takes
// only its own lineage's logs.

import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ONLINE_ONLY_CODE, placeholderOfEntry, wallTime } from '@aleph/shared'
import { readText } from '../workspace-files.js'
import { askAway, mustHoldHome, onlineOnlyFile, placeholderAt, placeholderPaths } from '../workspace-folder.js'
import { lineageOf, olderLineage, type Lineage } from './lineage.js'
import type { Tenure } from './role.js'

const ALEPH_DIR = '.aleph'

/** A log's first bytes, then its flags: whether it is folded. */
const LOG_MAGIC = Buffer.from('ALG1', 'ascii')
/** A named log's first bytes, before its records. */
export const NAMED_HEAD = 16
/** A log that names its lineage (#1391): then its flags, then its seed's peer in 64 bits. */
const NAMED_MAGIC = Buffer.from('ALG2', 'ascii')
const FOLDED = 1

/** A log's first bytes: its marker, its flags, and the seed of its lineage when `seed` names one (#1391). */
function logHeader(flags: number, seed: string | null): Buffer {
  const head = Buffer.alloc(seed === null ? 8 : 16)
  ;(seed === null ? LOG_MAGIC : NAMED_MAGIC).copy(head, 0)
  head.writeUInt32LE(flags, 4)
  if (seed !== null) head.writeBigUInt64LE(BigInt(seed), 8)
  return head
}

/** A log's header read: whether it is folded, its lineage's seed (null for an `ALG1` log), and where its records start; null for one that won't read. */
function readHeader(buf: Buffer): { folded: boolean; seed: string | null; start: number } | null {
  if (buf.length < 8) return null
  const folded = (buf.readUInt32LE(4) & FOLDED) !== 0
  const magic = buf.subarray(0, 4)
  if (magic.equals(LOG_MAGIC)) return { folded, seed: null, start: 8 }
  if (!magic.equals(NAMED_MAGIC) || buf.length < 16) return null
  return { folded, seed: buf.readBigUInt64LE(8).toString(), start: 16 }
}

/** Buckets a pack holds: 4,096 buckets in 64 packs. */
export const PACK_BUCKETS = 64

/** How long a computer's own logs stay once a base holds them, for a computer that is away. */
export const LOGS_KEPT_MS = 90 * 24 * 3600 * 1000

export type DocumentRecord = [bucket: number, bytes: Uint8Array]

/** Records as a log or a pack holds them. */
function encodeRecords(records: Iterable<DocumentRecord>): Buffer {
  const parts: Buffer[] = []
  for (const [b, bytes] of records) {
    const head = Buffer.alloc(8)
    head.writeUInt32LE(b, 0)
    head.writeUInt32LE(bytes.byteLength, 4)
    parts.push(head, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
  }
  return Buffer.concat(parts)
}

/** The records in `buf` from `at`, up to the first cut short. */
function decodeRecords(buf: Buffer, at = 0): DocumentRecord[] {
  return decodeRecordsTo(buf, at).records
}

/** The records in `buf` from `at`, and where the last whole one ends. */
function decodeRecordsTo(buf: Buffer, at = 0): { records: DocumentRecord[]; end: number } {
  const records: DocumentRecord[] = []
  while (at + 8 <= buf.length) {
    const b = buf.readUInt32LE(at)
    const len = buf.readUInt32LE(at + 4)
    if (at + 8 + len > buf.length) break
    records.push([b, new Uint8Array(buf.subarray(at + 8, at + 8 + len))])
    at += 8 + len
  }
  return { records, end: at }
}

/** A log of a computer that joined again, by its day, and its end once it held what the computer wrote while apart (#1952). */
export interface Rejoined {
  day: string
  end: number
}

/** `x` as a mark of a join, null for one still to come; nothing for any other value. */
export function rejoinedIn(x: unknown): { rejoined?: Rejoined | null } {
  if (x === null) return { rejoined: null }
  const { day, end } = (typeof x === 'object' ? x : {}) as Partial<Rejoined>
  return typeof day === 'string' && typeof end === 'number' ? { rejoined: { day, end } } : {}
}

/** A device's facts in the folder. */
export interface DeviceFile {
  name: string
  /** A computer can write the org files (§6); a phone never does. */
  kind: 'desktop' | 'phone'
  /** A computer's part in who writes the files (`role.ts`): when it last ran, when it was last used, its time as the writer. */
  seen?: number
  used?: number
  writes?: Tenure | null
  /** The lineage of its document (`lineage.ts`, #1378): its seed's peer, and when that seed was made. */
  seed?: string
  seededAt?: number
  /** The version of the base its document holds, wrote, joined or joined again (#1435); absent while it holds none. */
  base?: string
  /** How far its log holds what it wrote apart, once it joined again (#1952); null until the log does. */
  rejoined?: Rejoined | null
}

/** What the role keeps in a computer's facts, for the document to write its own beside: its lineage, its base and its mark left out. */
export function roleFacts(file: DeviceFile | null): Partial<DeviceFile> {
  const facts: Partial<DeviceFile> = { ...file }
  delete facts.seed
  delete facts.seededAt
  delete facts.base
  delete facts.rejoined
  return facts
}

/** The base's manifest. */
export interface BaseManifest {
  version: string
  buckets: number
  packs: number
  made: number
  by: string
  /** Each device's last day of log the base holds, `YYYY-MM/DD`. */
  logs: Record<string, string>
  /** Each pack's size in bytes, by its number: a base is whole once every pack is there at its size. */
  sizes: number[]
  /** The lineage the base holds (`lineage.ts`, #1378): its seed's peer, and when that seed was made. */
  seed: string
  seededAt: number
}

/**
 * The bases in the folder as a computer about to join finds them: the newest
 * whole one; else one still arriving, with how many of its packs are there
 * whole and how many it names (null while its manifest has not come); else none.
 */
export type BaseState = { kind: 'whole'; manifest: BaseManifest } | { kind: 'arriving'; here: number; total: number | null } | { kind: 'none' }

/** Files a sync service keeps online only, each with the code it was met with (#1392). */
type AwayFiles = Array<[file: string, code: string]>

/**
 * One base as it stands (#1392): whole, every pack on disk and downloaded; kept, every pack on disk or kept online
 * only; else arriving. Each with the files it found kept online only.
 */
type Found = (
  | { kind: 'whole'; manifest: BaseManifest }
  | { kind: 'kept'; manifest: BaseManifest; here: number; total: number }
  | { kind: 'arriving'; here: number; total: number | null }
) & { away: AwayFiles }

/** A device's log file, by its day. */
export interface LogFile {
  /** `YYYY-MM/DD`. */
  day: string
  path: string
  size: number
  mtime: number
  /**
   * Set when a sync service keeps the log online only (#1392): the service's code for its placeholder (iCloud's on macOS 13, Nextcloud's, ownCloud's, #1942), listed
   * at size 0 and time 0; `ONLINE_ONLY_CODE` for a dataless log, listed at its own size and time.
   */
  away?: string
}

export class DocumentFolder {
  /** This device's log as its last append left it, whole to its end; null when the next append looks for a record cut short. */
  private whole: { path: string; size: number } | null = null

  constructor(
    readonly folder: string,
    readonly device: string,
  ) {}

  private get aleph(): string {
    return join(this.folder, ALEPH_DIR)
  }

  get deviceDir(): string {
    return this.dirOf(this.device)
  }

  private dirOf(device: string): string {
    return join(this.aleph, 'devices', device)
  }

  /** The other devices that write into the folder. */
  others(): string[] {
    try {
      return readdirSync(join(this.aleph, 'devices'), { withFileTypes: true })
        .filter(d => d.isDirectory() && d.name !== this.device && !d.name.startsWith('.'))
        .map(d => d.name)
        .sort()
    } catch (err) {
      // why: with no devices folder yet no other device has written; any other failure is printed, since their edits go unread.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[document] the other devices could not be listed:', err)
      return []
    }
  }

  private get documentDir(): string {
    return join(this.aleph, 'document')
  }

  /** A device's facts, as it wrote them; null where it wrote none, or none that read, or one a sync service keeps online only, which `readText` asks for (#1392). */
  readDevice(device: string): DeviceFile | null {
    const found = readText(this.folder, join('devices', device, 'device.json'))
    if (found.kind === 'unreadable') console.error(`[document] the facts of device ${device} could not be read:`, found.error)
    if (found.kind !== 'text') return null
    try {
      const read = JSON.parse(found.text) as Partial<DeviceFile>
      if (typeof read.name !== 'string') return null
      return {
        name: read.name,
        kind: read.kind === 'phone' ? 'phone' : 'desktop',
        ...(typeof read.seen === 'number' ? { seen: read.seen } : {}),
        ...(typeof read.used === 'number' ? { used: read.used } : {}),
        ...(isTenure(read.writes) ? { writes: read.writes } : {}),
        ...(typeof read.seed === 'string' ? { seed: read.seed } : {}),
        ...(typeof read.seededAt === 'number' ? { seededAt: read.seededAt } : {}),
        ...(typeof read.base === 'string' ? { base: read.base } : {}),
        ...rejoinedIn(read.rejoined),
      }
    } catch (err) {
      // why: a file that won't parse is printed, since its tenure goes unheard.
      console.error(`[document] the facts of device ${device} could not be read:`, err)
      return null
    }
  }

  /** Whether a device's facts are there, read or not: on disk, or kept online only (#1952). */
  hasFacts(device: string): boolean {
    const path = join(this.dirOf(device), 'device.json')
    return existsSync(path) || placeholderAt(path) !== null
  }

  /** When a device last wrote its file, in ms; null where it wrote none. */
  deviceWrittenAt(device: string): number | null {
    try {
      return Math.floor(statSync(join(this.dirOf(device), 'device.json')).mtimeMs)
    } catch (err) {
      // why: a device that wrote no file yet has no time; any other failure is printed, since the device then reads as never heard from.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`[document] the time of device ${device}'s file could not be read:`, err)
      return null
    }
  }

  /** The device's facts, written when they changed, through a rename: a reader never finds half of them. */
  writeDevice(file: DeviceFile): void {
    const path = join(this.deviceDir, 'device.json')
    const text = `${JSON.stringify(file, null, 2)}\n`
    // Bytes a sync service keeps online only are asked for, and nothing is written over them (#1392).
    const held = existsSync(path) ? null : placeholderAt(path)
    if (held !== null) {
      askAway(path, held)
      return
    }
    if (onlineOnlyFile(path)) {
      askAway(path, ONLINE_ONLY_CODE)
      return
    }
    try {
      if (readFileSync(path, 'utf8') === text) return
    } catch {
      // why: the read only skips a write that changes nothing; a file not written yet, or one that won't read, is written below, and that write throws on its own failure.
    }
    mustHoldHome(this.folder)
    mkdirSync(this.deviceDir, { recursive: true })
    const staged = `${path}.writing`
    writeFileSync(staged, text)
    renameSync(staged, path)
  }

  // --- the log ------------------------------------------------------------------

  /** The log file of the day `at` falls on in the home zone. */
  logFile(at: number, zone: string): LogFile {
    const t = wallTime(at, zone)
    const day = `${t.y}-${String(t.m).padStart(2, '0')}/${String(t.d).padStart(2, '0')}`
    const path = join(this.deviceDir, 'log', `${day}.loro`)
    const st = existsSync(path) ? statSync(path) : null
    return { day, path, size: st?.size ?? 0, mtime: Math.floor(st?.mtimeMs ?? 0) }
  }

  /**
   * The records appended to the log of the day `at` falls on; a new log names
   * `seed`, its lineage's (#1391). It throws unless every byte is in the log,
   * and takes away what landed of them (#1921): a record after one cut short
   * would read as the rest of it. Refused, as every write here, where the
   * folder no longer holds `home.org` (#1694).
   */
  append(records: readonly DocumentRecord[], at: number, zone: string, seed: string | null): void {
    if (records.length === 0) return
    mustHoldHome(this.folder)
    const { path, size } = this.logFile(at, zone)
    mkdirSync(join(path, '..'), { recursive: true })
    const end = this.whole?.path === path && this.whole.size === size ? size : this.wholeEnd(path, size)
    if (end < size) truncateSync(path, end)
    const bytes = Buffer.concat([end === 0 ? logHeader(0, seed) : Buffer.alloc(0), encodeRecords(records)])
    this.whole = null
    try {
      appendFileSync(path, bytes)
    } catch (err) {
      try {
        if (existsSync(path)) truncateSync(path, end)
      } catch (cut) {
        // why: the next append looks for the record cut short and takes it away, and a reader stops before it meanwhile.
        console.error('[document] a log cut short could not be put back as it was:', cut)
      }
      throw err
    }
    this.whole = { path, size: end + bytes.length }
  }

  /** Where the last whole record of this device's log ends, of its `size` bytes: 0 for a log with none, or one cut short in its header. One whose header won't read throws: nothing after it would be read. */
  private wholeEnd(path: string, size: number): number {
    if (size === 0) return 0
    const { end } = this.readLogFrom(path, 0)
    if (end === 0 && size >= 16) throw new Error(`the log ${path} does not start as a log does`)
    return end
  }

  /** A device's logs, this one's by default, oldest first. */
  logs(device = this.device): LogFile[] {
    const root = join(this.dirOf(device), 'log')
    const out: LogFile[] = []
    let months: string[]
    try {
      months = readdirSync(root).filter(m => /^\d{4}-\d{2}$/u.test(m)).sort()
    } catch (err) {
      // why: a device that wrote no log yet has none to read; any other failure is printed, since its edits go unread.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`[document] the logs of device ${device} could not be listed:`, err)
      return out
    }
    for (const month of months) out.push(...monthLogs(join(root, month), month))
    return out
  }

  /** The other devices' logs a base does not hold whole that a sync service keeps online only (#1392). */
  logsAwayPast(manifest: BaseManifest): AwayFiles {
    const away: AwayFiles = []
    for (const device of this.others()) {
      const held = manifest.logs[device] ?? ''
      for (const log of this.logs(device)) if (log.day >= held && log.away !== undefined) away.push([log.path, log.away])
    }
    return away
  }

  /** Whether a log is folded, and the seed of the lineage it names (#1391), read from its first bytes alone. */
  logHead(path: string): { folded: boolean; seed: string | null } {
    const head = Buffer.alloc(16)
    const fd = openSync(path, 'r')
    let read: number
    try {
      read = readSync(fd, head, 0, 16, 0)
    } finally {
      closeSync(fd)
    }
    const h = readHeader(head.subarray(0, read))
    return h === null ? { folded: false, seed: null } : { folded: h.folded, seed: h.seed }
  }

  /** Whether a log is folded, read from its first bytes alone. */
  isFolded(path: string): boolean {
    return this.logHead(path).folded
  }

  /** A log's records, whether it is folded, and its lineage's seed. */
  readLog(path: string): { folded: boolean; seed: string | null; records: DocumentRecord[] } {
    const { folded, seed, records } = this.readLogFrom(path, 0)
    return { folded, seed, records }
  }

  /** A log's records from `offset` on (its start, with 0), whether it is folded, its lineage's seed, and where its last whole record ends. */
  readLogFrom(path: string, offset: number): { folded: boolean; seed: string | null; records: DocumentRecord[]; end: number } {
    const buf = readFileSync(path)
    const h = readHeader(buf)
    if (h === null) return { folded: false, seed: null, records: [], end: 0 }
    const { records, end } = decodeRecordsTo(buf, Math.max(h.start, offset))
    return { folded: h.folded, seed: h.seed, records, end }
  }

  /** A day's log written again, folded: one update a bucket, under the lineage `seed` names. */
  writeFolded(path: string, records: readonly DocumentRecord[], seed: string | null): void {
    mustHoldHome(this.folder)
    const staged = `${path}.folding`
    writeFileSync(staged, Buffer.concat([logHeader(FOLDED, seed), encodeRecords(records)]))
    renameSync(staged, path)
  }

  /** A log the base holds, gone: its records live in the base. Its placeholder too, where any sync service keeps it online only (#1392, #1942). */
  removeLog(path: string): void {
    rmSync(path, { force: true })
    for (const placeholder of placeholderPaths(path)) rmSync(placeholder, { force: true })
  }

  /**
   * This device's logs retired once it joined another lineage (#1378): the
   * days before the one `at` falls on removed, and that day's written again
   * empty and folded, so another device reads it whole again from its start
   * and finds only what comes after, under the lineage `seed` names.
   */
  retireLogs(at: number, zone: string, seed: string | null): void {
    const today = this.logFile(at, zone)
    for (const log of this.logs()) if (log.day < today.day) this.removeLog(log.path)
    if (existsSync(today.path)) this.writeFolded(today.path, [], seed)
  }

  // --- the base -----------------------------------------------------------------

  /**
   * The base a computer joins (`baseState`'s whole one), or null: a base whose
   * packs have not all arrived reads as none. With `lineage`, that lineage's
   * newest base, whole or kept: the writer's upkeep counts its own, also when a
   * sync service keeps its packs online only (#1392).
   */
  latestBase(lineage?: Lineage): BaseManifest | null {
    if (lineage === undefined) {
      const state = this.baseState()
      return state.kind === 'whole' ? state.manifest : null
    }
    for (const v of this.versions()) {
      const found = this.baseFound(v)
      if ((found.kind === 'whole' || found.kind === 'kept') && found.manifest.seed === lineage.seed) return found.manifest
    }
    return null
  }

  /**
   * The bases as they stand (`BaseState`). A base is whole when its manifest
   * reads, names its lineage and a size for each of its packs, and each pack
   * is there at that size: sync tools land a file whole through a rename, so
   * a pack at its size is the pack written. A manifest with no sizes or no
   * lineage, from before they were written, reads as not whole; the writer
   * writes a new base at its next upkeep. Of the whole ones, the newest of
   * the oldest lineage (#1378): the workspace's, which a computer seeded
   * apart joins. With none whole, the oldest lineage's base kept online only
   * reads as arriving, counting the packs downloaded (#1392); else the newest
   * one arriving. Nothing here asks for a file.
   */
  baseState(): BaseState {
    let whole: BaseManifest | null = null
    let kept: Extract<Found, { kind: 'kept' }> | null = null
    let arriving: BaseState | null = null
    for (const v of this.versions()) {
      const found = this.baseFound(v)
      // Newest first: a version replaces the one held only when its lineage is older.
      if (found.kind === 'whole') {
        if (whole === null || olderBase(found.manifest, whole)) whole = found.manifest
      } else if (found.kind === 'kept') {
        if (kept === null || olderBase(found.manifest, kept.manifest)) kept = found
      } else arriving ??= { kind: 'arriving', here: found.here, total: found.total }
    }
    if (whole !== null) return { kind: 'whole', manifest: whole }
    if (kept !== null) return { kind: 'arriving', here: kept.here, total: kept.total }
    return arriving ?? { kind: 'none' }
  }

  /** Each base not whole whose lineage is older than `mine`, or unknown, or any with `mine` null, asked for where a sync service keeps its files online only (#1392). */
  askForBases(mine: Lineage | null): void {
    for (const v of this.versions()) {
      const found = this.baseFound(v)
      if (found.kind === 'whole') continue
      const theirs = found.kind === 'kept' ? lineageOf(found.manifest) : null
      if (mine !== null && theirs !== null && !olderLineage(theirs, mine)) continue
      for (const [file, code] of found.away) askAway(file, code)
    }
  }

  /** The bases' versions, newest first, partials left out. */
  private versions(): string[] {
    try {
      return readdirSync(this.documentDir).filter(v => !v.endsWith('.partial') && !v.startsWith('.')).sort().reverse()
    } catch (err) {
      // why: a folder no device has seeded yet has no base; any other failure is printed, since the folder then reads as holding none.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[document] the bases could not be listed:', err)
      return []
    }
  }

  /** One base, whole, kept online only, or still arriving (`Found`). */
  private baseFound(version: string): Found {
    const away: AwayFiles = []
    const manifest = this.manifestOf(version, away)
    const sizes = manifest !== null && Array.isArray(manifest.sizes) && manifest.sizes.length === manifest.packs ? manifest.sizes : null
    let here = 0
    for (let p = 0; p < (manifest?.packs ?? 0); p++) {
      const path = this.packPath(version, p)
      const got = packFound(path, sizes?.[p])
      if (got === true) here++
      else if (got !== false) away.push([path, got])
    }
    if (manifest !== null && sizes !== null && namesLineage(manifest)) {
      if (here === manifest.packs) return { kind: 'whole', manifest, away }
      if (here + away.length === manifest.packs) return { kind: 'kept', manifest, here, total: manifest.packs, away }
    }
    return { kind: 'arriving', here, total: manifest?.packs ?? null, away }
  }

  /** A base's manifest, through `readText` (#1392): one kept online only joins `away`, and `readText` has asked for it. */
  private manifestOf(version: string, away: AwayFiles): BaseManifest | null {
    const read = readText(this.folder, join('document', version, 'manifest.json'))
    if (read.kind === 'away') away.push([join(this.documentDir, version, 'manifest.json'), read.code])
    // A base's manifest is written before the base takes its name, so one missing is a sync still arriving.
    if (read.kind === 'unreadable') console.error(`[document] the manifest of base ${version} could not be read:`, read.error)
    if (read.kind !== 'text') return null
    try {
      return JSON.parse(read.text) as BaseManifest
    } catch (err) {
      // why: a manifest that won't parse is printed, and its base reads as arriving.
      console.error(`[document] the manifest of base ${version} could not be read:`, err)
      return null
    }
  }

  private packPath(version: string, pack: number): string {
    return join(this.documentDir, version, `pack-${String(pack).padStart(2, '0')}.loro`)
  }

  /** A base being written: its packs go into a folder of their own until its manifest completes it. */
  beginBase(version: string): void {
    mustHoldHome(this.folder)
    const dir = join(this.documentDir, `${version}.partial`)
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  }

  /** One pack of a base being written; its size in bytes, which the manifest names. */
  writePack(version: string, pack: number, records: readonly DocumentRecord[]): number {
    const bytes = encodeRecords(records)
    writeFileSync(this.packPath(`${version}.partial`, pack), bytes)
    return bytes.length
  }

  /** A base begun and left unfinished, gone. */
  dropBase(version: string): void {
    rmSync(join(this.documentDir, `${version}.partial`), { recursive: true, force: true })
  }

  /**
   * The base complete: its manifest written, it takes its name, and the
   * others go, partials too, but for a whole base of an older lineage
   * (#1378): the workspace's, which a computer seeded apart joins; one a
   * sync service keeps online only is kept too (#1392).
   */
  finishBase(manifest: BaseManifest): void {
    mustHoldHome(this.folder)
    const partial = join(this.documentDir, `${manifest.version}.partial`)
    writeFileSync(join(partial, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    renameSync(partial, join(this.documentDir, manifest.version))
    for (const v of readdirSync(this.documentDir)) {
      if (v === manifest.version) continue
      if (!v.endsWith('.partial') && !v.startsWith('.')) {
        const found = this.baseFound(v)
        if ((found.kind === 'whole' || found.kind === 'kept') && olderBase(found.manifest, manifest)) continue
      }
      rmSync(join(this.documentDir, v), { recursive: true, force: true })
    }
  }

  /** A base's packs' records, every bucket it holds. */
  readBase(manifest: BaseManifest): DocumentRecord[] {
    const out: DocumentRecord[] = []
    for (let p = 0; p < manifest.packs; p++) out.push(...this.readPack(manifest, p))
    return out
  }

  /**
   * One pack of a base's: the snapshots of its 64 buckets, each followed by
   * what it held still waiting for an operation it builds on. A pack the
   * manifest names that is missing throws: a join reading on would take the
   * base for whole and leave out every block the pack holds.
   */
  readPack(manifest: BaseManifest, pack: number): DocumentRecord[] {
    const path = this.packPath(manifest.version, pack)
    if (!existsSync(path)) throw new Error(`pack ${String(pack)} of base ${manifest.version} is missing`)
    return decodeRecords(readFileSync(path))
  }
}

/**
 * A month's logs, by day (#1392): each `DD.loro`, marked away when a sync service keeps its bytes online only, and
 * each sync service's placeholder of a `DD.loro` whose log is gone (iCloud's `.DD.loro.icloud` on macOS 13, Nextcloud's
 * `DD.loro.nextcloud`, ownCloud's, #1942), listed at size 0 and time 0 with the service's code.
 */
function monthLogs(dir: string, month: string): LogFile[] {
  const names = readdirSync(dir)
  const out: LogFile[] = []
  for (const file of names) {
    const held = placeholderOfEntry(file)
    if (held !== null && /^\d{2}\.loro$/u.test(held.name) && !names.includes(held.name)) {
      out.push({ day: `${month}/${held.name.slice(0, 2)}`, path: join(dir, held.name), size: 0, mtime: 0, away: held.code })
    }
    if (!/^\d{2}\.loro$/u.test(file)) continue
    const path = join(dir, file)
    const st = statSync(path)
    const log: LogFile = { day: `${month}/${file.slice(0, 2)}`, path, size: st.size, mtime: Math.floor(st.mtimeMs) }
    out.push(st.size > 0 && st.blocks === 0 && onlineOnlyFile(path) ? { ...log, away: ONLINE_ONLY_CODE } : log)
  }
  return out.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
}

/**
 * A pack of a base as it stands (#1392): true on disk at `size` and downloaded; the code of one a sync service keeps
 * online only (a placeholder of macOS 13, or a dataless file at its size); false when missing or not yet at its size.
 */
function packFound(path: string, size: number | undefined): boolean | string {
  let st
  try {
    st = statSync(path, { throwIfNoEntry: false })
  } catch (err) {
    // why: a pack whose size won't read is printed, since the base then reads as not whole.
    console.error(`[document] ${path} could not be read:`, err)
    return false
  }
  if (st === undefined) return placeholderAt(path) ?? false
  if (st.size !== size) return false
  return st.size > 0 && st.blocks === 0 && onlineOnlyFile(path) ? ONLINE_ONLY_CODE : true
}

/** Whether a manifest names its lineage (#1378): one from before lineages reads as not whole. */
function namesLineage(m: BaseManifest): boolean {
  return typeof m.seed === 'string' && typeof m.seededAt === 'number'
}

/** Whether base `a`'s lineage was seeded before base `b`'s. */
function olderBase(a: BaseManifest, b: BaseManifest): boolean {
  return olderLineage({ seed: a.seed, at: a.seededAt }, { seed: b.seed, at: b.seededAt })
}

/** A tenure as a device's file holds it, checked: a file another build wrote may hold anything. */
function isTenure(v: unknown): v is Tenure {
  if (typeof v !== 'object' || v === null) return false
  const t = v as Partial<Tenure>
  return (
    typeof t.since === 'number' &&
    (t.yielded === null || typeof t.yielded === 'number') &&
    typeof t.files === 'object' &&
    t.files !== null &&
    (t.trash === null || typeof t.trash === 'string') &&
    typeof t.heard === 'object' &&
    t.heard !== null &&
    (t.copies === undefined || (typeof t.copies === 'object' && t.copies !== null)) &&
    (t.history === undefined || typeof t.history === 'string') &&
    (t.held === undefined || (typeof t.held === 'object' && t.held !== null && typeof t.held.files === 'string' && typeof t.held.base === 'string'))
  )
}
