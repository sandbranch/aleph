// A world held in memory, for the formula tests and the oracle's: nodes by
// id, each a value, a formula evaluated on demand (a cycle answering
// `#REF!`, a list `#VALUE!` where its one value is read), rows, the rows
// above it, fields, or gone. A tag node lists its
// carriers, which stand as its rows (FX4); a node without a field reads it
// as empty, as a node without the property does. With `across`, a list's
// rows, or a field across them, are read at once, as a column (FX4 step 7).
// A node's `parent` and `tags` (tag ids) give ANCESTOR its tree (#1576); a
// tag is a node with `carriers`, and `extends` names the tags below each.
// A list read from the graph (FX6, D13) is answered by its source's key, as
// a node's rows are by its id: who refers to a node and what it links are
// given (`refs`, `refsBy`, `links`); where it is placed, what is under it and
// what is above it are given, or read from the spec's tree. A node with a
// `day` is a Calendar day, and the nodes under it sit in it (`DAYOF`, D17).
// A formula whose result is a list yields its summary as a value and its
// items through `items` (D15), named as the asking formula's lists name them:
// found again by their rows in the same list, the asker left out. The rows
// above another formula are found in its `parent`'s rows; with none they are
// given as plain values. A field given several values reads its first as
// one value, and all of them, in order, through the values key where a list
// is taken (`valuesKey`, backlog #31), with `across`.

import type {
  FormulaAncestor,
  FormulaAncestorBy,
  FormulaColumn,
  FormulaList,
  FormulaOptions,
  FormulaRow,
  FormulaSource,
  FormulaValue,
  FormulaWorld,
} from '../types/formula.js'
import { approxAdd } from './numbers.js'
import { evaluateText, oneValue } from './evaluate.js'
import { BUILT_IN_FIELDS, sourceOf, valuesKeyOf } from './sources.js'
import { compareHeld, date, dayNumber, EMPTY, ERRORS, heldOperand, holds, num, text, type HeldItem } from './values.js'

export interface TestNode {
  readonly value?: FormulaValue | number | string
  readonly formula?: string
  readonly rows?: readonly string[]
  readonly above?: readonly string[]
  readonly fields?: Readonly<Record<string, TestValue | readonly TestValue[]>>
  /** A tag's nodes, which a link to it yields where a list is taken (FX4 2.13). */
  readonly carriers?: readonly string[]
  readonly gone?: true
  /** The node it sits under in its first place; none at the top. */
  readonly parent?: string
  /** The tags it carries, by their nodes' ids. */
  readonly tags?: readonly string[]
  /** The nodes that link to it or name it in a property (`REFS`), and those naming it in each property, by the property's id. */
  readonly refs?: readonly string[]
  readonly refsBy?: Readonly<Record<string, readonly string[]>>
  /** The nodes it links to (`LINKS`). */
  readonly links?: readonly string[]
  /** The nodes it is placed under (`PLACES`); its parent when not given. */
  readonly places?: readonly string[]
  /** Every node under it (`DESCENDANTS`); its rows and theirs, in outline order, when not given. */
  readonly descendants?: readonly string[]
  /** Every node above it, nearest first (`ANCESTORS`); its parents up the tree when not given. */
  readonly ancestors?: readonly string[]
  /** Its date, `2026-03-12`, when it is a Calendar day: the day of every node under it (`DAYOF`). */
  readonly day?: string
}

export interface TestWorldSpec {
  readonly self?: string
  readonly nodes?: Readonly<Record<string, TestNode>>
  readonly today?: string
  /** Lists, and fields across them, read at once, as columns. */
  readonly across?: true
  /** The tags that extend each tag, by id: ANCESTOR by a tag stops at a carrier of any. */
  readonly extends?: Readonly<Record<string, readonly string[]>>
  /** THIS's typed text, as the world that builds a row's text from a tag's formula gives it (backlog #31). */
  readonly typed?: string
}

/** Counts of what the evaluator asked the world, for tests that count rather than time. */
export interface WorldCounts {
  value: number
  rows: number
}

/** Items as a column: its numbers at once when every item is a number, text or empty, and a comparison with one value read at once by the rule the keeper's columns follow (`compareHeld`). */
function columnOf(items: readonly FormulaValue[]): FormulaColumn {
  return {
    length: items.length,
    at: (i) => items[i] ?? EMPTY,
    numbers() {
      let sum = 0
      let count = 0
      let texts = 0
      let min = Infinity
      let max = -Infinity
      for (const v of items) {
        if (v.kind === 'empty') continue
        if (v.kind === 'text') {
          texts++
          continue
        }
        if (v.kind !== 'number') return null
        sum = approxAdd(sum, v.value)
        count++
        min = Math.min(min, v.value)
        max = Math.max(max, v.value)
      }
      return count === 0 ? { count, sum, min: 0, max: 0, texts } : { count, sum, min, max, texts }
    },
    compare(op, value) {
      const to = heldOperand(value)
      if (to === null) return null
      const out = new Uint8Array(items.length)
      for (let i = 0; i < items.length; i++) {
        const v = items[i] ?? EMPTY
        const held = heldOf(v)
        const c = held === null ? null : compareHeld(held, v.kind === 'date' ? dayNumber(v) : v.kind === 'number' ? v.value : 0, to)
        if (c === null) return null
        out[i] = holds(op, c) ? 1 : 0
      }
      return out
    },
  }
}

/** What a column holds of an item, as the keeper's columns hold it by its kind; null for one read on its own. */
function heldOf(v: FormulaValue): HeldItem | null {
  if (v.kind === 'date') return Number.isFinite(dayNumber(v)) ? 'date' : null
  return v.kind === 'number' || v.kind === 'empty' || v.kind === 'text' ? v.kind : null
}

type TestValue = FormulaValue | number | string

/** Whether a field was given several values. */
const isSeveral = (v: TestValue | readonly TestValue[]): v is readonly TestValue[] => Array.isArray(v)

/** A field's values: one given alone, or the several given. */
function valuesOf(v: TestValue | readonly TestValue[] | undefined): readonly TestValue[] {
  if (v === undefined) return []
  return isSeveral(v) ? v : [v]
}

function asValue(v: TestValue | undefined): FormulaValue {
  if (v === undefined) return EMPTY
  if (typeof v === 'number') return num(v)
  if (typeof v === 'string') return text(v)
  return v
}

/** The node above `node` that `by` names, in the spec's tree. */
function ancestorIn(spec: TestWorldSpec, node: string, by: FormulaAncestorBy): FormulaAncestor {
  const nodes = spec.nodes ?? {}
  const names = 'tag' in by ? tagNames(spec, by.tag) : null
  if (names !== null && 'none' in names) return names
  const hit = (at: string, level: number) => (names === null ? 'levels' in by && level === by.levels : (nodes[at]?.tags ?? []).some((t) => names.has(t)))
  let at = node
  for (let level = 1; ; level++) {
    const up = nodes[at]?.parent
    if (up === undefined) return { none: names === null ? 'top' : 'untagged' }
    at = up
    if (hit(at, level)) return { node: at }
  }
}

/** A tag's name and those extending it; why none when the node is no live tag. */
function tagNames(spec: TestWorldSpec, tag: string): ReadonlySet<string> | { none: 'not-a-tag' | 'gone' } {
  const node = spec.nodes?.[tag]
  if (node?.carriers === undefined) return { none: 'not-a-tag' }
  if (node.gone === true) return { none: 'gone' }
  return new Set([tag, ...(spec.extends?.[tag] ?? [])])
}

type Nodes = Readonly<Record<string, TestNode>>

/** Every node under `top` in outline order, each once. */
function under(nodes: Nodes, top: string, seen = new Set<string>([top])): string[] {
  const out: string[] = []
  for (const row of nodes[top]?.rows ?? []) {
    if (seen.has(row)) continue
    seen.add(row)
    out.push(row, ...under(nodes, row, seen))
  }
  return out
}

/** Every node above `node`, nearest first. */
function above(nodes: Nodes, node: string): string[] {
  const out: string[] = []
  for (let up = nodes[node]?.parent; up !== undefined && !out.includes(up); up = nodes[up]?.parent) out.push(up)
  return out
}

/** The Calendar day a node sits in (D17): the nearest day above it, as a date; empty under none, `#REF!` for a node gone. */
function dayOf(nodes: Nodes, node: string): FormulaValue {
  const found = nodes[node]
  if (found === undefined || found.gone === true) return ERRORS.trashed
  for (const up of above(nodes, node)) {
    const day = nodes[up]?.day
    if (day !== undefined) return date(day)
  }
  return EMPTY
}

/** The nodes a source lists, those gone left out (D14); null when its own node is gone. */
function sourceRows(nodes: Nodes, source: FormulaSource): readonly string[] | null {
  const node = nodes[source.of]
  if (node === undefined || node.gone === true) return null
  const listed = (): readonly string[] => {
    switch (source.kind) {
      case 'refs':
        return (source.field === undefined ? node.refs : node.refsBy?.[source.field]) ?? []
      case 'links':
        return node.links ?? []
      case 'places':
        return node.places ?? (node.parent === undefined ? [] : [node.parent])
      case 'descendants':
        return node.descendants ?? under(nodes, source.of)
      case 'ancestors':
        return node.ancestors ?? above(nodes, source.of)
    }
  }
  return listed().filter((id) => nodes[id]?.gone !== true)
}

/** Rows with `who`'s own left out, as every list leaves the formula's node out. */
const without = (rows: readonly FormulaRow[] | null, who: string): readonly FormulaRow[] | null => rows?.filter((row) => row !== who) ?? null

/**
 * A list formula's items as the formula asking names them (D15). `theirs`
 * are the rows the list's picks count, the formula's own node left out;
 * `mine` the asker's rows of the same list, under `key`. Each item is found
 * again among `mine` by its row, and one not found there, the asker itself,
 * is left out. With no such rows, plain values.
 */
function itemsFor(
  list: FormulaList,
  theirs: readonly FormulaRow[] | null,
  mine: { readonly key: string; readonly rows: readonly FormulaRow[] } | null,
): FormulaList {
  const from = list.rows
  if (from === null) return list
  if (theirs === null || mine === null) return { length: list.length, value: (i) => list.value(i), node: () => null, rows: null }
  const kept: number[] = []
  const picks: number[] = []
  for (let i = 0; i < list.length; i++) {
    const row = theirs[from.picks === null ? i : (from.picks[i] ?? -1)]
    const at = row === undefined ? -1 : mine.rows.indexOf(row)
    if (at < 0) continue
    kept.push(i)
    picks.push(at)
  }
  const node = (i: number): string | null => {
    const row = mine.rows[picks[i] ?? -1]
    return typeof row === 'string' ? row : null
  }
  return { length: kept.length, value: (i) => list.value(kept[i] ?? -1), node, rows: { key: mine.key, picks } }
}

export const DOT: FormulaOptions = { decimalMark: '.', separator: ',' }

export function testWorld(
  spec: TestWorldSpec,
  options: FormulaOptions = DOT,
  counts: WorldCounts = { value: 0, rows: 0 },
  visiting: ReadonlySet<string> = new Set(),
): FormulaWorld {
  const nodes = spec.nodes ?? {}
  const self = spec.self ?? 'self'
  // Another formula's world: THIS's typed text is the building row's alone.
  const { typed: _typed, ...others } = spec
  const world: FormulaWorld = {
    self,
    today: spec.today ?? '2026-12-01',
    value(id) {
      counts.value++
      const node = nodes[id]
      if (node === undefined || node.gone === true) return ERRORS.trashed
      if (node.formula !== undefined) {
        if (visiting.has(String(id))) return ERRORS.cycle
        const inner = testWorld({ ...others, self: String(id) }, options, counts, new Set([...visiting, String(id)]))
        return evaluateText(node.formula, inner, options)?.value ?? ERRORS.parse
      }
      return asValue(node.value)
    },
    items(id) {
      const node = nodes[id]
      if (node?.formula === undefined || node.gone === true || visiting.has(id)) return null
      const inner = testWorld({ ...others, self: id }, options, counts, new Set([...visiting, id]))
      const list = evaluateText(node.formula, inner, options)?.list ?? null
      if (list?.rows == null) return list
      // The rows above another formula are rows of its parent, when the spec names one.
      const key = list.rows.key ?? node.parent
      const rows = key === undefined ? null : without(world.rows(key), self)
      const theirs = without(list.rows.key === null ? world.above(id) : world.rows(list.rows.key), id)
      return itemsFor(list, theirs, key === undefined || rows === null ? null : { key, rows })
    },
    isFormula: (id) => nodes[id]?.formula !== undefined,
    rows(id) {
      counts.rows++
      const source = sourceOf(id)
      if (source !== null) return sourceRows(nodes, source)
      const node = nodes[id]
      if (node === undefined || node.gone === true) return null
      return node.carriers ?? node.rows ?? []
    },
    above: (id) => nodes[id]?.above ?? [],
    field: (id, field) => (field === BUILT_IN_FIELDS.day ? dayOf(nodes, String(id)) : asValue(valuesOf(nodes[id]?.fields?.[field])[0])),
    ancestor: (node, by) => ancestorIn(spec, node, by),
  }
  if (spec.typed !== undefined) Object.assign(world, { typedText: spec.typed })
  if (spec.across === true) {
    world.across = (of, field) => {
      const values = of === null ? null : valuesKeyOf(of)
      if (values !== null) {
        const node = nodes[values.holder]
        const all = valuesOf(node?.fields?.[values.def])
        return node === undefined || node.gone === true || all.length < 2 ? null : columnOf(all.map(asValue))
      }
      const rows = of === null ? world.above(self) : world.rows(of)
      return rows === null
        ? null
        : columnOf(rows.filter((row) => row !== self).map((row) => (field === null ? oneValue(world.value(row)) : world.field(row, field))))
    }
  }
  return world
}
