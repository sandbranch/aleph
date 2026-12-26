import { forwardRef, useRef, useState, type ReactNode, type RefObject } from 'react'
import { AnimatePresence, Reorder, motion } from 'motion/react'
import { useNavigationContext, type TabSummary } from '../contexts/NavigationContext.js'
import { useViewTitle } from '../hooks/useViewTitle.js'
import { Icon } from './Icon.js'
import { NodeIcon } from './NodeIcon.js'
import { Button } from './buttons/Button.js'
import { requestNewTab } from '../lib/new-tab.js'
import { nameWithKeys } from '../lib/actions.js'
import { effectiveKeys } from '../lib/keymap.js'
import { MOTION, SPRING, tween } from '../lib/motion.js'
import { dropAttributes, dropPageOfView, type DropPage } from '../lib/drop-page.js'
import { useBlock } from '../hooks/useBlock.js'

// The tab bar (W1, docs/plans/tabs-and-windows.md): in the titlebar, after
// Back and Forward, once a window has two tabs. A tab is named by its page;
// a click shows it, its × closes it, + opens one on today's page. Cmd+T,
// Cmd+W and Ctrl+Tab do the same from the keyboard. The strip itself,
// `TabStrip`, serves the window and the side pane's tabs alike (rule §10,
// design system D135): one tab primitive, fed the tabs and how to name them.

// The whole tab takes the press: its title is only as tall as its text, and a
// press above it, below it or in the tab's padding did nothing (2026-10-18).
// The title stays the button the keyboard reaches, its click the tab's.
//
// Its motion (your Inbox, 2026-10-18; design-system D73): a tab that comes
// fades in over `base` and one that goes fades out over `quick` (rule 4),
// the tabs beside them moving on the row spring (rule 5); its fill fades
// over `quick` as it turns active (rule 6, in CSS).
//
// A tab drags to a new place (TASKS.md, App & settings, 2026-10-18): it
// follows the pointer along the bar, held inside it, above the others,
// which move aside on the row spring as it passes their middles; let go,
// it settles into its place on the same spring. The press that drags is no
// click: the tab shown stays shown.
// What follows the tabs (the window bar's +, a page's + Add tab) rides in a
// slot the strip's layout moves on the row spring, as a tab comes or goes
// (design-system D73, D155). The slot's transform is motion's alone; the
// button keeps its own (the press's nudge, tweened over `quick`), which on
// one element tweened every frame motion wrote and cut its spring short.

const ARRIVE = { opacity: 1 }
const AWAY = { opacity: 0 }
const LEAVE = { opacity: 0, transition: tween(MOTION.quick) }
const MOVE = { layout: SPRING.row, opacity: tween() }
const DRAGGING = { zIndex: 1 }
const NO_REORDER = () => {}

interface TabProps {
  tab: { id: string }
  /** Names the tab; a hook, the same function for every tab of a strip. */
  useTitle: (tab: { id: string }) => string
  /** What a drag of rows finds on the tab (lib/drop-page.ts); a hook, as `useTitle` is. */
  useDropPage: (tab: { id: string }) => DropPage | null
  /** The node whose icon goes before the title, if any. */
  node: string | null
  active: boolean
  bar: RefObject<HTMLDivElement>
  onSwitch: () => void
  /** Closes the tab; none for a strip whose tabs don't close (a node's tabs, docs/plans/page-layouts.md). */
  onClose: (() => void) | null
  /** The tab drags along the strip. */
  draggable: boolean
}

// Its ref is the element, so a leaving tab can be popped out of the row.
const Tab = forwardRef<HTMLDivElement, TabProps>(function Tab({ tab, useTitle, useDropPage, node, active, bar, onSwitch, onClose, draggable }, ref) {
  const title = useTitle(tab)
  const dropPage = useDropPage(tab)
  // Set by a drag, read by the click its release sends.
  const dragged = useRef(false)
  // The bar holds a tab only while a press is on it, as Pinned holds a pin
  // (design-system D122). Held at rest, motion watched the bar's size and put
  // every tab back at its place as a tab came or went, so the tabs after it
  // showed a frame at their new place, and lost their spring when the close
  // or the open also switched the page (U4, drift 3).
  const [pressed, setPressed] = useState(false)
  return (
    <Reorder.Item
      ref={ref}
      as="div"
      value={tab.id}
      layout="position"
      initial={AWAY}
      animate={ARRIVE}
      exit={LEAVE}
      transition={MOVE}
      dragListener={draggable}
      dragConstraints={pressed ? bar : false}
      dragElastic={0}
      whileDrag={DRAGGING}
      onPointerDown={(e) => {
        dragged.current = false
        if (!draggable || e.button !== 0) return
        setPressed(true)
        window.addEventListener('pointerup', () => { setPressed(false) }, { once: true })
        window.addEventListener('pointercancel', () => { setPressed(false) }, { once: true })
      }}
      onDragStart={() => { dragged.current = true }}
      className={active ? 'titlebar-tab is-active' : 'titlebar-tab'}
      role="tab"
      aria-selected={active}
      {...dropAttributes(tab.id, dropPage, active)}
      onClick={() => {
        if (dragged.current) return
        onSwitch()
      }}
    >
      <button type="button" className="titlebar-tab-title" title={title}>
        <NodeIcon id={node} className="node-icon--tab" />
        {title}
      </button>
      {onClose !== null && (
        <Button
          variant="ghost"
          size="small"
          iconOnly
          className="titlebar-tab-close"
          onClick={(e) => {
            e.stopPropagation()
            if (dragged.current) return
            onClose()
          }}
          aria-label={`Close ${title}`}
        >
          <Icon name="dismiss" size={12} />
        </Button>
      )}
    </Reorder.Item>
  )
})

/**
 * The strip: the tabs in a row, one in front, from the second on (`showFrom`
 * tabs). `children` follow the row (the window's +). A node's tabs
 * (docs/plans/page-layouts.md) take the same strip: they neither close nor
 * drag, show from none, and wear `className` for their place on the page.
 */
export function TabStrip<T extends { id: string }>({
  tabs,
  activeId,
  useTitle,
  useDropPage = useNoDropPage,
  nodeOf,
  onSwitch,
  onClose,
  onReorder,
  label,
  showFrom = 2,
  className,
  children,
}: {
  tabs: readonly T[]
  activeId: string | null
  useTitle: (tab: T) => string
  /** Where rows dragged onto a tab go; none for a strip that takes no drop. */
  useDropPage?: (tab: T) => DropPage | null
  /** The node a tab shows, whose icon goes before its title. */
  nodeOf: (tab: T) => string | null
  onSwitch: (id: string) => void
  onClose: ((id: string) => void) | null
  onReorder: ((ids: string[]) => void) | null
  label: string
  showFrom?: number
  className?: string
  children?: ReactNode
}) {
  const bar = useRef<HTMLDivElement>(null)
  if (tabs.length < showFrom) return null
  return (
    <div ref={bar} className={className === undefined ? 'titlebar-tabs' : `titlebar-tabs ${className}`} role="tablist" aria-label={label}>
      <Reorder.Group as="div" axis="x" values={tabs.map((t) => t.id)} onReorder={onReorder ?? NO_REORDER} className="titlebar-tabs-list">
        {/* The bar's first tabs are there at once; what comes later fades in.
            A tab leaving is popped out of the row, so the others move up at
            once, on the spring. */}
        <AnimatePresence initial={false} mode="popLayout">
          {tabs.map((t) => (
            <Tab
              key={t.id}
              tab={t}
              useTitle={useTitle as (tab: { id: string }) => string}
              useDropPage={useDropPage as (tab: { id: string }) => DropPage | null}
              node={nodeOf(t)}
              active={t.id === activeId}
              bar={bar}
              onSwitch={() => { onSwitch(t.id) }}
              onClose={onClose === null ? null : () => { onClose(t.id) }}
              draggable={onReorder !== null}
            />
          ))}
        </AnimatePresence>
      </Reorder.Group>
      {children !== undefined && (
        <motion.div layout="position" transition={MOVE} className="titlebar-tabs-end">
          {children}
        </motion.div>
      )}
    </div>
  )
}

const useNoDropPage = (): DropPage | null => null

/** Where rows dragged onto a window tab go. */
function useViewTabDropPage(tab: TabSummary): DropPage | null {
  const { block } = useBlock(tab.view.type === 'block' ? tab.view.blockId : '')
  return dropPageOfView(tab.view, block?.kind)
}

/** The node a window tab shows: its page's, none for a section. */
function viewTabNode(tab: TabSummary): string | null {
  return tab.view.type === 'block' ? tab.view.blockId : null
}

/** A window tab's name: its page's. */
function useViewTabTitle(tab: TabSummary): string {
  return useViewTitle(tab.view)
}

export function TabBar() {
  const { tabs, shownTabId, switchTab, closeTab, reorderTabs } = useNavigationContext()
  return (
    <TabStrip
      tabs={tabs}
      activeId={shownTabId}
      useTitle={useViewTabTitle}
      useDropPage={useViewTabDropPage}
      nodeOf={viewTabNode}
      onSwitch={switchTab}
      onClose={(id) => { closeTab(id) }}
      onReorder={reorderTabs}
      label="Tabs"
    >
      <Button
        variant="ghost"
        size="chrome"
        iconOnly
        className="titlebar-btn titlebar-tab-new"
        onClick={requestNewTab}
        aria-label="New tab"
        title={nameWithKeys('New tab', effectiveKeys('app.new-tab'))}
      >
        <Icon name="add" size={16} />
      </Button>
    </TabStrip>
  )
}
