// The order a load of the folder's files reads the index's blocks in
// (backlog #1971), read from the index with the writer's own walk
// (`IndexFiles`, ./file-scope.ts).
//
// A load inserts each block's row as it reads it, and its pass 5 reads the
// rows back in that order (`settleUnheadedBlocks`): the anchors, which it
// makes first; the definitions, which it reads before the tree; then every
// other heading of the one text the files join into (`joinFolder`). That
// text is Root, then each anchor's file in turn (`ANCHOR_FILES`). Under a
// node come its Properties outline, then the files under it (the Library's
// months, the Calendar's years, a year's months, in date order), then the
// rest of its rows in their order. A block stands where the writer writes
// its heading: its canonical place, or for a value with no place, its first
// live holder's outline. So a block's key is the walk down from Root to its
// heading, a step a level, and a load reads two blocks in the order of
// their keys. What the merge and Delete for good make for a link to a block
// gone reads it, so the label they pick is the one a load picks
// (./links-to-gone.ts).

import type { Database, Statement } from 'better-sqlite3'
import { ANCHOR_FILES, ANCHOR_IDS } from '@aleph/org'
import { HOME_BLOCK_ID, PROPERTIES_BLOCK_ID, ROOT_BLOCK_ID, TAGS_BLOCK_ID } from '@aleph/shared'
import { IndexFiles } from './file-scope.js'
import { firstLiveFieldHolder } from '../services/node-places.js'

/** One level of a key: the kind of place first, then where in it, compared in turn. */
type Step = ReadonlyArray<number | string>

/** A step's kind, in the order a node's text holds them: its outline, the files under it, its rows, and a row of Root's the writer puts at Home's end. */
const OUTLINE = 0
const FILES = 1
const ROWS = 2
const AFTER = 3

/** Each anchor's file, by its place in the joined text. */
const ANCHOR_RANK = new Map(ANCHOR_FILES.map(([id], i) => [id, i]))

/** A file under a node, as `joinFolder` orders them: by its year, then its month. */
function fileRank(path: string): number {
  const date = /(-?\d+)(?:-(\d{2}))?\.org$/u.exec(path)
  return date === null ? 0 : Number(date[1]) * 100 + Number(date[2] ?? 0)
}

function compareSteps(a: Step, b: Step): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i]
    const y = b[i]
    if (x === y) continue
    if (typeof x === 'number' && typeof y === 'number') return x - y
    return String(x) < String(y) ? -1 : 1
  }
  return a.length - b.length
}

function compareKeys(a: readonly Step[], b: readonly Step[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const c = compareSteps(a[i] ?? [], b[i] ?? [])
    if (c !== 0) return c
  }
  return a.length - b.length
}

/** The order a load of the files the index writes reads its blocks in. */
export class LoadOrder extends IndexFiles {
  private readonly paths = new Map<string, Step[] | null>()
  /** The block each one's heading is written under. */
  private readonly under = new Map<string, string>()
  private readonly placeUnder: Statement
  private readonly valueIn: Statement

  constructor(db: Database) {
    super(db)
    this.placeUnder = db.prepare('SELECT position, rowid FROM placements WHERE block_id = ? AND parent_id = ? ORDER BY position, rowid LIMIT 1').raw()
    // Where the writer writes a value in its holder's outline (`writeOutline`): its field's row, then its place among the values.
    this.valueIn = db
      .prepare(
        'SELECT bp.created_at, bp.rowid, v.position, v.rowid FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id ' +
          'WHERE bp.block_id = ? AND v.ref_block_id = ? ORDER BY bp.created_at, bp.rowid, v.position, v.rowid LIMIT 1',
      )
      .raw()
  }

  /** `ids` in the order a load reads them. One no file writes as a heading goes last; equals keep the order given. */
  sort(ids: readonly string[]): string[] {
    const keyed = ids.map((id, at) => ({ id, at, key: this.key(id) }))
    keyed.sort((a, b) => {
      if (a.key === null || b.key === null) return Number(a.key === null) - Number(b.key === null) || a.at - b.at
      return compareKeys(a.key, b.key) || a.at - b.at
    })
    return keyed.map((k) => k.id)
  }

  /** Where a load reads `id`: an anchor first, then a definition, then a heading of the tree; null for a block no file writes as one. */
  private key(id: string): Step[] | null {
    const anchor = ANCHOR_IDS.indexOf(id)
    if (anchor >= 0) return [[0, anchor]]
    const path = this.path(id, 0)
    if (path === null) return null
    // Every heading under Properties is a definition (`readDefinitions`), read before the tree.
    return this.under.get(id) === PROPERTIES_BLOCK_ID ? [[1], ...path.slice(-1)] : [[2], ...path]
  }

  /** The walk down from Root to `id`'s heading, a step a level, as `findHeading` finds its file. */
  private path(id: string, depth: number): Step[] | null {
    if (id === ROOT_BLOCK_ID) return []
    const known = this.paths.get(id)
    if (known !== undefined) return known
    const found = depth > 256 ? null : this.findPath(id, depth)
    this.paths.set(id, found)
    return found
  }

  private findPath(id: string, depth: number): Step[] | null {
    // An anchor's file has its place in the text, wherever the anchor stands.
    const anchor = ANCHOR_RANK.get(id)
    if (anchor !== undefined) return [[ROWS, anchor, '', 0]]
    if (this.isTrashed(id) || this.rowOf.get(id) === undefined) return null
    const parent = this.canonical(id) ?? this.reachedParents(id)[0]
    if (parent === undefined) return this.unreached(id, depth)
    // A row of Root's that is no anchor is written at the end of Home's file; a tag with no name, nowhere.
    if (parent === ROOT_BLOCK_ID) return this.below(id, parent, depth, HOME_BLOCK_ID)
    if (parent === TAGS_BLOCK_ID && this.content(id) === '') return null
    return this.below(id, parent, depth)
  }

  /** `id`'s path under `parent`: the path to the heading it is written under, then its place among what the writer writes there. */
  private below(id: string, parent: string, depth: number, writtenIn = parent): Step[] | null {
    const above = this.path(writtenIn, depth + 1)
    if (above === null) return null
    this.under.set(id, writtenIn)
    const at = this.placeUnder.get(id, parent) as [string, number] | undefined
    // A definition whose place under Properties is gone is written after the rest.
    if (at === undefined) return [...above, [AFTER, 0, '', 0]]
    if (writtenIn !== parent) return [...above, [AFTER, 0, ...at]]
    const file = this.fileStartedUnder(id, parent)
    return [...above, file === null ? [ROWS, 0, ...at] : [FILES, fileRank(file), ...at]]
  }

  /** A block no place the walk reaches holds: under a value's heading, or a value written in its home's outline (`firstLiveFieldHolder`). */
  private unreached(id: string, depth: number): Step[] | null {
    for (const p of this.places(id)) {
      const path = this.below(id, p.parent, depth)
      if (path !== null) return path
    }
    if (this.places(id).length > 0) return null
    const holder = firstLiveFieldHolder(this.db, id)
    if (holder === null) return null
    const above = this.path(holder, depth + 1)
    const value = this.valueIn.get(holder, id) as [number, number, number, number] | undefined
    if (above === null || value === undefined) return null
    this.under.set(id, holder)
    return [...above, [OUTLINE, ...value]]
  }
}
