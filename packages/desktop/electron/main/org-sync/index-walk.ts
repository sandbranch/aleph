// What the writer's walk reads of the index, block by block: a block's places,
// whether it is reached, its children and its text (./file-scope.ts).

import type { Database, Statement } from 'better-sqlite3'
import { ANCHOR_IDS, FAVORITES_BLOCK_ID, LIBRARY_BLOCK_ID, PROPERTIES_BLOCK_ID, ROOT_BLOCK_ID } from '@aleph/org'
import { present } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { firstLiveFieldHolder, reachingRoot } from '../services/node-places.js'
import { liveDefinitionIds } from './serialize-data.js'
import { readIndexZone } from '../org-file-state.js'

const ANCHORS = new Set<string>(ANCHOR_IDS)

interface Place {
  parent: string
  rowid: number
}

/**
 * What the writer's walk reads of the index, block by block: each block's
 * places, whether a place's parent reaches Root, and so each block's
 * canonical place (`SerializeModel.setCanonical`), read as asked.
 */
export class IndexWalk {
  protected readonly reachable = new Set<string>([ROOT_BLOCK_ID])
  protected readonly unreachable = new Set<string>()
  protected readonly placesOf = new Map<string, Place[]>()
  protected readonly trashed = new Set<string>()
  protected defs: Set<string> | null = null
  /** The home of each value this walk asked about (`firstLiveFieldHolder`): a write can move any of them. */
  protected readonly homes = new Map<string, string | null>()
  private readonly childrenOf: Statement
  protected readonly rowOf: Statement
  /** The zone the index read the files' times in, which cuts the Library's months. */
  protected readonly zone: string

  constructor(protected readonly db: Database) {
    this.zone = readIndexZone(db)
    this.childrenOf = statement(
      db,
      'SELECT block_id FROM placements WHERE parent_id = ? AND block_id NOT IN (SELECT block_id FROM trash) ORDER BY position, rowid',
      { pluck: true },
    )
    this.rowOf = statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true })
  }

  /** Whether the writer puts `id` under `parent` as a placement line: its canonical place is elsewhere. */
  protected elsewhere(id: string, parent: string): boolean {
    const canonical = this.canonical(id)
    return canonical !== undefined && canonical !== parent && !ANCHORS.has(id)
  }

  /**
   * `setCanonical`'s answer: a definition's is Properties; a block in
   * several reached places, the Library's, or else its first that isn't a
   * pin, a pin only when nothing else is reached (EA13d).
   */
  protected canonical(id: string): string | undefined {
    if (this.definitions().has(id)) return PROPERTIES_BLOCK_ID
    if (this.isTrashed(id)) return undefined
    const parents = this.reachedParents(id)
    if (parents.length <= 1) return undefined
    return parents.includes(LIBRARY_BLOCK_ID) ? LIBRARY_BLOCK_ID : (parents.find((p) => p !== FAVORITES_BLOCK_ID) ?? parents[0])
  }

  /** The parents of `id`'s places that the walk reaches, in the order the places were made. */
  protected reachedParents(id: string): string[] {
    return this.places(id)
      .map((p) => p.parent)
      .filter((p) => this.reaches(p))
  }

  /** Each of `ids`' places, read once, with whether each place's parent reaches Root. */
  protected readPlaces(ids: readonly string[]): void {
    const wanted = ids.filter((id) => !this.placesOf.has(id))
    if (wanted.length === 0) return
    const json = JSON.stringify(wanted)
    for (const id of wanted) this.placesOf.set(id, [])
    for (const r of statement(
      this.db,
      'SELECT block_id, parent_id, rowid FROM placements WHERE parent_id IS NOT NULL AND block_id IN (SELECT value FROM json_each(?)) ORDER BY rowid',
    ).all(json) as Array<{ block_id: string; parent_id: string; rowid: number }>) {
      present(this.placesOf.get(r.block_id)).push({ parent: r.parent_id, rowid: r.rowid })
    }
    for (const id of statement(this.db, 'SELECT block_id FROM trash WHERE block_id IN (SELECT value FROM json_each(?))', { pluck: true }).all(
      json,
    ) as string[]) {
      this.trashed.add(id)
    }
    const parents = new Set<string>()
    for (const id of wanted) for (const p of present(this.placesOf.get(id))) parents.add(p.parent)
    this.settleReach([...parents])
  }

  /** `id`'s places, read once. */
  protected places(id: string): Place[] {
    const known = this.placesOf.get(id)
    if (known !== undefined) return known
    this.readPlaces([id])
    return present(this.placesOf.get(id))
  }

  protected isTrashed(id: string): boolean {
    this.places(id)
    return this.trashed.has(id)
  }

  /** The writer's `reachable`: Root, a live block placed under one that is, or a value with no place whose home is (#1930, #1993). */
  protected reaches(id: string): boolean {
    if (this.reachable.has(id)) return true
    if (this.unreachable.has(id)) return false
    this.settleReach([id])
    return this.reachable.has(id)
  }

  private settleReach(ids: readonly string[]): void {
    const open = ids.filter((id) => !this.reachable.has(id) && !this.unreachable.has(id))
    if (open.length === 0) return
    const reached = reachingRoot(this.db, open, (id) => this.home(id))
    for (const id of open) (reached.has(id) ? this.reachable : this.unreachable).add(id)
  }

  /** The value `id`'s home, asked once a walk: a value its holders write is asked once by each. */
  protected home(id: string): string | null {
    const known = this.homes.get(id)
    if (known !== undefined) return known
    const home = firstLiveFieldHolder(this.db, id)
    this.homes.set(id, home)
    return home
  }

  protected definitions(): Set<string> {
    return (this.defs ??= new Set(liveDefinitionIds(this.db)))
  }

  protected children(id: string): string[] {
    return this.childrenOf.all(id) as string[]
  }

  protected content(id: string): string {
    return (this.rowOf.get(id) as string | undefined) ?? ''
  }
}
