import { createContext, useCallback, useContext, useEffect, useRef, useMemo, useState } from 'react'
import { setCursorAt } from '../lib/cursor.js'
import { setCursorAtEnd } from '../lib/editor-dom.js'
import { placeCaretOnLine } from '../lib/caret-lines.js'
import { ROW_FOCUSABLE, RowsModel } from '../lib/visible-rows.js'
import { RowPins } from '../lib/row-pins.js'
import { present } from '@aleph/shared'

/**
 * Raised on the outline's container when focus is asked for a block no
 * mounted row registered, with `{ blockId }`: a windowed page (VZ1, stage
 * 3) scrolls that block's top-level entry into its range, so the row mounts
 * and takes the pending focus.
 */
export const ROW_WANTED_EVENT = 'aleph:row-wanted'

/**
 * Where the caret lands on the row a ↑/↓ reaches: at `x` on the line it
 * arrives at (the last going up, the first going down), or at the start or
 * end of the text (Opt+↑/↓, by paragraph). A pill takes the slot on that
 * side.
 */
export type RowLanding = { x: number } | 'start' | 'end'

export interface EditorInfo {
  el: HTMLDivElement
  blockId: string
}

interface OutlinerContextValue {
  // focusFn receives an optional caret column. When provided (and the
  // target is an editor) the caret lands at that visible offset; otherwise
  // it falls back to the existing caret-at-end behavior.
  registerBlock: (blockId: string, focusFn: (col?: number) => void) => void
  unregisterBlock: (blockId: string) => void
  // col: if the target is mounted, fires the focusFn immediately with col.
  // If not yet mounted, the col is stashed and applied when registerBlock
  // matches the pending request (during the wrapper's first mount post-reify).
  requestFocus: (blockId: string, col?: number) => void
  // For structural moves (Tab/Shift+Tab): the block unmounts from one parent and
  // remounts under another, so the current focusMap entry is stale. This bypasses
  // the focusMap check and sets pendingFocus unconditionally so the newly-mounted
  // component picks it up in registerBlock.
  forcePendingFocus: (blockId: string, col?: number) => void
  // Returns true if the given block is in the middle of a structural move
  // (Tab/Shift+Tab). Used by handleBlur to suppress auto-trash — the per-instance
  // isProcessing ref doesn't survive unmount/remount, but this context-level set does.
  isBlockMoving: (blockId: string) => boolean
  // A move is over once its row has focus again: clears the moving mark and
  // a pending focus still aimed at the row. A move within one parent reorders
  // the row without remounting it, so registerBlock never runs to clear them.
  settleMove: (blockId: string) => void
  // While a marquee-action (multi-move / multi-delete) is in flight, blocks may
  // briefly blur as React reconciles the new DOM. Without this gate, handleBlur
  // would auto-trash empty blocks or convert sole-link blocks to clones —
  // duplicating placements on every action. Wrap the action in
  // runWithBlurSuppressed and handleBlur returns early.
  isBlurSuppressed: () => boolean
  runWithBlurSuppressed: <T>(fn: () => Promise<T>) => Promise<T>
  // at: where the caret lands. Without it, an editor takes focus where the
  // browser puts it and a pill enters from the side it is reached from.
  focusPrev: (at?: RowLanding) => void
  focusNext: (at?: RowLanding) => void
  // The row `focusPrev` / `focusNext` would land on, without moving: null
  // when there is none. From `from` where it is given, an element of a row
  // the focus may not be in (the row a menu's Delete takes, #1951).
  peekPrev: (from?: Element) => HTMLDivElement | null
  peekNext: (from?: Element) => HTMLDivElement | null
  // Land at the end of the nearest row of `blockId` above `from`, in document
  // order: the row whose Properties hold `from`. The required-field prompt's
  // Escape uses it (Stage 6). A row's editor, a clone's pill and a hoisted
  // title are all rows here.
  focusRowBefore: (blockId: string, from: Element) => void
  // Look up adjacent editors by DOM order — used by merge operations.
  getPrevEditorInfo: (blockId: string) => EditorInfo | null
  getNextEditorInfo: (blockId: string) => EditorInfo | null
  // The outline's canvas. A hoisted search node holds its results while
  // the user works anywhere on it (`useSearchResults`).
  containerRef: React.RefObject<HTMLDivElement | null>
  // The rows on screen, in order, as the renderers register them
  // (`lib/visible-rows.ts`, VZ1 stage 2): what selection, the keyboard and
  // the shortcuts read in place of the DOM.
  rows: RowsModel
  // The top-level entries a windowed page keeps mounted whatever the
  // scroll (`lib/row-pins.ts`, VZ1 stage 3): the focused row's, the
  // dragged rows'.
  pins: RowPins
  // The outline takes no edits (the Trash): every row draws as a listing's,
  // its editor not editable, no menu unless the surface gives it one
  // (`lib/freeze-outline.ts` stops what gets past the rows).
  readOnly: boolean
  // The rows are the sidebar's, Pinned's and Recent's (R4,
  // docs/plans/r4-pinned-rows.md): each in the sidebar's dress
  // (`sidebarRow`), its name a press that opens the node.
  sidebar: boolean
}

// Rows rendered under no shell (the capture window) register here, and
// nothing reads it.
const NO_SHELL_ROWS = new RowsModel()
const NO_SHELL_PINS = new RowPins()

const OutlinerContext = createContext<OutlinerContextValue>({
  registerBlock: () => {},
  unregisterBlock: () => {},
  requestFocus: () => {},
  forcePendingFocus: () => {},
  isBlockMoving: () => false,
  settleMove: () => {},
  isBlurSuppressed: () => false,
  runWithBlurSuppressed: async (fn) => fn(),
  focusPrev: () => {},
  focusNext: () => {},
  peekPrev: () => null,
  peekNext: () => null,
  focusRowBefore: () => {},
  getPrevEditorInfo: () => null,
  getNextEditorInfo: () => null,
  containerRef: { current: null },
  rows: NO_SHELL_ROWS,
  pins: NO_SHELL_PINS,
  readOnly: false,
  sidebar: false,
})

export function useOutlinerContext() {
  return useContext(OutlinerContext)
}

/**
 * Rows read-only inside an editable outline, as a read-only shell's are: a
 * tag's Template drawn while it has none (docs/plans/tag-page-config-only.md),
 * which no block stands behind.
 */
export function ReadOnlyRows({ children }: { children: React.ReactNode }) {
  const outer = useContext(OutlinerContext)
  const value = useMemo(() => ({ ...outer, readOnly: true }), [outer])
  return <OutlinerContext.Provider value={value}>{children}</OutlinerContext.Provider>
}

// Focusable rows for keyboard navigation: contentEditable editors AND
// non-editable pill widgets (resting clone / sole-link rows). Both carry
// `data-block-id`; the widget additionally carries `data-pill-widget`. The
// hoisted title is one too (`data-title-row`), first in the order, so
// ArrowUp from the first row reaches it. So is the + of an empty outline
// and a field's + row, so ArrowDown from a childless title has somewhere to
// go. They come from the visible-rows model in its order
// (`lib/visible-rows.ts`, `focusables`), the DOM's before VZ1's stage 2.

/**
 * The row of `blockId` among `focusables`: the focused one when it shows
 * that block, since a block can be on screen twice (a clone, a search
 * result beside the node itself) and the gesture comes from the row that
 * has focus. The first other one otherwise. The hoisted title never counts.
 */
function rowIndexOf(focusables: HTMLDivElement[], blockId: string): number {
  const active = document.activeElement
  if (active instanceof HTMLDivElement && active.dataset.blockId === blockId && active.dataset.titleRow === undefined) {
    const at = focusables.indexOf(active)
    if (at >= 0) return at
  }
  return focusables.findIndex((el) => el.dataset.blockId === blockId && el.dataset.titleRow === undefined)
}

/**
 * The rows either side of focus, as indexes into `focusables`. Focus is
 * usually on a row; it can also be on something in the outline that is not
 * one — the + row of a field whose last value was just removed — and then its
 * neighbours are the rows around it in document order. Null when focus is
 * outside the outline. `active` stands for the focus where a caller names
 * another element: a row's own element, whose first stop is its own.
 */
function rowsAround(container: HTMLElement, focusables: HTMLDivElement[], active: Element | null = document.activeElement): { prev: number; next: number } | null {
  if (!active || !container.contains(active)) return null
  const at = focusables.findIndex((el) => el === active || el.contains(active))
  if (at >= 0) return { prev: at - 1, next: at + 1 }
  const after = focusables.findIndex(
    (el) => (el.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_PRECEDING) !== 0,
  )
  const next = after < 0 ? focusables.length : after
  return { prev: next - 1, next }
}

/** The editor or pill widget of one row, given the row element. */
export function rowFocusable(row: Element): HTMLDivElement | null {
  return row.querySelector<HTMLDivElement>(ROW_FOCUSABLE)
}

/**
 * Land on a row's editor or pill from one side: an editor takes the caret at
 * that edge, a pill the matching drawn-caret slot. For a caller that holds
 * the element itself, where `focusPrev` / `focusNext` only know a direction
 * of travel from whatever has focus now.
 */
export function focusRowEdge(target: HTMLDivElement, side: 'left' | 'right'): void {
  if (target.isContentEditable) {
    target.focus()
    if (side === 'right') setCursorAtEnd(target)
    else setCursorAt(target, 0)
  } else {
    target.dataset.enterSlot = side
    target.focus()
  }
}

export function OutlinerProvider({
  children,
  containerRef,
  readOnly = false,
  sidebar = false,
}: {
  children: React.ReactNode
  containerRef: React.RefObject<HTMLDivElement | null>
  readOnly?: boolean | undefined
  sidebar?: boolean | undefined
}) {
  // One model for the shell's life; the rows and lists under it register
  // and leave as they mount and unmount.
  const [rows] = useState(() => new RowsModel())
  const [pins] = useState(() => new RowPins())
  const focusMap = useRef<Map<string, (col?: number) => void>>(new Map())
  const pendingFocus = useRef<string | null>(null)
  // Paired with pendingFocus: a caret column to apply when the pending
  // block finally registers. Used by reify-on-type to land the caret at a
  // known offset (e.g. right after the typed prepend char) atomically with
  // the focusFn invocation — replacing the brittle double-rAF dance.
  const pendingFocusCol = useRef<number | null>(null)
  // Tracks blocks currently in a structural move (Tab/Shift+Tab). Persists
  // across instance unmount/remount so handleBlur on either old or new instance
  // can suppress auto-trash.
  const movingBlocks = useRef<Set<string>>(new Set())

  const registerBlock = useCallback((blockId: string, focusFn: (col?: number) => void) => {
    focusMap.current.set(blockId, focusFn)
    if (pendingFocus.current === blockId) {
      pendingFocus.current = null
      const col = pendingFocusCol.current ?? undefined
      pendingFocusCol.current = null
      // Use the closure directly rather than a focusMap lookup so that a
      // subsequent unregisterBlock call (from the old instance's cleanup
      // running after this registration) cannot delete this entry and
      // prevent focus from being set on the newly-mounted instance. A
      // microtask, after the commit's effects and before the next key: a
      // key pressed right after a row's move (three Tabs at once, P4) finds
      // the caret in the row, where a timeout let it fall on the page.
      queueMicrotask(() => {
        focusFn(col)
        // Clear the moving flag after focus is restored — the block has
        // successfully remounted and received focus.
        movingBlocks.current.delete(blockId)
      })
    }
  }, [])

  const unregisterBlock = useCallback((blockId: string) => {
    focusMap.current.delete(blockId)
  }, [])

  const requestFocus = useCallback((blockId: string, col?: number) => {
    const fn = focusMap.current.get(blockId)
    if (fn) {
      requestAnimationFrame(() => { fn(col) })
    } else {
      pendingFocus.current = blockId
      pendingFocusCol.current = col ?? null
      // A windowed page brings the row's entry into its range, so the row
      // mounts and registers (`RowWindow`).
      containerRef.current?.dispatchEvent(new CustomEvent(ROW_WANTED_EVENT, { detail: { blockId } }))
    }
  }, [containerRef])

  const forcePendingFocus = useCallback((blockId: string, col?: number) => {
    pendingFocus.current = blockId
    pendingFocusCol.current = col ?? null
    movingBlocks.current.add(blockId)
  }, [])

  const isBlockMoving = useCallback((blockId: string) => {
    return movingBlocks.current.has(blockId)
  }, [])

  // Left set, the mark would skip the row's blur cleanup for good (an emptied
  // row stayed, and was written as an empty heading), and the pending focus
  // would pull the caret into the row at its next remount.
  const settleMove = useCallback((blockId: string) => {
    if (!movingBlocks.current.delete(blockId)) return
    if (pendingFocus.current === blockId) {
      pendingFocus.current = null
      pendingFocusCol.current = null
    }
  }, [])

  const blurSuppressDepth = useRef(0)

  const isBlurSuppressed = useCallback(() => blurSuppressDepth.current > 0, [])

  const runWithBlurSuppressed = useCallback(async <T,>(fn: () => Promise<T>): Promise<T> => {
    blurSuppressDepth.current += 1
    try {
      return await fn()
    } finally {
      blurSuppressDepth.current -= 1
    }
  }, [])

  // A landing waits a frame for the focused row to settle. A key pressed
  // before that frame (a held ↓ repeats faster than some frames) places it
  // first, so the key moves on from where the landing put the caret; run
  // later, the landing would pull the caret back.
  const pendingLanding = useRef<(() => void) | null>(null)
  useEffect(() => {
    const flush = () => {
      const land = pendingLanding.current
      pendingLanding.current = null
      land?.()
    }
    window.addEventListener('keydown', flush, true)
    return () => { window.removeEventListener('keydown', flush, true) }
  }, [])

  // Focus a navigation target. Editors get the caret placed once focus has
  // scrolled them into view; pill widgets get a `data-enter-slot` hint (set
  // BEFORE focus so their onFocus reads it) telling them which side we
  // arrived from, then land in the matching caret slot. A landing with an x
  // also sends `data-enter-x`, and the widget takes the side nearer it.
  const focusTarget = (target: HTMLDivElement, at: RowLanding | undefined, from: 'above' | 'below') => {
    const entry = from === 'below' ? 'right' : 'left'
    if (target.isContentEditable) {
      target.focus()
      if (at === undefined) return
      const land = () => {
        if (at === 'start') setCursorAt(target, 0)
        else if (at === 'end') setCursorAtEnd(target)
        else if (!placeCaretOnLine(target, at.x, from === 'below' ? 'last' : 'first')) {
          if (entry === 'right') setCursorAtEnd(target)
          else setCursorAt(target, 0)
        }
      }
      pendingLanding.current = land
      requestAnimationFrame(() => {
        if (pendingLanding.current !== land) return
        pendingLanding.current = null
        land()
      })
    } else {
      target.dataset.enterSlot = at === 'start' ? 'left' : at === 'end' ? 'right' : entry
      if (typeof at === 'object') target.dataset.enterX = String(at.x)
      target.focus()
    }
  }

  const neighbour = useCallback(
    (side: 'prev' | 'next', from?: Element): HTMLDivElement | null => {
      if (!containerRef.current) return null
      const focusables = rows.focusables() as HTMLDivElement[]
      const around = rowsAround(containerRef.current, focusables, from)
      return (around ? focusables[around[side]] : undefined) ?? null
    },
    [containerRef, rows],
  )

  const focusPrev = useCallback(
    (at?: RowLanding) => {
      const target = neighbour('prev')
      // Moving UP — we enter the target from below.
      if (target) focusTarget(target, at, 'below')
    },
    [neighbour],
  )

  const focusNext = useCallback(
    (at?: RowLanding) => {
      const target = neighbour('next')
      // Moving DOWN — we enter the target from above.
      if (target) focusTarget(target, at, 'above')
    },
    [neighbour],
  )

  const peekPrev = useCallback((from?: Element) => neighbour('prev', from), [neighbour])
  const peekNext = useCallback((from?: Element) => neighbour('next', from), [neighbour])

  const focusRowBefore = useCallback(
    (blockId: string, from: Element) => {
      if (!containerRef.current) return
      const focusables = rows.focusables() as HTMLDivElement[]
      for (let i = focusables.length - 1; i >= 0; i--) {
        const el = present(focusables[i])
        if (el.dataset.blockId !== blockId) continue
        if ((el.compareDocumentPosition(from) & Node.DOCUMENT_POSITION_FOLLOWING) === 0) continue
        focusRowEdge(el, 'right')
        return
      }
    },
    [containerRef, rows],
  )

  // Adjacent editor for text-merge. We walk the full focusables list so a
  // pill widget between two editors is the true neighbor — and merging text
  // INTO a clone would mutate canonical content for every rendering, so a
  // widget neighbor returns null (the merge no-ops at the pill boundary).
  // The hoisted title is a neighbour for arrows but never for a merge: the
  // first row's text does not belong in the block it sits under.
  const getPrevEditorInfo = useCallback(
    (blockId: string): EditorInfo | null => {
      if (!containerRef.current) return null
      const focusables = rows.focusables() as HTMLDivElement[]
      const idx = rowIndexOf(focusables, blockId)
      if (idx <= 0) return null
      const el = focusables[idx - 1]
      if (!el || !el.isContentEditable || el.dataset.titleRow !== undefined) return null
      return { el, blockId: present(el.dataset.blockId) }
    },
    [containerRef, rows],
  )

  const getNextEditorInfo = useCallback(
    (blockId: string): EditorInfo | null => {
      if (!containerRef.current) return null
      const focusables = rows.focusables() as HTMLDivElement[]
      const idx = rowIndexOf(focusables, blockId)
      if (idx < 0 || idx >= focusables.length - 1) return null
      const el = focusables[idx + 1]
      if (!el || !el.isContentEditable || el.dataset.titleRow !== undefined) return null
      return { el, blockId: present(el.dataset.blockId) }
    },
    [containerRef, rows],
  )

  // One value for the shell's life: every row reads this context, and a
  // value written anew on each render of the provider (the page re-rendering
  // around the shell) ran every row again (VZ1, stage 1).
  const value = useMemo(
    () => ({
      registerBlock,
      unregisterBlock,
      requestFocus,
      forcePendingFocus,
      isBlockMoving,
      settleMove,
      isBlurSuppressed,
      runWithBlurSuppressed,
      focusPrev,
      focusNext,
      peekPrev,
      peekNext,
      focusRowBefore,
      getPrevEditorInfo,
      getNextEditorInfo,
      containerRef,
      rows,
      pins,
      readOnly,
      sidebar,
    }),
    [
      registerBlock,
      unregisterBlock,
      requestFocus,
      forcePendingFocus,
      isBlockMoving,
      settleMove,
      isBlurSuppressed,
      runWithBlurSuppressed,
      focusPrev,
      focusNext,
      peekPrev,
      peekNext,
      focusRowBefore,
      getPrevEditorInfo,
      getNextEditorInfo,
      containerRef,
      rows,
      pins,
      readOnly,
      sidebar,
    ],
  )
  return (
    <OutlinerContext.Provider value={value}>
      {children}
    </OutlinerContext.Provider>
  )
}
