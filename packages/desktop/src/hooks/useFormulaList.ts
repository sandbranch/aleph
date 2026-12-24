// A formula's list under its row (FX6, docs/plans/fx6-nodes-and-lists.md
// D20, D25, D27, D28): what the window draws of a formula whose value is a
// list. The keeper keeps a summary, its length and its first 50 items
// (`FormulaListValue`), which the formula's cell already holds
// (`lib/formula-values.ts`), so the first page costs no call. Items past it
// come through `read_formula_items`, where the main process works the formula
// out again. Nodes are shown as rows, each read by its id as a search result
// is; plain values as they are.
//
// The list is a result, never an edit of the user's: its items appear and
// change in place, with no travel (motion rule 2). An item that stops
// belonging while the user works in the list stays until they move on, as a
// search result does (`keepLeavers`), and then leaves as a removed row does
// (`lib/row-leave.ts`).

import { useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type MutableRefObject, type RefObject } from 'react'
import {
  LIST_HEAD,
  type BlockWithPlacement,
  type FormulaListValue,
  type FormulaResult,
  type FormulaValue,
  type KeptFormula,
  now as clockNow,
} from '@aleph/shared'
import { DataVersionContext, linkTargetsOf, useShowBlocks, useTopicVersion, useTopicVersions } from '../contexts/DataVersion.js'
import { useHoldReveal } from '../contexts/RevealGate.js'
import { readFormulaItems } from '../lib/formula-ipc.js'
import { formulaValueOf, subscribeFormulaValues } from '../lib/formula-values.js'
import { keepUnchangedRows } from '../lib/keep-rows.js'
import { FORMULA_PREFIX, FORMULAS_TOPIC } from '../lib/land-changes.js'
import { useShownCheck } from '../lib/shown-check.js'
import { localDataService } from '../services/local-data-service.js'
import { keepLeavers, useWorkingInside } from './useSearchResults.js'

/** How many more items a press of Show more brings (D25). */
export const LIST_MORE = 200

/** How long after its editor closes a row that gives its first list still opens (D27): the save and the keeper's answer follow the close. */
const OPEN_WAIT_MS = 2000

const NO_ROWS: BlockWithPlacement[] = []
const NO_VALUES: readonly FormulaValue[] = []
const NO_IDS: ReadonlySet<string> = new Set()

/**
 * The list the formula `id` gives (null: no formula here, or one whose value
 * is no list): its kept summary from the window's store, its row's fact until
 * the store has one. While the formula is worked out again its last list
 * stands, so what is drawn under the row stays until the new one lands.
 */
export function useKeptList(id: string | null, fact: KeptFormula | undefined): FormulaListValue | null {
  // Every row asks; only a formula's listens to the store.
  const held = useSyncExternalStore(id === null ? subscribeToNothing : subscribeFormulaValues, () => (id === null ? undefined : formulaValueOf(id)))
  const kept = held ?? fact
  const last = useRef<{ id: string | null; list: FormulaListValue | null }>({ id, list: null })
  if (last.current.id !== id) last.current = { id, list: null }
  if (id !== null && kept !== undefined && !('pending' in kept)) last.current.list = sameList(last.current.list, kept.value)
  return id === null ? null : last.current.list
}

const subscribeToNothing = () => () => undefined

/** `value` as a list, null when it is none; the list held before when it says the same, so the row's fact and the store's copy of it are one list. */
function sameList(was: FormulaListValue | null, value: FormulaResult): FormulaListValue | null {
  if (value.kind !== 'list') return null
  return was !== null && was !== value && JSON.stringify(was) === JSON.stringify(value) ? was : value
}

/**
 * A row whose value becomes a list as its editor closes opens once (D27).
 * `listed`: the row gives a list with items. A row that listed items when its
 * editor opened is left as the user folded it; a list that arrives long after
 * the editor closed (another node changed) opens nothing.
 */
export function useOpensFirstList(listed: boolean, editing: boolean, open: () => void): void {
  // Whether the row listed items when its editor opened; null with no editor open.
  const before = useRef<boolean | null>(null)
  // Until when a first list opens the row; 0 when none is owed.
  const owedUntil = useRef(0)
  useEffect(() => {
    if (editing) {
      before.current ??= listed
      return
    }
    if (before.current !== null) {
      owedUntil.current = before.current ? 0 : clockNow() + OPEN_WAIT_MS
      before.current = null
    }
    if (owedUntil.current === 0) return
    const inTime = clockNow() <= owedUntil.current
    if (listed || !inTime) owedUntil.current = 0
    if (listed && inTime) open()
  }, [listed, editing, open])
}

/** A list's items as read: its nodes' ids or its plain values. */
type Items = { readonly of: 'nodes'; readonly ids: readonly string[] } | { readonly of: 'values'; readonly values: readonly FormulaValue[] }

/**
 * The first `want` items of the formula `id`'s list: from its summary when it
 * holds them, the rest in one call. Null while the main process works the
 * formula out, or answers for another list than the summary's: what is shown
 * stays, and the next summary asks again.
 */
async function itemsOf(id: string, list: FormulaListValue, want: number): Promise<Items | null> {
  const count = Math.min(want, list.length)
  // A summary that names fewer nodes than it holds values lost a row: its nodes are read whole.
  const headIds: readonly string[] | null = list.of === 'values' ? null : list.nodes?.length === list.head.length ? list.nodes : []
  const held = headIds === null ? list.head.length : headIds.length
  const rest = count > held ? await readFormulaItems({ id, from: held, count: count - held }) : null
  if (rest !== null && ('pending' in rest || rest.of !== list.of)) return null
  if (headIds === null) {
    const more = rest !== null && rest.of === 'values' ? rest.values : NO_VALUES
    return { of: 'values', values: [...list.head.slice(0, count), ...more] }
  }
  const more = rest !== null && rest.of === 'nodes' ? rest.ids : []
  return { of: 'nodes', ids: [...new Set([...headIds.slice(0, count), ...more])] }
}

/** A row as it was read, and what it stood on then (`stampOf`); -1 for a row a landing may have passed. */
interface ReadRow {
  readonly row: BlockWithPlacement
  readonly at: number
}

type VersionOf = (topic: string) => number

/**
 * The topics a row's read stands on: its block's, which a landing moves for
 * every block it names; those of the nodes it links to, whose tags its links
 * draw; and, for a row that is a formula or holds one in its sentence, the
 * formulas' own, since a value that changes names no block.
 */
function standsOn(id: string, row: BlockWithPlacement | undefined): string[] {
  const topics = [`block:${id}`]
  const facts = row?.facts
  if (facts === undefined) return topics
  for (const target of Object.keys(facts.links)) topics.push(`block:${target}`)
  const formulas = [...(facts.formula === undefined ? [] : [id]), ...Object.keys(facts.inline ?? {})]
  for (const key of formulas) topics.push(`${FORMULA_PREFIX}${key}`)
  if (formulas.length > 0) topics.push(FORMULAS_TOPIC)
  return topics
}

/** What a row's read stands on, as one number that moves when any of its topics does. */
function stampOf(versionOf: VersionOf, id: string, row: BlockWithPlacement | undefined): number {
  return standsOn(id, row).reduce((sum, topic) => sum + versionOf(topic), 0)
}

/** The formulas' topics the rows shown stand on: a value that changes in one reads its row again. */
function formulaTopicsOf(rows: readonly BlockWithPlacement[]): string[] {
  const topics = new Set<string>()
  for (const row of rows) for (const topic of standsOn(row.block.id, row)) if (!topic.startsWith('block:')) topics.add(topic)
  return [...topics].sort()
}

/**
 * The rows of `ids`, in order, each read by its id as a search result is; a
 * node gone or in the Trash is left out. A row read before is kept as it was
 * while nothing it stands on has moved. `settled` says no landing named the
 * list while the rows were read: one read across a landing is read again the
 * next time.
 */
async function rowsOf(ids: readonly string[], read: Map<string, ReadRow>, versionOf: VersionOf, settled: () => boolean): Promise<BlockWithPlacement[]> {
  const rows = await Promise.all(
    ids.map((id) => {
      const had = read.get(id)
      return had?.at === stampOf(versionOf, id, had?.row) ? Promise.resolve(had.row) : localDataService.getBlockRow(id)
    }),
  )
  const fresh = settled()
  read.clear()
  const out: BlockWithPlacement[] = []
  for (const row of rows) {
    if (row === null) continue
    read.set(row.block.id, { row, at: fresh ? stampOf(versionOf, row.block.id, row) : -1 })
    out.push(row)
  }
  return out
}

/** What a formula's list shows under its row. */
export interface FormulaListShown {
  /** The node items, as rows. */
  readonly rows: BlockWithPlacement[]
  /** The plain values, for a list of values. */
  readonly values: readonly FormulaValue[]
  /** How many items follow the ones asked for. */
  readonly more: number
  /** Asks for the next `LIST_MORE` items. */
  readonly showMore: () => void
  /** The nodes a release takes away in the commit under way: each leaves as a removed row does. */
  readonly leaving: MutableRefObject<ReadonlySet<string>>
}

interface Shown {
  readonly rows: BlockWithPlacement[]
  readonly values: readonly FormulaValue[]
}

const NOTHING_SHOWN: Shown = { rows: NO_ROWS, values: NO_VALUES }

/**
 * The items to draw under the formula `id`, whose kept list is `list`: the
 * first 50 at once, more as `showMore` asks (D25). Node items are read again
 * as a landing names them. While the last press or focus landed inside
 * `holdWithin`, the list's region, a node that left the list stays where it
 * was (D28); it goes at the next press or focus outside.
 */
export function useFormulaList(id: string, list: FormulaListValue, holdWithin: RefObject<HTMLElement | null>): FormulaListShown {
  const [want, setWant] = useState(LIST_HEAD)
  const [shown, setShown] = useState<Shown>(NOTHING_SHOWN)
  const [loaded, setLoaded] = useState(false)
  const [releases, setReleases] = useState(0)
  const { getVersion } = useContext(DataVersionContext)
  const topic = `formula-list:${id}`
  const version = useTopicVersion(topic)
  const formulasAt = useTopicVersions(formulaTopicsOf(shown.rows))
  const rowsShown = useRef(NO_ROWS)
  const read = useRef(new Map<string, ReadRow>())
  const held = useRef<ReadonlySet<string>>(NO_IDS)
  const leaving = useRef<ReadonlySet<string>>(NO_IDS)
  const release = useCallback(() => {
    if (held.current.size > 0) setReleases((n) => n + 1)
  }, [])
  const inside = useWorkingInside(holdWithin, release)

  useEffect(() => {
    const run = { cancelled: false }
    const holding = inside.current
    // Asked after each wait: the effect may have run again by then.
    const over = () => run.cancelled
    const show = (rows: BlockWithPlacement[], values: readonly FormulaValue[], nowHeld: ReadonlySet<string>) => {
      const kept = keepUnchangedRows(rowsShown.current, rows)
      const now = new Set(kept.map((r) => r.block.id))
      leaving.current = new Set([...held.current].filter((left) => !now.has(left)))
      held.current = nowHeld
      rowsShown.current = kept
      setShown((was) => (was.rows === kept && sameValues(was.values, values) ? was : { rows: kept, values }))
      setLoaded(true)
    }
    void (async () => {
      try {
        const items = await itemsOf(id, list, want)
        if (over() || items === null) return
        if (items.of === 'values') {
          show(NO_ROWS, items.values, NO_IDS)
          return
        }
        const fresh = await rowsOf(items.ids, read.current, getVersion, () => getVersion(topic) === version)
        const next = holding ? await keepLeavers(rowsShown.current, fresh) : { items: fresh, held: NO_IDS }
        if (over()) return
        // The user may have moved on while the rows were read.
        if (holding && !inside.current) show(fresh, NO_VALUES, NO_IDS)
        else show(next.items, NO_VALUES, next.held)
      } catch (err) {
        if (over()) return
        // The region keeps the items it shows; the next summary reads them again.
        console.error('[formulas] a list formula’s items could not be read', err)
        setLoaded(true)
      }
    })()
    return () => {
      run.cancelled = true
    }
  }, [id, list, want, topic, version, formulasAt, releases, getVersion, inside])

  // Once a release's commit has taken its rows away, nothing is leaving.
  useEffect(() => {
    leaving.current = NO_IDS
  }, [shown])

  // An opening row grows once its first items are in (`RevealGate`).
  useHoldReveal(!loaded)

  // A landing that names one of the nodes shown, or retags a node one links to, reads the rows again.
  const ids = shown.rows.map((r) => r.block.id)
  useShowBlocks(topic, [...ids].sort(), [], linkTargetsOf(shown.rows))

  // The window's check (EA6): the rows shown are the ones a fresh read gives. Not while a row is held under the hand.
  useShownCheck(
    loaded && list.of === 'nodes' && held.current.size === 0 ? `the items of the formula ${id}` : null,
    async () => {
      const items = await readFormulaItems({ id, from: 0, count: want })
      if ('pending' in items || items.of !== 'nodes') return []
      return rowsOf(
        items.ids,
        new Map(),
        () => 0,
        () => true,
      )
    },
    shown.rows,
  )

  const showMore = useCallback(() => {
    setWant((n) => n + LIST_MORE)
  }, [])
  return { rows: shown.rows, values: shown.values, more: Math.max(list.length - want, 0), showMore, leaving }
}

/** Two lists of values the same, value by value. */
function sameValues(a: readonly FormulaValue[], b: readonly FormulaValue[]): boolean {
  return a === b || (a.length === b.length && JSON.stringify(a) === JSON.stringify(b))
}
