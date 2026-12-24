// The Graph's places in the workspace folder (EA14d, part 5,
// docs/plans/ea14-the-graph-at-a-million.md): `.aleph/graph-places/00.json`
// to `63.json`, a group of the shared document's buckets each (`placeGroup`),
// `{ "<node id>": [x, y] }` in whole units, sorted, one key a line: each node's
// own place over its layout's, and the own places of nodes the graph draws no
// more. A group's file is written only when its text changed, a second after
// the change, its text made on a thread with a read of the index of its own
// (`placesThread`, as the snapshot's is); a group that has had a file and
// holds nothing is written `{}`.
//
// A run of the whole graph's places reach other computers through these files
// alone: the shared document keeps own places, a drag's, and never a layout.
// A drop's neighbours, layout places its settle wrote (E84,
// `services/graph-place-saves.ts`), mark no group: the drop writes the groups
// of what a person placed, and the close or a switch writes the rest.
// So a group's file that changed since this computer last wrote or read it
// (each recorded by name, `aleph_file_state`) becomes the group's layout here
// (`takeLayoutGroup`), own places standing over it: at an open, and during a
// session at each poll of the other computers' writes. One the computer that
// writes the files named (EA13c) is taken on any computer; one nobody named is
// an edit by hand, which the writer takes and any other leaves to it. A group
// this computer changed while another wrote the files is ahead here: a file
// the writer names leaves it, until this computer writes the files.

import type { Database } from 'better-sqlite3'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { PLACE_GROUPS, placeGroup, present, now as clockNow } from '@aleph/shared'
import { hashText } from './org-file-state.js'
import { takeLayoutGroup } from './services/graph-kept.js'
import { layoutIsQuiet } from './services/graph-place-saves.js'
import { restartingThread } from './threads.js'
import { SETTINGS_DIR } from './workspace-settings.js'
import {
  EMPTY,
  finite,
  forgetFile,
  isNodeId,
  objectText,
  readRecords,
  readText,
  recordFile,
  writeCopyText,
  type CopyRules,
  type FileRecord,
  type FoundText,
} from './workspace-files.js'
import { statement } from './db/statements.js'

/** The folder of `.aleph/` the groups' files sit in. */
const PLACES_DIR = 'graph-places'

/** Group `g`'s file, as `.aleph/` and the records name it. */
export const placesFile = (g: number): string => `${PLACES_DIR}/${String(g).padStart(2, '0')}.json`

const ALL_GROUPS: readonly number[] = Array.from({ length: PLACE_GROUPS }, (_, g) => g)

type Place = [id: string, x: number, y: number]

/** A group's text for `places`: those that read, sorted by id, one a line. */
export function placesText(places: ReadonlyArray<readonly [string, number, number]>): string {
  return objectText(
    places.filter(([id, x, y]) => isNodeId(id) && finite(x) && finite(y)).map(([id, x, y]) => [id, `[${Math.round(x)}, ${Math.round(y)}]`]),
  )
}

/** The places a group's text holds, or null when it isn't this file's shape. */
export function parsePlaces(text: string): Place[] | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    // why: not JSON is not a places file; the caller says so and keeps the index's places.
    return null
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: Place[] = []
  const entries = Object.entries(raw as Record<string, unknown>)
  for (const [id, xy] of entries) {
    if (!isNodeId(id) || !Array.isArray(xy) || xy.length !== 2) continue
    const [x, y] = xy as unknown[]
    if (finite(x) && finite(y)) out.push([id, Math.round(x), Math.round(y)])
  }
  // An object with entries of which none read is another file's.
  return out.length === 0 && entries.length > 0 ? null : out
}

/** Each group's text, as `db` holds its places now: one read. */
export function renderPlaceGroups(db: Database, groups: readonly number[]): Array<[group: number, text: string]> {
  return db.transaction(() => {
    const drawn = db.prepare(
      `SELECT n.id, COALESCE(p.x, l.x), COALESCE(p.y, l.y) FROM graph_nodes n
         LEFT JOIN graph_node_positions p ON p.node_id = n.id LEFT JOIN graph_layout l ON l.slot = n.slot
        WHERE n.grp = ? AND (p.node_id IS NOT NULL OR l.slot IS NOT NULL)`,
    )
    // The own places of nodes the graph draws no more, kept for when they come back: few.
    const undrawn = new Map<number, Place[]>()
    for (const [id, x, y] of statement(db, 'SELECT node_id, x, y FROM graph_node_positions WHERE node_id NOT IN (SELECT id FROM graph_nodes)', { raw: true })
      .all() as Place[]) {
      const g = placeGroup(id)
      const held = undrawn.get(g)
      if (held === undefined) undrawn.set(g, [[id, x, y]])
      else held.push([id, x, y])
    }
    return groups.map(g => [g, placesText([...(drawn.raw().all(g) as Place[]), ...(undrawn.get(g) ?? [])])] as [number, string])
  })()
}

/** Every group's file in `folder`'s `.aleph/`, as it is now. */
export function readPlaceFiles(folder: string): Map<number, FoundText> {
  return new Map(ALL_GROUPS.map(g => [g, readText(folder, placesFile(g))]))
}

/** How a group's file that moved off its record is taken. */
type Taking = 'take' | 'leave'

/** Whether a file at `sha256`, not this computer's last, is taken: named by a writer, or an edit by hand on the computer that writes. */
function taking(name: string, sha256: string, rules: CopyRules | undefined): Taking {
  if (rules === undefined || rules.named(name, sha256)) return 'take'
  return rules.leave ? 'leave' : 'take'
}

/**
 * The groups' files as an open found them, taken (above): each that moved
 * off this computer's record of it becomes the group's layout, and is
 * recorded. `records` is what this computer knew of them, the old index's
 * for a rebuild, which a group's file still as recorded is recorded into.
 * A file gone loses its record, so the next write puts it back. Returns
 * the groups taken.
 */
export function takePlaces(
  db: Database,
  found: ReadonlyMap<number, FoundText>,
  rules: CopyRules | undefined,
  records: ReadonlyMap<string, FileRecord>,
  now: number,
): number[] {
  const taken: number[] = []
  /** What `db` itself records of them. */
  const held = readRecords(db)
  for (const [g, f] of found) {
    const name = placesFile(g)
    const last = records.get(name) ?? null
    try {
      // Kept online only (#1400): its record stays, and a check or the next open takes it once it is back.
      if (f.kind === 'away') continue
      if (f.kind === 'missing') {
        forgetFile(db, name)
        continue
      }
      if (f.kind === 'unreadable') {
        console.error(`[workspace] .aleph/${name} could not be read; the index’s places stand, and the next write replaces it:`, f.error)
        forgetFile(db, name)
        continue
      }
      if (f.sha256 === last?.sha256) {
        // Recorded into an index that lacks the record, a rebuilt one: one that holds it writes nothing.
        const own = held.get(name)
        if (own?.sha256 !== last.sha256 || own.writtenAt !== last.writtenAt) recordFile(db, name, f.sha256, last.writtenAt)
        continue
      }
      if (taking(name, f.sha256, rules) === 'leave') continue
      const places = parsePlaces(f.text)
      if (places === null) {
        console.error(`[workspace] .aleph/${name} holds another file’s shape; the index’s places stand, and the next write replaces it`)
        forgetFile(db, name)
        continue
      }
      takeLayoutGroup(db, g, places)
      recordFile(db, name, f.sha256, now)
      taken.push(g)
    } catch (err) {
      console.error(`[workspace] .aleph/${name} could not be taken:`, err)
    }
  }
  return taken
}

// --- the texts, on a thread ---------------------------------------------------------

/** What makes the groups' texts: a thread of its own, or the main process (the tests). */
export interface PlacesTexts {
  render(groups: readonly number[]): Promise<Array<[group: number, text: string]>>
  /** The index was built again, under the same path. */
  reopened(): void
  stop(): void
}

/** The texts made on the main process: the tests', and a session past its thread's failures. */
export function placesHere(db: () => Database | null): PlacesTexts {
  return {
    render: async groups => {
      const open = db()
      return !open?.open ? [] : renderPlaceGroups(open, groups)
    },
    reopened: () => {},
    stop: () => {},
  }
}

export type PlacesRequest = { type: 'render'; id: number; groups: number[] } | { type: 'reopen' }
export interface PlacesReply {
  id: number
  texts?: Array<[number, string]>
  error?: string
}

/** The thread of `places-worker.ts`, reading the index at `indexPath` through a connection of its own; past its restarts, the texts are made here. */
export function placesThread(options: { workerPath: string; indexPath: string; db: () => Database | null }): PlacesTexts {
  const thread = restartingThread<Extract<PlacesRequest, { type: 'render' }>, PlacesReply>({
    name: 'places',
    workerPath: options.workerPath,
    workerData: { indexPath: options.indexPath },
  })
  const here = placesHere(options.db)

  return {
    async render(groups) {
      const reply = await thread.ask((id) => ({ type: 'render', id, groups: [...groups] }))
      if (reply?.texts !== undefined) return reply.texts
      if (reply?.error !== undefined) console.error('[places] the places thread could not make the texts:', reply.error)
      return here.render(groups)
    },
    reopened() {
      thread.post({ type: 'reopen' } satisfies PlacesRequest)
    },
    stop() {
      thread.stop()
    },
  }
}

// --- the session's writes -----------------------------------------------------------

/** The computer's part in the files (EA13c), as `WorkspaceCopies` holds it. */
export interface PlacesRole {
  writes(): boolean
  named(name: string, sha256: string): boolean
  /** The copies this computer wrote or took in, named in its file at once. */
  wroteAll(copies: ReadonlyArray<readonly [name: string, sha256: string]>): void
}

/** The function the triggers call, and its tables. */
const OWN_CHANGED = 'aleph_place_own_changed'
const LAYOUT_CHANGED = 'aleph_place_layout_changed'
const EVENTS = ['insert', 'update', 'delete'] as const

/**
 * The groups' files beside a session's index (above). Temporary triggers
 * hear an own place by its id, so its group, and any layout place as every
 * group (a run moves nearly all), but a drop's neighbours (`layoutIsQuiet`),
 * which are owed to the close. `WorkspaceCopies` calls `flush` a second
 * after the last change, and at the close, `flushNow`.
 */
export class PlacesCopy {
  private readonly dirty = new Set<number>()
  /** Groups out to the thread: the close writes them if the reply comes too late. */
  private readonly rendering = new Set<number>()
  /** Groups changed while another computer wrote the files. */
  private readonly ahead = new Set<number>()
  /** Each group file's size and time when last checked. */
  private readonly seen = new Map<number, string>()
  private out: Promise<void> | null = null
  private closed = false
  /** A drop's neighbours were written as layout places: the close checks every group. */
  private owed = false

  constructor(
    private readonly db: Database,
    private readonly folder: string,
    private readonly texts: PlacesTexts,
    private readonly heard: () => void,
    private readonly role?: PlacesRole,
  ) {}

  /** Start hearing changes; every group is checked against its file at the first flush (the open's settle). */
  install(): void {
    this.db.function(OWN_CHANGED, (id: unknown) => {
      if (typeof id === 'string') this.mark(placeGroup(id))
      return null
    })
    this.db.function(LAYOUT_CHANGED, () => {
      if (layoutIsQuiet(this.db)) {
        this.owed = true
        return null
      }
      // Once a run: a million rows find every group marked.
      if (this.dirty.size < PLACE_GROUPS) for (const g of ALL_GROUPS) this.dirty.add(g)
      this.heard()
      return null
    })
    for (const event of EVENTS) {
      const row = event === 'delete' ? 'OLD' : 'NEW'
      this.db.exec(
        `CREATE TEMP TRIGGER IF NOT EXISTS ${OWN_CHANGED}_${event} AFTER ${event.toUpperCase()} ON main.graph_node_positions ` +
          `BEGIN SELECT ${OWN_CHANGED}(${row}.node_id); END`,
      )
      this.db.exec(
        `CREATE TEMP TRIGGER IF NOT EXISTS ${LAYOUT_CHANGED}_${event} AFTER ${event.toUpperCase()} ON main.graph_layout ` +
          `BEGIN SELECT ${LAYOUT_CHANGED}(); END`,
      )
    }
    for (const g of ALL_GROUPS) this.dirty.add(g)
    for (const g of ALL_GROUPS) this.seen.set(g, this.stat(g))
  }

  /** Whether a group waits for its file. */
  changed(): boolean {
    return this.dirty.size > 0
  }

  /**
   * The groups changed, their texts made off the main process and their
   * files written where they differ. With another computer writing the
   * files, they wait for this one to take the role, ahead of the writer's.
   */
  flush(now: () => number = clockNow): void {
    if (this.closed || this.dirty.size === 0 || this.out !== null) return
    if (this.role !== undefined && !this.role.writes()) {
      for (const g of this.dirty) this.ahead.add(g)
      return
    }
    const groups = [...this.dirty].sort((a, b) => a - b)
    this.dirty.clear()
    for (const g of groups) this.rendering.add(g)
    this.out = this.texts
      .render(groups)
      .then(texts => this.writeApart(texts, now))
      .catch((err: unknown) => {
        console.error('[places] the groups’ texts could not be made:', err)
        for (const g of groups) this.dirty.add(g)
      })
      .finally(() => {
        for (const g of groups) this.rendering.delete(g)
        this.out = null
        // What changed while they were out.
        if (this.dirty.size > 0) this.heard()
      })
  }

  /** What waits, written now, the texts made here: the close, a switch. */
  flushNow(now: number = clockNow()): void {
    if (this.closed || !this.db.open) return
    if (this.role !== undefined && !this.role.writes()) return
    if (this.owed) {
      this.owed = false
      for (const g of ALL_GROUPS) this.dirty.add(g)
    }
    const groups = [...new Set([...this.dirty, ...this.rendering])].sort((a, b) => a - b)
    this.dirty.clear()
    // Groups out to the thread are written here, from a newer read: their reply leaves them.
    this.rendering.clear()
    if (groups.length > 0) this.write(renderPlaceGroups(this.db, groups), now)
  }

  /** The role taken: every group is checked against its file. */
  taken(): void {
    for (const g of ALL_GROUPS) this.dirty.add(g)
  }

  close(): void {
    this.flushNow()
    this.closed = true
    if (!this.db.open) return
    for (const event of EVENTS) {
      this.db.exec(`DROP TRIGGER IF EXISTS temp.${OWN_CHANGED}_${event}`)
      this.db.exec(`DROP TRIGGER IF EXISTS temp.${LAYOUT_CHANGED}_${event}`)
    }
  }

  /**
   * The groups' files another computer or a hand changed since they were
   * checked, by their size and time: each taken as an open takes it, a
   * group ahead here left. Returns the groups taken; the windows hear them.
   */
  check(now: number = clockNow()): number[] {
    if (this.closed || !this.db.open) return []
    const moved: number[] = []
    for (const g of ALL_GROUPS) {
      const stat = this.stat(g)
      if (stat === this.seen.get(g)) continue
      this.seen.set(g, stat)
      if (!this.ahead.has(g)) moved.push(g)
    }
    if (moved.length === 0) return []
    const rules: CopyRules | undefined =
      this.role === undefined ? undefined : { named: (name, sha) => present(this.role).named(name, sha), leave: !this.role.writes() }
    const found = new Map(moved.map(g => [g, readText(this.folder, placesFile(g))] as const))
    // A file gone or kept online only here is no change to take: the writer puts it back.
    for (const [g, f] of found) if (f.kind === 'missing' || f.kind === 'away') found.delete(g)
    return takePlaces(this.db, found, rules, readRecords(this.db), now)
  }

  private mark(g: number): void {
    this.dirty.add(g)
    this.heard()
  }

  private stat(g: number): string {
    try {
      const s = statSync(join(this.folder, SETTINGS_DIR, placesFile(g)))
      return `${s.size}:${s.mtimeMs}`
    } catch {
      // why: no file to read is the state the reconcile compares as missing.
      return 'missing'
    }
  }

  /** Each group's text written now (`writeOne`), the copies named once. */
  private write(texts: ReadonlyArray<readonly [number, string]>, now: number): void {
    const wrote: Array<[string, string]> = []
    for (const [g, text] of texts) wrote.push(...this.writeOne(g, text, now))
    if (wrote.length > 0) this.role?.wroteAll(wrote)
  }

  /**
   * Each group's text written a task each: at a million nodes a group's file
   * takes about 3 ms to check and write, 200 ms for all 64 in one task
   * (EA14d, part 5, measured). The copies are named once, at the end.
   */
  private async writeApart(texts: ReadonlyArray<readonly [number, string]>, now: () => number): Promise<void> {
    const wrote: Array<[string, string]> = []
    for (const [g, text] of texts) {
      if (this.closed || !this.db.open) return
      // Taken by the close's write meanwhile: it holds the newer text.
      if (!this.rendering.has(g)) continue
      wrote.push(...this.writeOne(g, text, now()))
      this.rendering.delete(g)
      await new Promise(resolve => setImmediate(resolve))
    }
    if (wrote.length > 0 && !this.closed) this.role?.wroteAll(wrote)
  }

  /**
   * A group's text written where it differs from what this computer last
   * wrote or read; a file changed since then is taken first, as an open
   * takes it, and its group made again. The copies it wrote or took in.
   */
  private writeOne(g: number, made: string, now: number): Array<[string, string]> {
    const name = placesFile(g)
    const wrote: Array<[string, string]> = []
    let text = made
    try {
      const records = readRecords(this.db)
      const last = records.get(name) ?? null
      if (hashText(text) === last?.sha256) return wrote
      const file = readText(this.folder, name)
      // Kept online only (#1400): nothing is written beside it; the group is written at its next change, or the next open, once it is back.
      if (file.kind === 'away') return wrote
      if (file.kind === 'text' && file.sha256 !== last?.sha256) {
        // Changed since this computer wrote or read it: the writer's to take.
        if (takePlaces(this.db, new Map([[g, file]]), undefined, records, now).length > 0) {
          wrote.push([name, file.sha256])
          text = present(renderPlaceGroups(this.db, [g])[0])[1]
          if (text === file.text) return wrote
        }
      } else if (file.kind === 'missing' && text === EMPTY) {
        forgetFile(this.db, name)
        return wrote
      } else if (file.kind === 'text' && file.text === text) {
        recordFile(this.db, name, file.sha256, now)
        return wrote
      }
      writeCopyText(this.folder, name, text)
      const sha = hashText(text)
      recordFile(this.db, name, sha, now)
      wrote.push([name, sha])
      this.ahead.delete(g)
      this.seen.set(g, this.stat(g))
    } catch (err) {
      console.error(`[workspace] .aleph/${name} could not be written:`, err)
      this.dirty.add(g)
    }
    return wrote
  }
}
