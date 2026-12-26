// A node's holders, as References and its named sections list them, kept
// sorted as the writes come (EA15b part 9, E39,
// docs/plans/ea15-the-budgets.md).
//
// A window of "Appears as" or of a named section needs the node's holders in
// References' order (the field's name, the holder's newest edit first),
// which no index gives: a holder's last edit lives in `blocks`. Read whole
// at each window, a node 56,484 values name cost 0.65 s a call at 500k
// blocks, and End on its page swept the window through the list in eight
// calls. A node from 500 direct values (`LIST_FIRST_WINDOW`) is read once,
// light, and sorted on the search thread where there is one
// (`search-runs.ts`), then kept here. Each change set moves the holders it
// touched (`take`): their entries leave, and the holders are read again
// starting from each one (`holdersAmong`, 0.02 ms a holder at any size) and
// placed by a binary search. A change to a definition or to a tag's
// settings, a value block that comes to mention the node or one that does
// and takes or loses a place, or a change past 2,000 ids lets the node's
// list go, and its next ask sorts it again. The
// holders the edit's end names as followers move nothing (their entries'
// order and sections stay as they were).
//
// `holders-kept.test.ts` holds each kept list to a whole read after every
// write of the writer's walk, with its sort answered at once and late.

import { LIST_FIRST_WINDOW, type ChangeSet, editedIds, present } from '@aleph/shared'
import { statement } from '../db/statements.js'
import type { Ctx, HolderEntry, HoldersPort } from './context.js'
import { compareHolders, holdersAmong, readHolders } from './holders.js'
import { KeptEntries, type KeptBuild, type KeptList } from './kept-entries.js'

/** What a change set names that a kept list of holders reads. */
export type HolderChanges = Pick<ChangeSet, 'blocks' | 'edited' | 'tags' | 'fields' | 'places' | 'refs' | 'globals' | 'all'>

/** A node's holders in References' order, as columns: what the search thread answers, sent between threads. */
export interface HolderColumns {
  keys: string[]
  propertyIds: Array<string | null>
  holders: string[]
  values: string[]
  at: number[]
  direct: number[]
  sections: Array<string | null>
}

/** A node's holders read whole, as columns: what the search thread runs. */
export function holderColumns(ctx: Ctx, nodeId: string): HolderColumns {
  const entries = readHolders(ctx, nodeId)
  return {
    keys: entries.map((e) => e.key),
    propertyIds: entries.map((e) => e.propertyId),
    holders: entries.map((e) => e.holder),
    values: entries.map((e) => e.value),
    at: entries.map((e) => e.at),
    direct: entries.map((e) => (e.direct ? 1 : 0)),
    sections: entries.map((e) => e.section),
  }
}

function entriesOfColumns(columns: HolderColumns): HolderEntry[] {
  return columns.holders.map((holder, i) => ({
    key: present(columns.keys[i]),
    propertyId: columns.propertyIds[i] ?? null,
    holder,
    value: present(columns.values[i]),
    at: present(columns.at[i]),
    direct: columns.direct[i] === 1,
    section: columns.sections[i] ?? null,
  }))
}

export class HolderKeeper extends KeptEntries<'holder', HolderEntry, HolderColumns, KeptList<HolderEntry>, KeptBuild> implements HoldersPort {
  private readonly from: number

  /**
   * `build`: where a whole read and sort goes, the search thread; without
   * it, here. `from`: the direct values from which a node's holders are
   * kept; a lighter node is read whole at each read (a test keeps every
   * node).
   */
  constructor({ build = null, from = LIST_FIRST_WINDOW }: { build?: ((nodeId: string) => Promise<HolderColumns | null>) | null; from?: number } = {}) {
    super('holder', compareHolders, build)
    this.from = from
  }

  /**
   * What a change set's writes changed: each kept node's holders it touched
   * moved, or the node's list let go. `followers` are the holders the edit's
   * end names, whose entries a rename's labels never move.
   */
  take(ctx: Ctx, changes: HolderChanges, followers: readonly string[] = []): void {
    if (this.nothingToMove(changes)) return
    if (changes.globals.includes('definitions') || changes.globals.includes('tag-settings')) {
      this.dropAll()
      return
    }
    // An edited time that moved alone may reorder holders, as References orders them (#1910).
    const touched = new Set<string>([...changes.blocks, ...editedIds(changes), ...changes.fields, ...changes.tags, ...changes.places])
    if (followers.length > 0) {
      const own = new Set<string>([...changes.blocks, ...editedIds(changes), ...changes.tags, ...changes.places])
      for (const id of followers) if (!own.has(id)) touched.delete(id)
    }
    // A value block that comes to mention the node, or stops: its holders
    // enter or leave the list, named by no write of theirs. The block has
    // no place, or its places changed: a first place takes its holders off,
    // a last one gone brings them back (#1959). Asked only when a node kept
    // is named.
    const refs = new Set(changes.refs)
    let unplaced: boolean | null = null
    const mentionedAnew = (nodeId: string): boolean => {
      if (!refs.has(nodeId)) return false
      if (changes.places.length > 0 && valueMentionMoved(ctx, nodeId, changes.places)) return true
      if (changes.blocks.length === 0) return false
      unplaced ??=
        statement(
          ctx.db,
          'SELECT EXISTS (SELECT 1 FROM json_each(?) j WHERE NOT EXISTS (SELECT 1 FROM placements WHERE block_id = j.value))',
          { pluck: true },
        ).get(JSON.stringify(changes.blocks)) === 1
      return unplaced
    }
    this.moveAll(ctx, touched, mentionedAnew)
  }

  /** A node with enough direct values: its holders are kept. */
  protected heavy(ctx: Ctx, nodeId: string): KeptBuild | null {
    if (valuesNaming(ctx, nodeId) < this.from) return null
    return { since: new Set(), again: false, done: Promise.resolve(false) }
  }

  protected readHere(ctx: Ctx, nodeId: string): HolderEntry[] {
    return readHolders(ctx, nodeId)
  }

  protected entriesOf(columns: HolderColumns): HolderEntry[] {
    return entriesOfColumns(columns)
  }

  protected made(_build: KeptBuild, entries: HolderEntry[], asked: number): KeptList<HolderEntry> {
    return { entries, per: new Map(), asked }
  }

  /** The node's entries of the holders among `ids`, read again starting from each one. */
  protected among(ctx: Ctx, nodeId: string, _kept: KeptList<HolderEntry>, ids: string[]): HolderEntry[] {
    return holdersAmong(ctx, nodeId, ids)
  }
}

/** How many values name the node, from the kept count of its fields (`value_fields`): one row a definition, whatever the count. */
function valuesNaming(ctx: Ctx, nodeId: string): number {
  return statement(ctx.db, 'SELECT coalesce(sum(count), 0) FROM value_fields WHERE node = ?', { pluck: true }).get(nodeId) as number
}

/** Whether a value's node that mentions the node is among `placed`: index lookups for each id, none for the rest of the workspace. */
function valueMentionMoved(ctx: Ctx, nodeId: string, placed: readonly string[]): boolean {
  return (
    statement(
      ctx.db,
      `SELECT EXISTS (SELECT 1 FROM json_each(?) j CROSS JOIN block_links l ON l.source_id = j.value
        WHERE l.source_kind = 'block' AND l.kind = 'id' AND l.target = ?
          AND EXISTS (SELECT 1 FROM block_property_values WHERE ref_block_id = j.value))`,
      { pluck: true },
    ).get(JSON.stringify(placed), nodeId) === 1
  )
}

/** The nodes' holders kept, those heavy enough, before a read of them: nothing without a keeper. */
export async function holdersReady(ctx: Ctx, nodeIds: readonly string[]): Promise<void> {
  const holders = ctx.holders
  if (holders === undefined) return
  for (const id of new Set(nodeIds)) await holders.ready(ctx, id)
}
