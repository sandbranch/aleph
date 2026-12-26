// The workspace's org files on disk (EA12a,
// docs/plans/ea12-the-folder-of-org-files.md, §2).
//
// A load reads the files the layout names (`@aleph/org`'s `folder.ts`):
// `home.org` and the other anchors' at the folder's root, the years and
// months in `calendar/`, the Library's months in `library/`. A listing reads
// the `.org` files in those three places, each with its size and time and
// no text: an open, and the session's watch, compare them with what the
// index recorded and read only the files that differ. A file a sync service
// keeps online only by putting another file in its place is listed unread,
// with its service's code: macOS 13's iCloud (a hidden `.<name>.icloud`,
// #1363, docs/plans/icloud-placeholders.md), Nextcloud (`<name>.nextcloud`)
// and ownCloud (`<name>.owncloud`), from the table `SYNC_PLACEHOLDERS`
// (#1942, docs/plans/sync-placeholders.md). A file whose bytes a sync
// service keeps online only is found before a read (#1399,
// `withOnlineOnly`).
//
// A write lands each new text by a rename. The text is written first in
// app data, on the same disk, so nothing temporary sits in the synced
// folder; a write of several files writes the list of its renames there
// first, and an open that finds the list finishes them
// (`finishOrgWrite`), so a save of several files lands whole.
//
// Each write also keeps a copy of what it wrote in app data beside the
// index (`LastWritten`): a file changed outside Aleph is read against it,
// as the base of a merge with an edit Aleph holds unsaved and as what the
// index held of that file, so no open reads the folder to have it.

import { closeSync, copyFileSync, existsSync, fstatSync, mkdirSync, openSync, readSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { isUtf8 } from 'node:buffer'
import { mkdir, open } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { CALENDAR_DIR, HOME_FILE, LIBRARY_DIR, splitWrittenMark, splitWrittenMarkBytes, writtenMarkLine } from '@aleph/org'
import { ONLINE_ONLY_CODE, SYNC_PLACEHOLDERS, placeholderByCode, placeholderOfEntry, present, now as clockNow } from '@aleph/shared'
import { blobId, blobOfBytes, type OrgFileRecord } from './org-file-state.js'
import { askCloudForFile, downloadByReading, isOnlineOnly } from './platform.js'

/** The folder's texts, by each file's path inside it. */
export type FolderTexts = ReadonlyMap<string, string>

/** A write's changes: a text for each file written, null for each removed. */
export type FolderChanges = ReadonlyMap<string, string | null>

/** A file's size and time, which say it changed without reading it. */
export interface OrgFileStamp {
  size: number
  mtimeMs: number
  /** Its size takes no blocks on disk (#1399): its bytes may be kept online only by a sync service, or it is sparse or compressed; `onlineOnlyAt` tells. */
  noBlocks?: true
}

/** The places a load reads files from: the folder's root, and the two folders the layout writes in. */
const PLACES = ['', CALENDAR_DIR, LIBRARY_DIR] as const

/** Whether a name is one a listing reads: a visible `.org` file. */
const orgName = (name: string) => !name.startsWith('.') && name.toLowerCase().endsWith('.org')

/** The `.org` file a sync service's placeholder `entry` stands for, with the service's code (#1363, #1942). Null for any other name. */
function placeholderOfOrg(entry: string): { name: string; code: string } | null {
  const held = placeholderOfEntry(entry)
  return held !== null && orgName(held.name) ? held : null
}

/**
 * Every path where a sync service's placeholder of `path` could stand, one
 * for each service of `SYNC_PLACEHOLDERS`, in the table's order (#1942).
 * `path` is absolute, or one inside the folder, and the placeholders' paths
 * are of the same kind.
 */
export function placeholderPaths(path: string): string[] {
  return SYNC_PLACEHOLDERS.map((entry) => join(dirname(path), entry.nameFor(basename(path))))
}

/**
 * The code of the sync service whose placeholder stands beside `path`, an
 * absolute path: the file is kept online only (#1942). Null when none does.
 */
export function placeholderAt(path: string): string | null {
  const at = placeholderPaths(path).findIndex((placeholder) => existsSync(placeholder))
  return at === -1 ? null : (SYNC_PLACEHOLDERS[at]?.code ?? null)
}

/** Whether `dir` is a workspace folder: one holding `home.org`. A sync service's placeholder of it counts, a file the service keeps online only (#1363, #1942). */
export function holdsHome(dir: string): boolean {
  const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() === true
  return isFile(join(dir, HOME_FILE)) || placeholderPaths(join(dir, HOME_FILE)).some(isFile)
}

/**
 * Refuse a write into the workspace folder `dir` that no longer holds
 * `home.org` (#1694, docs/plans/rename-the-folder.md): no write makes the
 * folder again once it is renamed or moved away, in the Finder or by a sync
 * service carrying another computer's rename, and none lands in a folder
 * that isn't the workspace. It fails as a save does; what it would write
 * stays in the index, and goes out once the folder is found.
 */
export function mustHoldHome(dir: string): void {
  if (!holdsHome(dir)) throw new Error(`Aleph can’t find the workspace folder at ${dir}.`)
}

/** Whether `path`, inside the folder, is a file `listOrgFiles` would list: what a watch reads the names of. */
export function listedByFolder(path: string): boolean {
  const at = path.lastIndexOf('/')
  const place = at === -1 ? '' : path.slice(0, at)
  return (PLACES as readonly string[]).includes(place) && orgName(path.slice(at + 1))
}

/**
 * A listing of the folder (#1345, docs/plans/unread-files.md): the files it
 * read, each with its size and time, and what it couldn't read, by a place
 * (`''`, `calendar`, `library`) or a file's path, with the error's code. Only
 * a missing place or file is left out of both: any other failure is unread,
 * never gone. A file a sync service keeps online only by a placeholder in
 * its place is unread with its service's code: `CLOUD_ONLY` for iCloud
 * (#1363), `NEXTCLOUD_ONLY` and `OWNCLOUD_ONLY` (#1942).
 */
export interface FolderListing {
  files: Map<string, OrgFileStamp>
  unread: Map<string, string>
}

/** The place a path inside the folder lies in: `''` for the root, else its folder. */
const placeOf = (path: string): string => {
  const at = path.lastIndexOf('/')
  return at === -1 ? '' : path.slice(0, at)
}

/** Whether `path` is unread: named in `unread` itself, or lying in a place that is. */
export function isUnread(unread: ReadonlyMap<string, unknown>, path: string): boolean {
  return unread.has(path) || unread.has(placeOf(path))
}

/** The error a reader of the whole folder throws for what it can't read: `key` a place or a file. */
export function unreadError(dir: string, key: string, code: string): Error {
  const what = key === '' ? 'the workspace folder' : (PLACES as readonly string[]).includes(key) ? `${key}/` : key
  return Object.assign(new Error(`${code}: ${what} could not be read`), { code, key, path: join(dir, key) })
}

/**
 * The files of `listing`, for a reader of the whole folder: it throws for
 * the first place that won't list, or the first file passing `only` whose
 * size and time won't read (`unreadError`), since a load that left one out
 * would build an index without its rows.
 */
export function wholeListing(dir: string, listing: FolderListing, only: (path: string) => boolean = () => true): Map<string, OrgFileStamp> {
  for (const [key, code] of listing.unread) {
    if ((PLACES as readonly string[]).includes(key) || only(key)) throw unreadError(dir, key, code)
  }
  return listing.files
}

/** The `.org` files of the whole folder, for a reader that loads them all: it throws for anything it can't read (`wholeListing`). */
export function listWholeFolder(dir: string): Map<string, OrgFileStamp> {
  return wholeListing(dir, listOrgFiles(dir))
}

/** The `.org` files at the root of `dir` and in its `calendar/` and `library/`, each with its size and time, and what won't read. */
export function listOrgFiles(dir: string): FolderListing {
  const out: FolderListing = { files: new Map(), unread: new Map() }
  for (const place of PLACES) listPlace(dir, place, out)
  return out
}

/**
 * The `.org` files of one place into `out`; a place that won't list is
 * unread, one that is missing holds none. A file a sync service's
 * placeholder stands in place of is unread with the service's code (#1363,
 * #1942, `placeholderOfEntry`).
 */
function listPlace(dir: string, place: string, out: FolderListing): void {
  let entries
  try {
    entries = readdirSync(join(dir, place), { withFileTypes: true })
  } catch (err) {
    // why: a missing place holds no files; any other failure is the place unread, so its files keep their rows.
    const code = (err as NodeJS.ErrnoException).code ?? 'unknown'
    if (code !== 'ENOENT') out.unread.set(place, code)
    return
  }
  const at = (name: string): string => (place === '' ? name : `${place}/${name}`)
  const placeholders: Array<{ path: string; code: string }> = []
  for (const e of entries) {
    if (!e.isFile()) continue
    const held = placeholderOfOrg(e.name)
    if (held !== null) placeholders.push({ path: at(held.name), code: held.code })
    else if (orgName(e.name)) stampInto(dir, at(e.name), out)
  }
  // A placeholder stands for its file only while the file itself isn't listed: the service removes it once the file is down.
  for (const { path, code } of placeholders) if (!out.files.has(path) && !out.unread.has(path)) out.unread.set(path, code)
}

/** How often a rebuild that waits for iCloud lists the folder again (#1363). */
const CLOUD_POLL_MS = 500

/**
 * `listing`, once iCloud has downloaded the files it keeps online only
 * (#1363): each one `only` passes is asked for (`askCloudForFile`), then the
 * folder is listed again every `CLOUD_POLL_MS` until none is left or `ms`
 * is out, holding the process. With `ms` 0 it asks, and returns the listing
 * as it was. The open job's rebuild waits; a rebuild elsewhere asks and
 * refuses (`wholeListing`). Only a service Aleph can ask is asked and waited
 * for: a file Nextcloud or ownCloud keeps is left in the listing's unread,
 * with no wait (#1942).
 */
export function waitForCloud(dir: string, listing: FolderListing, ms: number, only: (path: string) => boolean): FolderListing {
  const cloudOnly = (l: FolderListing): string[] =>
    [...l.unread].filter(([key, code]) => placeholderByCode(code)?.asks === true && only(key)).map(([key]) => key)
  const asked = cloudOnly(listing)
  if (asked.length === 0) return listing
  for (const path of asked) askCloudForFile(join(dir, path))
  const waits = ms > 0 ? ` and waits up to ${String(Math.round(ms / 1000))} s` : ''
  console.warn(`[org] iCloud keeps ${asked.join(', ')} online only; Aleph asked for ${asked.length === 1 ? 'it' : 'them'}${waits}`)
  const until = clockNow() + ms
  let now = listing
  while (clockNow() < until) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, CLOUD_POLL_MS)
    now = listOrgFiles(dir)
    if (cloudOnly(now).length === 0) break
  }
  return now
}

/** How often a file kept online only that a reader meets is asked for again (#1400): once a minute at most. */
const ASK_AGAIN_MS = 60_000
/** When each file kept online only was last asked for at a read, by its path. */
const askedAt = new Map<string, number>()
/** The files met in this turn, asked for together once it ends: the open's 64 places' files are one request. */
const asking = new Map<string, string>()

/** Each of `files` (a path and its code) fetched from where it is kept online only: iCloud asked for its placeholders (#1363), in one request, and each file whose bytes are online only read in a process of its own (#1399). A service Aleph can't ask (Nextcloud, ownCloud, #1942), and any other code, is left. */
export function fetchKeptOnline(files: ReadonlyMap<string, string>): void {
  const cloud = [...files].filter(([, code]) => placeholderByCode(code)?.asks === true).map(([file]) => file)
  if (cloud.length > 0) askCloudForFile(...cloud)
  const online = [...files].filter(([, code]) => code === ONLINE_ONLY_CODE).map(([file]) => file)
  if (online.length > 0) downloadByReading(...online)
}

/**
 * A reader met `file` kept online only, with `code` (#1400): it is asked for
 * at most once a minute, with the others met in the same turn, and logged as
 * it is. The reader takes it as away, and nothing writes over it. A file a
 * service Aleph can't ask keeps (#1942) is only logged, as often.
 */
export function askAway(file: string, code: string): void {
  const now = clockNow()
  if (now - (askedAt.get(file) ?? -Infinity) < ASK_AGAIN_MS) return
  askedAt.set(file, now)
  const service = placeholderByCode(code)
  if (service !== null && !service.asks) {
    console.warn(`[workspace] ${file} is kept online only (${code}): Aleph can’t ask ${service.service} for it, and writes nothing over it until it is back`)
    return
  }
  console.warn(`[workspace] ${file} is kept online only (${code}): Aleph asked for it, and writes nothing over it until it is back`)
  if (asking.size === 0) queueMicrotask(sendAsking)
  asking.set(file, code)
}

/** The files met in the turn, fetched together. */
function sendAsking(): void {
  const files = new Map(asking)
  asking.clear()
  fetchKeptOnline(files)
}

/** A listed file's size and time into `out`; one gone since the listing is left out, one whose stat fails otherwise is unread. */
function stampInto(dir: string, path: string, out: FolderListing): void {
  let stat
  try {
    stat = statSync(join(dir, path), { throwIfNoEntry: false })
  } catch (err) {
    // why: a stat that fails with anything but a missing file is the file unread, so its rows stay.
    out.unread.set(path, (err as NodeJS.ErrnoException).code ?? 'unknown')
    return
  }
  if (stat !== undefined) out.files.set(path, stampOf(stat))
}

/** A file's stamp from its stat: its size and time, and whether its size takes no blocks on disk. */
const stampOf = (stat: { size: number; mtimeMs: number; blocks: number }): OrgFileStamp =>
  stat.size > 0 && stat.blocks === 0 ? { size: stat.size, mtimeMs: stat.mtimeMs, noBlocks: true } : { size: stat.size, mtimeMs: stat.mtimeMs }

/** Each file `onlineOnlyAt` judged, by its path, with the stamp it judged at: a stamp is asked of the system once. */
const judged = new Map<string, { at: string; online: boolean }>()

/** Whether a sync service keeps the bytes of `file`, at `stamp`, online only (#1399): only a size that takes no blocks is asked of the system (`isOnlineOnly`), once a stamp. */
function onlineOnlyAt(file: string, stamp: OrgFileStamp): boolean {
  if (stamp.noBlocks !== true) return false
  const at = `${String(stamp.size)}:${String(stamp.mtimeMs)}`
  const was = judged.get(file)
  if (was?.at === at) return was.online
  const online = isOnlineOnly(file)
  judged.set(file, { at, online })
  return online
}

/** Whether a read of `file` now would download its bytes from a sync service (#1399): a reader of one file asks this before it reads. */
export function onlineOnlyFile(file: string): boolean {
  let stat
  try {
    stat = statSync(file, { throwIfNoEntry: false })
  } catch {
    // why: a file whose size won't read is read as any file is, and its read reports what fails.
    return false
  }
  return stat?.isFile() === true && onlineOnlyAt(file, stampOf(stat))
}

/**
 * `listing` as a reader of what changed takes it (#1399): a file `only`
 * passes whose bytes a sync service keeps online only, and whose size or
 * time is not its record's or that has none, is unread with `ONLINE_ONLY`,
 * out of the files, since a read here would download it and hold this
 * process meanwhile (TN3150). A file as recorded stays: nothing reads it.
 * A copy of the listing; the listing itself when no stamp takes no
 * blocks, so `records` is read only then.
 */
export function withOnlineOnly(
  dir: string,
  listing: FolderListing,
  records: () => ReadonlyMap<string, OrgFileStamp>,
  only: (path: string) => boolean,
): FolderListing {
  if (![...listing.files.values()].some((stamp) => stamp.noBlocks === true)) return listing
  const recorded = records()
  const out: FolderListing = { files: new Map(listing.files), unread: new Map(listing.unread) }
  for (const [path, stamp] of listing.files) {
    if (stamp.noBlocks !== true || !only(path)) continue
    const r = recorded.get(path)
    if (r?.size === stamp.size && r.mtimeMs === stamp.mtimeMs) continue
    if (!onlineOnlyAt(join(dir, path), stamp)) continue
    out.files.delete(path)
    out.unread.set(path, ONLINE_ONLY_CODE)
  }
  return out
}

/** Whether `code` names a file kept online only (#1363, #1399, #1942): judged at every listing, fetched at each retry when its service can be asked, told after a minute. */
export const keptOnline = (code: string): boolean => placeholderByCode(code) !== null || code === ONLINE_ONLY_CODE

/** The size and time of each of `paths` the folder holds: a listing of those files alone. */
export function stampsOf(dir: string, paths: Iterable<string>): Map<string, OrgFileStamp> {
  const out = new Map<string, OrgFileStamp>()
  for (const path of paths) {
    const stat = statSync(join(dir, path), { throwIfNoEntry: false })
    if (stat?.isFile() === true) out.set(path, stampOf(stat))
  }
  return out
}

/**
 * What a file's written mark says (backlog #1845, docs/plans/sync-order.md):
 * the blob id it names, the version the file was written as (null with no
 * mark), and whether that is the blob of the text without it, which makes
 * the file a write of Aleph's, on this computer or another.
 */
export interface FileMark {
  base: string | null
  valid: boolean
}

/** The mark of a file whose text without it has the blob id `blob`. */
const markOf = (mark: string | null, blob: string): FileMark => ({ base: mark, valid: mark === blob })

/** The texts of `paths`, read from the folder, each without its written mark. */
export function readOrgTexts(dir: string, paths: Iterable<string>): Map<string, string> {
  const out = new Map<string, string>()
  for (const path of paths) out.set(path, splitWrittenMark(readFileSync(join(dir, path), 'utf8')).body)
  return out
}

/**
 * The files whose text differs from what the index recorded, read: a text
 * for each one changed or added, null for each gone. A file whose size and
 * time are as recorded is not read; one read whose blob is the recorded one
 * is no change, and `same` hears its new size and time, so a sync service
 * that only touched it is read once. `only` keeps the files a load reads.
 *
 * Each file is read as bytes and hashed once, from them (EA15b part 4, E49):
 * one only touched makes no text. `blobs` takes each changed text's blob id,
 * and `found` its bytes, where they are the text's own. Bytes that are no
 * UTF-8 take the blob of the text they read as, and give no bytes.
 *
 * Only a missing file is gone (#1345): a place or a file the listing
 * couldn't read, or a file whose read fails otherwise, is left out of the
 * result and named in `unread` with its error's code.
 *
 * A file's written mark is taken off as it is read (#1845): its text, its
 * blob and its bytes are those of the rest, so a file that only gained a
 * mark is no change. `marks` takes what each changed file's mark says.
 */
export function changedFiles(
  dir: string,
  records: ReadonlyMap<string, OrgFileRecord>,
  only: (path: string) => boolean,
  listing: FolderListing = listOrgFiles(dir),
  same?: (path: string, record: OrgFileRecord) => void,
  blobs?: Map<string, string>,
  found?: Map<string, Uint8Array>,
  unread?: Map<string, string>,
  marks?: Map<string, FileMark>,
): Map<string, string | null> {
  const changed = new Map<string, string | null>()
  for (const [key, code] of listing.unread) if ((PLACES as readonly string[]).includes(key) || only(key)) unread?.set(key, code)
  for (const [path, stamp] of listing.files) {
    if (!only(path)) continue
    const r = records.get(path)
    if (r?.size === stamp.size && r.mtimeMs === stamp.mtimeMs) continue
    let read: Buffer
    try {
      read = readFileSync(join(dir, path))
    } catch (err) {
      // why: gone between the listing and the read is a removal; any other failure is the file unread, kept out of the result so its rows stay.
      const code = (err as NodeJS.ErrnoException).code ?? 'unknown'
      if (code !== 'ENOENT') unread?.set(path, code)
      else if (r !== undefined) changed.set(path, null)
      continue
    }
    const { body: bytes, mark } = splitWrittenMarkBytes(read)
    let blob = blobOfBytes(bytes)
    if (blob === r?.blob) {
      same?.(path, { blob, size: stamp.size, mtimeMs: stamp.mtimeMs })
      continue
    }
    const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')
    const whole = isUtf8(bytes)
    if (!whole) blob = blobId(text)
    if (blob === r?.blob) {
      same?.(path, { blob, size: stamp.size, mtimeMs: stamp.mtimeMs })
      continue
    }
    changed.set(path, text)
    blobs?.set(path, blob)
    marks?.set(path, markOf(mark, blob))
    if (whole) found?.set(path, bytes)
  }
  for (const path of records.keys()) if (!listing.files.has(path) && !isUnread(listing.unread, path)) changed.set(path, null)
  return changed
}

/** `texts` with `changes` laid over them. */
export function withChanges(texts: FolderTexts, changes: FolderChanges): Map<string, string> {
  const out = new Map(texts)
  for (const [path, text] of changes) {
    if (text === null) out.delete(path)
    else out.set(path, text)
  }
  return out
}

/** The list of a write's renames, in app data beside the texts it places. */
const LIST = 'renames.json'

type Step = { from: string; to: string } | { remove: string }

/**
 * Write `changes` into the folder `dir`: each text through a file in
 * `staging` (in app data, made if new) and a rename, each null by removing
 * the file. Returns what each written file holds, as the index records it.
 */
export function writeOrgFiles(dir: string, staging: string, changes: FolderChanges): { wrote: Map<string, OrgFileRecord>; gone: string[] } {
  if (changes.size === 0) return { wrote: new Map(), gone: [] }
  if (!existsSync(dir)) throw new Error(`Aleph can’t find the workspace folder at ${dir}.`)
  mkdirSync(staging, { recursive: true })
  const steps = new Map<string, string | null>()
  const blobs = new Map<string, string>()
  let n = 0
  for (const [path, text] of changes) {
    if (text === null) {
      steps.set(path, null)
      continue
    }
    const from = join(staging, `${n++}.org`)
    writeFileSync(from, text, 'utf8')
    steps.set(path, from)
    blobs.set(path, blobId(text))
  }
  return landOrgFiles(dir, staging, steps, blobs)
}

/**
 * A save's new texts staged in app data (EA15b, part 1c), each ready to land
 * by a rename: the folder's file, and Aleph's copy of it (`LastWritten`).
 */
export interface StagedTexts {
  /** The staged file of each text, by its path in the folder. */
  files: Map<string, string>
  /** The staged copy of each, by the same path. */
  copies: Map<string, string>
}

/** Where each of `paths` is staged, named after `label`, which no other write staging now takes. */
export function stagedNames(staging: string, label: string, paths: Iterable<string>): StagedTexts {
  const staged: StagedTexts = { files: new Map(), copies: new Map() }
  let n = 0
  for (const path of paths) {
    staged.files.set(path, join(staging, `${label}-${n}.org`))
    staged.copies.set(path, join(staging, `${label}-${n++}.copy.org`))
  }
  return staged
}

/**
 * Stage `texts` in `staging` through the thread pool: the half of a write
 * that costs its size, off the main process (EA15b, part 1c).
 */
export async function stageTexts(staging: string, label: string, texts: ReadonlyMap<string, Uint8Array>): Promise<StagedTexts> {
  await mkdir(staging, { recursive: true })
  const staged = stagedNames(staging, label, texts.keys())
  await Promise.all(
    [...texts].flatMap(([path, bytes]) => [writeWhole(present(staged.files.get(path)), bytes), writeWhole(present(staged.copies.get(path)), bytes)]),
  )
  return staged
}

/**
 * `bytes` written to `file` through the thread pool, in one request. The
 * promises' `writeFile` writes 512 KiB a request and waits a turn of the
 * event loop for each: 207 turns for a 106 MB file, each behind whatever
 * holds the loop (E1, docs/efficiency-audit.md). This takes three.
 */
export async function writeWhole(file: string, bytes: Uint8Array): Promise<void> {
  const handle = await open(file, 'w')
  try {
    let at = 0
    while (at < bytes.length) at += (await handle.write(bytes, at, bytes.length - at, at)).bytesWritten
  } finally {
    await handle.close()
  }
}

/** The same, holding the process: a small save, and one that has to land now. */
export function stageTextsSync(staging: string, label: string, texts: ReadonlyMap<string, Uint8Array>): StagedTexts {
  mkdirSync(staging, { recursive: true })
  const staged = stagedNames(staging, label, texts.keys())
  for (const [path, bytes] of texts) {
    writeFileSync(present(staged.files.get(path)), bytes)
    writeFileSync(present(staged.copies.get(path)), bytes)
  }
  return staged
}

/** What a write staged and never landed, removed. */
export function unstage(staged: StagedTexts): void {
  for (const file of [...staged.files.values(), ...staged.copies.values()]) rmSync(file, { force: true })
}

/**
 * Land a staged write in the folder `dir`: for each path, its staged file
 * renamed over it, or for a null the file removed; several behind the list
 * an open finishes. Returns what each written file holds, as the index
 * records it, named by `blobs`.
 *
 * With `mark`, a session's save (backlog #1845, docs/plans/sync-order.md):
 * each staged file whose last line ends, or that is empty, gains the
 * written mark naming its blob before anything lands, so the file says by
 * itself that Aleph wrote it. Its record keeps the blob of the text without
 * it, and the file's own size and time.
 */
export function landOrgFiles(
  dir: string,
  staging: string,
  changes: ReadonlyMap<string, string | null>,
  blobs: ReadonlyMap<string, string>,
  mark = false,
): { wrote: Map<string, OrgFileRecord>; gone: string[] } {
  const wrote = new Map<string, OrgFileRecord>()
  const gone: string[] = []
  if (changes.size === 0) return { wrote, gone }
  if (!existsSync(dir)) throw new Error(`Aleph can’t find the workspace folder at ${dir}.`)
  if (mark) for (const [path, from] of changes) if (from !== null) markStaged(from, present(blobs.get(path)))
  const steps: Step[] = [...changes].map(([path, from]) => (from === null ? { remove: path } : { from, to: path }))
  // Several land as one: the list first, which an open finishes.
  const several = steps.length > 1
  if (several) writeFileSync(join(staging, LIST), JSON.stringify({ dir, steps }))
  runSteps(dir, steps)
  if (several) rmSync(join(staging, LIST), { force: true })
  for (const [path, from] of changes) {
    if (from === null) gone.push(path)
    else wrote.set(path, stamped(dir, path, present(blobs.get(path))))
  }
  return { wrote, gone }
}

/** The written mark naming `blob` appended to the staged file `file`, when its last line ends or it is empty: its last byte read, and the line written, through one handle. */
function markStaged(file: string, blob: string): void {
  const fd = openSync(file, 'a+')
  try {
    const size = fstatSync(fd).size
    if (size > 0) {
      const last = new Uint8Array(1)
      readSync(fd, last, 0, 1, size - 1)
      if (last[0] !== 0x0a) return
    }
    writeSync(fd, writtenMarkLine(blob))
  } finally {
    closeSync(fd)
  }
}

/** What the file at `path` holds once `text` is written there, as the index records it. */
export function recordOf(dir: string, path: string, text: string): OrgFileRecord {
  return stamped(dir, path, blobId(text))
}

/** The file at `path` as the index records it, its text's blob id `blob`. */
export function stamped(dir: string, path: string, blob: string): OrgFileRecord {
  const stat = statSync(join(dir, path))
  return { blob, size: stat.size, mtimeMs: stat.mtimeMs }
}

/** Each step of a write, in order; one done already (its text gone from app data) is passed. */
function runSteps(dir: string, steps: readonly Step[]): void {
  for (const step of steps) {
    if ('remove' in step) {
      rmSync(join(dir, step.remove), { force: true })
      continue
    }
    if (!existsSync(step.from)) continue
    const to = join(dir, step.to)
    // Never the workspace folder itself: only the layout's own folders.
    if (dirname(to) !== dir && !existsSync(dirname(to))) mkdirSync(dirname(to))
    try {
      renameSync(step.from, to)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
      // App data on another disk: a copy beside the file, renamed over it.
      const copy = `${to}.aleph-tmp`
      try {
        copyFileSync(step.from, copy)
        renameSync(copy, to)
        rmSync(step.from, { force: true })
      } finally {
        rmSync(copy, { force: true })
      }
    }
  }
}

/**
 * Finish a write of several files that stopped between its renames, when
 * one did: at an open, before the folder is read. True when one did. What a
 * save staged and never landed goes either way.
 */
export function finishOrgWrite(dir: string, staging: string): boolean {
  const list = join(staging, LIST)
  if (!existsSync(list)) {
    rmSync(staging, { recursive: true, force: true })
    return false
  }
  try {
    const { dir: was, steps } = JSON.parse(readFileSync(list, 'utf8')) as { dir: string; steps: Step[] }
    // A list another folder left lands nowhere.
    if (was === dir) runSteps(dir, steps)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  return true
}

/**
 * What Aleph last wrote to each of the folder's files, kept in app data
 * beside the index, by the file's path: written with every write, and read
 * when a file changed outside Aleph.
 *
 * A copy a save wrote is marked as the writer's render (EA15b,
 * docs/plans/ea15-the-budgets.md, part 1): the text a save by heading starts
 * from when the writer doesn't hold the file (`rendered`). Every other copy
 * (a file as found outside Aleph, one another computer wrote, one copied in
 * from the folder) is unmarked before it is written, but a rebuild's own
 * write of the folder, whose copies are that render (`markRendered`, EA15b
 * part 2d), and a save unmarks its
 * files before it writes them, so a stop between the two leaves no mark on a
 * copy the folder has moved past. A file as found outside Aleph whose render
 * is the text found is marked again by the save that rendered it (EA15b
 * part 4, E50). The marks are a list beside the copies.
 */
export class LastWritten {
  private marks: Set<string> | null = null

  constructor(private readonly root: string) {}

  /**
   * Keep what a write put in the folder: a text for each file written, null
   * for each removed. Unmarked. `bytes` holds a text's bytes where the caller
   * has them, written as they are (EA15b part 4, E49).
   */
  write(changes: FolderChanges, bytes?: ReadonlyMap<string, Uint8Array>): void {
    this.unmark(changes.keys())
    for (const [path, text] of changes) {
      const at = join(this.root, path)
      if (text === null) {
        rmSync(at, { force: true })
        continue
      }
      mkdirSync(dirname(at), { recursive: true })
      const made = bytes?.get(path)
      if (made !== undefined) writeFileSync(at, made)
      else writeFileSync(at, text, 'utf8')
    }
  }

  /**
   * Keep what a save wrote, from the copies it staged (`stageTexts`, EA15b,
   * part 1c): each renamed into place, or for a null removed, and marked as
   * the writer's render, after the folder holds it.
   */
  placeRendered(staged: ReadonlyMap<string, string | null>): void {
    this.unmark(staged.keys())
    const marks = this.readMarks()
    let changed = false
    for (const [path, from] of staged) {
      const at = join(this.root, path)
      if (from === null) {
        rmSync(at, { force: true })
        continue
      }
      mkdirSync(dirname(at), { recursive: true })
      renameSync(from, at)
      if (marks.has(path)) continue
      marks.add(path)
      changed = true
    }
    if (changed) this.saveMarks(marks)
  }

  /**
   * Keep files as found outside Aleph, from the copies the jobs process
   * staged of them (`found-job.ts`, EA15b part 4): unmarked, then each
   * renamed into place. No text of theirs is read here.
   */
  placeFound(staged: ReadonlyMap<string, string>): void {
    this.unmark(staged.keys())
    for (const [path, from] of staged) {
      const at = join(this.root, path)
      mkdirSync(dirname(at), { recursive: true })
      renameSync(from, at)
    }
  }

  /**
   * The copies of `paths` are the writer's render of the index as it
   * stands: a rebuild's write of the folder, which renders every file from
   * the index the session opens (EA15b part 2d).
   */
  markRendered(paths: Iterable<string>): void {
    const marks = this.readMarks()
    for (const path of paths) marks.add(path)
    this.saveMarks(marks)
  }

  /** The copies of `paths` are no render: before a write moves the folder past them. */
  unmark(paths: Iterable<string>): void {
    const marks = this.readMarks()
    let changed = false
    for (const path of paths) changed = marks.delete(path) || changed
    if (changed) this.saveMarks(marks)
  }

  /** Whether the copy of `path` is the writer's render. */
  isRendered(path: string): boolean {
    return this.readMarks().has(path)
  }

  /** What the writer last rendered and wrote to `path`, when its copy is that; null otherwise. */
  rendered(path: string): string | null {
    return this.readMarks().has(path) ? this.read(path) : null
  }

  /** What Aleph last wrote to `path`; null when it holds none. */
  read(path: string): string | null {
    try {
      return readFileSync(join(this.root, path), 'utf8')
    } catch (err) {
      // why: a file Aleph never wrote has no copy; any other failure is printed, since a merge then has no base for the file.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`[org] the copy of what Aleph last wrote to ${path} could not be read:`, err)
      return null
    }
  }

  /** What Aleph last wrote to each of `paths` it holds. */
  readAll(paths: Iterable<string>): Map<string, string> {
    const out = new Map<string, string>()
    for (const path of paths) {
      const text = this.read(path)
      if (text !== null) out.set(path, text)
    }
    return out
  }

  /** Where its copy of `path` lies, for a reader that reads it there (History's version after a catch-up, E107); null with none. */
  fileOf(path: string): string | null {
    const at = join(this.root, path)
    return existsSync(at) ? at : null
  }

  /** Whether it holds a copy of `path`. */
  has(path: string): boolean {
    return existsSync(join(this.root, path))
  }

  /** A copy of the folder's file at `path`, as it stands, without its written mark: one Aleph wrote, unchanged since. Unmarked. */
  copyFrom(dir: string, path: string): void {
    this.unmark([path])
    const at = join(this.root, path)
    mkdirSync(dirname(at), { recursive: true })
    writeFileSync(at, splitWrittenMarkBytes(readFileSync(join(dir, path))).body)
  }

  /** Keep `files` alone: every other copy goes, and every mark. */
  replaceAll(files: FolderTexts): void {
    rmSync(this.root, { recursive: true, force: true })
    this.marks = new Set()
    this.write(files)
  }

  private readMarks(): Set<string> {
    if (this.marks !== null) return this.marks
    try {
      const list = JSON.parse(readFileSync(join(this.root, MARKS), 'utf8')) as unknown
      this.marks = new Set(Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string') : [])
    } catch (err) {
      // why: no list yet means no copy is a render, which only makes the writer render those files whole; a list that won't read or parse is printed.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[org] the list of rendered copies could not be read:', err)
      this.marks = new Set()
    }
    return this.marks
  }

  /** The list written whole through a rename: a stop leaves the old one or the new. */
  private saveMarks(marks: Set<string>): void {
    mkdirSync(this.root, { recursive: true })
    const at = join(this.root, MARKS)
    writeFileSync(`${at}.tmp`, JSON.stringify([...marks].sort()), 'utf8')
    renameSync(`${at}.tmp`, at)
  }
}

/** The list of copies marked as the writer's render, beside them: no path the layout names starts with a dot. */
const MARKS = '.rendered.json'

/** Where the index keeps what Aleph last wrote to each file (`LastWritten`). */
export function lastWrittenDir(indexDir: string): string {
  return join(indexDir, 'written')
}

/** Where a write of several files keeps its texts and its list, in the index's folder. */
export function orgWriteStaging(indexDir: string): string {
  return join(indexDir, 'org-write')
}
