import { createContext, useContext, useEffect, useLayoutEffect, useMemo, type RefObject } from 'react'
import { useOutlinerContext } from './OutlinerContext.js'
import type { Rank, RowFacts, RowsModel } from '../lib/visible-rows.js'

// How the renderers feed the visible-rows model (`lib/visible-rows.ts`,
// VZ1 stage 2). A row registers itself in `BlockRowShell`; a site that
// renders a sequence of rows registers their keys with `useRowList` or
// `<RowList>`; a focusable that is no row (the title, an add row) registers
// with `useRowStop`. The row each of them sits under comes from
// `RowParentContext`, which the shell provides to its body, so nothing is
// threaded through props.

/** The row this content renders under: its instance in the model, or null at the top. */
export const RowParentContext = createContext<number | null>(null)

/**
 * Rows here are in the order for focus and no rows of the outline for
 * selection or levels: a table's key cells, a clause's node. Inherited by
 * what renders under them.
 */
export const RowScopeContext = createContext<RowScope>({ hidden: false })

interface RowScope {
  readonly hidden: boolean
  /** Set by `ListedRows`: the rows right under `under` are named with `prefix` before their key. */
  readonly listed?: { readonly under: number | null; readonly prefix: string }
}

const HIDDEN = { hidden: true }

/** Marks the rows inside as hidden (`RowScopeContext`). */
export function HiddenRows({ children }: { children: React.ReactNode }) {
  return <RowScopeContext.Provider value={HIDDEN}>{children}</RowScopeContext.Provider>
}

/**
 * Rows a site lists under a key of their own, `prefix` and the row's key,
 * which its `<RowList>` names them by: a second list under one parent that may
 * hold a row the first one draws (a formula listing its own typed rows, #1708).
 * What renders under them is named as ever.
 */
export function ListedRows({ prefix, children }: { prefix: string; children: React.ReactNode }) {
  const under = useContext(RowParentContext)
  const { hidden } = useContext(RowScopeContext)
  const scope = useMemo(() => ({ hidden, listed: { under, prefix } }), [hidden, under, prefix])
  return <RowScopeContext.Provider value={scope}>{children}</RowScopeContext.Provider>
}

/** The key the list around the row names it by: its own, but right under `ListedRows`. */
export function useListedKey(rowKey: string | undefined): string | undefined {
  const parent = useContext(RowParentContext)
  const { listed } = useContext(RowScopeContext)
  return rowKey !== undefined && listed?.under === parent ? listed.prefix + rowKey : rowKey
}

/** An instance id in the shell's model, for the life of the component. */
export function useRowInstance(): number {
  const { rows } = useOutlinerContext()
  return useMemo(() => rows.newId(), [rows])
}

/**
 * The keys this site renders under the current row, in order, at `rank`
 * among the row's sections (`RANK`). An empty list says nothing is shown.
 * A site that windows its rows gives their `facts` too, so a row the window
 * leaves out is known to a selection (docs/plans/select-all-windowed.md).
 */
export function useRowList(
  rank: Rank,
  keys: readonly string[],
  facts: ReadonlyMap<string, RowFacts> | null = null,
  fill: (() => Promise<void>) | null = null,
): void {
  const { rows } = useOutlinerContext()
  const parent = useContext(RowParentContext)
  const id = useRowInstance()
  const [section, index] = rank
  // Keys hold no newline, so one string tells a change.
  const joined = keys.join('\n')
  useLayoutEffect(() => {
    rows.setList(id, parent, index === undefined ? [section] : [section, index], joined === '' ? [] : joined.split('\n'), facts, fill)
  }, [rows, id, parent, section, index, joined, facts, fill])
  useLayoutEffect(
    () => () => {
      rows.removeList(id)
    },
    [rows, id],
  )
}

/** `useRowList` as an element, for a site that renders its list inside a row's body. */
export function RowList({ rank, keys, fill = null }: { rank: Rank; keys: readonly string[]; fill?: (() => Promise<void>) | null }) {
  useRowList(rank, keys, null, fill)
  return null
}

/**
 * The shell's model on its container element, as `__rows`, for a probe
 * that holds the model's order equal to the DOM's.
 */
export function useRowsHandle(containerRef: RefObject<HTMLElement | null>): void {
  const { rows } = useOutlinerContext()
  useEffect(() => {
    const el: (HTMLElement & { __rows?: RowsModel }) | null = containerRef.current
    if (el !== null) el.__rows = rows
  }, [rows, containerRef])
}

/**
 * A focusable in the order that is no row: the title, an add row. Listed by
 * its key like a row; its element is read when it mounts.
 */
export function useRowStop(key: string | undefined, ref: RefObject<HTMLElement | null>): void {
  const { rows } = useOutlinerContext()
  const parent = useContext(RowParentContext)
  const id = useRowInstance()
  useLayoutEffect(() => {
    if (key === undefined) return
    rows.setEntry(id, parent, key, ref.current, null)
    return () => {
      rows.removeEntry(id)
    }
  }, [rows, id, parent, key, ref])
}
