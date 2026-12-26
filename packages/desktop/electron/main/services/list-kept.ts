// The order of each long list a view sorts or groups, and the Library's
// orphans, kept as the writes come (EA10,
// docs/plans/ea10-long-lists-by-window.md, §2 and Decide first 1).
//
// A window of a sorted or grouped list needs the whole list's order to know
// which rows fall in it, and that order comes from a sort of every row,
// which no index gives: 1.4 s for the Library's 280,000 rows by name at a
// million blocks. A list past its first window is sorted once, on the
// search thread where there is one (`search-runs.ts`), and its order kept:
// each row's placement, block and place in your order, and the key the view
// sorts it by, read the first time a comparison needs it. Each change set
// moves the rows it changed (`take`): a row whose text, times, task, tags,
// fields or places changed, or that holds a value naming a node whose place
// or holders changed, leaves its place and is read again; a row that joined
// the list is placed by a binary search. A change to the view, or to what
// its fields compare by (their kind, their options), lets the order go, and
// the next ask sorts the list again.
//
// The Library's orphans (its filter) are kept the same way: the set made at
// its first ask, then the rows each change set names tested again.
//
// `list-kept.test.ts` holds each kept order to `placeInView`, and the
// orphans to `libraryOrphans`, after every write of the writer's walk.

import { LIST_FIRST_WINDOW, OPTIONS_KIND, type BlockView, type ChangeSet, editedIds, present } from '@aleph/shared'
import { statement } from '../db/statements.js'
import type { Ctx, KeptOrder, ListsPort } from './context.js'
import { libraryOrphans, libraryOrphansAmong } from './library-filing.js'
import { childOrderRows, countChildRows, type OrderRow } from './child-rows.js'
import { getBlockView, viewOrder, type ViewKey } from './views.js'
import { WriteHold } from './write-hold.js'

/** Rows kept across every list, at most: the lists asked least lately go first. */
const KEPT_ROWS = 1_000_000

/** Lists kept at most. Each change set tests its rows against every one. */
const KEPT_LISTS = 8

/** The rows a change set moves in a list, at most: past them, the list is sorted again at its next ask. */
const MOVED_ROWS = 2_000

/** Rows moved one by one: past them, the list is rebuilt in one pass. */
const SPLICED_ROWS = 16

const IN = 'IN (SELECT value FROM json_each(?))'

/** What a change set names that a kept order or the kept orphans read. */
export type ListChanges = Pick<ChangeSet, 'blocks' | 'edited' | 'tags' | 'fields' | 'places' | 'lists' | 'refs' | 'globals' | 'all'>

/** A list's rows in its view's order, as columns: what a whole sort answers, sent between threads. */
export interface OrderColumns {
  placements: string[]
  blocks: string[]
  positions: string[]
  rowids: number[]
}

/** A list sorted whole off the main process; null when it can't be. */
export type WholeOrders = (parentId: string, view: BlockView, only: readonly string[] | null) => Promise<OrderColumns | null>

/** A list's rows in its view's order, sorted whole: what the search thread runs. */
export function sortWhole(ctx: Ctx, parentId: string, view: BlockView, only: readonly string[] | null): OrderColumns {
  const keys = sortedKeys(ctx, parentId, view, only)
  return {
    placements: keys.map((k) => k.row.placement),
    blocks: keys.map((k) => k.row.block.id),
    positions: keys.map((k) => k.tie[0]),
    rowids: keys.map((k) => k.tie[1]),
  }
}

function sortedKeys(ctx: Ctx, parentId: string, view: BlockView, only: readonly string[] | null): Array<ViewKey<OrderRow>> {
  const rows = childOrderRows(ctx, parentId, { hideDone: view.hideDone, ...(only === null ? {} : { only }) })
  const order = viewOrder(ctx.db, view, rows)
  return rows.map((row) => order.keyOf(row, row.tie)).sort(order.compare)
}

interface Entry {
  placement: string
  block: string
  tie: readonly [position: string, rowid: number]
  /** What the view orders the row by, read the first time a comparison needs it. */
  key?: ViewKey<OrderRow>
}

interface KeptList {
  key: string
  parentId: string
  orphansOnly: boolean
  view: BlockView
  viewText: string
  entries: Entry[]
  /** A block is placed under a parent once at most (`uq_placements_block_parent`). */
  byBlock: Map<string, Entry>
  compare: (a: ViewKey<OrderRow>, b: ViewKey<OrderRow>) => number
  /** The fields the view sorts or groups by, and their options' lists: a change to one changes how rows compare. */
  ordersBy: Set<string>
  /** The fields alone, whose values' nodes a row's group reads. */
  fields: string[]
  asked: number
}

/** What a change to the view or to how its fields compare is told by. */
type OrderReads = Pick<KeptList, 'parentId' | 'viewText' | 'fields' | 'ordersBy'>

/** A sort out, and the rows the writes touched since it began. */
interface Running {
  reads: OrderReads
  since: Set<string>
  /** The view or what it compares by changed: it sorts again. */
  again: boolean
  done: Promise<boolean>
}

export class ListKeeper implements ListsPort {
  private readonly lists = new Map<string, KeptList>()
  private readonly running = new Map<string, Running>()
  private orphanSet: Set<string> | null = null
  /** One more each time the index is built again, which drops the sorts out. */
  private generation = 0
  private clock = 0
  private readonly orders: WholeOrders | null
  private readonly from: number
  /** Holds the thread's sorts back while a large write of your own runs. */
  private readonly gate = new WriteHold()

  /**
   * `orders`: where a whole sort goes, the search thread; without it, here.
   * `from`: the length from which a list's order is kept; a shorter one is
   * sorted at each read (a test keeps every list).
   */
  constructor({ orders = null, from = LIST_FIRST_WINDOW }: { orders?: WholeOrders | null; from?: number } = {}) {
    this.orders = orders
    this.from = from
  }

  /** No whole sort starts on the search thread until a large write of your own ends (`WriteHold`). */
  hold(): void {
    this.gate.hold()
  }

  unhold(): void {
    this.gate.unhold()
  }

  /** The Library's orphans as they are now, kept from their first ask. */
  orphans(ctx: Ctx): ReadonlySet<string> {
    this.orphanSet ??= libraryOrphans(ctx.db)
    return this.orphanSet
  }

  /**
   * The list sorted and kept, when it is long and its order isn't kept
   * already; true when it is kept, false for a list too short to keep or
   * one the sort couldn't keep, which a read sorts itself.
   */
  async ready(ctx: Ctx, parentId: string, view: BlockView, orphansOnly: boolean): Promise<boolean> {
    const key = keyOf(parentId, orphansOnly)
    const viewText = JSON.stringify(view)
    for (let tries = 0; tries < 3; tries++) {
      const kept = this.lists.get(key)
      if (kept?.viewText === viewText) return true
      if (kept !== undefined) this.drop(kept)
      const running = this.running.get(key)
      if (running !== undefined) {
        await running.done
        continue
      }
      const only = orphansOnly ? [...this.orphans(ctx)] : null
      if (countChildRows(ctx, parentId, { hideDone: view.hideDone, ...(only === null ? {} : { only }) }) < this.from) return false
      if (!(await this.sort(ctx, key, parentId, view, orphansOnly))) return false
    }
    return false
  }

  /**
   * The list's kept order as it is now, for `view`; null when none is kept.
   * With `shows`, the rows it shows alone (the Library's filter,
   * `library-filter.ts`): cut from the kept order, with no second sort. A
   * row it doesn't show has no index there (-1).
   */
  kept(ctx: Ctx, parentId: string, view: BlockView, orphansOnly: boolean, shows?: (block: string) => boolean): KeptOrder | null {
    const kept = this.lists.get(keyOf(parentId, orphansOnly))
    if (kept?.viewText !== JSON.stringify(view)) return null
    kept.asked = ++this.clock
    if (shows !== undefined) return this.orderOf(ctx, { ...kept, entries: kept.entries.filter((e) => shows(e.block)) })
    return this.orderOf(ctx, kept)
  }

  /**
   * What a change set's writes changed: the orphans among the rows it names
   * tested again, and each kept list's rows it changed moved.
   */
  take(ctx: Ctx, changes: ListChanges): void {
    if (changes.all === true) {
      this.clear()
      return
    }
    if (this.lists.size === 0 && this.running.size === 0 && this.orphanSet === null) return
    // A node whose edited time alone moved may move in a list ordered newest edit first (#1910).
    const touched = new Set<string>([...changes.blocks, ...editedIds(changes), ...changes.tags, ...changes.fields, ...changes.places])
    // A row's group is the node its value names when that node has a place
    // or another value holds it: a change to either moves the row. Its name
    // moves the row too, as the files write it: the change set that settles
    // it names the holders (`fields`, EA15b part 2), so a word typed in a
    // node many values name looks none of them up.
    const fields = [...new Set([...this.lists.values()].flatMap((list) => list.fields))]
    const named = [...changes.places, ...changes.refs]
    if (fields.length > 0 && named.length > 0) {
      for (const holder of statement(
        ctx.db,
        `SELECT DISTINCT bp.block_id FROM block_property_values v CROSS JOIN block_properties bp ON bp.id = v.property_id
          WHERE v.ref_block_id ${IN} AND bp.property_id ${IN}`,
        { pluck: true },
      ).all(JSON.stringify(named), JSON.stringify(fields)) as string[]) {
        touched.add(holder)
      }
    }
    // An orphan is placed in the Library alone, and named by nothing.
    if (this.orphanSet !== null) {
      const tested = [...new Set([...touched, ...changes.refs])]
      for (const id of tested) {
        this.orphanSet.delete(id)
        touched.add(id)
      }
      for (const id of libraryOrphansAmong(ctx.db, tested)) this.orphanSet.add(id)
    }
    const lists = new Set(changes.lists)
    const definitions = changes.globals.includes('definitions')
    for (const list of [...this.lists.values()]) {
      if (this.orderChanged(ctx, list, lists, changes.blocks, definitions)) this.drop(list)
      else this.move(ctx, list, touched)
    }
    for (const running of this.running.values()) {
      for (const id of touched) running.since.add(id)
      if (this.orderChanged(ctx, running.reads, lists, changes.blocks, definitions)) running.again = true
    }
  }

  /** Nothing kept: the index was built again. A sort out answers nothing. */
  clear(): void {
    this.generation++
    this.lists.clear()
    this.running.clear()
    this.orphanSet = null
  }

  /** Sorts the list whole and keeps it; false when it can't. */
  private sort(ctx: Ctx, key: string, parentId: string, view: BlockView, orphansOnly: boolean): Promise<boolean> {
    const generation = this.generation
    const viewText = JSON.stringify(view)
    const fields = [view.sort?.by === 'field' ? view.sort.propertyId : null, view.groupPropertyId].filter((id): id is string => id !== null)
    const running: Running = { reads: { parentId, viewText, fields, ordersBy: ordersBy(ctx, fields) }, since: new Set(), again: false, done: Promise.resolve(false) }
    // Out before it starts: a sort made here ends before its first await.
    this.running.set(key, running)
    running.done = (async () => {
      try {
        for (let tries = 0; tries < 3; tries++) {
          // A sort on the thread waits for a large write to end (`hold`): what
          // it reads is then what the session's connection holds, and `since`
          // starts from there.
          while (this.orders !== null && this.gate.waiting !== null) await this.gate.waiting
          if (generation !== this.generation) return false
          // The view itself changed while it ran: the next read asks with the new one.
          if (tries > 0 && JSON.stringify(getBlockView(ctx.db, parentId)) !== viewText) return false
          running.again = false
          running.since.clear()
          running.reads.ordersBy = ordersBy(ctx, fields)
          const only = orphansOnly ? [...this.orphans(ctx)] : null
          const columns = this.orders === null ? null : await this.orders(parentId, view, only)
          if (generation !== this.generation) return false
          if (running.again) continue
          const list: KeptList = {
            key,
            parentId,
            orphansOnly,
            view,
            viewText,
            entries: [],
            byBlock: new Map(),
            compare: viewOrder<OrderRow>(ctx.db, view, []).compare,
            ordersBy: running.reads.ordersBy,
            fields,
            asked: ++this.clock,
          }
          if (columns !== null) {
            list.entries = columns.placements.map((placement, i) => ({
              placement,
              block: present(columns.blocks[i]),
              tie: [present(columns.positions[i]), present(columns.rowids[i])] as const,
            }))
            for (const entry of list.entries) list.byBlock.set(entry.block, entry)
            // The writes made while it ran, which its read may have missed.
            this.move(ctx, list, running.since)
          } else {
            list.entries = sortedKeys(ctx, parentId, view, only).map((k) => ({ placement: k.row.placement, block: k.row.block.id, tie: k.tie, key: k }))
            for (const entry of list.entries) list.byBlock.set(entry.block, entry)
          }
          this.lists.set(key, list)
          this.evict()
          return true
        }
        return false
      } finally {
        if (this.running.get(key) === running) this.running.delete(key)
      }
    })()
    return running.done
  }

  /** The view changed, or how its fields compare: their definitions, their options. */
  private orderChanged(ctx: Ctx, list: OrderReads, lists: ReadonlySet<string | null>, blocks: readonly string[], definitions: boolean): boolean {
    if (lists.has(list.parentId)) {
      if (JSON.stringify(getBlockView(ctx.db, list.parentId)) !== list.viewText) return true
      if (definitions && list.fields.length > 0) return true
    }
    for (const id of list.ordersBy) if (lists.has(id)) return true
    return blocks.some((id) => list.ordersBy.has(id))
  }

  /** The list's rows among `touched` read again and placed, as many as joined it. */
  private move(ctx: Ctx, list: KeptList, touched: ReadonlySet<string>): void {
    if (touched.size === 0) return
    const ids = [...touched]
    const held = ids.filter((id) => list.byBlock.has(id))
    const only = list.orphansOnly ? ids.filter((id) => this.orphanSet?.has(id) === true) : ids
    const now = only.length === 0 ? [] : childOrderRows(ctx, list.parentId, { hideDone: list.view.hideDone, only })
    if (held.length === 0 && now.length === 0) return
    if (held.length + now.length > MOVED_ROWS) {
      this.drop(list)
      return
    }
    // Out of their places: one by one, or in one pass.
    const leaving = held.map((id) => present(list.byBlock.get(id)))
    if (leaving.length <= SPLICED_ROWS) {
      for (const entry of leaving) list.entries.splice(list.entries.indexOf(entry), 1)
    } else {
      const out = new Set(leaving)
      list.entries = list.entries.filter((entry) => !out.has(entry))
    }
    for (const id of held) list.byBlock.delete(id)
    if (now.length === 0) return
    // Into theirs, by their keys now.
    const order = viewOrder(ctx.db, list.view, now)
    const coming: Entry[] = now.map((row) => ({ placement: row.placement, block: row.block.id, tie: row.tie, key: order.keyOf(row, row.tie) }))
    const placed = coming.map((entry) => ({ entry, at: this.indexFor(ctx, list, present(entry.key)) }))
    if (placed.length <= SPLICED_ROWS) {
      // Each insert moves the places after it: the last place first.
      placed.sort((a, b) => b.at - a.at || list.compare(present(b.entry.key), present(a.entry.key)))
      for (const { entry, at } of placed) list.entries.splice(at, 0, entry)
    } else {
      placed.sort((a, b) => a.at - b.at || list.compare(present(a.entry.key), present(b.entry.key)))
      const merged: Entry[] = []
      let next = 0
      for (let i = 0; i <= list.entries.length; i++) {
        while (next < placed.length && present(placed[next]).at === i) merged.push(present(placed[next++]).entry)
        if (i < list.entries.length) merged.push(present(list.entries[i]))
      }
      list.entries = merged
    }
    for (const entry of coming) list.byBlock.set(entry.block, entry)
  }

  /** Where a row with `key` goes: past every row that comes before it. */
  private indexFor(ctx: Ctx, list: KeptList, key: ViewKey<OrderRow>): number {
    let lo = 0
    let hi = list.entries.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      const entry = present(list.entries[mid])
      this.keyed(ctx, list, [entry])
      if (list.compare(present(entry.key), key) < 0) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  /** Each entry's key, read for those that have none yet. */
  private keyed(ctx: Ctx, list: KeptList, entries: readonly Entry[]): void {
    const missing = entries.filter((entry) => entry.key === undefined)
    if (missing.length === 0) return
    const blocks = new Map(
      (
        statement(ctx.db, `SELECT id, content, created_at, updated_at FROM blocks WHERE id ${IN}`, { raw: true }).all(
          JSON.stringify([...new Set(missing.map((entry) => entry.block))]),
        ) as Array<[string, string, number, number]>
      ).map(([id, content, createdAt, updatedAt]) => [id, { id, content, createdAt, updatedAt }]),
    )
    const rows: OrderRow[] = missing.map((entry) => ({
      placement: entry.placement,
      tie: entry.tie,
      block: blocks.get(entry.block) ?? { id: entry.block, content: '', createdAt: 0, updatedAt: 0 },
    }))
    const order = viewOrder(ctx.db, list.view, rows)
    missing.forEach((entry, i) => {
      entry.key = order.keyOf(present(rows[i]), entry.tie)
    })
  }

  private orderOf(ctx: Ctx, list: KeptList): KeptOrder {
    return {
      length: list.entries.length,
      indexOf: (id, byBlock) => {
        const entry = byBlock ? list.byBlock.get(id) : undefined
        return byBlock ? (entry === undefined ? -1 : list.entries.indexOf(entry)) : list.entries.findIndex((e) => e.placement === id)
      },
      window: (start, count) => {
        const from = Math.max(0, start)
        const shown = list.entries.slice(from, Math.max(from, from + count))
        const before = from > 0 ? list.entries[from - 1] : undefined
        this.keyed(ctx, list, before === undefined ? shown : [before, ...shown])
        return shown.map((entry, i) => {
          const group = present(entry.key).group
          const prev = i === 0 ? before : shown[i - 1]
          return { placement: entry.placement, group, headed: group !== null && prev?.key?.group?.key !== group.key }
        })
      },
      blocks: (start, end) => list.entries.slice(start, end).map((entry) => entry.block),
      groupStart: (index) => {
        const at = list.entries[index]
        if (at === undefined) return index
        this.keyed(ctx, list, [at])
        const group = present(at.key).group?.key
        // A group's rows stand together: the first of them by halving.
        let lo = 0
        let hi = index
        while (lo < hi) {
          const mid = (lo + hi) >>> 1
          const entry = present(list.entries[mid])
          this.keyed(ctx, list, [entry])
          if (present(entry.key).group?.key === group) hi = mid
          else lo = mid + 1
        }
        return lo
      },
    }
  }

  private drop(list: KeptList): void {
    if (this.lists.get(list.key) === list) this.lists.delete(list.key)
  }

  /** The lists asked least lately go, past the rows and lists kept. */
  private evict(): void {
    let rows = 0
    for (const list of this.lists.values()) rows += list.entries.length
    const byAge = [...this.lists.values()].sort((a, b) => a.asked - b.asked)
    for (const list of byAge) {
      if (rows <= KEPT_ROWS && this.lists.size <= KEPT_LISTS) break
      if (this.lists.size === 1) break
      this.drop(list)
      rows -= list.entries.length
    }
  }
}

function keyOf(parentId: string, orphansOnly: boolean): string {
  return orphansOnly ? `${parentId} orphans` : parentId
}

/** The fields a view sorts or groups by, and their options' lists. */
function ordersBy(ctx: Ctx, fields: readonly string[]): Set<string> {
  const out = new Set(fields)
  for (const field of fields) {
    for (const id of statement(
      ctx.db,
      'SELECT c.id FROM placements cp CROSS JOIN blocks c ON c.id = cp.block_id WHERE cp.parent_id = ? AND c.kind = ?',
      { pluck: true },
    ).all(field, OPTIONS_KIND) as string[]) {
      out.add(id)
    }
  }
  return out
}
