// The open workspace's synced folder as a carrier of identity documents
// (docs/plans/n1-identity.md, D17 and section 4.3). Under `.aleph/identity/`:
//
//   requests/<word>.json               a request, under its device's word, deleted by its author alone
//   approvals/<device>.json            a copy of the record that approves a waiting computer
//   <person>/devices/<device>.json     a record
//   <person>/removals/<device>.json    a removal
//   <person>/holders/<device>.json     a holder statement: that device holds the person's key
//
// Anyone who can write to the folder can write these files, so a read hands
// back only a document that passed its check (`documents.ts`): its name agrees
// with its content and its signature verifies. Every file is opened, read and
// written through `folder-file.ts`, which never follows a link, never waits on
// a file and never reads past 4,096 bytes, and whose writes stay inside the
// folder. A file a sync service keeps online only is asked for, at most once a
// minute, and reads as absent until it is back.
//
// Which documents are read how (docs/plans/n1-review2-fixes.md, sections 4.2
// to 4.4). A document a computer can name (a known device's record, removal
// and holder statement, a request by the word its person typed, and the
// approval a waiting computer reads under its own key) is looked up by its
// path, and a lookup is
// never refused for a pass's allowance: a computer names only what it knows,
// which only the person's key can add to, so no number of planted names can
// hide or delay it. The approval has a path of its own because the waiting
// computer knows its key and not yet the person's, so the record's own path
// under `<person>/` is one it can't name. A document nobody can
// name beforehand (a computer the person approved elsewhere, a removal of a
// computer this one never heard of) is found by a listing. The person's
// `devices/` and `removals/`, listed by a computer of the person, resume:
// the listing keeps its place between passes (`folder-scan.ts`) and never
// moves past a name it could not examine, so planted names delay a document
// and can't hide it. The other listings (the root's person folders, and a
// person's records on a computer with no identity) start over at each pass,
// and `complete()` says when one stopped short. No computer lists the
// requests: a request is read only at the word its person typed, so nothing
// a stranger writes there reaches the page unproved.
//
// What a hostile folder can cost is bounded twice. A file's verdict (the
// document it held, or none) is kept by its path with the stat it was read at,
// so a file read once costs a stat until it changes. And the listings of a
// carrier, which is one pass over the folder, share an allowance: they
// examine at most `NAME_BUDGET` names, read at most `READ_BUDGET` files they
// have no verdict for at their stat, and ask the system or the sync service
// about at most `ASK_BUDGET` listed files. Past any, a listing hands its entry
// back and stops. Files planted to use the allowance up cost a stat each at
// the next pass, so the reads move on through the folder.
//
// A file is written once, with the `wx` flag, and a valid one is never
// rewritten, so two computers never fight over a file and a sync service has
// nothing to merge. A file that fails its check is no document, though: a
// writer that holds a valid document for its path writes over it, through a
// staged file renamed into place, so a file planted at a record's path can't
// keep the record out. A path keyed by a device alone (an approval) or by a
// word (a request) can hold a valid document of someone else's, so its writer
// also asks whether the document there is its own, and writes over one that
// isn't.
// Nothing is written where a file is away (kept online only). The folder
// holds public material alone.

import { rmSync, type Dirent } from 'node:fs'
import { join } from 'node:path'
import {
  now,
  ONLINE_ONLY_CODE,
  type DeviceHolder,
  type DeviceRecord,
  type DeviceRemoval,
  type DeviceRequest,
  type PublicKeyHex,
  placeholderOfEntry,
  type Statement,
} from '@aleph/shared'
import { isListWord, requestWordOf } from '@aleph/identity'
import { isOnlineOnly } from '../platform.js'
import { fetchKeptOnline } from '../workspace-folder.js'
import { SETTINGS_DIR } from '../workspace-settings.js'
import { aliveAt, holderOf, recordOf, removalOf, requestNamed, type FoundRequest } from './documents.js'
import { fileAt, readFileAt, writeNew, writeOver } from './folder-file.js'
import { closeScans, openScan } from './folder-scan.js'

/** The most names one pass's listings examine. A path looked up by name counts toward nothing. */
export const NAME_BUDGET = 4096
/** The most files one pass reads that it has no verdict for at their present stat. */
export const READ_BUDGET = 64
/** The most asks one pass makes about listed files: whether a file is kept online only, and asking for one that is. */
export const ASK_BUDGET = 8
/** How often a file kept online only is asked for again: once a minute at most. */
const ASK_AGAIN_MS = 60_000
/** The most verdicts kept; past it they are dropped together and found again by reading. */
const VERDICT_LIMIT = 8192

const IDENTITY = 'identity'
const REQUESTS = 'requests'
const APPROVALS = 'approvals'
const KEY = /^[0-9a-f]{64}$/
/** A document's file name, matched against the name a sync service's placeholder stands for (`placeholderOfEntry`, #1942). */
const DOCUMENT_NAME = /^([0-9a-f]{64})\.json$/u

/** Whether a value is a key as the folder's names write one. The type comes first: a regular expression's test prints a list as text. */
const isKey = (value: unknown): value is PublicKeyHex => typeof value === 'string' && KEY.test(value)

/** What a write did: wrote the file, found a valid one already there, or failed (logged). */
type WriteOutcome = 'written' | 'exists' | 'failed'

/** One pass over the synced-folder files of one workspace folder. */
export interface FolderCarrier {
  readonly folder: string
  /** The folders whose names are keys, in the order the folder lists them: a listing from the start. */
  listPersons(): PublicKeyHex[]
  /** The record that approves `device`, by any person, when it verifies: what a waiting computer reads. Looked up by its path. */
  approval(device: PublicKeyHex): DeviceRecord | null
  /** The records under `person` that verify: a listing from the start, for a computer with no identity. */
  listRecords(person: PublicKeyHex): DeviceRecord[]
  /** The records under `person` this pass examined, going on where the last pass stopped: for a computer of the person. */
  newRecords(person: PublicKeyHex): DeviceRecord[]
  /** The removals under `person` this pass examined, going on where the last pass stopped: for a computer of the person. */
  newRemovals(person: PublicKeyHex): DeviceRemoval[]
  /**
   * The request filed under `word` when it verifies, with whether it is alive
   * at `at` (ms). Looked up by its path, and only for a word of the list, so no
   * path is made from other text. Any device whose word it is may be there.
   */
  requestAt(word: string, at: number): FoundRequest | null
  /** The record of `device` under `person` when it verifies. Looked up by its path. */
  record(person: PublicKeyHex, device: PublicKeyHex): DeviceRecord | null
  /** The removal of `device` under `person` when it verifies. Looked up by its path. */
  removal(person: PublicKeyHex, device: PublicKeyHex): DeviceRemoval | null
  /** The holder statement of `device` under `person` when it verifies. Looked up by its path. */
  holder(person: PublicKeyHex, device: PublicKeyHex): DeviceHolder | null
  /** The removal of `device` under `person`, for a device a listing brought on a computer with no identity: one name of the allowance, and its read. */
  listedRemoval(person: PublicKeyHex, device: PublicKeyHex): DeviceRemoval | null
  /** Whether no listing of this pass stopped short. */
  complete(): boolean
  /** Writes a request under its device's word, over a request there of another device's. */
  writeRequest(request: DeviceRequest): WriteOutcome
  /** Writes a record under the person who issued its statement. */
  writeRecord(record: DeviceRecord): WriteOutcome
  writeRemoval(removal: DeviceRemoval): WriteOutcome
  writeHolder(holder: DeviceHolder): WriteOutcome
  /** Writes the copy of `record` its device reads by its own key, over a record there of another person's. */
  writeApproval(record: DeviceRecord): WriteOutcome
  /** Deletes the request of `device`, at its word. A request there of another device's is left: no computer deletes another's. */
  deleteRequest(device: PublicKeyHex): void
  /** Deletes the approval of `device`: taken by its computer, or past its window. */
  deleteApproval(device: PublicKeyHex): void
}

type Folder = 'devices' | 'removals' | 'holders'

/** A document's path under the identity folder. */
const requestPath = (word: string): string => join(REQUESTS, `${word}.json`)
const approvalPath = (device: PublicKeyHex): string => join(APPROVALS, `${device}.json`)
const personPath = (person: PublicKeyHex, folder: Folder, device: PublicKeyHex): string => join(person, folder, `${device}.json`)

/** The check of the document at a path: which one is fixed by the folder it is in, so one verdict serves every reader and writer of the path. */
type Check<T> = (found: unknown) => T | null

/** What a pass may still spend. */
interface Budget {
  names: number
  reads: number
  asks: number
  spent: boolean
}

/** Takes one from `what` in the budget, or answers false, and marks it spent, when none is left. */
function spend(budget: Budget, what: 'names' | 'reads' | 'asks'): boolean {
  if (budget[what] <= 0) {
    budget.spent = true
    return false
  }
  budget[what] -= 1
  return true
}

/** Spends one of `what`, or answers true when there is no budget: a lookup by path and a writer spend nothing. */
const allowed = (budget: Budget | null, what: 'reads' | 'asks'): boolean => budget === null || spend(budget, what)

/**
 * What the carrier knows of each path, by path, at the stamp it was judged
 * at (inode, size and time): the document it held (null for none), and when
 * the file is kept online only, its code (`away`) and when it was last asked
 * for (`askedAt`, in the app's clock). A path is judged again only once its
 * stamp changes, and a rename gives it a new inode.
 */
interface Verdict {
  stamp: string
  document: unknown
  away: string | null
  askedAt: number
}
const verdicts = new Map<string, Verdict>()

function remember(path: string, verdict: Verdict): void {
  if (verdicts.size >= VERDICT_LIMIT) verdicts.clear()
  verdicts.set(path, verdict)
}

/** The files asked for in this turn, by path with their code, sent together once it ends. No path is logged. */
const asking = new Map<string, string>()

function askFor(path: string, code: string): void {
  if (asking.size === 0) {
    queueMicrotask(() => {
      const files = new Map(asking)
      asking.clear()
      fetchKeptOnline(files)
    })
  }
  asking.set(path, code)
}

/** The JSON of `text`, or undefined when it is not JSON. */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    // why: a file that is not JSON is ignored, and the parser's message, which quotes it, with it.
    return undefined
  }
}

/** What a path held: a document that passed its check, none, a file kept online only, or nothing yet because the pass's budget ran out. */
type Examined<T> = { is: 'document'; document: T } | { is: 'none' } | { is: 'away' } | { is: 'later' }

const answer = <T>(document: unknown): Examined<T> => (document === null ? { is: 'none' } : { is: 'document', document: document as T })

/** A path kept online only (`code`): asked for when it was not within the minute, which spends one ask. */
function away<T>(path: string, stamp: string, code: string, known: Verdict | undefined, budget: Budget | null): Examined<T> {
  const askedAt = known?.stamp === stamp ? known.askedAt : -Infinity
  const time = now()
  if (time - askedAt < ASK_AGAIN_MS) return { is: 'away' }
  if (!allowed(budget, 'asks')) return { is: 'later' }
  askFor(path, code)
  remember(path, { stamp, document: null, away: code, askedAt: time })
  return { is: 'away' }
}

/**
 * What the file at `path` holds that passes `check` (docs/plans/n1-review2-fixes.md,
 * section 4.1). `budget` is null for a lookup by path and for a writer, which
 * spend nothing.
 *
 * 1. Nothing at the path is none. A link, a folder, a FIFO, a device or a file
 *    over the limit is remembered as no document, and never opened.
 * 2. A file with a verdict at its stamp, not away, answers from it, unread.
 * 3. iCloud's placeholder, or a file judged away at its stamp, is away. A file
 *    whose size takes no blocks, with no verdict at its stamp, spends an ask
 *    on the system's flag, and is away when the flag says so.
 * 4. A path away and not asked for within the minute spends an ask and is
 *    asked for.
 * 5. Any other file spends a read and is read, parsed and checked, and the
 *    verdict is remembered under the stamp of the file that was read.
 */
function examine<T>(path: string, check: Check<T>, budget: Budget | null): Examined<T> {
  const at = fileAt(path)
  if (at.kind === 'missing') return { is: 'none' }
  const known = verdicts.get(path)
  if (at.kind === 'other') {
    remember(path, { stamp: at.stamp, document: null, away: null, askedAt: 0 })
    return { is: 'none' }
  }
  if (at.kind === 'placeholder') return away(path, at.stamp, at.code, known, budget)
  if (known?.stamp === at.stamp) return known.away === null ? answer(known.document) : away(path, at.stamp, known.away, known, budget)
  if (at.noBlocks) {
    if (!allowed(budget, 'asks')) return { is: 'later' }
    if (isOnlineOnly(path)) return away(path, at.stamp, ONLINE_ONLY_CODE, undefined, budget)
  }
  if (!allowed(budget, 'reads')) return { is: 'later' }
  const read = readFileAt(path)
  const document = read === null ? null : check(parsed(read.text))
  remember(path, { stamp: read?.stamp ?? at.stamp, document, away: null, askedAt: 0 })
  return answer(document)
}

/** The document `examine` found, or null for none, away and later alike. */
const documentOf = <T>(examined: Examined<T>): T | null => (examined.is === 'document' ? examined.document : null)

/** Whether the budget has a name left; marks it spent when not. */
function nameLeft(budget: Budget): boolean {
  if (budget.names > 0) return true
  budget.spent = true
  return false
}

/**
 * Lists the folder `dir` (absolute), handing each entry to `take` while the
 * pass has names left. An entry `take` can't deal with in this pass (it
 * answers false) is handed back, and the listing stops there. A listing that
 * resumes keeps its place for the next pass; one that stopped short of the
 * folder's end marks the pass short.
 */
function listIn(dir: string, resume: boolean, budget: Budget, take: (entry: Dirent) => boolean): void {
  const scan = openScan(dir, resume)
  try {
    while (nameLeft(budget)) {
      const entry = scan.next()
      if (entry === null) return
      budget.names -= 1
      if (!take(entry)) {
        scan.back(entry)
        budget.spent = true
        return
      }
    }
  } finally {
    scan.done()
    if (!scan.ended) budget.spent = true
  }
}

/** The documents under the folder `dir` (absolute) that pass `check` for their name's key, among the names this pass examined. */
function documentsIn<T>(dir: string, check: (key: PublicKeyHex) => Check<T>, budget: Budget, resume: boolean): T[] {
  const found: T[] = []
  const seen = new Set<PublicKeyHex>()
  listIn(dir, resume, budget, (entry) => {
    const key = DOCUMENT_NAME.exec(placeholderOfEntry(entry.name)?.name ?? entry.name)?.[1]
    if (key === undefined || seen.has(key)) return true
    const examined = examine(join(dir, `${key}.json`), check(key), budget)
    // Left for later, the entry is met first by the next pass. A path away is no document in this one.
    if (examined.is === 'later') return false
    seen.add(key)
    if (examined.is === 'document') found.push(examined.document)
    return true
  })
  return found
}

const textOf = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`

/** Where a pass writes: the identity folder (`<workspace>/.aleph/identity`), and the folders its writes have walked. */
interface Place {
  root: string
  checked: Set<string>
}

/** Whether a valid document at a path is this writer's own: for most paths any valid one is. */
type Mine<T> = (document: T) => boolean
const always = (): boolean => true

/**
 * Makes sure the file at `path` under the place's root holds a valid document of
 * this writer's: leaves a file that passes `check` and `mine`, writes nothing
 * where the file is away (kept online only), creates the file where nothing
 * stands, and writes `value` over anything else. The verdict of a path is the
 * one any reader of it takes (`check`), and `mine` is the writer's second
 * test. A writer writes only what this computer knows, so it spends nothing
 * of a pass's budget.
 */
function writeChecked<T>({ root, checked }: Place, path: string, value: T, check: Check<T>, mine: Mine<T> = always): WriteOutcome {
  const examined = examine(path, check, null)
  if (examined.is === 'away' || examined.is === 'later') return 'exists'
  if (examined.is === 'document' && mine(examined.document)) return 'exists'
  const text = textOf(value)
  if (fileAt(path).kind === 'missing') {
    const made = writeNew(root, path, text, checked)
    if (made !== 'exists') return made
  }
  // A file that holds no document, or a name taken since the stat (a link included): written over, staged and renamed.
  return writeOver(root, path, text, checked)
}

/** A request's path holds a request of any device whose word is the path's: two computers can draw one word. */
const checkRequest =
  (word: string): Check<DeviceRequest> =>
  (found) =>
    requestNamed(found, word)
/** An approval's path holds a record of its device by any person: the waiting computer can't know which person yet. */
const checkApproval =
  (device: PublicKeyHex): Check<DeviceRecord> =>
  (found) =>
    recordOf(found, null, device)
const checkIn =
  <T>(of: (found: unknown, person: PublicKeyHex, device: PublicKeyHex) => T | null, person: PublicKeyHex) =>
  (device: PublicKeyHex): Check<T> =>
  (found) =>
    of(found, person, device)

/** Writes a statement of the person's under `<person>/<folder>/<device>.json`, held by `of`. */
function writeStatement<T extends Statement<string> | DeviceRecord>(
  place: Place,
  where: Folder,
  statement: Statement<string>,
  of: (found: unknown, person: PublicKeyHex, device: PublicKeyHex) => T | null,
  value: T,
): WriteOutcome {
  const { issuer, subject } = statement
  // A key that is not hex would make a path outside the folder. What is written was checked before, and this holds it anyway.
  if (!isKey(issuer) || !isKey(subject)) return 'failed'
  return writeChecked(place, join(place.root, personPath(issuer, where, subject)), value, checkIn(of, issuer)(subject))
}

const found = (request: DeviceRequest | null, at: number): FoundRequest | null => (request === null ? null : { request, alive: aliveAt(request, at) })

/** The workspace folder whose listings are kept between passes: a carrier of another closes them. */
let scanned: string | null = null

type Of<T> = (found: unknown, person: PublicKeyHex, device: PublicKeyHex) => T | null

/** One pass over the workspace folder `folder`, with a budget of its own for its listings. */
export function folderCarrier(folder: string): FolderCarrier {
  if (scanned !== folder) closeScans()
  scanned = folder
  const root = join(folder, SETTINGS_DIR, IDENTITY)
  const budget: Budget = { names: NAME_BUDGET, reads: READ_BUDGET, asks: ASK_BUDGET, spent: false }
  const place: Place = { root, checked: new Set() }
  /** The document at a path looked up by name, which spends nothing of the budget. */
  const lookUp = <T>(name: string, check: Check<T>): T | null => documentOf(examine(join(root, name), check, null))
  const at = <T>(person: PublicKeyHex, where: Folder, device: PublicKeyHex, of: Of<T>): T | null =>
    isKey(person) && isKey(device) ? lookUp(personPath(person, where, device), checkIn(of, person)(device)) : null
  /** The documents under `<person>/<where>/`, from the start or going on where the last pass stopped. */
  const listed = <T>(person: PublicKeyHex, where: Folder, of: Of<T>, resume: boolean): T[] =>
    isKey(person) ? documentsIn(join(root, person, where), checkIn(of, person), budget, resume) : []
  const listPersons = (): PublicKeyHex[] => {
    const persons: PublicKeyHex[] = []
    listIn(root, false, budget, (entry) => {
      if (entry.isDirectory() && isKey(entry.name)) persons.push(entry.name)
      return true
    })
    return persons
  }
  return {
    folder,
    listPersons,
    approval: (device) => (isKey(device) ? lookUp(approvalPath(device), checkApproval(device)) : null),
    listRecords: (person) => listed(person, 'devices', recordOf, false),
    newRecords: (person) => listed(person, 'devices', recordOf, true),
    newRemovals: (person) => listed(person, 'removals', removalOf, true),
    requestAt: (word, time) => (isListWord(word) ? found(lookUp(requestPath(word), checkRequest(word)), time) : null),
    record: (person, device) => at(person, 'devices', device, recordOf),
    removal: (person, device) => at(person, 'removals', device, removalOf),
    holder: (person, device) => at(person, 'holders', device, holderOf),
    listedRemoval: (person, device) => {
      if (!isKey(person) || !isKey(device) || !nameLeft(budget)) return null
      budget.names -= 1
      return documentOf(examine(join(root, personPath(person, 'removals', device)), checkIn(removalOf, person)(device), budget))
    },
    complete: () => !budget.spent,
    writeRequest: (request) => {
      const { device } = request
      if (!isKey(device)) return 'failed'
      const word = requestWordOf(device)
      return writeChecked(place, join(root, requestPath(word)), request, checkRequest(word), (there) => there.device === device)
    },
    writeRecord: (record) => writeStatement(place, 'devices', record.statement, recordOf, record),
    writeRemoval: (removal) => writeStatement(place, 'removals', removal, removalOf, removal),
    writeHolder: (holder) => writeStatement(place, 'holders', holder, holderOf, holder),
    writeApproval: (record) => {
      const { issuer, subject } = record.statement
      if (!isKey(issuer) || !isKey(subject)) return 'failed'
      return writeChecked(place, join(root, approvalPath(subject)), record, checkApproval(subject), (there) => there.statement.issuer === issuer)
    },
    deleteRequest: (device) => {
      if (!isKey(device)) return
      const word = requestWordOf(device)
      const there = lookUp(requestPath(word), checkRequest(word))
      if (there === null || there.device === device) rmSync(join(root, requestPath(word)), { force: true })
    },
    deleteApproval: (device) => {
      if (isKey(device)) rmSync(join(root, approvalPath(device)), { force: true })
    },
  }
}
