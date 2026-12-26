// A computer that seeded its own document joins the workspace's again (backlog #1378,
// docs/plans/seeded-apart-rejoin.md, §3): run as the take job with a `rejoin` field, in
// the jobs process (or the session's, with no jobs host). It builds the joined document,
// the base and the other devices' logs, beside its own; makes again, three ways, every
// record, child list and settings row its own document changed since its seed
// (`three-way.ts`), as new operations of this computer; and names what the result holds
// that its old document doesn't, with the old value of each (`TakingRecord.rejoin.was`).
// The session lands that record as it lands a large take, on the quiet line.
//
// The later of the two seeds is the state both documents share: it was read from files
// the other lineage's writer wrote. That is this computer's own seed when the base it
// joins is of an older lineage, and the base's seed when it comes back to a base written
// while it was away (#1435).

import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { DocumentEntry, OpeningProgress } from '@aleph/shared'
import { nameChanges, noNames, type DocumentNames } from './applier.js'
import { newPeer } from './device.js'
import { listIn, recordIn, rowsIn, same } from './doc-read.js'
import { DocumentFolder, type BaseManifest } from './folder.js'
import { importBase } from './join-buckets.js'
import { loro, type Loro } from './loro.js'
import { SETTINGS, SETTINGS_BY_TABLE, ownerOf, type BlockRecord, type SettingsRow } from './reader.js'
import { BucketStore, DOCUMENT_DB } from './store.js'
import { TAKING_META, type TakeImported, type TakeImportJob, type TakingRecord } from './take-import.js'
import { deviceNameOf } from './take-line.js'
import { awaitRejoined } from './rejoined-mark.js'
import { mergeList, mergeRecord, mergeRows, sameRecord } from './three-way.js'
import { listOf, setList, writeRecord, writeSettings, type Beside } from './translator.js'
import { olderLineage, type Lineage } from './lineage.js'
import { askAway } from '../workspace-folder.js'

/** The joined document's own database, beside `document.db` while the rejoin builds it. */
const REJOIN_DB = 'document.rejoin.db'

type Rejoin = NonNullable<TakingRecord['rejoin']>
type WasRecord = Rejoin['was']['records'][number][1]

/** What the rejoin found to land: the names, the old values, and the texts both sides changed. */
interface Found {
  names: DocumentNames
  was: Rejoin['was']
  lost: Rejoin['lost']
}

const NOT_IMPORTED: TakeImported = { imported: false, records: 0, bytes: 0 }

export function runRejoinImport(job: TakeImportJob, progress: (p: OpeningProgress) => void): TakeImported {
  const folder = new DocumentFolder(job.folder, job.deviceId)
  const manifest = folder.latestBase()
  if (manifest === null || manifest.version !== job.rejoin) {
    console.warn(`[document] no rejoin: the base ${job.rejoin ?? ''} is no longer the one to join`)
    return NOT_IMPORTED
  }
  const old = new BucketStore(join(job.dir, DOCUMENT_DB), newPeer())
  const nextPath = join(job.dir, REJOIN_DB)
  removeDb(nextPath)
  let next: BucketStore | null = null
  try {
    const seed = old.meta('seed')
    if (seed === null || old.meta(TAKING_META) !== null) {
      console.warn('[document] no rejoin: this document has no seed, or a take waits to land')
      return NOT_IMPORTED
    }
    const seededAt = Number(old.meta('seededAt') ?? 0)
    // This computer's seed is the common state when the base is of an older lineage; the base's seed when its own is older (#1435).
    const common = olderLineage({ seed, at: seededAt }, { seed: manifest.seed, at: manifest.seededAt }) ? (manifest.seed as Loro.PeerID) : null
    next = new BucketStore(nextPath, newPeer())
    progress({ phase: 'read' })
    const peers = new Map<string, string>()
    importBase(next, folder, manifest, folder.others(), (device, bytes) => {
      const meta = loro.decodeImportBlobMeta(bytes, false)
      for (const peer of meta.partialEndVersionVector.toJSON().keys()) peers.set(peer, device)
      meta.partialStartVersionVector.free()
      meta.partialEndVersionVector.free()
    })
    progress({ phase: 'import' })
    const found = remake(old, next, { seed: seed as Loro.PeerID, common, folder, peers })
    progress({ phase: 'write' })
    land(old, next, { manifest, found, peers })
    const named = found.names.records.size + found.names.lists.size + [...found.names.settings.values()].reduce((n, o) => n + o.size, 0)
    return { imported: true, records: named, bytes: 0 }
  } finally {
    next?.close()
    old.close()
    removeDb(nextPath)
  }
}

/** A database and its side files, gone. */
function removeDb(path: string): void {
  for (const end of ['', '-wal', '-shm']) rmSync(`${path}${end}`, { force: true })
}

/** The end of `peer`'s operations in `doc`: the seed's last one; none where the seed wrote nothing there. */
function seedFrontier(doc: Loro.LoroDoc, peer: Loro.PeerID): Loro.OpId[] {
  const version = doc.oplogVersion()
  const counter = version.get(peer)
  version.free()
  return counter === undefined || counter === 0 ? [] : [{ peer, counter: counter - 1 }]
}

/** Each bucket of either store: this computer's edits since its seed made again in the joined one, and what then differs from the old one named. */
function remake(
  old: BucketStore,
  next: BucketStore,
  at: { seed: Loro.PeerID; common: Loro.PeerID | null; folder: DocumentFolder; peers: ReadonlyMap<string, string> },
): Found {
  const found: Found = { names: noNames(), was: { records: [], lists: [], settings: [] }, lost: [] }
  const buckets = [...new Set([...old.stored(), ...next.stored()])].sort((a, b) => a - b)
  for (const b of buckets) {
    const O = old.load(b)
    const T = next.doc(b)
    const ownSeed = seedFrontier(O, at.seed)
    // The state both documents share (#1435): the later of the two seeds, read from files the other lineage's writer wrote.
    const S = at.common === null ? O.forkAt(ownSeed) : T.forkAt(seedFrontier(T, at.common))
    const mine = noNames()
    nameChanges(O, ownSeed, O.frontiers(), mine)
    const before = T.oplogVersion()
    const frontiers = T.oplogFrontiers()
    mergeBucket({ S, O, T }, mine, (id, texts) => found.lost.push(lostText(T, id, texts, at)))
    T.commit()
    if (T.cmpFrontiers(frontiers, T.oplogFrontiers()) !== 0) next.keep(b, T.export({ mode: 'update', from: before }))
    before.free()
    differing(O, T, found)
    S.free()
    O.free()
    next.trim()
  }
  return found
}

/** The names `mine` holds merged three ways (`S` the seed, `O` this computer's, `T` the joined) and written into `T`. */
function mergeBucket(d: Docs, mine: DocumentNames, lost: (id: string, t: { mine: BlockRecord; theirs: BlockRecord }) => void): void {
  for (const id of mine.records) mergeOneRecord(d, id, lost)
  for (const parent of mine.lists) mergeOneList(d, parent)
  for (const [name, owners] of mine.settings) {
    const table = SETTINGS_BY_TABLE.get(name)
    if (table === undefined) continue
    for (const owner of owners) {
      const theirs = rowsIn(d.T, table, owner)
      const merged = mergeRows(rowsIn(d.S, table, owner), rowsIn(d.O, table, owner), theirs)
      if (!same(merged, theirs)) writeSettings(d.T, table, owner, merged)
    }
  }
}

/** The seed's bucket, this computer's and the joined one's. */
interface Docs {
  S: Loro.LoroDoc
  O: Loro.LoroDoc
  T: Loro.LoroDoc
}

function mergeOneRecord(d: Docs, id: string, lost: (id: string, t: { mine: BlockRecord; theirs: BlockRecord }) => void): void {
  const theirs = recordIn(d.T, id)
  const mine = recordIn(d.O, id)
  const merged = mergeRecord(recordIn(d.S, id), mine, theirs)
  if (merged.text !== undefined && mine !== null && theirs !== null) lost(id, { mine, theirs })
  if (!sameRecord(merged.value, theirs)) writeRecord(d.T, id, merged.value)
}

function mergeOneList(d: Docs, parent: string): void {
  const theirs = listIn(d.T, parent)
  const merged = mergeList(listIn(d.S, parent), listIn(d.O, parent), theirs)
  if (same(merged, theirs)) return
  const list = listOf(d.T, parent, merged.length > 0)
  if (list === undefined) return
  try {
    setList(list, merged, () => null)
  } finally {
    list.free()
  }
}

/** A text both computers changed, as the landing keeps it (`keepLost`): each side's time, and the device whose edit the joined document holds. */
function lostText(
  T: Loro.LoroDoc,
  id: string,
  t: { mine: BlockRecord; theirs: BlockRecord },
  at: { folder: DocumentFolder; peers: ReadonlyMap<string, string> },
): Rejoin['lost'][number] {
  const blocks = T.getMap('blocks')
  const m = blocks.get(id) as Loro.LoroMap | undefined
  blocks.free()
  const peer = m?.getLastEditor('text')
  m?.free()
  const device = peer === undefined ? undefined : at.peers.get(peer)
  return {
    id,
    mine: typeof t.mine.own['text'] === 'string' ? t.mine.own['text'] : '',
    mineAt: Number(t.mine.own['updated'] ?? 0),
    by: (device === undefined ? undefined : deviceNameOf(at.folder, [device])) ?? 'another device',
    theirsAt: Number(t.theirs.own['updated'] ?? 0),
  }
}

const recordJson = (r: BlockRecord | null): WasRecord => (r === null ? null : { own: r.own, tags: r.tags, fields: Object.fromEntries(r.fields) })

/** What `T` holds that `O` doesn't, root by root, key by key: named, with `O`'s value of each. */
function differing(O: Loro.LoroDoc, T: Loro.LoroDoc, found: Found): void {
  const o = O.toJSON() as Record<string, Record<string, unknown>>
  const t = T.toJSON() as Record<string, Record<string, unknown>>
  for (const id of changedKeys(o['blocks'], t['blocks'])) {
    found.names.records.add(id)
    found.was.records.push([id, recordJson(recordIn(O, id))])
  }
  for (const parent of changedKeys(o['lists'], t['lists'])) {
    found.names.lists.add(parent)
    const was = listIn(O, parent)
    found.was.lists.push([parent, was])
    const had = new Set(was.map((e) => e.b))
    for (const e of listIn(T, parent)) if (!had.has(e.b)) found.names.inserted.add(e.b)
  }
  for (const table of SETTINGS) {
    const owners = new Set([...changedKeys(o[table.table], t[table.table])].map((k) => ownerOf(table, k)))
    if (owners.size === 0) continue
    let named = found.names.settings.get(table.table)
    if (named === undefined) found.names.settings.set(table.table, (named = new Set()))
    for (const owner of owners) {
      named.add(owner)
      found.was.settings.push([table.table, owner, rowsIn(O, table, owner)])
    }
  }
}

/** The keys whose values two maps hold apart, a key one lacks among them. */
function changedKeys(a: Record<string, unknown> | undefined, b: Record<string, unknown> | undefined): string[] {
  const x = a ?? {}
  const y = b ?? {}
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => !same(x[k], y[k]))
}

/**
 * The joined document written into the old store, in one transaction: every
 * bucket replaced or cleared, the outbox holding what was made again, the
 * others' logs heard as the joined document read them, the lineage taken,
 * and the record the session lands. A stop before it leaves the old
 * document; a stop after it leaves the record, which the next open lands.
 */
function land(old: BucketStore, next: BucketStore, at: { manifest: BaseManifest; found: Found; peers: ReadonlyMap<string, string> }): void {
  const { manifest, found } = at
  const kept = new Set(next.stored())
  const record: TakingRecord = {
    records: [...found.names.records],
    lists: [...found.names.lists],
    settings: [...found.names.settings].map(([table, owners]) => [table, [...owners]] as [string, string[]]),
    inserted: [...found.names.inserted],
    imported: [],
    based: [],
    peers: [...at.peers],
    rejoin: { version: manifest.version, by: manifest.by, was: found.was, lost: found.lost },
  }
  const outbox = next.takeOutbox()
  old.transaction(() => {
    for (const b of old.stored()) if (!kept.has(b)) old.clear(b)
    for (const b of kept) {
      const whole = next.snapshot(b)
      if (whole === null) continue
      old.replace(b, whole.snapshot)
      if (whole.pending !== undefined) old.keepTaken(b, [whole.pending])
    }
    old.replaceOutbox(outbox)
    old.replaceHeard(next.allHeard())
    old.forgetOwnTextsBefore(Number.MAX_SAFE_INTEGER)
    old.setLineage({ seed: manifest.seed, at: manifest.seededAt })
    old.setMeta('base', manifest.version)
    old.setMeta('held', null)
    old.setMeta('apartLogs', '1')
    awaitRejoined(old)
    old.setMeta(TAKING_META, JSON.stringify(record))
  })
}

/** A rejoin's old values, by name, for the landing (`Beside.was`), and the name of the device whose base it joined. */
export interface RejoinWas {
  records: Map<string, BlockRecord | null>
  lists: Map<string, DocumentEntry[]>
  settings: Map<string, SettingsRow[]>
  by: string
}

const rowsKey = (table: string, owner: string) => `${table}\u0000${owner}`

/** The record's old values back as maps, for the landing. */
export function wasOf(rejoin: Rejoin, by: string): RejoinWas {
  const record = (r: WasRecord): BlockRecord | null =>
    r === null ? null : { own: r.own as BlockRecord['own'], tags: r.tags, fields: new Map(Object.entries(r.fields)) as BlockRecord['fields'] }
  return {
    records: new Map(rejoin.was.records.map(([id, r]) => [id, record(r)])),
    lists: new Map(rejoin.was.lists),
    settings: new Map(rejoin.was.settings.map(([table, owner, rows]) => [rowsKey(table, owner), rows])),
    by,
  }
}

/**
 * The landing's `Beside` for a rejoin: a name it has still to write is merged
 * three ways against the index's value when the rejoin began, written into
 * the bucket itself, and a text both sides changed goes to `lost` for
 * `keepLost`, with the other computer's name and the time of its edit.
 */
export function besideRejoin(
  left: { records: ReadonlySet<string>; lists: ReadonlySet<string>; settings: ReadonlyMap<string, ReadonlySet<string>> },
  was: RejoinWas,
  lost: (t: { id: string; mine: string; by: string; theirsAt: number }) => void,
): Beside {
  return {
    pending: (what, id, table) =>
      what === 'record' ? left.records.has(id) : what === 'list' ? left.lists.has(id) : (left.settings.get(table ?? '')?.has(id) ?? false),
    before: () => null,
    wrote: () => {},
    was: {
      record: (id) => was.records.get(id),
      list: (parent) => was.lists.get(parent),
      rows: (table, owner) => was.settings.get(rowsKey(table, owner)),
    },
    lost: (id, mine, theirsAt) => {
      lost({ id, mine, by: was.by, theirsAt })
    },
  }
}

/** The base this computer joins again (#1378, #1435): the whole base a computer joins, when its lineage is another than this document's; null with none, or with no lineage. */
export function rejoinBase(folder: DocumentFolder, mine: Lineage | null): BaseManifest | null {
  if (mine === null) return null
  const state = folder.baseState()
  if (state.kind !== 'whole') return null
  if (state.manifest.seed === mine.seed) return null
  // The others' logs past the base come with it (#1392): asked for while a sync service keeps one online only.
  const away = folder.logsAwayPast(state.manifest)
  for (const [file, code] of away) askAway(file, code)
  return away.length === 0 ? state.manifest : null
}
