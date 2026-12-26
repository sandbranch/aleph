// The files changed outside Aleph: which they are, what a writer named, and their texts read
// here or taken from the jobs process's read.
// Split out of workspace-session.ts (code health, CH3 step 4): the code is moved as it was,
// its shared names read from the open's context (`./context.ts`).
import { isUtf8 } from 'node:buffer'
import { readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { namedByLayout, splitWrittenMarkBytes } from '@aleph/org'
import { partStands } from '../org-sync/reload-parts.js'
import { isFoundCopy, type FoundFile } from '../found-job.js'
import { blobId, blobOfBytes, readAheadRender, readOrgFileRecords, recordFound, takeAhead, type OrgFileRecord } from '../org-file-state.js'
import {
  changedFiles,
  fetchKeptOnline,
  isUnread,
  keptOnline,
  listOrgFiles,
  stamped,
  stampsOf,
  withOnlineOnly,
  type FileMark,
  type FolderListing,
} from '../workspace-folder.js'
import { recordFile } from '../workspace-files.js'
import { TRASH_FILE, readTrashFile, trashFileStands, trashRecord } from '../workspace-trash.js'
import { type SessionOpen, type Found, CLOUD_NOTICE_MS, ORG_FLUSH_DEBOUNCE_MS, Stale, UNREAD_FIRST_MS, UNREAD_MAX_MS } from './context.js'
import { present, now as clockNow } from '@aleph/shared'

/** How a log line names a place or a file the folder couldn't read. */
const unreadName = (key: string): string => (key === '' ? 'the workspace folder' : key.endsWith('.org') ? key : `${key}/`)

export function installOutside(s: SessionOpen): void {
  /**
   * The folder listed (#1345, docs/plans/unread-files.md): a file that
   * couldn't be read, whose next read is not due yet, is named unread with
   * its code, and left out of the files, so no pass reads it before then. A
   * place that won't list is tried at every listing. So is a file iCloud
   * keeps online only (#1363): the listing reads its placeholder itself.
   * So is a file whose bytes a sync service keeps online only (#1399),
   * which the listing names unread before any pass reads it.
   */
  s.listFolder = (): FolderListing => {
    const listing = withOnlineOnly(s.folder, listOrgFiles(s.folder), () => readOrgFileRecords(s.db), namedByLayout)
    const now = clockNow()
    for (const [key, entry] of s.unread) {
      if (keptOnline(entry.code) || now >= entry.next || !listing.files.has(key)) continue
      listing.files.delete(key)
      listing.unread.set(key, entry.code)
    }
    return listing
  }

  /** A file kept online only fetched (#1363, #1399): at its first note, and at each retry that comes due. */
  const fetchIfKeptOnline = (key: string, code: string): void => {
    if (keptOnline(code)) fetchKeptOnline(new Map([[join(s.folder, key), code]]))
  }

  /** What the window hears of `found`: a file kept online only once it has stood `CLOUD_NOTICE_MS`, anything else at once (#1363, #1399). */
  const tellable = (found: ReadonlyMap<string, string>, now: number): Map<string, string> =>
    new Map([...found].filter(([key, code]) => !keptOnline(code) || now - (s.unread.get(key)?.since ?? now) >= CLOUD_NOTICE_MS))

  /**
   * What a pass couldn't read (`found`, by a place or a file, with its
   * code), taken: each logged once as it starts failing, or as its code
   * changes (an error), and once as it reads again (a warning); a read
   * again that fails doubles its wait, up to `UNREAD_MAX_MS`. `scope` names what the pass read: with
   * null, the whole folder, so an entry it didn't find reads again. Then a
   * file held back that reads now is written (`releaseHeld`). The windows are told of each file
   * once a session (#1362, `../unread-notice.ts`); of a file iCloud keeps online only, asked for at
   * each try, once it has stood `CLOUD_NOTICE_MS` (#1363).
   */
  s.noteUnread = (found: ReadonlyMap<string, string>, scope: ReadonlySet<string> | null): void => {
    const now = clockNow()
    for (const [key, code] of found) {
      const was = s.unread.get(key)
      if (was?.code !== code) {
        console.error(`[org] ${unreadName(key)} could not be read (${code}): its rows stay as they are, no save writes it, and it is read again`)
        s.unread.set(key, { code, wait: UNREAD_FIRST_MS, next: now + UNREAD_FIRST_MS, since: now })
        fetchIfKeptOnline(key, code)
      } else if (now >= was.next) {
        const wait = Math.min(was.wait * 2, UNREAD_MAX_MS)
        s.unread.set(key, { code, wait, next: now + wait, since: was.since })
        fetchIfKeptOnline(key, code)
      }
    }
    for (const key of [...s.unread.keys()]) {
      if (found.has(key) || (scope !== null && !scope.has(key))) continue
      s.unread.delete(key)
      console.warn(`[org] ${unreadName(key)} reads again`)
    }
    s.noticeUnread(tellable(found, now))
    s.releaseHeld()
  }

  /**
   * The files a save held back since they couldn't be read, and that read
   * now: the writer renders them at the next save, after the reload that
   * goes before it merges by heading what changed in them outside Aleph
   * with what the index holds (#1345). While this computer writes the files.
   */
  s.releaseHeld = (): void => {
    if (!s.role.writing || s.held.size === 0) return
    const free = [...s.held].filter((path) => !isUnread(s.unread, path))
    if (free.length === 0) return
    for (const path of free) s.held.delete(path)
    takeAhead(s.db, free)
    s.writer.touch(free)
    s.markDirty()
    s.armSave(ORG_FLUSH_DEBOUNCE_MS)
  }

  /**
   * The files changed outside Aleph since it last wrote them, read: a text
   * for each one changed or new, null for each gone. A file only touched
   * is recorded again, and read no more. `blobs` and `found` take each
   * changed text's blob id and bytes, hashed once as they were read (E49),
   * and `marks` what each one's written mark says (#1845).
   * What couldn't be read is left out, and noted (`noteUnread`).
   */
  s.outside = (
    listing = s.listFolder(),
    blobs?: Map<string, string>,
    found?: Map<string, Uint8Array>,
    marks?: Map<string, FileMark>,
  ): Map<string, string | null> => {
    const unread = new Map<string, string>()
    const changed = changedFiles(
      s.folder,
      readOrgFileRecords(s.db),
      namedByLayout,
      listing,
      (path, r) => {
        recordFound(s.db, new Map([[path, r]]), [])
      },
      blobs,
      found,
      unread,
      marks,
    )
    s.noteUnread(unread, null)
    return changed
  }

  /**
   * How many of `paths` changed outside Aleph since it last wrote them:
   * those files alone, each read only where its size or time moved, as
   * `outside` reads the folder. What a large save's landing asks of the
   * files it would write (EA15b part 3).
   */
  s.outsideAmong = (paths: readonly string[]): number => {
    // A file that couldn't be read is no save's to write: its landing leaves it out (`holdUnread`).
    const readable = paths.filter((path) => !isUnread(s.unread, path))
    if (readable.length === 0) return 0
    const all = readOrgFileRecords(s.db)
    const records = new Map<string, OrgFileRecord>()
    for (const path of readable) {
      const record = all.get(path)
      if (record !== undefined) records.set(path, record)
    }
    const unread = new Map<string, string>()
    const listing = withOnlineOnly(s.folder, { files: stampsOf(s.folder, readable), unread: new Map() }, () => records, namedByLayout)
    const changed = changedFiles(
      s.folder,
      records,
      namedByLayout,
      listing,
      (path, r) => {
        recordFound(s.db, new Map([[path, r]]), [])
      },
      undefined,
      undefined,
      unread,
    )
    // A file gone from the folder is no change outside Aleph: its rows stay, and the save writes it (#2019).
    const met = [...changed.values()].filter((text) => text !== null).length
    s.noteUnread(unread, new Set(readable))
    return met
  }

  /**
   * The files held back on a computer that doesn't write the files, taken now that the writer's file holds what this
   * computer's save rendered (#1454): the folder holds the edit, and the next save, which reads the file's record, finds
   * nothing to hold. Before, the mark stayed until this computer took the role, when a take's log arrived ahead of the
   * writer's file. The render is stored with the mark, so a relaunch keeps it (#2007). One held since the folder
   * couldn't read it, or at an open, has no render, and waits for that read or for the role.
   */
  const caughtUp = (taken: ReadonlyMap<string, Found | null>): void => {
    const caught: string[] = []
    for (const [path, file] of taken) {
      const rendered = readAheadRender(s.db, path)
      if (rendered === undefined) continue
      // A file the writer wrote before it took this computer's edit keeps the mark: a later one may hold it.
      if (rendered !== (file === null ? null : file.record.blob)) continue
      caught.push(path)
      s.held.delete(path)
    }
    if (caught.length > 0) takeAhead(s.db, caught)
  }

  /**
   * The files of `changed` a writer named (EA13b, §6), and the trash file,
   * recorded as written: the base an edit made outside Aleph is read
   * against. Their content arrives by that writer's log. On the computer
   * that writes the files, each is named in its tenure too, as a read by
   * heading and a save name theirs: the save after a take that finds the
   * file as its index renders it writes nothing and names nothing, and a
   * tenure naming a version the folder no longer holds keeps the next
   * writer waiting for it (#1845). On a computer that doesn't write the
   * files, one it held back whose render the file holds is held back no
   * more (`caughtUp`, #1454). The paths taken.
   */
  s.takeNamed = (
    changed: ReadonlyMap<string, Found | null>,
    named: (path: string, blob: string | null) => boolean,
    namedTrash: (hash: string) => boolean,
  ): string[] => {
    const found = new Map<string, OrgFileRecord>()
    const gone: string[] = []
    const taken = new Map<string, Found | null>()
    for (const [path, file] of changed) {
      if (!named(path, file === null ? null : file.record.blob)) continue
      if (file === null) gone.push(path)
      else found.set(path, file.record)
      taken.set(path, file)
    }
    if (taken.size > 0) {
      recordFound(s.db, found, gone)
      s.keepFound(taken)
      if (!s.role.writing) caughtUp(taken)
    }
    const trash = readTrashFile(s.folder)
    let trashTaken: string | undefined
    if (trash.kind === 'text' && !trashFileStands(trashRecord(s.db), trash) && namedTrash(trash.sha256)) {
      recordFile(s.db, TRASH_FILE, trash.sha256, clockNow())
      trashTaken = trash.sha256
    }
    // A computer that doesn't write the files names nothing (`wrote`).
    if (taken.size > 0 || trashTaken !== undefined)
      s.role.wrote(new Map([...taken].map(([path, file]) => [path, file === null ? null : file.record.blob])), trashTaken)
    return [...taken.keys()]
  }

  /** A file read in this process, as a reload takes it: its text in hand. */
  const inHand = (text: string, record: OrgFileRecord, mark: FileMark, bytes: Uint8Array | null = null): Found => ({
    record,
    ended: text.length === 0 || text.endsWith('\n'),
    part: null,
    text: () => text,
    bytes,
    copy: null,
    stored: false,
    mark,
  })

  /**
   * The files changed outside Aleph, read here (`outside`): each with its
   * text in hand, its blob hashed once from its bytes, and its size and
   * time as they stand after the read; null for one gone.
   */
  s.foundHere = (listing?: FolderListing): Map<string, Found | null> => {
    const blobs = new Map<string, string>()
    const bytes = new Map<string, Uint8Array>()
    const marks = new Map<string, FileMark>()
    const out = new Map<string, Found | null>()
    for (const [path, text] of s.outside(listing, blobs, bytes, marks)) {
      out.set(path, text === null ? null : inHand(text, stamped(s.folder, path, present(blobs.get(path))), present(marks.get(path)), bytes.get(path) ?? null))
    }
    return out
  }

  /**
   * The files the jobs process read (`found-job.ts`), as a reload takes
   * them. One only touched is recorded again. One whose size or time
   * moved since the job read it, or that is back after it found it gone,
   * is left to the next read, its staged copy removed. A changed one
   * holds no text: `text()` reads the folder's file where the reload
   * needs it whole, and throws `Stale` when it is no longer the file read.
   * One the job couldn't read is unread (#1345): left out, and noted, with
   * what `listing`, the folder as the watch listed it, couldn't read.
   */
  s.foundAway = (files: readonly FoundFile[], listing?: FolderListing): Map<string, Found | null> => {
    const out = new Map<string, Found | null>()
    const records = readOrgFileRecords(s.db)
    const unread = new Map<string, string>()
    // A place, or a file the layout names.
    for (const [key, code] of listing?.unread ?? []) if (!key.endsWith('.org') || namedByLayout(key)) unread.set(key, code)
    let moved = false
    for (const file of files) {
      if (file.state === 'unread') {
        unread.set(file.path, file.code)
        continue
      }
      if (file.state === 'same') {
        recordFound(s.db, new Map([[file.path, file.record]]), [])
        continue
      }
      const now = stampsOf(s.folder, [file.path]).get(file.path)
      if (file.state === 'gone') {
        if (now !== undefined) moved = true
        else if (records.has(file.path)) out.set(file.path, null)
        continue
      }
      if (now?.size !== file.record.size || now.mtimeMs !== file.record.mtimeMs) {
        if (file.copy !== null) rmSync(file.copy, { force: true })
        moved = true
        continue
      }
      const { path, record } = file
      let text: string | null = null
      out.set(path, {
        record,
        ended: file.ended,
        part: file.part !== null && partStands(path, file.part) ? file.part : null,
        text: () => {
          if (text !== null) return text
          let bytes: Uint8Array
          try {
            bytes = splitWrittenMarkBytes(readFileSync(join(s.folder, path))).body
          } catch {
            throw new Stale(path)
          }
          const read = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')
          if ((isUtf8(bytes) ? blobOfBytes(bytes) : blobId(read)) !== record.blob) throw new Stale(path)
          text = read
          return read
        },
        bytes: null,
        copy: file.copy,
        stored: file.stored,
        mark: file.mark,
      })
    }
    s.noteUnread(unread, listing === undefined ? new Set(files.map((file) => file.path)) : null)
    // What moved since is the watch's to read next.
    if (moved) s.watchSoon(0)
    return out
  }

  /**
   * Aleph's copies take the files as found: a text in hand written, a
   * copy the jobs process staged renamed into place, one gone removed.
   */
  s.keepFound = (files: ReadonlyMap<string, Found | null>) => {
    const texts = new Map<string, string | null>()
    const bytes = new Map<string, Uint8Array>()
    const staged = new Map<string, string>()
    for (const [path, file] of files) {
      if (file !== null && file.copy !== null) {
        staged.set(path, file.copy)
        continue
      }
      texts.set(path, file === null ? null : file.text())
      if (file !== null && file.bytes !== null) bytes.set(path, file.bytes)
    }
    if (texts.size > 0) s.last.write(texts, bytes)
    if (staged.size > 0) s.last.placeFound(staged)
  }

  /** The texts of the files found, each read where it isn't in hand: for a merge or a rebuild that takes them whole. */
  s.textsOf = (files: ReadonlyMap<string, Found | null>): Map<string, string | null> =>
    new Map([...files].map(([path, file]) => [path, file === null ? null : file.text()]))

  /**
   * The files of `listing` whose size or time is not the one recorded,
   * with the recorded ones it lacks and could read, as `changedFiles` picks the files it
   * reads, and their sizes together.
   */
  s.movedIn = (listing: FolderListing): { paths: string[]; bytes: number } => {
    const records = readOrgFileRecords(s.db)
    const paths: string[] = []
    let bytes = 0
    for (const [path, stamp] of listing.files) {
      if (!namedByLayout(path)) continue
      const r = records.get(path)
      if (r?.size === stamp.size && r.mtimeMs === stamp.mtimeMs) continue
      paths.push(path)
      bytes += stamp.size
    }
    // A recorded file the listing couldn't read is no change (#1345).
    for (const path of records.keys()) if (!listing.files.has(path) && !isUnread(listing.unread, path)) paths.push(path)
    return { paths, bytes }
  }

  /**
   * Whether `listing` says something of iCloud's placeholders and files whose bytes are online only (#1363, #1399)
   * the session hasn't noted: one new, one whose retry is due, or one the session
   * holds that is gone. The poll then reloads, and the reload notes it.
   */
  s.cloudNews = (listing: FolderListing): boolean => {
    const now = clockNow()
    for (const [key, code] of listing.unread) {
      if (!keptOnline(code) || !namedByLayout(key)) continue
      const was = s.unread.get(key)
      if (was?.code !== code || now >= was.next) return true
    }
    for (const [key, entry] of s.unread) if (keptOnline(entry.code) && !listing.unread.has(key)) return true
    return false
  }

  /** The copies a read in the jobs process staged that no reload took, removed: the files its label names. */
  s.dropFound = (label: string) => {
    try {
      for (const name of readdirSync(s.staging)) if (isFoundCopy(label, name)) rmSync(join(s.staging, name), { force: true })
    } catch {
      // why: with no staging folder nothing was staged; a copy left behind is a read of files already on disk, which the next drop or read replaces.
    }
  }
}
