// The workspace's document on this computer (EA13a, docs/plans/ea13-devices-in-sync.md):
// the device, its buckets in app data, the triggers and the translator that
// write the session's changes into them once each call has answered, the
// seed, and the device's log and the base in the folder.
//
// Another device's writes come through its log (EA13b, §5): each take reads
// what the logs gained since the last, imports it into the buckets, and
// writes into the index what it changed (`applier.ts`). The computer that
// writes the files then settles what the merge left (`merge-upkeep.ts`); any
// other keeps what its takes wrote for when it takes that role.
//
// The open loads no bucket. A workspace with no document is seeded from the
// index, which is what a load of its files builds (§7), a few buckets at a
// time; an index whose files changed since the document last saw them (an
// edit made while Aleph was closed, a rebuild) is read again whole into it.
// What each save settles joins the device's log; a past day's log is folded
// once, and the base is written after the seed and again once a month, or
// once the logs since it pass 10 MB.
//
// A computer new to the workspace joins from the base and the logs (§8),
// and reads into its index, loaded from the files, what reads differently.
// Where a writer named those files as written from an index that held the
// base (`Tenure.held`, EA13d, question 10), only what the logs changed past
// the base can: the rest of the index is read no further.

import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import Sqlite, { type Database } from 'better-sqlite3'
import { bucketOf, type DocumentEntry, present, now as clockNow } from '@aleph/shared'
import { auditScope } from '../audit.js'
import { statement } from '../db/statements.js'
import { namesTrashedSchema } from '../org-sync/compact.js'
import { updateBlock } from '../services/block-edits.js'
import { settleStoredSources } from '../services/tag-fields.js'
import { copyNote, keepTextCopy } from '../services/text-copy.js'
import { settleTrashHeld } from '../services/trash-held.js'
import { SETTINGS, SETTINGS_BY_TABLE, ownerOf } from './reader.js'
import { Applier, DocumentSide, nameChanges, noNames, type Applied, type DocumentNames } from './applier.js'
import { deviceIdentity, newPeer, type DeviceIdentity } from './device.js'
import { DocumentFolder, PACK_BUCKETS, type BaseManifest, type DeviceFile, type DocumentRecord, type LogFile } from './folder.js'
import { foldRecords } from './fold-log.js'
import { importBase } from './join-buckets.js'
import { besideRejoin, rejoinBase, wasOf, type RejoinWas } from './rejoin.js'
import type { Lineage } from './lineage.js'
import { loro, type Loro } from './loro.js'
import { settleMerge, settleMergeSteps, type MergeTouched } from './merge-upkeep.js'
import { DocumentReader } from './reader.js'
import { Repairs } from './repairs.js'
import { BucketStore, DOCUMENT_DB, type Heard } from './store.js'
import { TAKING_META, importedSpans, unheardLogs, type TakingRecord } from './take-import.js'
import { keepWaiting, readWaiting, type Waiting } from './waiting.js'
import { deviceNameOf, idsLeft, idsNamed, unheardDevices, type TakeProgress } from './take-line.js'
import { seedBuckets, seedPlan, Translator, type Beside, type SeedPlan } from './translator.js'
import { DocumentTriggers, joinChanges, type DocumentChanges } from './triggers.js'
import type { Held } from './role.js'

/**
 * The ids a part of a landing take writes into the index, in one transaction
 * (`takeStep`), and how long a step of it works before it yields, ms (EA15b
 * part 7, docs/plans/ea15-the-budgets.md). A step took 200 ids whatever they
 * cost: an id costs 0.6 to 1 ms from 10,000 blocks on, and its steps held
 * the main process 125 to 183 ms, where a slice has 100.
 */
const TAKE_PART = 10
const TAKE_TICK_MS = 25

/** The lists, or the blocks, a step of the merge's repairs reads at most. */
const REPAIR_PART = 50

/** The lost texts a step keeps beside their rows at most. */
const LOST_PART = 20

/** The blocks whose fields' sources a step of a landing settles at most. */
const SOURCES_PART = 200

/**
 * A tick of the translator reads `TICK_PART` ids at a time for `TICK_MS`
 * (EA15b part 3, docs/plans/ea15-the-budgets.md, E25). It took 200 ids
 * whatever they cost: a tag off 5,110 rows loads a bucket an id, 0.75 ms
 * each, and its ticks held the main process 146 to 210 ms at 100,000 blocks,
 * where a background step has 50.
 */
const TICK_PART = 10
const TICK_MS = 25

/**
 * How long a tick of the seed works before it yields: half a frame. A bucket
 * costs about 1.5 ms in evalspace and grows with the workspace (8 of them held
 * 28 ms a tick at 100k, EA15b part 8), so the tick is boxed by time, a
 * bucket at least.
 */
const SEED_TICK_MS = 8

/** A base older than this is written again. */
const BASE_EVERY_MS = 30 * 24 * 3600 * 1000

/** Logs past the base this large have it written again. */
const BASE_PAST_BYTES = 10 * 1024 * 1024

/** A device's own logs the base holds go once they're this old. */
const LOGS_KEPT_MS = 90 * 24 * 3600 * 1000

/** The rows a take changed the text of that the document remembers, for a copy the window asks for. */
const TEXTS_TAKEN = 256

/** Loops a take breaks at most, one a pass: two rows each put under the other is one. */
const LOOPS_A_TAKE = 16

/** The folder's upkeep (a past day's log folded, the base due) runs at a save at most this often, and on a new day. */
const UPKEEP_EVERY_MS = 10 * 60 * 1000

/**
 * The ids a computer that doesn't write the files keeps of what its takes
 * wrote, for the merge's upkeep once it takes the role: the oldest go past
 * it. A writer's own takes settle the same merges, so the list matters only
 * for a writer that gave the role up before taking them.
 */
const OWED_IDS = 5_000

/** How the session runs the document's work after the call that asked for it. */
export type Later = (fn: () => void) => void

export interface DocumentOptions {
  /** The workspace's index folder in app data. */
  dir: string
  /** The workspace's folder. */
  folder: string
  /** The home zone, which names a log's day. */
  zone: string
  /** Runs work once the window has its answer; tests run it at once. */
  later?: Later
  /** The clock, for the tests. */
  now?: () => number
  /** The clock a tick of the translator is timed by, ms; `performance.now` unless the tests give theirs. */
  clock?: () => number
  /** Whether this computer writes the folder's files now (§6), which settles what a merge leaves; absent, it does. */
  writes?: () => boolean
}

/**
 * Whether this computer's document is seeded, read without opening the
 * session's stores (EA15b part 8); false too for one unreadable, which the
 * open settles in place.
 */
export function documentSeeded(dir: string): boolean {
  try {
    const path = join(dir, DOCUMENT_DB)
    if (statSync(path, { throwIfNoEntry: false }) === undefined) return false
    const db = new Sqlite(path, { readonly: true, fileMustExist: true })
    try {
      return db.prepare("SELECT value FROM meta WHERE key = 'seeded'").pluck().get() === '1'
    } finally {
      db.close()
    }
  } catch { // why: a probe that only picks where the open runs; a document that won't open here reads as not seeded, and the open that follows reads the store itself.
    return false
  }
}

/**
 * Whether the workspace's document waits for a join (§8): this computer's isn't seeded while the folder holds a whole
 * base another wrote (one arriving is waited for first, `base-wait.ts`). The session hands such an open to the jobs process (EA15b part 8b), read
 * here without opening the session's stores; anything unreadable answers false, and the open settles it in place.
 */
export function joinWaiting(dir: string, folder: string): boolean {
  try {
    if (documentSeeded(dir)) return false
    return new DocumentFolder(folder, 'probe').baseState().kind === 'whole'
  } catch { // why: a probe; anything unreadable answers false, and the open settles the join in place.
    return false
  }
}

/** The files the index projects, as the document last saw them: a changed one has it read again. */
function filesSignature(db: Database): string {
  const files = statement(db, 'SELECT sha256 FROM org_file_state WHERE id = 1', { pluck: true }).get() as string | undefined
  const trash = statement(db, "SELECT sha256 FROM aleph_file_state WHERE name = 'trash.org'", { pluck: true }).get() as string | undefined
  return `${files ?? ''}/${trash ?? ''}`
}

/** The seed's peer, from what it seeds: two computers seeding the same files share it, and different files never do. */
function seedPeer(signature: string): bigint {
  const peer = createHash('sha256').update(`aleph-seed/${signature}`).digest().readBigUInt64BE(0)
  return peer === 0n ? 1n : peer
}

export class WorkspaceDocument {
  readonly identity: DeviceIdentity
  readonly store: BucketStore
  readonly folder: DocumentFolder
  private triggers: DocumentTriggers
  private reader: DocumentReader
  private translator: Translator
  private applier: Applier
  private repairs: Repairs
  /** Lists left waiting for a block another import brings, read again at each take, and the blocks they wait for (#111). */
  private waiting: Waiting
  private readonly later: Later
  private readonly now: () => number
  private readonly clock: () => number
  /** What the triggers named that the translator hasn't read yet. */
  private queue: DocumentChanges = new Map()
  /** Who waits for the translator to have read everything named (`whenCaughtUp`). */
  private readonly caughtUp = new Set<() => void>()
  private scheduled = false
  /** The seed's plan while it runs, and the next bucket it takes. */
  private seeding: { plan: SeedPlan; next: number; peer: bigint } | null = null
  /** The base being written, the next pack, each device's last day of log it holds, and the packs' sizes so far. */
  private basing: { version: string; next: number; logs: Record<string, string>; sizes: number[] } | null = null
  private closed = false
  /** When the folder's upkeep last ran, and on which day. */
  private upkept: { at: number; day: string } | null = null
  /** The past days whose logs are folded. */
  private readonly folded = new Set<string>()
  /** The device whose log brought each peer's operations, as the takes read them. */
  private readonly peers = new Map<Loro.PeerID, string>()
  /** The rows whose text a take changed lately: the peer whose edit it was, and when that was made. */
  private readonly textsTaken = new Map<string, { peer: Loro.PeerID; at: number }>()
  /** How this session's join read the index, for the tests and the measure: what the logs changed past the base, or every block. */
  joined: 'past the base' | 'whole' | 'rejoined' | null = null
  /** A large take's import runs in the jobs process (EA15b part 8c): nothing here writes the store until it lands. */
  private parked = false
  /** A take the jobs process imported, landing in the index in steps. */
  private takeApply: Landing | null = null
  /** Whether the log said once that this document, joined before lineages, writes no base. */
  private lineageless = false

  constructor(
    private db: Database,
    private readonly opts: DocumentOptions,
  ) {
    this.later = opts.later ?? (fn => setImmediate(fn))
    this.now = opts.now ?? clockNow
    this.clock = opts.clock ?? (() => performance.now())
    this.identity = deviceIdentity(opts.dir)
    this.store = new BucketStore(join(opts.dir, DOCUMENT_DB), newPeer())
    this.folder = new DocumentFolder(opts.folder, this.identity.id)
    this.reader = new DocumentReader(db)
    this.translator = new Translator(db, this.store, this.reader, this.identity.id, this.now)
    this.applier = new Applier(db, this.reader, new DocumentSide(this.store))
    this.repairs = new Repairs(db, this.store, this.identity.id, this.now)
    this.triggers = new DocumentTriggers(db)
    this.waiting = readWaiting(this.store)
  }

  /**
   * Start: the triggers on the session's connection, then the seed or a
   * whole read where the document needs one. `how.intoIndex`: the index was
   * built again from files that may lack edits the document holds (EA13b, a
   * computer that doesn't write them), and the document is read into it.
   * `how.whole`: the index may hold edits the document lacks (an open that
   * found it dirty), and it is read whole into the document.
   */
  open(how: { intoIndex?: boolean; whole?: boolean } = {}): void {
    this.triggers.install()
    this.writeFacts()
    if (this.store.meta('seeded') !== '1') {
      this.store.clearAll()
      this.store.setMeta('base', null)
      this.store.setMeta('held', null)
      // Another computer seeded the workspace: this one joins its document (§8).
      const base = this.folder.latestBase()
      if (base !== null) {
        this.join(base)
        return
      }
      const signature = filesSignature(this.db)
      this.seeding = { plan: seedPlan(this.db, this.reader, this.store.n), next: 0, peer: seedPeer(signature) }
      // The lineage is fixed as the seed begins (#1390): beside an older document this computer is apart from its first tick.
      this.store.setLineage({ seed: this.seeding.peer.toString(), at: this.now() })
      this.writeFacts()
      this.schedule()
    } else if (how.intoIndex === true) {
      this.intoIndex()
    } else if (how.whole === true || this.store.meta('files') !== filesSignature(this.db)) {
      this.readWhole()
    }
  }

  /**
   * A computer new to a workspace another has seeded (§8), with an index
   * the org files loaded: the base's buckets taken as they stand, every
   * device's logs imported, its own included (a document lost from app
   * data), and the document written into the index: what the logs changed
   * past the base, when a writer named the files the index was loaded from
   * with it (`sinceBase`), else whole, as after a rebuild on a computer that
   * doesn't write the files. A seed of its own would hold a second entry of
   * every row in every list once merged.
   */
  private join(base: BaseManifest): void {
    const start = performance.now()
    const { based, buckets, records } = importBase(this.store, this.folder, base, [this.identity.id, ...this.folder.others()], (device, bytes) => {
      this.hear(device, bytes)
    })
    this.store.setMeta('seeded', '1')
    this.store.setLineage({ seed: base.seed, at: base.seededAt })
    const named = this.filesHeldWith(base.version)
    this.holdBase(base.version)
    if (named) this.sinceBase(based)
    else this.intoIndex()
    this.joined = named ? 'past the base' : 'whole'
    console.log(
      `[document] joined the workspace's document: ${buckets} buckets from the base, ${records} records from the logs, ` +
        `${named ? 'what they changed past the base' : 'every block'} read into the index, in ${Math.round(performance.now() - start)} ms`,
    )
  }

  /** Whether a computer named the files the index was loaded from as written from an index that held the base `version`. */
  private filesHeldWith(version: string): boolean {
    const files = filesSignature(this.db)
    for (const device of [this.identity.id, ...this.folder.others()]) {
      const held = this.folder.readDevice(device)?.writes?.held
      if (held !== undefined && held.files === files && held.base === version) return true
    }
    return false
  }

  /**
   * The document holds the base `version` (it wrote it, or joined from it):
   * the files a save writes from now on are written from an index that
   * holds it, whose every update the document's are.
   */
  private holdBase(version: string): void {
    this.store.setMeta('base', version)
    this.store.setMeta('held', null)
    this.writeFacts()
  }

  /**
   * A save wrote the files from the index: the files the index records now
   * hold every update of the base the document holds, which the next to
   * join from it reads no further (`held`). Called in the tick of the save.
   */
  rendered(): void {
    if (this.closed || !this.db.open || this.store.meta('base') === null) return
    this.store.setMeta('held', namesTrashedSchema(this.db) ? null : filesSignature(this.db))
  }

  /** The last files a save wrote since the document held its base, and the base (`Tenure.held`); null for none. */
  held(): Held | null {
    if (this.closed) return null
    const base = this.store.meta('base')
    const files = this.store.meta('held')
    return base === null || files === null ? null : { files, base }
  }

  /** The version of the base this document holds, wrote, joined or joined again; null while it holds none (#1435). */
  heldBase(): string | null {
    return this.closed ? null : this.store.meta('base')
  }

  /**
   * The session's connection replaced (a reload, a rebuild): the triggers on
   * the new one, and the document read again whole; with `intoIndex`, the
   * document read into the new index instead, as `open` reads it.
   */
  reopened(db: Database, intoIndex = false): void {
    this.triggers.uninstall()
    this.db = db
    // A park or a take mid-apply ends with the old index; a pending take's
    // record stays for the next open (part 8c).
    this.parked = false
    this.endLanding()
    this.reader = new DocumentReader(db)
    this.translator = new Translator(db, this.store, this.reader, this.identity.id, this.now)
    this.applier = new Applier(db, this.reader, new DocumentSide(this.store))
    this.repairs = new Repairs(db, this.store, this.identity.id, this.now)
    this.triggers = new DocumentTriggers(db)
    try {
      this.triggers.install()
      if (intoIndex && this.seeding === null) this.intoIndex()
      else this.readWhole()
    } catch (err) {
      // Read again whole at the next open.
      console.error('[document] the document could not follow the new index:', err)
      this.store.setMeta('files', null)
    }
  }

  /**
   * The whole document written into the index (EA13b, §6), bucket by bucket
   * so the applier's reads find each in the cache: an index built from
   * files that lack edits the document holds (its own, before the computer
   * that writes the files wrote them) takes them back, where reading it into
   * the document would send their removal. The document then holds what the
   * index does: nothing is left to read back.
   */
  private intoIndex(): void {
    this.triggers.drain()
    const names = noNames()
    for (const b of this.store.stored()) {
      // Read apart from the cache, and let go.
      const doc = this.store.load(b)
      for (const root of ['blocks', 'lists', ...SETTINGS_TABLES]) {
        const map = doc.getMap(root)
        for (const key of map.keys()) {
          if (root === 'blocks') names.records.add(key)
          else if (root === 'lists') names.lists.add(key)
          else {
            let owners = names.settings.get(root)
            if (owners === undefined) names.settings.set(root, (owners = new Set()))
            owners.add(ownerOf(present(SETTINGS_BY_TABLE.get(root)), key))
          }
        }
        map.free()
      }
      doc.free()
    }
    // And every block the index holds: one the document keeps no record of
    // goes where the index reads one (a load gives a tag's `Fields` a new id
    // at each load, and the document keeps the one the others hold).
    for (const id of this.db.prepare('SELECT id FROM blocks').pluck().all() as string[]) names.records.add(id)
    this.readInto(names, 'read into the rebuilt index')
  }

  /**
   * The document read into an index loaded from files a writer named as
   * written from an index that held the base (EA13d, question 10): those
   * files hold every update the base does, so of what the files hold, only
   * what the logs changed past the base reads differently, named as a take
   * names it. A record, list or settings row the logs left as the base holds
   * it is read no further. What the files don't vouch for is compared as
   * `intoIndex` compares it: the blocks the index and the document don't
   * both keep (what a load makes that no file names), with the lists they
   * stand in, and every settings row, which `.aleph/`'s copies load.
   */
  private sinceBase(based: ReadonlyMap<number, Loro.OpId[]>): void {
    this.triggers.drain()
    const names = noNames()
    for (const [b, from] of based) {
      const doc = this.store.doc(b)
      const to = doc.frontiers()
      if (doc.cmpFrontiers(from, to) !== 0) nameChanges(doc, from, to, names)
      this.store.trim()
    }
    const indexOnly = new Set(this.db.prepare('SELECT id FROM blocks').pluck().all() as string[])
    const documentOnly = new Set<string>()
    for (const b of this.store.stored()) {
      // Read apart from the cache, and let go.
      const doc = this.store.load(b)
      try {
        const blocks = doc.getMap('blocks')
        for (const id of blocks.keys()) if (!indexOnly.delete(id)) documentOnly.add(id)
        blocks.free()
        for (const root of SETTINGS_TABLES) {
          const map = doc.getMap(root)
          const keys = map.keys()
          map.free()
          if (keys.length === 0) continue
          let owners = names.settings.get(root)
          if (owners === undefined) names.settings.set(root, (owners = new Set()))
          for (const key of keys) owners.add(ownerOf(present(SETTINGS_BY_TABLE.get(root)), key))
        }
      } finally {
        doc.free()
      }
    }
    // Each with its own list, and the lists it stands in.
    const parents = this.db.prepare('SELECT parent_id FROM placements WHERE block_id = ? AND parent_id IS NOT NULL').pluck()
    for (const id of indexOnly) {
      names.records.add(id)
      names.lists.add(id)
      for (const parent of parents.all(id) as string[]) names.lists.add(parent)
    }
    if (documentOnly.size > 0) {
      for (const id of documentOnly) {
        names.records.add(id)
        names.lists.add(id)
      }
      for (const b of this.store.stored()) {
        const doc = this.store.load(b)
        try {
          const map = doc.getMap('lists')
          const lists = map.toJSON() as Record<string, DocumentEntry[]>
          map.free()
          for (const [parent, entries] of Object.entries(lists)) if (entries.some(e => documentOnly.has(e.b))) names.lists.add(parent)
        } finally {
          doc.free()
        }
      }
    }
    this.readInto(names, 'read into the index what the logs changed past the base')
  }

  /** What `names` names written into the index where it reads differently, the document holding what the index does after. */
  private readInto(names: DocumentNames, what: string): void {
    for (const parent of this.waiting.lists) names.lists.add(parent)
    const applied = this.applier.apply(names, this.now())
    this.waiting = keepWaiting(this.store, applied)
    this.store.trim()
    // What the applier wrote reads as the document already holds it. A
    // record the index reads otherwise even now is one the files left out:
    // the document holds it as the others do, and the translator writes
    // what the index reads only once a write names it again.
    this.triggers.drain()
    this.store.setMeta('files', filesSignature(this.db))
    const unheld = applied.unheld.length === 0 ? '' : `; ${applied.unheld.length} records the index reads otherwise (${applied.unheld.slice(0, 5).join(', ')})`
    console.log(`[document] ${what}: ${applied.blocks.length} blocks, ${applied.lists} lists and ${applied.settings} settings written${unheld}`)
  }


  /** Every record, list and settings row read again: the index may hold what the document doesn't. */
  readWhole(): void {
    this.triggers.everything()
    this.schedule()
  }

  /** Whether writes wait for the document, or its log: a save, or the log alone, takes them. */
  pending(): boolean {
    return !this.closed && (this.triggers.pending() || this.queue.size > 0 || this.store.owesLog())
  }

  /**
   * How many ids the translator has still to read: what the triggers named
   * and what it queued. A save that comes due behind many of them waits for
   * it (`whenCaughtUp`), so the log step of its landing translates a few
   * (EA15b part 3, E25). 0 while nothing here translates: closed, parked or
   * seeding.
   */
  backlog(): number {
    if (this.closed || this.parked || this.seeding !== null || !this.db.open) return 0
    let n = this.triggers.count()
    for (const ids of this.queue.values()) n += ids.size
    return n
  }

  /**
   * `fn` called once, from the tick that leaves the queue and the triggers
   * empty, or at once when they are. A callback and no timer: whoever waits
   * is told by the tick itself.
   */
  whenCaughtUp(fn: () => void): void {
    if (this.closed || !this.db.open || (this.seeding === null && this.queue.size === 0 && !this.triggers.pending())) { fn(); return }
    this.caughtUp.add(fn)
    this.schedule()
  }

  /** The translator read everything named: whoever waited for it hears. */
  private tellCaughtUp(): void {
    if (this.caughtUp.size === 0 || this.seeding !== null || this.queue.size > 0 || this.triggers.pending()) return
    const waiting = [...this.caughtUp]
    this.caughtUp.clear()
    for (const fn of waiting) {
      try {
        fn()
      } catch (err) {
        console.error('[document] a wait for the document could not be answered:', err)
      }
    }
  }

  /** A call's writes were drained: the document follows once the window has its answer. */
  changed(): void {
    if (this.triggers.pending()) this.schedule()
  }

  private schedule(): void {
    if (this.scheduled || this.closed) return
    this.scheduled = true
    this.later(() => {
      this.scheduled = false
      auditScope('document', () => { this.tick() })
    })
  }

  /**
   * The jobs process is about to write the store (a large take's import,
   * part 8c): nothing here writes it until `unpark`, so one process writes
   * `document.db` at a time. The triggers keep naming; the queue waits.
   */
  park(): void {
    this.parked = true
  }

  unpark(): void {
    this.parked = false
    if (this.seeding !== null || this.queue.size > 0 || this.triggers.pending() || this.basing !== null || this.caughtUp.size > 0) this.schedule()
  }

  /** One tick of the document's work: the seed's next buckets, else the translator's next ids, else the base's next packs. */
  private tick(): void {
    if (this.closed || this.parked || !this.db.open || this.stalled()) return
    try {
      if (this.seeding !== null) {
        this.seedStep()
      } else {
        // A few ids at a time, for as long as a tick may take.
        const start = this.clock()
        do this.translateStep(TICK_PART)
        while ((this.queue.size > 0 || this.triggers.pending()) && this.clock() - start < TICK_MS)
        if (this.queue.size === 0 && this.basing !== null) this.baseStep()
      }
    } catch (err) {
      // The document may now miss what was drained: it is read again whole at the next open.
      console.error('[document] a write into the document failed:', err)
      this.store.setMeta('files', null)
      this.queue = new Map()
    }
    this.tellCaughtUp()
    if (this.seeding !== null || this.queue.size > 0 || this.triggers.pending() || this.basing !== null) this.schedule()
  }

  private seedStep(): void {
    const s = present(this.seeding)
    const start = performance.now()
    this.store.transaction(() => {
      do {
        const to = Math.min(s.next + 1, s.plan.buckets.length)
        seedBuckets(this.db, this.reader, this.store, s.peer, s.plan.buckets.slice(s.next, to), s.plan)
        s.next = to
      } while (s.next < s.plan.buckets.length && performance.now() - start < SEED_TICK_MS)
    })
    if (s.next < s.plan.buckets.length) return
    this.seeding = null
    this.store.setMeta('seeded', '1')
    this.store.setMeta('files', filesSignature(this.db))
    console.warn(`[document] seeded its document: ${String(s.plan.buckets.length)} buckets`)
    if (this.writes()) this.startBase()
  }

  /** The document's lineage (`lineage.ts`, #1378): its seed's peer and when it was made; null for one joined before lineages. */
  lineage(): Lineage | null {
    const seed = this.store.meta('seed')
    return seed === null ? null : { seed, at: Number(this.store.meta('seededAt') ?? 0) }
  }

  /** This computer's facts in its device file (#1378, #1435): its name, its document's lineage and the base it holds; what the role keeps there stays. */
  private writeFacts(): void {
    const l = this.lineage()
    const base = this.store.meta('base')
    try {
      const facts: DeviceFile = { ...this.folder.readDevice(this.identity.id), name: this.identity.name, kind: 'desktop' }
      delete facts.seed
      delete facts.seededAt
      delete facts.base
      this.folder.writeDevice({ ...facts, ...(l === null ? {} : { seed: l.seed, seededAt: l.at }), ...(base === null ? {} : { base }) })
    } catch (err) {
      console.error('[document] the device file could not be written:', err)
    }
  }

  /**
   * Up to `limit` of what the triggers named, written into the buckets.
   * While a take lands, what it has still to write into the index is
   * written beside its import (`beside`).
   */
  private translateStep(limit: number): void {
    joinChanges(this.queue, this.triggers.drain())
    if (this.queue.size === 0) return
    const take: DocumentChanges = new Map()
    let n = 0
    for (const [kind, ids] of this.queue) {
      if (n >= limit) break
      const taken = new Set<string>()
      for (const id of ids) {
        if (n >= limit) break
        taken.add(id)
        n++
      }
      for (const id of taken) ids.delete(id)
      if (ids.size === 0) this.queue.delete(kind)
      take.set(kind, taken)
    }
    const t = this.takeApply
    try {
      this.translator.translate(take, this.beside())
    } finally {
      // A copy from before the import that took no edit is made again as it was: only one that did is kept.
      if (t !== null) {
        for (const [b, doc] of t.before) {
          if (t.wrote.has(b)) continue
          doc.free()
          t.before.delete(b)
        }
      }
    }
  }

  /**
   * While a take lands: what it has still to write into the index, and its
   * buckets as they stood before the import (`Beside`). Undefined once the
   * index holds all of it, and with no take landing.
   */
  private beside(): Beside | undefined {
    const t = this.takeApply
    if (t === null || (t.records.size === 0 && t.lists.size === 0 && t.settings.size === 0)) return undefined
    if (t.rejoin !== null) return besideRejoin(t, t.rejoin, (lost) => void t.lost.push({ ...lost, mineAt: this.now() }))
    return {
      pending: (what, id, table) =>
        what === 'record' ? t.records.has(id) : what === 'list' ? t.lists.has(id) : (t.settings.get(table ?? '')?.has(id) ?? false),
      before: b => {
        const kept = t.before.get(b)
        if (kept !== undefined) return kept
        const from = t.based.get(b)
        if (from === undefined) return null
        try {
          const doc = this.store.doc(b).forkAt(from)
          t.before.set(b, doc)
          return doc
        } catch (err) {
          // Read against the bucket as it stands, as before part 7.
          console.error('[document] a bucket could not be read as it stood before the import:', err)
          return null
        }
      },
      wrote: b => void t.wrote.add(b),
    }
  }

  /** Whether a take's record waits with no landing running: one that failed, until the next poll takes it up. */
  private stalled(): boolean {
    return this.takeApply === null && this.store.meta(TAKING_META) !== null
  }

  /** Everything the triggers named, written now: before a save's log, and at the close. */
  flush(): void {
    if (this.seeding !== null || !this.db.open) return
    // A take's record waits with no landing running: what this device wrote
    // since is read beside it once it lands (`beginTakeApply`).
    if (this.stalled()) return
    try {
      while (this.triggers.pending() || this.queue.size > 0) this.translateStep(Number.MAX_SAFE_INTEGER)
    } catch (err) {
      console.error('[document] a write into the document failed:', err)
      this.store.setMeta('files', null)
      this.queue = new Map()
    }
  }

  /**
   * The saves settled: what the document took since joins the device's log,
   * and the document has seen the files the index now projects. A past day's
   * log is folded, and the base written again when it is due.
   */
  saved(): void {
    auditScope('document-log', () => { this.settleSaved() })
  }

  private settleSaved(): void {
    if (this.closed) return
    this.flush()
    this.writeLog()
    if (this.seeding === null && this.queue.size === 0) this.store.setMeta('files', filesSignature(this.db))
    const now = this.now()
    const day = this.folder.logFile(now, this.opts.zone).day
    if (this.upkept !== null && this.upkept.day === day && now - this.upkept.at < UPKEEP_EVERY_MS) return
    this.upkept = { at: now, day }
    try {
      this.foldPastDays()
      this.keepBase()
    } catch (err) {
      console.error('[document] the folder upkeep failed:', err)
    }
  }

  private writeLog(): void {
    if (this.store.meta('apartLogs') === '1') this.retireOwnLogs()
    const records = this.store.takeOutbox()
    if (records.length === 0) return
    try {
      this.folder.append(records, this.now(), this.opts.zone, this.lineage()?.seed ?? null)
    } catch (err) {
      // Kept in the buckets: the base will hold them.
      console.error('[document] the log could not be written:', err)
    }
  }

  // --- another device's writes ---------------------------------------------------

  /**
   * Another device's updates that the folder holds and this one hasn't
   * taken (§5): each log read from where the last take stopped, a log
   * folded since read whole (what it repeats imports as nothing), imported
   * into the buckets, and what they changed written into the index. What
   * this device wrote is in the document first, so the index takes the
   * merge. Null when nothing new came.
   */
  take(): Applied | null {
    if (this.closed || this.seeding !== null || !this.db.open) return null
    const byBucket = new Map<number, Array<{ device: string; bytes: Uint8Array }>>()
    const heard: Array<[device: string, log: LogFile, h: Heard]> = []
    for (const read of unheardLogs(this.folder, this.store)) {
      const { device } = read
      for (const [b, bytes] of read.records) {
        const list = byBucket.get(b)
        if (list === undefined) byBucket.set(b, [{ device, bytes }])
        else list.push({ device, bytes })
        this.hear(device, bytes)
      }
      heard.push([device, read.log, read.heard])
    }
    if (byBucket.size === 0 && this.waiting.lists.size === 0) {
      for (const [device, log, h] of heard) this.store.setHeard(device, log.day, h)
      return null
    }
    // What this device holds goes in first: the index is written from the merge.
    this.flush()
    const names = noNames()
    for (const parent of this.waiting.lists) names.lists.add(parent)
    const imported = new Map<number, Map<Loro.PeerID, Loro.CounterSpan>>()
    for (const [b, records] of byBucket) {
      const updates = records.map(r => r.bytes)
      const doc = this.store.doc(b)
      const before = doc.frontiers()
      const status = doc.importBatch(updates)
      const after = doc.frontiers()
      if (doc.cmpFrontiers(before, after) !== 0) nameChanges(doc, before, after, names)
      if (status.success.size > 0 || (status.pending?.size ?? 0) > 0) this.store.keepTaken(b, updates)
      imported.set(b, status.success)
    }
    // Read before the index takes the merge, which writes over them.
    const lost = this.lostTexts(names, imported)
    const applied = this.applier.apply(names, this.now())
    this.unheld(applied.unheld)
    this.repair(names, applied)
    this.keepLost(lost, applied)
    this.upkeep({
      blocks: applied.blocks,
      made: applied.made,
      tagged: applied.tagged,
      filled: applied.filled,
      placed: applied.placed,
      extended: names.settings.get('tag_extends') ?? [],
      trashed: names.settings.get('trash') ?? [],
      bound: names.settings.get('tag_properties') ?? [],
    })
    this.waiting = keepWaiting(this.store, applied)
    for (const [device, log, h] of heard) this.store.setHeard(device, log.day, h)
    this.store.trim()
    return applied
  }

  // --- a large take, imported in the jobs process (EA15b part 8c) -------------------

  /** Bytes of the others' logs this device hasn't taken: the gate on a take's size. */
  takeBytesWaiting(): number {
    if (this.closed || this.seeding !== null || !this.db.open) return 0
    return [...unheardDevices(this.folder, this.store).values()].reduce((sum, bytes) => sum + bytes, 0)
  }

  /** How far the take landing has got, in the ids its record named, for the window's quiet line (EA15d part 5); null while none lands. */
  takeProgress(): TakeProgress | null {
    const t = this.takeApply
    const by = t?.record.rejoin === undefined ? t?.record.peers.map(([, device]) => device) : [t.record.rejoin.by]
    return t === null ? null : { done: idsNamed(t.record) - idsLeft(t), total: idsNamed(t.record), from: deviceNameOf(this.folder, by ?? []) }
  }

  /** What the import job takes beside the paths: whose log to leave alone, and the lists still waiting; and the one device whose change it brings, for the window's quiet line (EA15d part 5). */
  takeImportAsk(): { deviceId: string; waiting: string[]; from: string | undefined } {
    return { deviceId: this.identity.id, waiting: [...this.waiting.lists], from: deviceNameOf(this.folder, unheardDevices(this.folder, this.store).keys()) }
  }

  /** Whether a take the jobs process imported waits to be applied (a crash leaves one too). */
  pendingTake(): boolean {
    return !this.closed && this.db.open && this.store.meta(TAKING_META) !== null
  }

  /**
   * Begin landing the take the jobs process imported: the bucket cache goes
   * (the job changed the buckets under this process), and the landing's
   * steps are laid out for `takeStep`. False with nothing to land.
   */
  beginTakeApply(): boolean {
    if (this.closed || !this.db.open || this.seeding !== null || this.takeApply !== null) return false
    const raw = this.store.meta(TAKING_META)
    if (raw === null) return false
    const record = JSON.parse(raw) as TakingRecord
    // A rejoin wrote every bucket anew (#1378): nothing cached here is folded back, and what was waiting is moot.
    if (record.rejoin === undefined) this.store.drop()
    else {
      this.store.forget(newPeer())
      this.waiting = keepWaiting(this.store, { waiting: [], awaited: [] })
      this.textsTaken.clear()
    }
    for (const [peer, device] of record.peers) this.peers.set(peer as Loro.PeerID, device)
    const t: Landing = {
      record,
      imported: importedSpans(record),
      // In the order a step takes them: from the record's end.
      records: new Set([...record.records].reverse()),
      lists: new Set([...record.lists].reverse()),
      settings: new Map([...record.settings].reverse().map(([table, owners]) => [table, new Set([...owners].reverse())] as [string, Set<string>])),
      based: new Map((record.based ?? []).map(([bucket, frontiers]) => [bucket, frontiers.map(([peer, counter]) => ({ peer: peer as Loro.PeerID, counter }))])),
      before: new Map(),
      wrote: new Set(),
      echo: new Map(),
      sources: new Set(),
      trashHeld: false,
      agg: { blocks: [], lists: 0, settings: 0, waiting: [], awaited: [], made: [], tagged: [], filled: [], placed: [], tables: [], unheld: [] },
      lost: [...(record.rejoin?.lost ?? [])],
      rejoin: record.rejoin === undefined ? null : wasOf(record.rejoin, deviceNameOf(this.folder, [record.rejoin.by]) ?? 'another device'),
      part: TAKE_PART,
      steps: null,
    }
    for (const [table, owners] of t.settings) if (owners.size === 0) t.settings.delete(table)
    t.steps = this.landing(t)
    this.takeApply = t
    return true
  }

  /**
   * One step of the take landing: its units of work, one after another, for
   * `ms` (one at least; with 0, one). A unit reads into the document a few
   * of the ids this device wrote meanwhile, applies a part of `part` ids
   * into the index, or runs a step of the tail a one-pass take ends with
   * (`landing`). The last takes the record away; a stop before that leaves
   * it for the next open, which lands the take again from its start.
   */
  takeStep(part = TAKE_PART, ms = TAKE_TICK_MS): { done: boolean; applied: Applied | null } {
    const t = this.takeApply
    if (t === null || this.closed || !this.db.open) return { done: true, applied: null }
    t.part = part
    const start = this.clock()
    try {
      do {
        if (present(t.steps).next().done === true) {
          this.endLanding()
          return { done: true, applied: t.agg }
        }
      } while (this.clock() - start < ms)
    } catch (err) {
      // The record stays: the next poll, or the next open, lands the take again.
      this.endLanding()
      throw err
    }
    return { done: false, applied: null }
  }

  /** The landing over, or given up: its copies of the buckets from before the import go. */
  private endLanding(): void {
    const t = this.takeApply
    if (t === null) return
    this.takeApply = null
    for (const doc of t.before.values()) doc.free()
    t.before.clear()
    // What its own writes named is the translator's to read, as after a one-pass take.
    joinChanges(this.queue, t.echo)
    if (this.queue.size > 0) this.schedule()
  }

  /**
   * A take's landing, a unit a `yield` (EA15b part 7): what this device
   * wrote and the document has yet to read, a few ids a unit; then the
   * records, the lists (whose blocks have all landed by then) and the
   * settings rows, a part a unit, each part's lost texts read before it as
   * a one-pass take reads them; then what the parts left to settle (the
   * sources of the fields written, `SOURCES_PART` blocks a unit, and the
   * rows the trash holds); then the tail a one-pass take ends with, in
   * units: the repairs, the texts kept beside their rows, the merge's
   * upkeep. Before every unit, what a call of yours wrote since the last is
   * read into the document, beside the import where the index has yet to
   * take it (`beside`): the index then takes the merge of both, as it does
   * when the write came before a one-pass take.
   */
  private *landing(t: Landing): Generator<void, void, void> {
    yield* this.readLocal()
    while (t.records.size > 0 || t.lists.size > 0 || t.settings.size > 0) {
      this.applyPart(t)
      yield
      yield* this.readLocal()
    }
    // What each part left to settle, as one pass settles it at its end: the
    // sources of the fields written, then the rows the trash holds.
    const sources = [...t.sources]
    for (let i = 0; i < sources.length; i += SOURCES_PART) {
      yield* this.readLocal()
      settleStoredSources(this.db, sources.slice(i, i + SOURCES_PART))
      joinChanges(t.echo, this.triggers.drain())
      yield
    }
    if (t.trashHeld) {
      yield* this.readLocal()
      settleTrashHeld(this.db)
      joinChanges(t.echo, this.triggers.drain())
      yield
    }
    // The tail, as a one-pass take ends.
    const whole = noNames()
    for (const id of t.record.records) whole.records.add(id)
    for (const id of t.record.lists) whole.lists.add(id)
    for (const [table, owners] of t.record.settings) whole.settings.set(table, new Set(owners))
    for (const id of t.record.inserted) whole.inserted.add(id)
    yield* this.repairSteps(whole, t.agg, t)
    yield* this.keepLostSteps(t.lost, t.agg)
    yield* this.upkeepSteps(
      {
        blocks: t.agg.blocks,
        made: t.agg.made,
        tagged: t.agg.tagged,
        filled: t.agg.filled,
        placed: t.agg.placed,
        extended: [...(whole.settings.get('tag_extends') ?? [])],
        trashed: [...(whole.settings.get('trash') ?? [])],
        bound: [...(whole.settings.get('tag_properties') ?? [])],
      },
      t,
    )
    this.waiting = keepWaiting(this.store, t.agg)
    this.store.setMeta(TAKING_META, null)
    this.store.trim()
    if (t.record.rejoin !== undefined) this.rejoined(t.record.rejoin.version, idsNamed(t.record))
  }

  /** A rejoin landed (#1378): the old log retired, the lineage named, and said. */
  private rejoined(version: string, names: number): void {
    this.retireOwnLogs()
    this.writeFacts()
    this.joined = 'rejoined'
    console.warn(`[document] joined the workspace's document again from base ${version}: ${String(names)} names written`)
  }

  /** This device's log from before a rejoin retired (`DocumentFolder.retireLogs`); a stop before the end has `writeLog` run it again. */
  private retireOwnLogs(): void {
    this.folder.retireLogs(this.now(), this.opts.zone, this.lineage()?.seed ?? null)
    this.store.setMeta('apartLogs', null)
  }

  /** Whether this device has taken every log it has heard of, with no take waiting to land (#1353). */
  inStep(): boolean {
    return !this.closed && this.db.open && this.seeding === null && this.takeApply === null && !this.pendingTake() && unheardDevices(this.folder, this.store).size === 0
  }

  /** The base of an older lineage this computer joins again, once whole (#1378, `rejoin.ts`); null with none due. */
  rejoinDue(): BaseManifest | null {
    if (this.closed || !this.db.open || this.seeding !== null || this.parked || this.takeApply !== null || this.pendingTake()) return null
    return rejoinBase(this.folder, this.lineage())
  }

  /** What this device wrote and the document has yet to read, `TICK_PART` ids a unit. */
  private *readLocal(): Generator<void, void, void> {
    while (this.triggers.pending() || this.queue.size > 0) {
      this.translateStep(TICK_PART)
      yield
    }
  }

  /** The next `t.part` ids of the take applied into the index: one transaction. */
  private applyPart(t: Landing): void {
    const names = noNames()
    let n = 0
    for (const id of t.records) {
      if (n >= t.part) break
      names.records.add(id)
      n++
    }
    if (names.records.size === t.records.size) {
      for (const id of t.lists) {
        if (n >= t.part) break
        names.lists.add(id)
        n++
      }
      if (names.lists.size === t.lists.size) {
        for (const [table, owners] of t.settings) {
          for (const owner of owners) {
            if (n >= t.part) break
            let into = names.settings.get(table)
            if (into === undefined) names.settings.set(table, (into = new Set()))
            into.add(owner)
            n++
          }
          if (n >= t.part) break
        }
      }
    }
    if (n === 0) return
    // A value names a block: one the take has still to make joins its
    // holder's part, and what its own values name with it, so the value
    // finds its row. In a part of its own after its holder's, the value's
    // row failed its foreign key and the take never landed.
    const side = new DocumentSide(this.store)
    const holders = [...names.records]
    for (let id = holders.pop(); id !== undefined; id = holders.pop()) {
      for (const { v } of side.record(id)?.fields.values() ?? []) {
        for (const value of v) {
          if (typeof value === 'string' || !t.records.has(value.ref) || names.records.has(value.ref)) continue
          names.records.add(value.ref)
          holders.push(value.ref)
        }
      }
    }
    // The value-node rule's twin: a field's definition the take has still
    // to write joins its holder's part, its block and its settings row, so
    // the holder's field and hidden mark find it (2026-11-30).
    for (const id of [...names.records]) {
      const rec = side.record(id)
      if (rec === null) continue
      const hidden = Array.isArray(rec.own['hidden']) ? (rec.own['hidden'] as string[]) : []
      for (const k of [...[...rec.fields.keys()].filter(f => !f.startsWith('key:')), ...hidden]) {
        if (t.records.has(k) && !names.records.has(k)) names.records.add(k)
        if (t.settings.get('property_definitions')?.has(k)) {
          let into = names.settings.get('property_definitions')
          if (into === undefined) names.settings.set('property_definitions', (into = new Set()))
          into.add(k)
        }
      }
    }
    // The rows another device's edit wrote over unseen, read before the index takes
    // this part, and the text it left in each: one typed over by the tail stands (#110).
    const lost = this.lostTexts(names, t.imported)
    const applied = this.applyLanding(names, t, true)
    for (const l of lost) t.lost.push({ ...l, theirs: statement(this.db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true }).get(l.id) as string })
    for (const id of applied.sources ?? []) t.sources.add(id)
    if (applied.trashHeld === true) t.trashHeld = true
    t.agg.lists += applied.lists
    t.agg.settings += applied.settings
    t.agg.waiting.push(...applied.waiting)
    t.agg.awaited.push(...applied.awaited)
    for (const table of applied.tables) if (!t.agg.tables.includes(table)) t.agg.tables.push(table)
    for (const id of names.records) t.records.delete(id)
    for (const id of names.lists) t.lists.delete(id)
    for (const [table, owners] of names.settings) {
      const left = present(t.settings.get(table))
      for (const owner of owners) left.delete(owner)
      if (left.size === 0) t.settings.delete(table)
    }
    this.store.trim()
  }

  /**
   * `names` written into the index while a take lands, what it wrote joined
   * to the landing's sum. Its own writes are the document's already: what
   * they named waits for the landing's end (`echo`), so the triggers hold
   * only what a call of yours writes between two units.
   */
  private applyLanding(names: DocumentNames, t: Landing, later = false): Applied {
    const applied = this.applier.apply(names, this.now(), later)
    joinChanges(t.echo, this.triggers.drain())
    if (applied.unheld.length > 0) joinChanges(t.echo, new Map([['block', new Set(applied.unheld)]]))
    t.agg.blocks.push(...applied.blocks)
    t.agg.made.push(...applied.made)
    t.agg.tagged.push(...applied.tagged)
    t.agg.filled.push(...applied.filled)
    t.agg.placed.push(...applied.placed)
    return applied
  }

  /** Records the index reads otherwise than the document once it took it (`Applied.unheld`): the translator writes them. */
  private unheld(ids: readonly string[]): void {
    if (ids.length === 0) return
    let into = this.queue.get('block')
    if (into === undefined) this.queue.set('block', (into = new Set()))
    for (const id of ids) into.add(id)
    this.schedule()
  }

  /**
   * What a take wrote, settled where the merge left a state no device's
   * gestures make (`merge-upkeep.ts`) by the computer that writes the files,
   * with what it owes from takes made before it held the role. Any other
   * keeps it owed. Its writes reach the log as any write's.
   */
  private upkeep(touched: MergeTouched): void {
    if (this.opts.writes?.() === false) {
      this.owe(touched)
      return
    }
    const owed = this.owed()
    // The take's own writes first, which the document holds already: a
    // block the take brought and the upkeep removes is then known to it.
    this.flush()
    settleMerge({ db: this.db, requestOrgSync: () => {} }, this.now(), withOwed(touched, owed))
    if (Object.values(owed).some(ids => ids.length > 0)) this.store.setMeta('owed', null)
  }

  /**
   * `upkeep` for a take landing in steps (EA15b part 7): the take's own
   * writes read by the translator a few ids a unit, then the follow-ups a
   * step a transaction (`settleMergeSteps`).
   */
  private *upkeepSteps(touched: MergeTouched, t: Landing): Generator<void, void, void> {
    if (this.opts.writes?.() === false) {
      this.owe(touched)
      return
    }
    const owed = this.owed()
    // The take's own writes first, which the document holds already: a
    // block the take brought and the upkeep removes is then known to it.
    joinChanges(this.queue, t.echo)
    t.echo = new Map()
    yield* this.readLocal()
    const steps = settleMergeSteps({ db: this.db, requestOrgSync: () => {} }, this.now(), withOwed(touched, owed))
    while (this.db.transaction(() => steps.next().done !== true)()) yield
    if (Object.values(owed).some(ids => ids.length > 0)) this.store.setMeta('owed', null)
  }

  /**
   * The role taken (§6): the merges this computer took before it held it,
   * settled now. True when there were any, which want a save.
   */
  settleOwed(): boolean {
    if (this.closed || !this.db.open) return false
    if (!Object.values(this.owed()).some(ids => ids.length > 0)) return false
    this.upkeep({ blocks: [], made: [], tagged: [], filled: [], placed: [], extended: [], trashed: [], bound: [] })
    return true
  }

  /** What takes made while another computer wrote the files left to settle. */
  private owed(): Owed {
    const raw = this.store.meta('owed')
    const none: Owed = { blocks: [], made: [], tagged: [], filled: [], placed: [], extended: [], trashed: [], bound: [] }
    return raw === null ? none : { ...none, ...(JSON.parse(raw) as Partial<Owed>) }
  }

  private owe(touched: MergeTouched): void {
    const owed = this.owed()
    const keep = (was: readonly string[], more: Iterable<string>) => [...new Set([...was, ...more])].slice(-OWED_IDS)
    const next: Owed = {
      blocks: keep(owed.blocks, touched.blocks),
      made: keep(owed.made, touched.made),
      tagged: keep(owed.tagged, touched.tagged),
      filled: keep(owed.filled, touched.filled),
      placed: keep(owed.placed, touched.placed),
      extended: keep(owed.extended, touched.extended),
      trashed: keep(owed.trashed, touched.trashed),
      bound: keep(owed.bound, touched.bound),
    }
    if (Object.values(next).some(ids => ids.length > 0)) this.store.setMeta('owed', JSON.stringify(next))
  }

  /**
   * The repairs the merge leaves (`repairs.ts`), written into the document
   * and from it into the index, as the import was; what they wrote joins
   * `applied`, and their updates join this device's log.
   */
  private repair(names: DocumentNames, applied: Applied): void {
    const steps = this.repairSteps(names, applied, null)
    while (steps.next().done !== true) {
      // Each unit, in this task.
    }
  }

  /**
   * `repair` in units (EA15b part 7): the doubles of `REPAIR_PART` lists,
   * the two-way moves of as many blocks, or as many blocks looked at for a
   * loop, in the order a one-pass take makes them. With `t`, a take lands:
   * before each unit, what a call of yours wrote since the last is read
   * into the document, so a repair's write into the index finds it there.
   */
  private *repairSteps(names: DocumentNames, applied: Applied, t: Landing | null): Generator<void, void, void> {
    const take = (more: DocumentNames): boolean => {
      if (more.lists.size === 0) return false
      if (t !== null) {
        const a = this.applyLanding(more, t)
        applied.lists += a.lists
        applied.settings += a.settings
        return true
      }
      const a = this.applier.apply(more, this.now())
      applied.blocks.push(...a.blocks)
      applied.made.push(...a.made)
      applied.tagged.push(...a.tagged)
      applied.filled.push(...a.filled)
      applied.placed.push(...a.placed)
      applied.lists += a.lists
      applied.settings += a.settings
      this.unheld(a.unheld)
      return true
    }
    const none: ReadonlySet<string> = new Set()
    const lists = [...names.lists]
    for (let i = 0; i < lists.length; i += REPAIR_PART) {
      if (t !== null) yield* this.readLocal()
      take(this.repairs.places(new Set(lists.slice(i, i + REPAIR_PART)), none))
      yield
    }
    const inserted = [...names.inserted]
    for (let i = 0; i < inserted.length; i += REPAIR_PART) {
      if (t !== null) yield* this.readLocal()
      take(this.repairs.places(none, new Set(inserted.slice(i, i + REPAIR_PART))))
      yield
    }
    // One loop a pass: the first block, in the import's order, that stands under itself.
    for (let pass = 0; pass < LOOPS_A_TAKE; pass++) {
      let found = false
      for (let i = 0; i < inserted.length && !found; i += REPAIR_PART) {
        if (t !== null) yield* this.readLocal()
        const broken = this.repairs.loops(new Set(inserted.slice(i, i + REPAIR_PART)))
        if (take(broken)) {
          found = true
          take(this.repairs.places(broken.lists, broken.inserted))
        }
        yield
      }
      if (!found) break
    }
  }

  /**
   * The rows whose text this device set and the import wrote over unseen
   * (§5): another device's edit that didn't know this one's, which Loro's
   * merge kept. Each with this device's text as the index holds it, when
   * each was made, and the device whose edit the merge kept. An edit another
   * device had seen is forgotten: there is nothing more to tell of it.
   */
  private lostTexts(names: DocumentNames, imported: ReadonlyMap<number, ReadonlyMap<Loro.PeerID, Loro.CounterSpan>>): LostText[] {
    const out: LostText[] = []
    const side = new DocumentSide(this.store)
    const content = this.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck()
    this.reader.begin()
    for (const id of names.records) {
      const now = side.record(id)
      const was = this.reader.block(id)
      if (now === null || was === null || now.own['text'] === was.own['text']) continue
      const b = bucketOf(id, this.store.n)
      this.noteTextTaken(id, b, Number(now.own['updated'] ?? this.now()))
      const own = this.store.ownText(id)
      if (own === undefined) continue
      const doc = this.store.doc(b)
      const blocks = doc.getMap('blocks')
      const m = blocks.get(id) as Loro.LoroMap | undefined
      blocks.free()
      if (m === undefined) continue
      const winner = m.getLastEditor('text')
      const cid = m.id
      m.free()
      const span = winner === undefined ? undefined : imported.get(b)?.get(winner)
      if (winner === undefined || span === undefined) continue
      // The change that set the text, and what it had seen.
      let seen: Loro.OpId[] | null = null
      for (const change of doc.exportJsonInIdSpan({ peer: winner, counter: span.start, length: span.end - span.start })) {
        if (!change.ops.some(op => op.container === cid && 'key' in op.content && op.content.key === 'text')) continue
        const [counter] = change.id.split('@')
        seen = change.deps.map(d => {
          const [c, p] = d.split('@')
          return { peer: p as Loro.PeerID, counter: Number(c) }
        })
        if (Number(counter) > 0) seen.push({ peer: winner, counter: Number(counter) - 1 })
      }
      if (seen === null) continue
      const order = doc.cmpFrontiers([{ peer: own.peer, counter: own.counter }], seen)
      if (order === -1 || order === 0) {
        this.store.forgetOwnText(id)
        continue
      }
      out.push({
        id,
        mine: content.get(id) as string,
        mineAt: Number(was.own['updated'] ?? own.at),
        by: this.deviceName(winner),
        theirsAt: Number(now.own['updated'] ?? this.now()),
      })
    }
    return out
  }

  /** The peers whose operations a record of `device`'s log holds: that device's. */
  private hear(device: string, bytes: Uint8Array): void {
    const meta = loro.decodeImportBlobMeta(bytes, false)
    for (const peer of meta.partialEndVersionVector.toJSON().keys()) this.peers.set(peer, device)
    meta.partialStartVersionVector.free()
    meta.partialEndVersionVector.free()
  }

  /** The name of the device whose log brought `peer`'s operations. */
  private deviceName(peer: Loro.PeerID): string {
    const device = this.peers.get(peer)
    return (device === undefined ? null : this.folder.readDevice(device)?.name) ?? 'another device'
  }

  /** A row whose text a take changed: who made the edit, and when, for a copy the window may ask for. */
  private noteTextTaken(id: string, b: number, at: number): void {
    const doc = this.store.doc(b)
    const blocks = doc.getMap('blocks')
    const m = blocks.get(id) as Loro.LoroMap | undefined
    blocks.free()
    const peer = m?.getLastEditor('text')
    m?.free()
    if (peer === undefined) return
    this.textsTaken.delete(id)
    this.textsTaken.set(id, { peer, at })
    if (this.textsTaken.size > TEXTS_TAKEN) this.textsTaken.delete(present(this.textsTaken.keys().next().value))
  }

  /**
   * How far the index has taken each device's log (§6): the others' as the
   * takes read them, and this device's own to its last log's end. A writer
   * names it with its files; a computer taking the role checks it holds as
   * much (`holds`).
   */
  heardVersion(): Record<string, [day: string, end: number]> {
    const out: Record<string, [string, number]> = {}
    for (const [device, h] of this.store.lastHeard()) out[device] = [h.day, h.offset]
    const own = this.folder.logs().at(-1)
    if (own !== undefined) out[this.identity.id] = [own.day, own.size]
    return out
  }

  /** Whether the index has taken each log as far as `heard` says, this device's own aside. */
  holds(heard: Readonly<Record<string, readonly [day: string, end: number]>>): boolean {
    for (const [device, [day, end]] of Object.entries(heard)) {
      if (device === this.identity.id) continue
      if (!this.store.heardTo(device, day, end)) return false
    }
    return true
  }

  /** The device whose take last changed `id`'s text, and when that edit was made; null when none did lately. */
  textFrom(id: string): { by: string; at: number } | null {
    const t = this.textsTaken.get(id)
    return t === undefined ? null : { by: this.deviceName(t.peer), at: t.at }
  }

  /**
   * Each lost text settled once the index holds the merge: the row keeps the
   * later of the two edits, by when each was made to the minute, and the
   * other goes beside it as a copy. Loro's merge keeps the edit it orders
   * last, close to a coin's toss for two edits made apart, so when this
   * device's edit is the later it writes it again over the merge, an edit
   * the other device then takes as seen. Either way this device alone writes
   * the copy: the other found nothing written over.
   */
  private keepLost(lost: readonly LostText[], applied: Applied): void {
    const steps = this.keepLostSteps(lost, applied)
    while (steps.next().done !== true) {
      // Each unit, in this task.
    }
  }

  /** `keepLost`, `LOST_PART` rows a unit, each unit a transaction (EA15b part 7). */
  private *keepLostSteps(lost: readonly LostText[], applied: Applied): Generator<void, void, void> {
    if (lost.length === 0) return
    const ctx = { db: this.db, requestOrgSync: () => {} }
    const content = statement(this.db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true })
    for (let i = 0; i < lost.length; i += LOST_PART) {
      this.db.transaction(() => {
        for (const t of lost.slice(i, i + LOST_PART)) {
          let copy: string | null
          const held = content.get(t.id) as string
          if (t.mineAt > t.theirsAt && (t.theirs === undefined || held === t.theirs)) {
            updateBlock(ctx, t.id, t.mine, null)
            copy = keepTextCopy(ctx, t.id, held, copyNote(t.by, t.theirsAt, this.identity.name))
            applied.blocks.push(t.id)
          } else {
            copy = keepTextCopy(ctx, t.id, t.mine, copyNote(this.identity.name, t.mineAt, t.by))
          }
          if (copy !== null) applied.blocks.push(copy)
          this.store.forgetOwnText(t.id)
        }
      })()
      yield
    }
  }

  // --- a day's log, folded --------------------------------------------------------

  /** Each of the device's logs from a day before today, folded once: one update a bucket. */
  private foldPastDays(): void {
    const today = this.folder.logFile(this.now(), this.opts.zone).day
    for (const log of this.folder.logs()) {
      if (log.day >= today || this.folded.has(log.day) || log.away !== undefined) continue
      if (!this.folder.isFolded(log.path)) {
        const { records, seed } = this.folder.readLog(log.path)
        if (records.length > 0) this.folder.writeFolded(log.path, foldRecords(this.store, records), seed)
      }
      this.folded.add(log.day)
    }
  }

  // --- the base ----------------------------------------------------------------

  /**
   * The base written again by the computer that writes the files (§4, §6)
   * when there is none, it's a month old, or the devices' logs past it pass
   * 10 MB. On every computer, its own logs the base holds go after 90 days.
   */
  private keepBase(): void {
    if (this.seeding !== null || this.basing !== null) return
    const base = this.folder.latestBase(this.lineage() ?? undefined)
    if (this.writes()) {
      let past = 0
      for (const device of [this.identity.id, ...this.folder.others()]) {
        const held = base?.logs[device] ?? ''
        for (const l of this.folder.logs(device)) if (l.day > held) past += l.size
      }
      if (base === null || this.now() - base.made > BASE_EVERY_MS || past > BASE_PAST_BYTES) {
        this.startBase()
        return
      }
    }
    if (base === null) return
    const held = base.logs[this.identity.id] ?? ''
    const old = this.folder.logFile(this.now() - LOGS_KEPT_MS, this.opts.zone).day
    for (const l of this.folder.logs()) if (l.day <= held && l.day < old) this.folder.removeLog(l.path)
    this.store.forgetOwnTextsBefore(this.now() - LOGS_KEPT_MS)
  }

  /** Whether this computer writes the folder's shared files now (§6). */
  private writes(): boolean {
    return this.opts.writes?.() !== false
  }

  /** The base begun, naming how far it holds each device's log: as far as the index has taken it. */
  private startBase(): void {
    if (this.lineage() === null) {
      if (!this.lineageless) console.warn('[document] this document has no lineage; it writes no base')
      this.lineageless = true
      return
    }
    const at = this.now()
    const stamp = new Date(at).toISOString().replace(/[-:]/gu, '').replace(/\.\d+Z$/u, 'Z')
    const version = `${stamp}-${this.identity.id.slice(0, 8)}`
    const logs = Object.fromEntries(Object.entries(this.heardVersion()).map(([device, [day]]) => [device, day]))
    logs[this.identity.id] ??= this.folder.logFile(at, this.opts.zone).day
    this.basing = { version, next: 0, logs, sizes: [] }
    this.folder.beginBase(version)
    this.schedule()
  }

  private baseStep(): void {
    const b = present(this.basing)
    // The role given up meanwhile: the next writer writes it.
    if (!this.writes()) {
      this.basing = null
      this.folder.dropBase(b.version)
      return
    }
    const pack = b.next
    const records: DocumentRecord[] = []
    for (const bucket of this.store.stored(pack * PACK_BUCKETS, (pack + 1) * PACK_BUCKETS)) {
      const whole = this.store.snapshot(bucket)
      if (whole === null) continue
      records.push([bucket, whole.snapshot])
      if (whole.pending !== undefined) records.push([bucket, whole.pending])
    }
    b.sizes.push(this.folder.writePack(b.version, pack, records))
    b.next++
    if (b.next * PACK_BUCKETS < this.store.n) return
    this.basing = null
    const lineage = this.lineage() ?? { seed: '', at: 0 }
    this.folder.finishBase({
      version: b.version,
      buckets: this.store.n,
      packs: Math.ceil(this.store.n / PACK_BUCKETS),
      made: this.now(),
      by: this.identity.id,
      logs: b.logs,
      sizes: b.sizes,
      seed: lineage.seed,
      seededAt: lineage.at,
    })
    this.holdBase(b.version)
  }

  /** The seed, the translator and the base run to their end now: the tests. */
  settle(): void {
    while (this.seeding !== null) this.seedStep()
    this.flush()
    while (this.basing !== null) this.baseStep()
  }

  /**
   * The session closes: what waits is written, and the log takes it. A seed
   * cut short starts again at the next open, and a base cut short is begun
   * again when it is next due.
   */
  close(): void {
    if (this.closed) return
    this.flush()
    // A take cut short mid-landing: its record stays, and the next open
    // lands it again from its start, naming again what its writes named.
    if (this.takeApply !== null) this.takeApply.echo = new Map()
    this.endLanding()
    this.writeLog()
    if (this.seeding === null && this.db.open && this.queue.size === 0) this.store.setMeta('files', filesSignature(this.db))
    this.closed = true
    this.triggers.uninstall()
    this.store.close()
  }
}

/** A take the jobs process imported, landing in the index in steps (`WorkspaceDocument.landing`). */
interface Landing {
  record: TakingRecord
  imported: Map<number, Map<Loro.PeerID, Loro.CounterSpan>>
  /** What it has still to write into the index, in the order its parts take them. */
  records: Set<string>
  lists: Set<string>
  /** By table, the owners whose rows it has still to write; a table with none left is gone. */
  settings: Map<string, Set<string>>
  /** Each bucket the import changed, as it stood before: its frontiers. */
  based: Map<number, Loro.OpId[]>
  /** Those buckets' copies from before the import that took an edit of this device's (`Beside`), kept to the landing's end. */
  before: Map<number, Loro.LoroDoc>
  wrote: Set<number>
  /** What the take's own writes into the index named: the translator reads it once the index holds the take. */
  echo: DocumentChanges
  /** What its parts left to settle once they are in: the blocks whose fields' sources they wrote, and whether the trash's held rows may have changed. */
  sources: Set<string>
  trashHeld: boolean
  agg: Applied
  lost: LostText[]
  /** A rejoin's old values of what it has still to write (#1378, `Beside.was`); null for a take. */
  rejoin: RejoinWas | null
  /** The ids a part applies. */
  part: number
  steps: Generator<void, void, void> | null
}

/** What a computer's takes wrote while another wrote the files (`MergeTouched`), kept in `document.db`. */
type Owed = { [K in keyof MergeTouched]: string[] }

/** What a take wrote, with what earlier takes left owed after it, for the upkeep. */
function withOwed(touched: MergeTouched, owed: Owed): MergeTouched {
  return {
    blocks: [...touched.blocks, ...owed.blocks],
    made: [...touched.made, ...owed.made],
    tagged: [...touched.tagged, ...owed.tagged],
    filled: [...touched.filled, ...owed.filled],
    placed: [...touched.placed, ...owed.placed],
    extended: [...touched.extended, ...owed.extended],
    trashed: [...touched.trashed, ...owed.trashed],
    bound: [...touched.bound, ...owed.bound],
  }
}

/** A row's text this device set that another device's edit wrote over unseen. */
interface LostText {
  id: string
  /** This device's text, as the index held it, and when it was set, to the minute. */
  mine: string
  mineAt: number
  /** The name of the device whose edit the merge kept, and when that was made, to the minute. */
  by: string
  theirsAt: number
  /** The text a landing's part left in the row, which its tail finds changed if typed over since. */
  theirs?: string
}

/** The tables whose rows the document keeps by their owner. */
const SETTINGS_TABLES = new Set(SETTINGS.map(t => t.table))

