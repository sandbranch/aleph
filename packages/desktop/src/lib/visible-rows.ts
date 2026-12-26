import type { TaskState } from '@aleph/shared'
import { DAYS_BLOCK_ID, present } from '@aleph/shared'

// The rows on screen, in order, with their depth (VZ1, stage 2,
// docs/plans/virtualization.md). The outliner used to read its order and
// its tree from the DOM (`.outline-item-row` elements in document order,
// `.closest('.outline-item')` for a parent), which a row has to be mounted
// to answer; windowing the page (stage 3) leaves rows unmounted, so the
// order has to come from what the outline knows. This model is fed by the
// renderers: every row registers itself (`BlockRowShell`) under the row it
// sits in, and every site that renders a sequence of rows registers the
// keys it renders, in order, at a rank among its parent's sections. The
// walk below puts them together. A row's element is kept for what only it
// can say: its box, its focusables, where to scroll.

/** Where a sequence of rows sits among its parent's sections. */
export const RANK = {
  /** The hoisted title, above the first row. */
  title: -10,
  /**
   * A field's own rows, drawn under the setting they belong to: its search
   * under Values · Nodes, its Options under Values · Fixed options
   * (`lib/definition-rows.ts`). The settings come first under the field.
   */
  settings: 1,
  /** A search node's setup: its clauses' node rows. */
  search: 5,
  /** A portal opened on a link. */
  portal: 10,
  /** The properties table: each field's key cell, its values, its add row. */
  properties: 20,
  /** The named sections of what points at a row (inverse relations), under its properties. */
  inverse: 25,
  /** References under a row. */
  references: 30,
  /** The fields a tag inherits, before its own. */
  inherited: 40,
  /** The Template rows a day draws, above a long list held in part (`lib/drawn-rows.ts`). */
  drawn: 45,
  /** The children. */
  children: 50,
  /** The node items of the list a formula gives, after its typed rows (FX6, docs/plans/fx6-nodes-and-lists.md D29). */
  formulaList: 55,
  /** An empty outline's add row. */
  add: 60,
  /** References at a page's foot, after its rows. */
  referencesAtRoot: 80,
  /** Related at a page's foot, after its References (RB1). */
  related: 90,
} as const

/** A section's rank, and a list's index within it (fields, subsections). */
export type Rank = readonly [number, number?]

/** What a row says about itself when it registers. */
export interface RowFacts {
  /** `lib/row-key.ts`: a placement id, or `value:<id>`. */
  key: string
  blockId: string | null
  placementId: string | null
  /**
   * The key its children fold under, when the row says: a field's
   * definition folds under `propdef:`, a value under `propvalue:`, a cycle
   * under `cycle:` (`OutlineItem`). Null: its placement's.
   */
  collapseKey: string | null
  parentBlockId: string | null
  propertyValueId: string | null
  propertyId: string | null
  /** The row is the block's Library entry (O7). */
  libraryEntry: boolean
  /** A listing of its block (a result, a References entry, a value), not a position in the tree. */
  notTreePosition: boolean
  /**
   * In the order for focus, so the arrows reach its pill, and no row of the
   * outline for selection or levels: a table's key cell, a clause's node, a
   * typed row listed again by its own formula (`hiddenAt`).
   */
  hidden: boolean
  /** A calendar year, month or day. */
  calendar: boolean
  /** A tree position it can't leave, a year, a month or a day (`Decoration.placeFixed`): no move, no drag. */
  placeFixed: boolean
  /** A year or a month, which no delete takes (`Decoration.frame`, #1871). */
  frame: boolean
  /** Open whatever its collapse state says: a day in the continuous calendar, its rows the day. No level to close. */
  stayOpen: boolean
  /**
   * A fold reaches it: false for a row open whatever its state, a day of the
   * continuous calendar or a tag's list with nothing in it
   * (docs/plans/levels-never-stall.md). The level keys and Collapse All
   * leave such a row be.
   */
  foldable: boolean
  /**
   * Its open fold shows something besides rows: a search node's query, its
   * Properties section (its fields, a tag's or a field's settings). A level
   * to Cmd+Opt+←, rows under it or none (your answers of 2026-11-13).
   */
  foldShows: boolean
  /**
   * A fold of it hides something: rows, fields, a query, as its bullet's
   * disc says. Cmd+↓ opens only such rows, a level at a time, so a press
   * never stalls on leaves (2026-11-19).
   */
  holds: boolean
  task: TaskState | null
  /** The block's content, as stored. */
  content: string
}

export interface VisibleRow extends RowFacts {
  kind: 'row'
  el: HTMLElement
  /** The row's instance in the model: what the lists under it register against. */
  instance: number
  /** Rows above it in the tree: 0 at the top. */
  depth: number
  parent: VisibleRow | null
  /**
   * The keys of the list this row came from, in its order, and the row's
   * place in them. The list names every key its site renders, mounted or
   * not: on a windowed page (stage 3) the rows around the view are the
   * mounted ones, and the key after this row is a real row all the same.
   */
  listKeys: readonly string[]
  listAt: number
  /** Under a References section, at any depth. */
  inReferences: boolean
  /** In a properties table: a value, its rows, a key cell. */
  inProperties: boolean
  /** Something is on screen under it: open children, an open table, a portal. */
  open: boolean
}

/**
 * A row of the outline mounted or not: a visible row, or a row a list
 * names and gives the facts of while the window leaves it out, with no
 * element (`known()`, docs/plans/select-all-windowed.md). Nothing is
 * known under it.
 */
export interface KnownRow extends Omit<VisibleRow, 'el' | 'parent'> {
  el: HTMLElement | null
  parent: KnownRow | null
}

/** A focusable in the order that is no row: the title, an add row. */
interface VisibleStop {
  kind: 'stop'
  key: string
  el: HTMLElement
  parent: VisibleRow | null
}

export type VisibleEntry = VisibleRow | VisibleStop

/**
 * A row's keyboard stops: its editor, a pill, an add row. The hoisted title
 * is one too (`data-title-row`, so merges leave it out).
 */
export const ROW_FOCUSABLE = '[contenteditable="true"][data-block-id], [data-pill-widget][data-block-id], [data-row-stop]'

/**
 * Whether the list under `parentId` is the calendar's own, Calendar's, a
 * year's or a month's, read from the rows on screen: only a day holds rows,
 * so nothing is added or dropped there (#1334).
 */
export function listsCalendar(rows: ReadonlyArray<Pick<RowFacts, 'parentBlockId' | 'placeFixed'>>, parentId: string): boolean {
  return parentId === DAYS_BLOCK_ID || rows.some((r) => r.parentBlockId === parentId && r.placeFixed)
}

interface Registered {
  id: number
  parent: number | null
  key: string
  el: HTMLElement | null
  /** Null for a stop. */
  row: RowFacts | null
}

interface List {
  id: number
  parent: number | null
  rank: Rank
  keys: readonly string[]
  /** What its rows would register, for the keys the window leaves out. */
  facts: ReadonlyMap<string, RowFacts> | null
  /**
   * A long list held in part (EA10): reads the rows it doesn't hold, so a
   * selection reaches every row of it (`unfilled`).
   */
  fill: (() => Promise<void>) | null
}

function byRank(a: List, b: List): number {
  return a.rank[0] - b.rank[0] || (a.rank[1] ?? 0) - (b.rank[1] ?? 0) || a.id - b.id
}

/**
 * Whether a row is hidden (`RowFacts.hidden`) where a list names it `listedAs`:
 * as it says, under a hidden row, or listed by a key of its own (`ListedRows`)
 * when its parent already drew it. A formula that lists its own typed rows
 * (`=SORT(CHILDREN; 1; -1)`) draws each twice, one placement (#1708): the
 * arrows stop at both, and a selection, which names a row by its key, and the
 * levels know the first alone.
 */
function hiddenAt(row: RowFacts, listedAs: string, parent: RowFacts | null, seen: ReadonlySet<string>): boolean {
  return row.hidden || parent?.hidden === true || (listedAs !== row.key && seen.has(row.key))
}

export class RowsModel {
  private entries = new Map<number, Registered>()
  private byParent = new Map<number | null, Map<string, Registered[]>>()
  private lists = new Map<number, List>()
  private listsByParent = new Map<number | null, List[]>()
  private cache: { all: VisibleEntry[]; emitted: Set<number> } | null = null
  private knownCache: KnownRow[] | null = null
  private nextId = 1

  /** A fresh instance id, for a row, a stop or a list. */
  newId(): number {
    return this.nextId++
  }

  /** A row (with its facts) or a stop (`row` null) under `parent`, with its element. `key` is what its list names it by, the row's own but for `ListedRows`. */
  setEntry(id: number, parent: number | null, key: string, el: HTMLElement | null, row: RowFacts | null): void {
    const prev = this.entries.get(id)
    if (prev !== undefined) this.unindex(prev)
    const entry: Registered = { id, parent, key, el, row }
    this.entries.set(id, entry)
    this.index(entry)
    this.cache = null
    this.knownCache = null
  }

  removeEntry(id: number): void {
    const prev = this.entries.get(id)
    if (prev === undefined) return
    this.entries.delete(id)
    this.unindex(prev)
    this.cache = null
    this.knownCache = null
  }

  /**
   * The keys a site renders under `parent`, in order, at `rank`, and, from a
   * site that windows them, what each row would register (`facts`), so a
   * row left out is known all the same (`known()`).
   */
  setList(
    id: number,
    parent: number | null,
    rank: Rank,
    keys: readonly string[],
    facts: ReadonlyMap<string, RowFacts> | null = null,
    fill: (() => Promise<void>) | null = null,
  ): void {
    const prev = this.lists.get(id)
    if (prev !== undefined) this.unlist(prev)
    const list: List = { id, parent, rank, keys, facts, fill }
    this.lists.set(id, list)
    let under = this.listsByParent.get(parent)
    if (under === undefined) {
      under = []
      this.listsByParent.set(parent, under)
    }
    under.push(list)
    this.cache = null
    this.knownCache = null
  }

  removeList(id: number): void {
    const prev = this.lists.get(id)
    if (prev === undefined) return
    this.lists.delete(id)
    this.unlist(prev)
    this.cache = null
    this.knownCache = null
  }

  /**
   * The reads that bring every list held in part whole (EA10,
   * docs/plans/ea10-long-lists-by-window.md, §4): what a selection of every
   * row asks for before it knows them.
   */
  unfilled(): Array<() => Promise<void>> {
    const out: Array<() => Promise<void>> = []
    for (const list of this.lists.values()) if (list.fill !== null) out.push(list.fill)
    return out
  }

  /** Every entry on screen, in order: rows, hidden rows and stops. */
  all(): VisibleEntry[] {
    return this.walked().all
  }

  /** The rows of the outline, in order: no stop, no hidden row. */
  visible(): VisibleRow[] {
    const out: VisibleRow[] = []
    for (const e of this.all()) if (e.kind === 'row' && !e.hidden) out.push(e)
    return out
  }

  /**
   * The rows of the outline, mounted or not (no stop, no hidden row): the
   * visible rows, and in their places the rows a list names and gives the
   * facts of while the window leaves them out, with no element. What a
   * selection reads (docs/plans/select-all-windowed.md); the keyboard,
   * focus and geometry read `visible()`.
   */
  known(): KnownRow[] {
    if (this.knownCache !== null) return this.knownCache
    const out: KnownRow[] = []
    const mounted = new Map<number, VisibleRow>()
    for (const e of this.all()) if (e.kind === 'row') mounted.set(e.instance, e)
    let ghost = -1
    const under = (parentId: number | null, parent: KnownRow | null, refs0: boolean, props0: boolean, depth: number) => {
      const lists = this.listsByParent.get(parentId)
      if (lists === undefined) return
      const registered = this.byParent.get(parentId)
      const seen = new Set<string>()
      for (const list of [...lists].sort(byRank)) {
        const section = list.rank[0]
        const refs = refs0 || section === RANK.references || section === RANK.referencesAtRoot || section === RANK.related
        const props = props0 || section === RANK.properties
        for (let at = 0; at < list.keys.length; at++) {
          const key = list.keys[at] ?? ''
          if (seen.has(key)) continue
          const reg = registered?.get(key)?.[0]
          if (reg !== undefined && reg.el !== null) {
            seen.add(key)
            const row = mounted.get(reg.id)
            if (row === undefined) continue
            const known: KnownRow = { ...row, parent, hidden: hiddenAt(row, key, parent, seen) }
            if (!known.hidden) out.push(known)
            under(reg.id, known, refs, props, depth + 1)
            continue
          }
          const facts = list.facts?.get(key)
          if (facts === undefined || hiddenAt(facts, key, parent, seen)) continue
          seen.add(key)
          out.push({
            ...facts,
            kind: 'row',
            el: null,
            instance: ghost--,
            depth,
            parent,
            listKeys: list.keys,
            listAt: at,
            inReferences: refs,
            inProperties: props,
            open: false,
          })
        }
      }
    }
    under(null, null, false, false, 0)
    this.knownCache = out
    return out
  }

  /**
   * The outline's own levels: placement rows outside the properties tables
   * and References. A table's key cells are rows with placements too, and
   * so are References' entries; none of them is a level of this outline.
   */
  levels(): VisibleRow[] {
    return this.visible().filter((r) => r.placementId !== null && !r.inProperties && !r.inReferences)
  }

  /** The keyboard stops, in order: each row's focusables, each stop's element. */
  focusables(): HTMLElement[] {
    const out: HTMLElement[] = []
    for (const e of this.all()) {
      if (e.kind === 'stop') out.push(e.el)
      else for (const el of e.el.querySelectorAll<HTMLElement>(ROW_FOCUSABLE)) out.push(el)
    }
    return out
  }

  /** The entry whose element holds `node`, if any. */
  at(node: Node | null): VisibleEntry | null {
    if (node === null) return null
    for (const e of this.all()) if (e.el === node || e.el.contains(node)) return e
    return null
  }

  /** The row whose element holds `node`, if any. */
  rowAt(node: Node | null): VisibleRow | null {
    const e = this.at(node)
    return e !== null && e.kind === 'row' ? e : null
  }

  /** The first row with `key`, hidden or not. */
  byKey(key: string): VisibleRow | null {
    for (const e of this.all()) if (e.kind === 'row' && e.key === key) return e
    return null
  }

  /** The row of the value `valueId`. */
  valueRow(valueId: string): VisibleRow | null {
    for (const e of this.all()) if (e.kind === 'row' && e.propertyValueId === valueId) return e
    return null
  }

  /**
   * Mounted rows no list reaches: a site that renders rows without
   * registering their order. Rows a closing body still holds while it
   * shrinks are here too, for the length of the tween.
   */
  unlisted(): RowFacts[] {
    const { emitted } = this.walked()
    const out: RowFacts[] = []
    for (const e of this.entries.values()) {
      if (e.row !== null && e.el !== null && !emitted.has(e.id)) out.push(e.row)
    }
    return out
  }

  /** A row's ancestors, outermost first. */
  static ancestors(row: VisibleRow): VisibleRow[] {
    const out: VisibleRow[] = []
    for (let up = row.parent; up !== null; up = up.parent) out.unshift(up)
    return out
  }

  /** The row at the top of `row`'s branch: itself at depth 0, else its outermost ancestor. */
  static topOf(row: VisibleRow): VisibleRow {
    let top = row
    while (top.parent !== null) top = top.parent
    return top
  }

  /** The keys listed after `row` in its list, in order, mounted or not. */
  static listedAfter(row: VisibleRow): readonly string[] {
    return row.listKeys.slice(row.listAt + 1)
  }

  /**
   * The keys the lists under `parent` (null: the page itself) name at
   * `section`, in order, mounted or not: a row's children, whether the row
   * is open, and the page's top-level entries, windowed or not.
   */
  listedUnder(parent: VisibleRow | null, section: number): string[] {
    const lists = this.listsByParent.get(parent === null ? null : parent.instance)
    if (lists === undefined) return []
    const out: string[] = []
    for (const list of [...lists].sort(byRank)) {
      if (list.rank[0] === section) out.push(...list.keys)
    }
    return out
  }

  private walked(): { all: VisibleEntry[]; emitted: Set<number> } {
    if (this.cache !== null) return this.cache
    const all: VisibleEntry[] = []
    const emitted = new Set<number>()
    const under = (
      parentId: number | null,
      parent: VisibleRow | null,
      inReferences: boolean,
      inProperties: boolean,
      depth: number,
    ): number => {
      const lists = this.listsByParent.get(parentId)
      if (lists === undefined) return 0
      const ordered = [...lists].sort(byRank)
      const registered = this.byParent.get(parentId)
      // A key two lists under one parent both name is one row.
      const seen = new Set<string>()
      let count = 0
      for (const list of ordered) {
        const section = list.rank[0]
        const refs = inReferences || section === RANK.references || section === RANK.referencesAtRoot || section === RANK.related
        const props = inProperties || section === RANK.properties
        for (let at = 0; at < list.keys.length; at++) {
          const key = present(list.keys[at])
          if (seen.has(key)) continue
          const reg = registered?.get(key)?.[0]
          // Listed and not mounted: nothing on screen.
          if (reg === undefined || reg.el === null) continue
          seen.add(key)
          emitted.add(reg.id)
          count++
          if (reg.row === null) {
            all.push({ kind: 'stop', key, el: reg.el, parent })
            continue
          }
          const row: VisibleRow = {
            ...reg.row,
            hidden: hiddenAt(reg.row, key, parent, seen),
            kind: 'row',
            el: reg.el,
            instance: reg.id,
            depth,
            parent,
            listKeys: list.keys,
            listAt: at,
            inReferences: refs,
            inProperties: props,
            open: false,
          }
          all.push(row)
          row.open = under(reg.id, row, refs, props, depth + 1) > 0
        }
      }
      return count
    }
    under(null, null, false, false, 0)
    this.cache = { all, emitted }
    return this.cache
  }

  private index(e: Registered): void {
    let under = this.byParent.get(e.parent)
    if (under === undefined) {
      under = new Map()
      this.byParent.set(e.parent, under)
    }
    let same = under.get(e.key)
    if (same === undefined) {
      same = []
      under.set(e.key, same)
    }
    same.push(e)
  }

  private unindex(e: Registered): void {
    const under = this.byParent.get(e.parent)
    const same = under?.get(e.key)
    if (same === undefined) return
    const at = same.indexOf(e)
    if (at >= 0) same.splice(at, 1)
    if (same.length === 0) present(under).delete(e.key)
    if (present(under).size === 0) this.byParent.delete(e.parent)
  }

  private unlist(l: List): void {
    const under = this.listsByParent.get(l.parent)
    if (under === undefined) return
    const at = under.indexOf(l)
    if (at >= 0) under.splice(at, 1)
    if (under.length === 0) this.listsByParent.delete(l.parent)
  }
}
