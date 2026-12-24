import React, { useContext, useEffect, useRef } from 'react'
import { LayoutGroupContext } from 'motion/react'
import { RowLayoutScope } from '../../lib/row-layout-group.js'
import { CollapseProvider } from '../../contexts/CollapseContext.js'
import { PortalProvider } from '../../contexts/PortalContext.js'
import { ReferencesProvider } from '../../contexts/ReferencesContext.js'
import { SelectionProvider, useSelectionContext } from '../../contexts/SelectionContext.js'
import { OutlinerProvider } from '../../contexts/OutlinerContext.js'
import { useRowsHandle } from '../../contexts/RowsModelContext.js'
import { useRepeatLast } from '../../hooks/useRepeatLast.js'
import {
  useMarqueeSelection,
  useSelectionActions,
  useOutlinerShortcuts,
  useFocusKeeper,
} from './canvasHooks.js'
import { useOutlinerDnD } from './useOutlinerDnD.js'
import { DnDOverlay } from './DnDOverlay.js'
import { FileDropOverlay, useFileDrop } from './useFileDrop.js'
import { usePageEnds } from './usePageEnds.js'
import { useQuickLook } from './useQuickLook.js'
import { RowsToolbar } from './RowsToolbar.js'
import { freezeOutline } from '../../lib/freeze-outline.js'

// Shared shell for top-level outline-style views. Bundles the provider
// stack (Collapse / Portal / References / Selection / Outliner), the
// canvas-level hooks (marquee, selection actions, keyboard shortcuts,
// drag-and-drop, Space's Quick Look, Cmd+Home and Cmd+End) and the marquee + DnD overlay DOM. Two top-level views
// use it today: `Outliner` (with hoisting + DnD) and `TagView` (without).
//
// Adding a new provider or canvas hook here propagates to every
// consumer by construction — that's the whole point. See
// `docs/architecture-audit.md` R8 for context. A provider added here
// keeps one context value until something in it changes (`useMemo`):
// every row reads these contexts, the page re-renders around the shell
// on the list's own bump and the graph's settle, and a value written
// anew on each render ran every row again, twice per save on a
// 5,000-row page (VZ1, stage 1, docs/plans/virtualization.md).

interface OutlinerShellProps {
  // CollapseProvider needs a per-view storage key so collapse state
  // doesn't leak between sections. Null keeps it in memory only (a
  // transient surface such as the graph's preview).
  collapseStorageKey: string | null
  defaultCollapsed?: boolean | undefined
  // Hoist context. When `hoistedBlockId` is set, the shell wires up
  // row-drag DnD against that root and forwards Cmd+. / Cmd+Shift+. to
  // the supplied callbacks. When omitted, DnD is disabled and the
  // hoist shortcuts no-op (collapse/expand shortcuts still work).
  // TagView passes none of these for v1.
  hoistedBlockId?: string | undefined
  onHoistFocused?: ((blockId: string, within: string[] | null, row: HTMLElement) => void) | undefined
  onUnhoist?: (() => boolean) | undefined
  // Class on the wrapping div. Defaults to "outliner".
  className?: string | undefined
  // The outline takes no edits (the Trash): rows draw as a listing's, their
  // editors not editable, and what gets past them is stopped
  // (`lib/freeze-outline.ts`).
  readOnly?: boolean | undefined
  // The sidebar's lists (R4): rows in the sidebar's dress (`sidebarRow`).
  sidebar?: boolean | undefined
  children: React.ReactNode
}

const noop = () => {}

export function OutlinerShell({
  collapseStorageKey,
  defaultCollapsed,
  hoistedBlockId,
  onHoistFocused,
  onUnhoist,
  className,
  readOnly,
  sidebar,
  children,
}: OutlinerShellProps) {
  return (
    <CollapseProvider storageKey={collapseStorageKey} defaultCollapsed={defaultCollapsed ?? false}>
      <PortalProvider rememberAs={collapseStorageKey}>
        <ReferencesProvider rememberAs={collapseStorageKey}>
          <SelectionProvider>
            <ShellInner
              hoistedBlockId={hoistedBlockId}
              onHoistFocused={onHoistFocused}
              onUnhoist={onUnhoist}
              className={className ?? 'outliner'}
              readOnly={readOnly ?? false}
              sidebar={sidebar ?? false}
            >
              {children}
            </ShellInner>
          </SelectionProvider>
        </ReferencesProvider>
      </PortalProvider>
    </CollapseProvider>
  )
}

// `containerRef` is owned here so it lives inside the provider stack
// (OutlinerProvider needs it) and the canvas hooks can read it. Splitting
// into a `WithDnD` / `WithoutDnD` variant below keeps React's hook rules
// happy — `useOutlinerDnD` must be called unconditionally per branch.
function ShellInner({
  hoistedBlockId,
  onHoistFocused,
  onUnhoist,
  className,
  readOnly,
  sidebar,
  children,
}: {
  hoistedBlockId?: string | undefined
  onHoistFocused?: ((blockId: string, within: string[] | null, row: HTMLElement) => void) | undefined
  onUnhoist?: (() => boolean) | undefined
  className: string
  readOnly: boolean
  sidebar: boolean
  children: React.ReactNode
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const rowLayout = useContext(RowLayoutScope)
  // What gets past the rows' own read-only state: typing, the editing
  // keys, cut, paste, drops. The rows keep their menus (an entry's holds
  // Restore and Delete for good).
  useEffect(() => {
    if (!readOnly) return undefined
    return freezeOutline((t) => t instanceof Node && containerRef.current?.contains(t) === true, { contextMenu: false })
  }, [readOnly])
  return (
    <OutlinerProvider containerRef={containerRef} readOnly={readOnly} sidebar={sidebar}>
      {/* One layout group for the rows, so an edit snapshots them all before
          its commit; the side pane's rows take ids of their own
          (lib/row-layout-group.ts). */}
      <LayoutGroupContext.Provider value={rowLayout}>
        {hoistedBlockId != null ? (
          <ShellCanvasWithDnD
            containerRef={containerRef}
            hoistedBlockId={hoistedBlockId}
            onHoistFocused={onHoistFocused}
            onUnhoist={onUnhoist}
            className={className}
          >
            {children}
          </ShellCanvasWithDnD>
        ) : (
          <ShellCanvasNoDnD
            containerRef={containerRef}
            onHoistFocused={onHoistFocused}
            onUnhoist={onUnhoist}
            className={className}
          >
            {children}
          </ShellCanvasNoDnD>
        )}
      </LayoutGroupContext.Provider>
    </OutlinerProvider>
  )
}

/**
 * A link to the page you are on, inside that page, its label one of the
 * node's other names or not: on Marcos Alves's page, the "Marcos Alves"
 * links all through his References. It keeps its colour, the one any link to
 * the node takes, so you see at a glance where each row mentions the page;
 * it goes nowhere, so it has no underline, no hover and no pointer: the
 * cursor is the text's, and a press on it is a press on the text
 * (`useLinkClickHoist`). TASKS.md, 2026-10-11, your looks; design-system D52.
 * The line keeps its width, transparent, so the text doesn't move. One rule
 * per page, scoped to its own container, so a side pane showing another page
 * keeps its own.
 */
function SelfLinkStyle({ pageId }: { pageId: string }) {
  const id = CSS.escape(pageId)
  const self = `[data-page-id="${id}"] .inline-link[data-link-id="${id}"]`
  return (
    <style>{`${self} { border-bottom-color: transparent; cursor: inherit !important; }`}</style>
  )
}

function ShellCanvasWithDnD({
  containerRef,
  hoistedBlockId,
  onHoistFocused,
  onUnhoist,
  className,
  children,
}: {
  containerRef: React.RefObject<HTMLDivElement>
  hoistedBlockId: string
  onHoistFocused?: ((blockId: string, within: string[] | null, row: HTMLElement) => void) | undefined
  onUnhoist?: (() => boolean) | undefined
  className: string
  children: React.ReactNode
}) {
  const { clear } = useSelectionContext()
  useRowsHandle(containerRef)
  const { rect, active } = useMarqueeSelection(containerRef)
  const deleteDialog = useSelectionActions(containerRef, hoistedBlockId)
  useOutlinerShortcuts(containerRef, onHoistFocused ?? noop, onUnhoist ?? noop, hoistedBlockId)
  useRepeatLast(containerRef)
  useFocusKeeper(containerRef, hoistedBlockId)
  const dndOverlay = useOutlinerDnD({ containerRef, hoistedBlockId })
  const fileDrop = useFileDrop({ containerRef, hoistedBlockId })
  const quickLook = useQuickLook()
  usePageEnds(containerRef)

  // A new hoist target makes the previous selection meaningless — those rows
  // are gone from view. Clear so stale entries can't linger across navigation.
  useEffect(() => { clear('acted') }, [hoistedBlockId, clear])

  return (
    <div ref={containerRef} className={className} data-page-id={hoistedBlockId}>
      <SelfLinkStyle pageId={hoistedBlockId} />
      {children}
      {/* Transparent full-viewport shield. While a sweep runs it sits above
          all content, so the rows under the pointer show no hover, no text
          cursor and no link preview, and the pointer stays the arrow.
          Window-level mousemove/mouseup still fire because events bubble
          from the shield up to window. */}
      <Marquee active={active} rect={rect} />
      <DnDOverlay state={dndOverlay} />
      <FileDropOverlay target={fileDrop} />
      {/* Busy once a sweep is drawn or a drag has started (D148): a press that turns out to be a click lets the selection go, and the toolbar fades (U4 item B). */}
      <RowsToolbar busy={rect !== null || dndOverlay.active} />
      {deleteDialog}
      {quickLook}
    </div>
  )
}

/** The sweep's shield while it runs, and its rectangle. */
function Marquee({ active, rect }: { active: boolean; rect: { x: number; y: number; w: number; h: number } | null }) {
  return (
    <>
      {active && <div className="outliner-marquee-shield" />}
      {rect && (
        <div
          className="outliner-marquee"
          style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
        />
      )}
    </>
  )
}

function ShellCanvasNoDnD({
  containerRef,
  onHoistFocused,
  onUnhoist,
  className,
  children,
}: {
  containerRef: React.RefObject<HTMLDivElement>
  onHoistFocused?: ((blockId: string, within: string[] | null, row: HTMLElement) => void) | undefined
  onUnhoist?: (() => boolean) | undefined
  className: string
  children: React.ReactNode
}) {
  useRowsHandle(containerRef)
  const { rect, active } = useMarqueeSelection(containerRef)
  const deleteDialog = useSelectionActions(containerRef)
  useOutlinerShortcuts(containerRef, onHoistFocused ?? noop, onUnhoist ?? noop)
  useRepeatLast(containerRef)
  useFocusKeeper(containerRef, null)
  // No hoist root here, so files drop onto rows only — no gap or
  // bottom-insert targets.
  const fileDrop = useFileDrop({ containerRef, hoistedBlockId: null })
  const quickLook = useQuickLook()
  usePageEnds(containerRef)

  return (
    <div ref={containerRef} className={className}>
      {children}
      <Marquee active={active} rect={rect} />
      <FileDropOverlay target={fileDrop} />
      {/* Busy once a sweep is drawn or a drag has started (D148): a press that turns out to be a click lets the selection go, and the toolbar fades (U4 item B). */}
      <RowsToolbar busy={rect !== null} />
      {deleteDialog}
      {quickLook}
    </div>
  )
}
