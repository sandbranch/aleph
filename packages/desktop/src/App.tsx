import { useConnectionSteps } from './hooks/useConnectionSteps.js'
import { usePlaceReadings } from './hooks/usePlaceReadings.js'
import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { LayoutGroup, Reorder, useDragControls } from 'motion/react'
import type { SidebarSectionId } from '@aleph/shared'
import { Outliner } from './components/Outliner.js'
import { CollapsibleBody } from './components/CollapsibleBody.js'
import { useHoldReveal } from './contexts/RevealGate.js'
import { GraphView } from './components/GraphView.js'
import { GlobalSearch } from './components/GlobalSearch.js'
import { captureInsertTarget, type InsertTarget } from './lib/insert-link.js'
import { formattingEditor, hasTextSelection } from './lib/text-commands.js'
import { selectedText } from './lib/editor-dom.js'
import { SidebarPinnedSection, SidebarRecentSection } from './components/SidebarPinnedTree.js'
import { SectionDragContext } from './components/SidebarSection.js'
import { SPRING } from './lib/motion.js'
import { useSidebarSettings } from './hooks/useSidebarSettings.js'
import { CalendarTodayButton } from './components/CalendarTodayButton.js'
import { WritingModeActions } from './components/WritingModeActions.js'
import { useChromeInert, useWritingModeState, WritingModeProvider } from './contexts/WritingModeContext.js'
import { StartupScreens } from './components/StartupScreens.js'
import { SettingsPane, type SettingsAt } from './components/settings/SettingsPane.js'
import { warmAccentStrip } from './components/settings/AppearanceSection.js'
import type { SettingsSectionId } from './lib/settings-catalog.js'
import { useSettingsActions } from './hooks/useSettingsActions.js'
import { newWindow, onCloseTab, onNewTab, onOpenBlock, openCapture, onOpenSettings as onOpenSettingsFromMenu, onPasteAsClones, onSelectAll, takeOpenUrl, triggerPaste } from './lib/ipc.js'
import { TabBar, TabStrip } from './components/TabBar.js'
import { UpdateButton } from './components/UpdateButton.js'
import { useViewTitle } from './hooks/useViewTitle.js'
import { sideTabNode, sideTabTitle, useSideTabDropPage } from './hooks/useSideTabStrip.js'
import { markPasteAsClones, runSelectAll } from './lib/edit-menu.js'
import {
  NavigationProvider,
  useNavigationContext,
  type AppView,
  type Section,
} from './contexts/NavigationContext.js'
import { focusInSidePane, InsideSidePaneProvider, SidePaneProvider, useSidePane, useSidePaneInfo } from './contexts/SidePaneContext.js'
import { TOOL_NAMES } from './contexts/HelperPaneContext.js'
import type { SideTab, SideTabId, SideViewId } from './lib/side-tabs.js'
import { PropertyDefinitionsProvider } from './contexts/PropertyDefinitionsContext.js'
import { LooksProvider } from './contexts/LooksProvider.js'
import { LinkTints } from './components/LinkTints.js'
import { LinkIcons } from './components/LinkIcons.js'
import { SiteIcons } from './components/SiteIcons.js'
import { DayYears } from './components/DayYears.js'
import { FileNodesProvider } from './contexts/FileNodesContext.js'
import { HOME_BLOCK_ID, LIBRARY_BLOCK_ID, DAYS_BLOCK_ID, PROPERTIES_BLOCK_ID, TAGS_BLOCK_ID, QUICK_CAPTURE_ACTION, QUICK_CAPTURE_KEYS, parseBlockUrl, present } from '@aleph/shared'
import type { WorkspaceStatus } from '@aleph/shared'
import { readCalendarContinuous, useCalendarContinuous } from './hooks/useCalendarView.js'
import { isCalendarDayView } from './contexts/NavigationContext.js'
import { CALENDAR_TODAY_EVENT } from './components/DayStream.js'
import { localDataService } from './services/local-data-service.js'
import { historyStore } from './services/history/index.js'
import { useDataVersion } from './contexts/DataVersion.js'
import { workspaceService } from './services/workspace-service.js'
import { WorkspaceMenu } from './components/WorkspaceMenu.js'
import { WorkspaceTitle } from './components/WorkspaceTitle.js'
import { useScrolledUnderChrome } from './hooks/useScrolledUnderChrome.js'
import { useHistoryScroll } from './hooks/useHistoryScroll.js'
import { HistoryProvider, historyInView, useHistory } from './contexts/HistoryContext.js'
import { useDrawnCaret } from './hooks/useDrawnCaret.js'
import { useSelectionAtoms } from './hooks/useSelectionAtoms.js'
import { useActivePath } from './hooks/useActivePath.js'
import { useRowFocusLog } from './hooks/useRowFocusLog.js'
import { TooltipLayer } from './components/TooltipLayer.js'
import { LongWriteGate } from './components/LongWriteGate.js'
import { ToastLayer } from './components/ToastLayer.js'
import { useWorkspaceReloadToast } from './hooks/useWorkspaceReloadToast.js'
import { useStaysInLibraryToast } from './hooks/useStaysInLibraryToast.js'
import { DIGIT_SECTIONS, FOLDED_SECTIONS, SECTION_LABELS, SIDEBAR_SECTIONS, sectionKeys, sectionOn, shownSections } from './lib/sections.js'
import { features as currentFeatures, useFeatures } from './lib/features.js'
import { TrashView } from './components/TrashView.js'
import { WeekReviewPage } from './components/WeekReviewPage.js'
import { ConnectTool } from './components/ConnectTool.js'
import { SortOffDialog } from './components/SortOffDialog.js'
import { TagJoinDialog } from './components/TagJoinDialog.js'
import { SectionIcon } from './components/SectionIcon.js'
import { isModKey } from './lib/keys.js'
import { CommandPalette } from './components/CommandPalette.js'
import { SelectionToolbar } from './components/SelectionToolbar.js'
import { nameWithKeys, type PaletteAction } from './lib/actions.js'
import { readActions, useProvideActions } from './lib/action-registry.js'
import { refreshGraphMembership, rowBlockOf, useGraphMembershipUpkeep } from './hooks/useGraphMembership.js'
import { useReadAhead } from './hooks/useReadAhead.js'
import { useExportPage } from './hooks/useExportPage.js'
import { effectiveKeys, eventMatches, historyStep, reopensTab, tabStep, useKeymap } from './lib/keymap.js'
import { useCustomShortcuts, useOutlineActions } from './hooks/useCustomShortcuts.js'
import { capturePaletteReturn, givePaletteReturn, type PaletteReturn } from './lib/palette-focus.js'
import { RowLayoutScope, SIDE_MAP_ROW_LAYOUT_GROUP, SIDE_ROW_LAYOUT_GROUP } from './lib/row-layout-group.js'
import './styles/outliner.css'
import './styles/pdf-viewer.css'
// Loaded last on purpose: the primitives layer overrides the per-call-site
// treatments in outliner.css on equal specificity. See styles/primitives.css.
import './styles/primitives.css'
// After every screen sheet: what paper takes away is not overridden by one.
import './styles/print.css'
import { Icon } from './components/Icon.js'
import { NEW_TAB_EVENT, requestNewTab } from './lib/new-tab.js'
import { useKeptTabs } from './hooks/useKeptTabs.js'
import { SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH, keepSidebarWidth, readSidebarWidth } from './lib/sidebar-width.js'
import { OPEN_SETTINGS_EVENT, type OpenSettingsDetail } from './lib/open-settings.js'
import { Button } from './components/buttons/Button.js'
import { EmptyState } from './components/EmptyState.js'

// The Map section, with MapLibre, loads at its first visit (docs/plans/map-section.md).
const MapSection = lazy(() => import('./components/map/MapSection.js'))

// Window dragging is CSS `-webkit-app-region` on the titlebar's inert spacer
// elements (see outliner.css). Electron has no programmatic drag API, and
// macOS handles double-click-to-zoom on a drag region natively — honouring the
// user's System Settings choice, which the old unconditional maximize did not.

function MainTitlebar({
  sidebarOpen,
  onToggleSidebar,
  scrolled,
}: {
  sidebarOpen: boolean
  onToggleSidebar: () => void
  scrolled: boolean
}) {
  const { canGoBack, canGoForward, navigateBack, navigateForward, activeSection, closeTab, cycleTab, reopenTab, hasClosedTab } =
    useNavigationContext()
  const sidePane = useSidePane()
  useExportPage()
  // Back's and Forward's tooltips name the keys they answer to now.
  useKeymap()

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      // Back and Forward, Cmd/Ctrl + [ and ] by default (Finder/Safari
      // convention), by the keys the two actions answer to now, so a
      // rebinding holds here too. The bracket the layout types, with Option
      // or not: a Portuguese layout types `[` with Option+8 (K2,
      // `eventMatches`). With the caret in the side pane, its own (W3).
      const side = sidePane.focusedPane()
      const go = historyStep(e)
      if (go === -1) { e.preventDefault(); (side?.back ?? navigateBack)() }
      else if (go === 1) { e.preventDefault(); (side?.forward ?? navigateForward)() }
      // The next tab and the one before (W1), as a browser's, by the keys the
      // two actions answer to now, so a rebinding holds here too.
      else {
        const step = tabStep(e)
        if (step !== 0) { e.preventDefault(); cycleTab(step) }
        else if (reopensTab(e)) { e.preventDefault(); reopenTab() }
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => { document.removeEventListener('keydown', onKeyDown, true) }
  }, [navigateBack, navigateForward, cycleTab, reopenTab, sidePane])

  // The File menu's New Tab and Close Tab (W1), whose keys the OS gives the
  // menu before the window sees them. Close Tab with the focus in the helper
  // pane closed it (TQ5), and with the caret in the side pane, the pane (W3).
  // Since side-pane-tabs both are the one rule: with the focus anywhere in the
  // side pane, Close Tab closes the tab in front, a tool's included, and the
  // focus moves to the tab that comes forward, so a second one closes the next.
  useEffect(() => onNewTab(requestNewTab), [])
  useEffect(
    () => onCloseTab(() => {
      if (focusInSidePane() && sidePane.activeId !== null) sidePane.closeTab()
      else closeTab()
    }),
    [closeTab, sidePane],
  )
  // And in the palette.
  useProvideActions('tabs', () => [
    { id: 'app.new-tab', name: 'New tab', group: 'App', keys: 'Mod+T', run: requestNewTab },
    { id: 'app.close-tab', name: 'Close tab', group: 'App', keys: 'Mod+W', run: () => { closeTab() } },
    { id: 'app.next-tab', name: 'Next tab', group: 'App', keys: 'Ctrl+Tab', run: () => { cycleTab(1) } },
    { id: 'app.previous-tab', name: 'Previous tab', group: 'App', keys: 'Ctrl+Shift+Tab', run: () => cycleTab(-1) },
    ...(hasClosedTab() ? [{ id: 'app.reopen-tab', name: 'Reopen closed tab', group: 'App' as const, keys: 'Mod+Alt+T', run: reopenTab }] : []),
  ])

  // The graph fills the window with a fixed layer, so nothing ever scrolls
  // there and the band would never appear. It is also the one view where the
  // bar has something to sit on at rest, so it carries its material always.
  // The Map is the same: a full-window layer (docs/plans/map-section.md).
  const frosted = activeSection === 'graph' || activeSection === 'map' || scrolled

  return (
    <div className="main-titlebar" data-chrome={frosted ? 'frosted' : 'clear'} {...useChromeInert()}>
      {/* Traffic-light clearance is always rendered, but its width
          animates between 0 (sidebar visible) and 96px (sidebar hidden)
          so the button row slides smoothly instead of snapping. */}
      <div className="main-traffic-gap" />
      <div className="main-titlebar-left">
        <Button
          variant="ghost"
          size="chrome"
          iconOnly
          className="titlebar-btn"
          onClick={onToggleSidebar}
          aria-label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
          title={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
        >
          <Icon name={sidebarOpen ? 'panel_left_contract' : 'panel_left_expand'} size={20} />
        </Button>
        <Button
          variant="ghost"
          size="chrome"
          iconOnly
          className="titlebar-btn"
          onClick={navigateBack}
          disabled={!canGoBack}
          aria-label="Back"
          title={nameWithKeys('Back', effectiveKeys('go.back'))}
        >
          <Icon name="arrow_left" size={20} />
        </Button>
        <Button
          variant="ghost"
          size="chrome"
          iconOnly
          className="titlebar-btn"
          onClick={navigateForward}
          disabled={!canGoForward}
          aria-label="Forward"
          title={nameWithKeys('Forward', effectiveKeys('go.forward'))}
        >
          <Icon name="arrow_right" size={20} />
        </Button>
      </div>
      <TabBar />
      <div className="main-titlebar-drag" />
      <UpdateButton />
    </div>
  )
}

/** A section's button in the sidebar. */
function SectionButton({ section }: { section: Section }) {
  const { activeSection, navigateToSection } = useNavigationContext()
  return (
    <button
      className={`sidebar-item${activeSection === section ? ' sidebar-item--active' : ''}`}
      onClick={() => { navigateToSection(section) }}
      // A click switches sections without taking focus, so the
      // outline's focus keeper can resume on the next arrow key
      // (docs/plans/keyboard-focus-continuity.md). Tab still
      // reaches the button.
      onMouseDown={(e) => { e.preventDefault() }}
    >
      <span className="sidebar-item-icon"><SectionIcon section={section} active={activeSection === section} /></span>
      <span className="sidebar-item-label">{SECTION_LABELS[section]}</span>
    </button>
  )
}

function Sidebar({
  open,
  onResizeStart,
  workspacePath,
  settingsOpen,
  onToggleSettings,
}: {
  open: boolean
  onResizeStart: (e: React.MouseEvent) => void
  workspacePath: string | null
  settingsOpen: boolean
  onToggleSettings: () => void
}) {
  const { activeSection, navigateToSection } = useNavigationContext()
  // A section this computer has off isn't listed (Settings › Features).
  const features = useFeatures()

  return (
    <aside className={`sidebar${open ? '' : ' sidebar--hidden'}`} {...useChromeInert()}>
      {/* The veil over the native material, a layer of its own so a theme
          switch can ease it live under the window's pictures (D116). */}
      <div className="sidebar-backdrop" aria-hidden="true" />
      {/* Top strip — clears the macOS traffic-lights and provides a drag
          region. Buttons live in the main titlebar, not here. */}
      <div className="sidebar-titlebar" />
      <div className="sidebar-sections">
        <WorkspaceMenu path={workspacePath} />
        <WorkspaceTitle path={workspacePath} />
        {shownSections(SIDEBAR_SECTIONS, features).map(s => {
          const className = `sidebar-item${activeSection === s ? ' sidebar-item--active' : ''}`
          // Calendar gets a secondary right-aligned button that jumps
          // straight to today's day node, regardless of the section's
          // remembered last view. Implemented as a div+role=button so we
          // can nest a real <button> inside without violating HTML's
          // no-button-in-button rule.
          if (s === 'calendar') {
            return (
              <div
                key={s}
                className={className}
                role="button"
                tabIndex={0}
                onClick={() => { navigateToSection(s) }}
                // Suppress double-click word selection on the label. The
                // sibling sections are real <button>s, which already
                // ignore selection by default; this div doesn't, so we
                // preventDefault on mousedown. Skip when the target is
                // the nested Today button — that one needs its native
                // mousedown to focus + register the click.
                onMouseDown={(e) => {
                  if ((e.target as HTMLElement).closest('.sidebar-item-action')) return
                  e.preventDefault()
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    navigateToSection(s)
                  }
                }}
              >
                <span className="sidebar-item-icon"><SectionIcon section={s} active={activeSection === s} /></span>
                <span className="sidebar-item-label">{SECTION_LABELS[s]}</span>
                <CalendarTodayButton />
              </div>
            )
          }
          return <SectionButton key={s} section={s} />
        })}
      </div>
      {/* The lists scroll under the sections, which stay put (your Inbox,
          2026-10-28), faded at an edge their rows pass (D110). */}
      <div className="sidebar-lists overlay-scroll">
        <SidebarLists />
      </div>
      <SidebarFolded settingsOpen={settingsOpen} onToggleSettings={onToggleSettings} />
      {open && (
        <div
          className="sidebar-resize-handle"
          onMouseDown={onResizeStart}
          aria-label="Resize sidebar"
          title="Drag to resize"
        />
      )}
    </aside>
  )
}

const FOLDED_KEY = 'aleph.sidebarFoldedOpen'

/**
 * The sidebar's bottom (TV1, docs/plans/trash-view.md): the Library, Tags,
 * Properties and the Trash, folded behind a disclosure button, apart from
 * the three a day is spent in. Open or shut is remembered on this machine.
 * Cmd+5 to Cmd+8 open the Library, Tags, Properties and the Trash, folded
 * or not. Settings sits across from the disclosure, on its line (your word,
 * 2026-11-09), and opens and shuts the pane as Cmd+, does.
 */
function SidebarFolded({
  settingsOpen,
  onToggleSettings,
}: {
  settingsOpen: boolean
  onToggleSettings: () => void
}) {
  const { activeSection } = useNavigationContext()
  const [open, setOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(FOLDED_KEY) === 'open'
    } catch { // why: storage can throw in a private window; the rail opens shut.
      return false
    }
  })
  const keep = (next: boolean) => {
    try {
      localStorage.setItem(FOLDED_KEY, next ? 'open' : 'shut')
    } catch {
      // why: a view state only.
    }
  }
  const toggle = () => {
    setOpen((o) => {
      keep(!o)
      return !o
    })
  }
  // Arriving at one of its sections opens the group, so its row shows where
  // you are; the chevron folds it after that, as anywhere (your Inbox of
  // 2026-11-13: held open while its section was in view since 2026-10-09,
  // the chevron did nothing there).
  const inGroup = activeSection !== null && FOLDED_SECTIONS.includes(activeSection)
  useEffect(() => {
    if (!inGroup) return
    setOpen(true)
    keep(true)
  }, [inGroup, activeSection])
  const shown = open
  return (
    <div className="sidebar-folded">
      {/* It opens and folds on the disclosure's tween (motion rule 2), its
          rule above it with it. */}
      <CollapsibleBody open={shown} className="sidebar-folded-body">
        <div className="sidebar-folded-items">
          {FOLDED_SECTIONS.map((s) => (
            <SectionButton key={s} section={s} />
          ))}
        </div>
      </CollapsibleBody>
      <div className="sidebar-folded-bar">
        <Button
          variant="ghost"
          size="chrome"
          iconOnly
          className="titlebar-btn sidebar-fold-toggle"
          aria-expanded={shown}
          aria-label={shown ? 'Fold Library, Tags, Properties and Trash' : 'Library, Tags, Properties and Trash'}
          title={shown ? 'Fold Library, Tags, Properties and Trash' : 'Library, Tags, Properties and Trash'}
          onClick={toggle}
          onMouseDown={(e) => { e.preventDefault() }}
        >
          <Icon name={shown ? 'chevron_down' : 'chevron_up'} size={16} />
        </Button>
        <Button
          variant="ghost"
          size="chrome"
          iconOnly
          className="titlebar-btn sidebar-settings"
          aria-label="Settings"
          pressed={settingsOpen}
          title={nameWithKeys('Settings', effectiveKeys('app.settings'))}
          onClick={onToggleSettings}
          onMouseDown={(e) => { e.preventDefault() }}
        >
          <Icon name="settings" size={20} />
        </Button>
      </div>
    </div>
  )
}

/**
 * The sidebar's lists under its sections, Pinned and Recent, in the order
 * and shown or hidden as Settings › Sidebar sets them (TASKS.md, Sidebar,
 * 2026-10-18). Each hides itself while it has nothing to list.
 */
function SidebarLists() {
  const { settings, update } = useSidebarSettings()
  const box = useRef<HTMLDivElement>(null)
  // The lists' order while a drag moves one, until the settings land it.
  const [held, setHeld] = useState<SidebarSectionId[] | null>(null)
  const heldRef = useRef<SidebarSectionId[] | null>(null)
  heldRef.current = held
  const shown = useMemo(() => settings.sections.filter((s) => s.shown).map((s) => s.id), [settings.sections])
  useEffect(() => { setHeld(null) }, [settings.sections])
  const order = held !== null && held.length === shown.length ? held : shown
  // Let go: the shown lists take their new order among the hidden ones' places.
  const drop = useCallback(() => {
    const next = heldRef.current
    if (next === null || next.join() === shown.join()) { setHeld(null); return }
    const byId = new Map(settings.sections.map((s) => [s.id, s]))
    let at = 0
    update({ ...settings, sections: settings.sections.map((s) => (s.shown ? (byId.get(present(next[at++])) ?? s) : s)) })
  }, [settings, shown, update])
  return (
    <LayoutGroup id="sidebar-lists" inherit={false}>
      <Reorder.Group as="div" axis="y" ref={box} values={order} onReorder={setHeld} className="sidebar-list-order">
        {order.map((id) => (
          <SidebarListItem key={id} id={id} box={box} onDrop={drop}>
            {id === 'pinned' ? <SidebarPinnedSection /> : <SidebarRecentSection count={settings.recentCount} />}
          </SidebarListItem>
        ))}
      </Reorder.Group>
    </LayoutGroup>
  )
}

/**
 * One of the sidebar's lists, dragged by its head along the others (your
 * item, af85821c): it follows the pointer, held inside the lists, above
 * them, and they move aside on the row spring as it passes their middles;
 * let go, it settles into its place on the same spring, as a pin does, and
 * Settings › Sidebar keeps the order.
 */
function SidebarListItem({ id, box, onDrop, children }: { id: SidebarSectionId; box: RefObject<HTMLDivElement>; onDrop: () => void; children: ReactNode }) {
  const controls = useDragControls()
  const dragged = useRef(false)
  const [pressed, setPressed] = useState(false)
  const drag = useMemo(
    () => ({
      controls,
      dragged,
      press: () => {
        setPressed(true)
        window.addEventListener('pointerup', () => { setPressed(false) }, { once: true })
        window.addEventListener('pointercancel', () => { setPressed(false) }, { once: true })
      },
    }),
    [controls],
  )
  return (
    <Reorder.Item
      as="div"
      value={id}
      layout="position"
      transition={LIST_MOVE}
      dragListener={false}
      dragControls={controls}
      dragConstraints={pressed ? box : false}
      dragElastic={0}
      whileDrag={LIST_DRAGGING}
      className="sidebar-list-item"
      onDragStart={() => {
        dragged.current = true
      }}
      onDragEnd={onDrop}
    >
      <SectionDragContext.Provider value={drag}>{children}</SectionDragContext.Provider>
    </Reorder.Item>
  )
}

const LIST_MOVE = { layout: SPRING.row }
const LIST_DRAGGING = { zIndex: 1 }

/**
 * The graph's background, as a layer that outlives the graph.
 *
 * The graph is a full-window canvas, so its opaque background reaches behind
 * the sidebar and replaces what the sidebar's material is frosting — the
 * desktop on every other screen, the canvas here. Painted by `.graph-view`
 * itself, that swap happened the instant the component mounted and unmounted,
 * and it read as the sidebar flinching on the way in and out.
 *
 * Always mounted, so the change is an opacity that can animate in BOTH
 * directions. A component that unmounts with the view cannot fade out: React
 * has already taken it out of the tree.
 */
/** Cmd+K's Settings group, read from the same hooks Settings' rows read: within the providers they need. */
function SettingsActions({ openAt }: { openAt: (section: SettingsSectionId, row: string) => void }) {
  useSettingsActions(openAt)
  return null
}

function GraphBackdrop() {
  const { view } = useNavigationContext()
  // The same condition AppContent renders <GraphView> on, deliberately — not
  // `activeSection`, which answers "which sidebar row is lit" and can say
  // graph for a view the graph is not drawing.
  const showing = view.type === 'section' && view.section === 'graph'
  return (
    <div className="graph-backdrop" data-showing={showing ? 'true' : 'false'} aria-hidden="true" />
  )
}

/**
 * The Map's backdrop, as the Graph's: the map is opaque and reaches behind
 * the sidebar, whose glass frosts it. While views cross-fade, the main
 * column is pictured and cut at the sidebar's edge, so the map itself is
 * gone from behind the sidebar until the fade ends, and the sidebar changed
 * at once (your note, 2026-11-18). This layer outlives the map and fades
 * with the view, holding the map's own last frame (`MapMirror`, which the
 * map draws into it) on the map's ground, so the fade ends on what the
 * sidebar frosts once it's over (your recording, 2026-11-18).
 */
function MapBackdrop() {
  const { view } = useNavigationContext()
  // The condition AppContent shows the map on, as the Graph's backdrop does.
  const showing = view.type === 'section' && view.section === 'map'
  return <div className="map-backdrop" data-showing={showing ? 'true' : 'false'} aria-hidden="true" />
}

/** The paged Calendar: today's page. The continuous mode is `ViewBody`'s. */
function CalendarSection() {
  const [calendarPath, setCalendarPath] = useState<{ dayId: string; monthId: string; yearId: string } | null>(null)

  useEffect(() => {
    void localDataService.getOrCreateToday().then(setCalendarPath)
  }, [])
  // A switch to the Calendar waits for today's page (`crossFade`), where it
  // used to show a frame with nothing in the view.
  useHoldReveal(calendarPath === null)

  if (!calendarPath) return null

  return (
    <Outliner
      key={`root:${DAYS_BLOCK_ID}`}
      rootId={DAYS_BLOCK_ID}
      initialHoistId={calendarPath.dayId}
      initialHoistStack={[DAYS_BLOCK_ID, calendarPath.yearId, calendarPath.monthId]}
    />
  )
}

// Memoised: the window's own state (the sidebar open or shut, the
// titlebar frosting as the column scrolls, a drag of the sidebar's edge)
// lives in `App`, and re-rendering every row for it held the frame a toggle
// starts on for 130–170 ms with 2,000 rows open (measured 2026-10-05,
// docs/plans/u3b-rows-undo-views.md, item 4; the navigation context's value
// is held still for the other half of it). Its one prop is a ref, which
// never changes; what it shows comes from contexts.
/**
 * The main view, mounted again whenever the version in view changes (H2):
 * a row's editor takes its text once, so a past page, another version of
 * it, and today's each start from rows that read their own.
 */
function MainContent({ mainEl }: { mainEl: React.RefObject<HTMLElement | null> }) {
  const scope = useHistory().state?.opened?.scope ?? 'today'
  return <AppContent key={scope} mainEl={mainEl} />
}

const AppContent = memo(function AppContent({ mainEl }: { mainEl: React.RefObject<HTMLElement | null> }) {
  // An edit made to the file outside Aleph, reloaded in place (LR1), said in the toast.
  useWorkspaceReloadToast()
  // A delete that left a node in the Library alone, kept by what names it.
  useStaysInLibraryToast()
  const { view, navigateToSection, navigateToReview, navigateToBlock, navigateBack, navigateForward, jumpToBlock } = useNavigationContext()
  // Back and Forward give a view back its scroll (`useHistoryScroll`).
  useHistoryScroll(mainEl)
  const { bump } = useDataVersion()
  const [searchOpen, setSearchOpen] = useState(false)
  // The row being edited when Cmd+F opened, for its "insert a link" (S3).
  const [insertTarget, setInsertTarget] = useState<InsertTarget | null>(null)
  // What the box opens searching for: a selection's, from "Search for the
  // selection" (docs/plans/selection-toolbar.md), or nothing.
  const [searchSeed, setSearchSeed] = useState('')
  // Opened for a new tab (lib/new-tab.ts): what it opens goes to one.
  const [searchInNewTab, setSearchInNewTab] = useState(false)
  useEffect(() => {
    const open = () => {
      setInsertTarget(null)
      setSearchSeed('')
      setSearchInNewTab(true)
      setSearchOpen(true)
    }
    window.addEventListener(NEW_TAB_EVENT, open)
    return () => { window.removeEventListener(NEW_TAB_EVENT, open) }
  }, [])

  // Today, from Cmd+Shift+1 and the palette. In the continuous mode (VZ2)
  // it is today's heading in the Calendar's list: opened there, or scrolled
  // to when the list shows.
  const goToday = useCallback(() => {
    if (readCalendarContinuous()) {
      if (view.type === 'section' && view.section === 'calendar') window.dispatchEvent(new Event(CALENDAR_TODAY_EVENT))
      else navigateToSection('calendar')
      return
    }
    void localDataService.getOrCreateToday().then((path) =>
      { navigateToBlock(path.dayId, [DAYS_BLOCK_ID, path.yearId, path.monthId], 0, 'day') },
    )
  }, [navigateToBlock, navigateToSection, view])

  // Random node (your answers of 2026-10-08 and 09): a node from the
  // Library, the filed ones, picked by chance, so old notes come back; never
  // the page already open, and nothing where the Library is empty.
  const openBlockId = view.type === 'block' ? view.blockId : null
  const goRandom = useCallback(() => {
    void localDataService.getChildren(LIBRARY_BLOCK_ID).then((entries) => {
      const others = entries.filter((e) => e.block.id !== openBlockId)
      const pick = others[Math.floor(Math.random() * others.length)]
      if (pick !== undefined) void jumpToBlock(pick.block.id, 'random')
    })
  }, [jumpToBlock, openBlockId])

  // An aleph://id/<uuid> link opened outside the app (TASKS.md, App &
  // settings, "A URL scheme"; packages/shared/src/url-scheme.ts) opens its
  // node as a link would. The one the app was launched with, or one that
  // came before this window could hear it, is taken once on mount.
  useEffect(() => {
    const open = (blockId: string) => void jumpToBlock(blockId, 'link')
    const off = onOpenBlock(open)
    void takeOpenUrl().then((url) => {
      const blockId = url === null ? null : parseBlockUrl(url)
      if (blockId !== null) open(blockId)
    })
    return off
  }, [jumpToBlock])

  // Cmd/Ctrl+1 to 4 open the sidebar's sections in its order: Calendar,
  // Notebook, Graph, Map. Like a click on the row, from anywhere, the caret in a
  // row included. Cmd+Shift+1 opens Today, as the Calendar row's Today
  // button does, wherever Calendar was left. The key is read by its place,
  // since Shift+1 types a different character on each layout.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (!isModKey(e) || e.altKey) return
      if (e.shiftKey) {
        // Cmd+Shift+L: a random node (the catalog's default; Settings ›
        // Shortcuts gives it other keys, and then this one does nothing).
        if (e.code === 'KeyL') {
          e.preventDefault()
          goRandom()
          return
        }
        if (e.code !== 'Digit1') return
        e.preventDefault()
        goToday()
        return
      }
      // Then 5 to 8 the folded four, the Library, Tags, Properties and the Trash, folded or not (TV1).
      const section = shownSections(DIGIT_SECTIONS, currentFeatures())[Number(e.code.replace('Digit', '')) - 1]
      if (!/^Digit[1-9]$/.test(e.code) || section === undefined) return
      e.preventDefault()
      navigateToSection(section)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [navigateToSection, goToday, goRandom])

  // The palette's Go to actions (K1, docs/plans/command-palette.md); a
  // section off on this computer offers none, and the keys close up.
  const features = useFeatures()
  useProvideActions('go-to', () => [
    ...(['calendar', 'home', 'graph', 'map', 'library', 'tags', 'properties', 'trash'] as const)
      .filter((s) => sectionOn(s, features))
      .map((s) => ({ id: `go.${s}`, name: SECTION_LABELS[s], group: 'Go to' as const, keys: sectionKeys(s, features), run: () => { navigateToSection(s) } })),
    { id: 'go.today', name: 'Today', group: 'Go to', keys: 'Mod+Shift+1', run: goToday },
    { id: 'go.random', name: 'Random node', group: 'Go to', keys: 'Mod+Shift+L', run: goRandom },
    { id: 'go.review', name: 'Weekly review', group: 'Go to', run: () => { navigateToReview(null) } },
    { id: 'go.back', name: 'Back', group: 'Go to', keys: 'Mod+[', run: navigateBack },
    { id: 'go.forward', name: 'Forward', group: 'Go to', keys: 'Mod+]', run: navigateForward },
    {
      id: 'go.search',
      name: 'Search',
      group: 'Go to',
      keys: 'Mod+F',
      run: () => {
        setInsertTarget(null)
        setSearchSeed('')
        setSearchInNewTab(false)
        setSearchOpen(true)
      },
    },
  ])

  // Search for the selection (docs/plans/selection-toolbar.md): the box,
  // holding no row, searching for the selected text.
  useProvideActions('text-search', () => {
    const el = formattingEditor()
    if (el === null || !hasTextSelection(el)) return []
    return [{
      id: 'text.search',
      name: 'Search for the selection',
      group: 'Text',
      run: () => {
        const now = formattingEditor()
        const query = now === null ? '' : selectedText(now).replace(/\s+/gu, ' ').trim()
        if (query === '') return
        setInsertTarget(null)
        setSearchSeed(query)
        setSearchInNewTab(false)
        setSearchOpen(true)
      },
    }]
  })

  // Cmd/Ctrl+F opens global search. We intercept it before the WebView's
  // built-in find-in-page so the modal owns the shortcut.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (isModKey(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        // Pressed again in the open box, it keeps the row the box holds.
        if (document.querySelector('.global-search-modal') !== null) return
        setInsertTarget(captureInsertTarget())
        setSearchSeed('')
        setSearchInNewTab(false)
        setSearchOpen(true)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [])

  // Wire the history store and install the single global Cmd+Z / Cmd+Shift+Z
  // handler. Capture phase so we run before contentEditable's native undo —
  // the only place undo is interpreted in the app.
  useEffect(() => {
    historyStore.setBump(bump)
  }, [bump])
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (!isModKey(e)) return
      const key = e.key.toLowerCase()
      // A past version in view takes no undo: it would change today's
      // outline under it (H2).
      if ((key === 'z' || key === 'y') && historyInView()) {
        e.preventDefault()
        return
      }
      if (key === 'z') {
        // Don't fight inputs/textareas (e.g. tag-name field) — they get their
        // own native undo. The contentEditable rows are not <input>/<textarea>.
        const active = document.activeElement
        if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return
        e.preventDefault()
        if (e.shiftKey) void historyStore.redo()
        else void historyStore.undo()
        return
      }
      if (key === 'y' && !e.shiftKey) {
        // Windows-style redo.
        const active = document.activeElement
        if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return
        e.preventDefault()
        void historyStore.redo()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => { document.removeEventListener('keydown', onKeyDown, true) }
  }, [])

  // A right-click leaves focus, the caret and any selection where they
  // were: the press takes no default, so the row being edited keeps its
  // caret while another row's menu opens, and typing after the menu closes
  // lands where it was going to.
  useEffect(() => {
    function onMouseDown(e: MouseEvent) {
      if (e.button === 2) e.preventDefault()
    }

    // The native context menu is off everywhere, so only the app's own
    // menus appear. Components that show their own menu still receive the
    // contextmenu event; this also covers every other surface so a
    // right-click never falls through to "Reload" / "Inspect Element" /
    // spell-check.
    function onContextMenu(e: MouseEvent) {
      e.preventDefault()
    }

    document.addEventListener('mousedown', onMouseDown, true)
    document.addEventListener('contextmenu', onContextMenu)
    return () => {
      document.removeEventListener('mousedown', onMouseDown, true)
      document.removeEventListener('contextmenu', onContextMenu)
    }
  }, [])

  // The graph stays mounted after its first visit, hidden, so returning to
  // it shows the scene as it was left — camera included — with no rebuild
  // and no loading state. Hidden by `visibility`, not `display`, so the
  // scene keeps real dimensions while away. Miguel's ask (TASKS.md,
  // 2026-10-01): the first open builds once and fades in; every later open
  // is the kept scene, at once.
  const graphShowing = view.type === 'section' && view.section === 'graph'
  const [graphKept, setGraphKept] = useState(false)
  useEffect(() => {
    if (graphShowing) setGraphKept(true)
  }, [graphShowing])
  // The Map is kept the same way (docs/plans/map-section.md), and MapLibre
  // loads with its first visit, so a launch never reads it.
  const mapShowing = view.type === 'section' && view.section === 'map'
  const [mapKept, setMapKept] = useState(false)
  useEffect(() => {
    if (mapShowing) setMapKept(true)
  }, [mapShowing])
  // A section turned off on this computer (Settings › Features) goes, kept
  // scene and all, and a page showing it goes to the Notebook.
  useEffect(() => {
    if (!features.graph) setGraphKept(false)
    if (!features.map) setMapKept(false)
    if (view.type === 'section' && !sectionOn(view.section, features)) navigateToSection('home')
  }, [features, view, navigateToSection])

  return (
    <>
      <ViewBody view={view} />
      {(graphShowing || graphKept) && features.graph && (
        <div className="graph-keeper" data-showing={graphShowing ? 'true' : 'false'}>
          <GraphView
            shown={graphShowing}
            focusBlockId={graphShowing ? (view.focusBlockId ?? null) : null}
          />
        </div>
      )}
      {(mapShowing || mapKept) && features.map && (
        <div className="map-keeper" data-showing={mapShowing ? 'true' : 'false'}>
          <Suspense fallback={null}>
            <MapSection shown={mapShowing} />
          </Suspense>
        </div>
      )}
      {searchOpen && <GlobalSearch onClose={() => { setSearchOpen(false) }} insertTarget={insertTarget} initialQuery={searchSeed} inNewTab={searchInNewTab} />}
      <SelectionToolbar />
      <TooltipLayer />
      <LongWriteGate />
    </>
  )
})

/**
 * A view's page: the outline, the Calendar, the Trash, an answer to
 * Connect…. The page column and
 * the side pane (W3) both draw it; the graph is the page column's alone,
 * kept mounted there, and the side pane says so.
 */
function ViewBody({ view, side = false }: { view: AppView; side?: boolean }) {
  let body: React.ReactNode
  // In the continuous mode (VZ2) the Calendar's own view, its root, and
  // every view of a day are the one list, landing on the day the view names
  // (your word, 2026-10-16: "every path to a day node should display it
  // within the rolling calendar"). One outliner for all of them, so a link
  // to another day while the list shows only scrolls it. A past version
  // keeps its pages.
  const { continuous } = useCalendarContinuous()
  const historyOpen = useHistory().state !== null
  const dayView = view.type === 'block' && isCalendarDayView(view)
  const calendarList =
    (view.type === 'section' && view.section === 'calendar') ||
    (view.type === 'block' && view.blockId === DAYS_BLOCK_ID) ||
    dayView

  if (continuous && !historyOpen && calendarList) {
    body = (
      <Outliner
        key={`stream:${DAYS_BLOCK_ID}`}
        rootId={DAYS_BLOCK_ID}
        stream
        landingDayId={dayView ? (view).blockId : null}
      />
    )
  } else if (view.type === 'block') {
    body = (
      <Outliner
        key={`root:${view.rootId}`}
        rootId={view.rootId}
        initialHoistId={view.blockId}
        initialHoistStack={view.hoistStack}
        initialPathFrom={view.pathFrom}
      />
    )
  } else if (view.type === 'review') {
    body = <WeekReviewPage key={view.week ?? 'this-week'} week={view.week} />
  } else {
    const section = view.section
    if (section === 'calendar') {
      body = <CalendarSection />
    } else if (section === 'graph' || section === 'map') {
      body = null // the kept GraphView or MapSection below draws the whole section
    } else if (section === 'tags' || section === 'properties') {
      // Tags and Properties are anchors rendered by the outliner, each a
      // section of its own (2026-10-14). Tags used to have a bespoke
      // `TagsSection` that listed tag NAMES from a search and hand-rolled the
      // row markup with `hasHiddenContent={false}` — so a tag could never show
      // a child, whatever the data said, and the `Fields` / `Template`
      // containers under it were unreachable. A tag is a block; this renders
      // it as one.
      const blockId = section === 'tags' ? TAGS_BLOCK_ID : PROPERTIES_BLOCK_ID
      body = <Outliner key={`root:${blockId}`} rootId={blockId} title={SECTION_LABELS[section]} />
    } else if (section === 'trash') {
      body = <TrashView />
    } else if (section === 'home') {
      body = <Outliner key={`root:${HOME_BLOCK_ID}`} rootId={HOME_BLOCK_ID} title={SECTION_LABELS[section]} />
    } else {
      body = <Outliner key={`root:${LIBRARY_BLOCK_ID}`} rootId={LIBRARY_BLOCK_ID} title={SECTION_LABELS[section]} />
    }
  }

  if (side && view.type === 'section' && view.section === 'graph') {
    body = <EmptyState className="side-pane-note">The graph shows in the page on the left.</EmptyState>
  }
  if (side && view.type === 'section' && view.section === 'map') {
    body = <EmptyState className="side-pane-note">The map shows in the page on the left.</EmptyState>
  }
  return body
}

/**
 * The split's side pane (W3, docs/plans/tabs-and-windows.md; a tab per feature,
 * docs/plans/side-pane-tabs.md): there while it holds a tab, gone with its last.
 */
function SidePaneSlot() {
  const { tabs } = useSidePane()
  if (tabs.length === 0) return null
  return <SidePane />
}

/** The side pane's width, this Mac's (your Inbox of 2026-11-17), as the sidebar's is kept. */
const SIDE_PANE_WIDTH_KEY = 'aleph.sidePaneWidth'
const SIDE_PANE_MIN_WIDTH = 320
/** The page beside it keeps 480px at least. */
const sidePaneMaxWidth = () => Math.max(SIDE_PANE_MIN_WIDTH, Math.min(960, window.innerWidth - 480))
const clampSidePane = (px: number) => Math.min(sidePaneMaxWidth(), Math.max(SIDE_PANE_MIN_WIDTH, px))

/** Sets `--side-pane-width` on the root, which the pane, the page column and the titlebar read. */
function setSidePaneWidth(px: number): void {
  document.documentElement.style.setProperty('--side-pane-width', `${px}px`)
}

function SidePane() {
  const paneRef = useRef<HTMLElement | null>(null)
  // The width kept on this Mac, where one was set; else the stylesheet's.
  useLayoutEffect(() => {
    try {
      const kept = parseInt(localStorage.getItem(SIDE_PANE_WIDTH_KEY) ?? '', 10)
      if (Number.isFinite(kept)) setSidePaneWidth(clampSidePane(kept))
    } catch {
      // why: no storage: the stylesheet's width.
    }
  }, [])
  // Its left edge drags its width, straight to the root's property while the
  // drag lasts, as the sidebar's edge does; kept as the drag ends.
  const startResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const start = paneRef.current?.getBoundingClientRect().width ?? SIDE_PANE_MIN_WIDTH
    let latest = start
    const onMove = (ev: MouseEvent) => {
      latest = clampSidePane(start + (startX - ev.clientX))
      setSidePaneWidth(latest)
    }
    const onUp = () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      document.body.style.removeProperty('cursor')
      document.body.style.removeProperty('user-select')
      try { localStorage.setItem(SIDE_PANE_WIDTH_KEY, String(Math.round(latest))) } catch { /* why: a width that can't be kept falls back to the stylesheet's at the next launch. */ }
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }, [])
  const { tabs, activeId } = useSidePane()
  return (
    <aside className="side-pane" aria-label="Side pane" ref={paneRef} {...useChromeInert()}>
      <div className="side-pane-resize-handle" onMouseDown={startResize} aria-hidden="true" />
      <SidePaneBar />
      {/* Every tab stays mounted, the ones behind out of the window (decision 8). */}
      <div className="side-pane-tabs-body">
        {tabs.map((tab) => (
          <SideTabFrame key={tab.id} tab={tab} active={tab.id === activeId} />
        ))}
      </div>
    </aside>
  )
}

/** A tab's name in the strip (a view's from its report, a tool's from its kind), and the page whose icon goes before it. */

/**
 * The pane's bar (D75, D106, D135): with one tab, as it was: a page's or a
 * location's Back, Forward, section name and ×, or a tool's name and ×; from
 * the second tab, Back and Forward, which walk the tab in front, then the
 * window's strip of tabs, each closing on its own ×.
 */
function SidePaneBar() {
  const { tabs, activeId, back, forward, closeTab, switchTab, reorderTabs } = useSidePane()
  const infos = useSidePaneInfo()
  const stripTabs = useMemo(
    () => tabs.map((t) => (t.kind === 'tool' ? { id: t.id, title: TOOL_NAMES[t.tool.kind], page: null, view: null } : { id: t.id, title: infos[t.id]?.title ?? '', page: infos[t.id]?.page ?? null, view: infos[t.id]?.view ?? null })),
    [tabs, infos],
  )
  const only = tabs.length === 1 ? present(tabs[0]) : null
  if (only?.kind === 'tool') {
    const name = TOOL_NAMES[only.tool.kind]
    return (
      <div className="side-pane-bar side-pane-bar--tool">
        <span className="helper-pane-title">{name}</span>
        <Button variant="ghost" size="chrome" iconOnly className="titlebar-btn" onClick={() => { closeTab(only.id) }} aria-label={`Close ${name}`} data-tip="Close">
          <Icon name="dismiss" size={16} />
        </Button>
      </div>
    )
  }
  const info = activeId === 'page' || activeId === 'map' ? infos[activeId] : undefined
  const walks = (
    <>
      <Button variant="ghost" size="chrome" iconOnly className="titlebar-btn" onClick={back} disabled={!info?.canGoBack} aria-label="Back in the side pane" data-tip="Back">
        <Icon name="arrow_left" size={20} />
      </Button>
      <Button variant="ghost" size="chrome" iconOnly className="titlebar-btn" onClick={forward} disabled={!info?.canGoForward} aria-label="Forward in the side pane" data-tip="Forward">
        <Icon name="arrow_right" size={20} />
      </Button>
    </>
  )
  if (only === null) {
    return (
      <div className="side-pane-bar">
        {walks}
        <TabStrip
          tabs={stripTabs}
          activeId={activeId}
          useTitle={sideTabTitle}
          useDropPage={useSideTabDropPage}
          nodeOf={sideTabNode}
          onSwitch={(id) => { switchTab(id as SideTabId) }}
          onClose={(id) => { closeTab(id as SideTabId) }}
          onReorder={(ids) => { reorderTabs(ids as SideTabId[]) }}
          label="Side pane tabs"
        />
      </div>
    )
  }
  return (
    <div className="side-pane-bar">
      {walks}
      {/* A page names itself under the bar, so the bar names a section alone (your answer of 2026-11-17). */}
      {info?.page !== null ? <span className="side-pane-title" aria-hidden="true" /> : <span className="side-pane-title">{info.title}</span>}
      <Button variant="ghost" size="chrome" iconOnly className="titlebar-btn" onClick={() => { closeTab() }} aria-label="Close the side pane" data-tip="Close">
        <Icon name="dismiss" size={16} />
      </Button>
    </div>
  )
}

/**
 * One tab's body. It stays mounted while another is in front (the page keeps
 * its history, scroll and window; Connect its answer), so the ones behind are
 * moved out of the window and hidden in CSS. After a close with the focus in
 * the pane, the tab that comes forward takes it.
 */
function SideTabFrame({ tab, active }: { tab: SideTab; active: boolean }) {
  const { takeRefocus, closeTab } = useSidePane()
  const ref = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    if (active && takeRefocus()) (ref.current?.querySelector<HTMLElement>('.helper-pane') ?? ref.current)?.focus()
  }, [active, takeRefocus])
  return (
    <div ref={ref} className={active ? 'side-pane-tab is-active' : 'side-pane-tab'} data-tab={tab.id} tabIndex={-1}>
      {tab.kind === 'view' ? (
        <NavigationProvider key={tab.key} initialView={tab.view} initialVia="link" fade={false}>
          <InsideSidePaneProvider>
            <SideView id={tab.id} />
          </InsideSidePaneProvider>
        </NavigationProvider>
      ) : (
        <SideTool key={tab.key} tool={tab.tool} onClose={() => { closeTab(tab.id) }} />
      )}
    </div>
  )
}

/** A tool's body: in the main view's navigation, so its links walk the main view. */
function SideTool({ tool, onClose }: { tool: Extract<SideTab, { kind: 'tool' }>['tool']; onClose: () => void }) {
  return <ConnectTool from={tool.from} onClose={onClose} />
}

/**
 * A page's or a location's body in its tab: its own navigation, which tells
 * the pane how to walk it (`register`) and what its bar shows (`report`, in a
 * layout effect, so no frame shows the bar without its name).
 */
function SideView({ id }: { id: SideViewId }) {
  const { view, canGoBack, canGoForward, navigateBack, navigateForward, jumpToBlock } = useNavigationContext()
  const { register, report, noteView } = useSidePane()
  const scroller = useRef<HTMLElement | null>(null)
  useEffect(() => { noteView(id, view) }, [noteView, id, view])
  useHistoryScroll(scroller)
  const title = useViewTitle(view)
  const scope = useHistory().state?.opened?.scope ?? 'today'
  useEffect(() => {
    register(id, { jumpToBlock: async (b, opts) => { await jumpToBlock(b, 'link', opts) }, back: navigateBack, forward: navigateForward })
  }, [register, id, jumpToBlock, navigateBack, navigateForward])
  useEffect(() => () => { register(id, null) }, [register, id])
  const page = view.type === 'block' ? view.blockId : null
  useLayoutEffect(() => {
    report(id, { title, page, view, canGoBack, canGoForward })
  }, [report, id, title, page, view, canGoBack, canGoForward])
  useLayoutEffect(() => () => { report(id, null) }, [report, id])
  return (
    <main className="app-main app-main--side" ref={scroller}>
      <div className="app-main-inner">
        {/* Its rows morph within the pane alone, a group to each tab (lib/row-layout-group.ts). */}
        <RowLayoutScope.Provider value={id === 'map' ? SIDE_MAP_ROW_LAYOUT_GROUP : SIDE_ROW_LAYOUT_GROUP}>
          <ViewBody key={scope} view={view} side />
        </RowLayoutScope.Provider>
      </div>
    </main>
  )
}

export default function App() {
  const [workspaceStatus, setWorkspaceStatus] = useState<WorkspaceStatus | null>(null)
  useDrawnCaret()
  useSelectionAtoms()
  useActivePath()
  useRowFocusLog()
  // A row's "Show in graph" for the palette, shortcuts and the toolbar.
  useGraphMembershipUpkeep()
  useReadAhead()
  // A connection's writes, as steps of the undo (docs/plans/mcp-and-api.md).
  useConnectionSteps()
  // Where the Mac is, while Settings › Places is on (docs/plans/where-made.md).
  usePlaceReadings()

  useEffect(() => {
    // The push first: a workspace opening in the jobs process flips to ready
    // or moves its progress at any moment (EA15b part 8a), and a push that
    // lands while the first ask is in flight must not be written over by it.
    let pushed = false
    const off = workspaceService.onStatusChanged(status => {
      pushed = true
      setWorkspaceStatus(status)
    })
    workspaceService.getStatus().then(status => {
      if (!pushed) setWorkspaceStatus(status)
    }).catch((err: unknown) => {
      console.error('Failed to load workspace status:', err)
      if (!pushed) setWorkspaceStatus({ path: null, dir: null, status: 'not_configured' })
    })
    return off
  }, [])

  // The workspace is its folder (EA12a): its name is the folder's. The
  // startup screens stand over it until it's ready, and fade out over it
  // (#1380).
  return (
    <>
      {workspaceStatus?.status === 'ready' && <AppShell workspacePath={workspaceStatus.dir ?? workspaceStatus.path} movedFrom={workspaceStatus.movedFrom ?? null} />}
      <StartupScreens status={workspaceStatus} />
    </>
  )
}

function AppShell({ workspacePath, movedFrom }: { workspacePath: string | null; movedFrom: string | null }) {
  const kept = useKeptTabs(workspacePath, movedFrom)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  // Writing mode (docs/plans/writing-mode.md): the window's, kept in its memory alone.
  const writing = useWritingModeState()
  // The Settings pane, opened by Cmd+, (the platform's own shortcut) and
  // from the gear at the sidebar's foot. It floats over the live app with no scrim: what
  // it changes — the chrome tint, the accent — previews on the real window.
  const [settingsOpen, setSettingsOpen] = useState(false)
  // Settings' accent strip, warmed in idle time after launch: its first
  // opening froze a quarter second computing it.
  useEffect(() => warmAccentStrip(), [])
  // Where Cmd+K opened Settings: a row it puts focus on (lib/settings-catalog.ts).
  const [settingsAt, setSettingsAt] = useState<SettingsAt | null>(null)
  const openSettingsAt = useCallback((section: SettingsSectionId, row: string) => {
    setSettingsAt((was) => ({ section, row, seq: (was?.seq ?? 0) + 1 }))
    setSettingsOpen(true)
  }, [])
  // And from anywhere in the window (lib/open-settings.ts): the Map's card with no places.
  useEffect(() => {
    const open = (e: Event) => {
      const { section, row } = (e as CustomEvent<OpenSettingsDetail>).detail
      openSettingsAt(section, row)
    }
    window.addEventListener(OPEN_SETTINGS_EVENT, open)
    return () => { window.removeEventListener(OPEN_SETTINGS_EVENT, open) }
  }, [openSettingsAt])

  // Cmd+K, the command palette (K1, docs/plans/command-palette.md): the
  // actions on offer when it opens, and what had the focus, to give back.
  const [palette, setPalette] = useState<{ actions: PaletteAction[]; back: PaletteReturn | null } | null>(null)
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const keys = effectiveKeys('app.palette')
      if (keys === undefined || !eventMatches(keys, e)) return
      e.preventDefault()
      // Not over itself, nor over Cmd+F's box.
      if (document.querySelector('.global-search-modal') !== null) return
      setPalette({ back: capturePaletteReturn(), actions: readActions() })
      // A row's "Show in graph" is offered from its graph membership as
      // last read; read it again for the next time.
      const row = rowBlockOf()
      if (row !== null) void refreshGraphMembership([row])
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [])
  // The person's keys, and the text actions they can run (K2).
  useCustomShortcuts()
  useOutlineActions()

  const paletteRef = useRef(palette)
  paletteRef.current = palette
  const closePalette = useCallback((picked: PaletteAction | null) => {
    const open = paletteRef.current
    if (open === null) return
    paletteRef.current = null
    setPalette(null)
    // An action on the row, or none: the caret goes back. Anything else
    // lets the row go, as a click away would.
    const onRow = picked === null || picked.group === 'Row' || picked.group === 'Text'
    if (open.back !== null) givePaletteReturn(open.back, onRow)
    if (picked !== null) requestAnimationFrame(() => { picked.run() })
  }, [])
  // The app's own actions, and those on the text being edited: an action
  // with a key presses it there, so it does what the key does.
  useProvideActions('app', () => [
    { id: 'app.settings', name: 'Settings', group: 'App', keys: 'Mod+,', run: () => { setSettingsOpen(true) } },
    { id: 'app.sidebar', name: sidebarOpen ? 'Hide sidebar' : 'Show sidebar', group: 'App', run: () => { setSidebarOpen((o) => !o) } },
    { id: 'app.undo', name: 'Undo', group: 'App', keys: 'Mod+Z', run: () => void historyStore.undo() },
    { id: 'app.redo', name: 'Redo', group: 'App', keys: 'Mod+Shift+Z', run: () => void historyStore.redo() },
    { id: QUICK_CAPTURE_ACTION, name: 'Quick capture', group: 'App', keys: QUICK_CAPTURE_KEYS, run: () => void openCapture() },
    // What the menu holds, run as its items run.
    { id: 'app.new-window', name: 'New window', group: 'App', keys: 'Mod+Shift+N', run: () => void newWindow() },
    { id: 'app.select-all', name: 'Select all', group: 'App', keys: 'Mod+A', run: runSelectAll },
    { id: 'app.paste-as-clones', name: 'Paste as clones', group: 'App', keys: 'Mod+Shift+V', run: () => { markPasteAsClones(); void triggerPaste() } },
  ])
  // The Edit menu's Select All and Paste as Clones, whose keys the menu
  // takes on macOS (docs/plans/rows-on-the-clipboard.md).
  useEffect(() => {
    const offSelectAll = onSelectAll(runSelectAll)
    const offPasteAsClones = onPasteAsClones(() => {
      markPasteAsClones()
      void triggerPaste()
    })
    return () => {
      offSelectAll()
      offPasteAsClones()
    }
  }, [])
  useEffect(() => {
    // On macOS the app menu owns the Cmd+, accelerator and sends this
    // instead; the keydown below serves everywhere the menu doesn't.
    const unsubscribe = onOpenSettingsFromMenu(() => { setSettingsOpen(o => !o) })
    function onKeyDown(e: KeyboardEvent) {
      if (isModKey(e) && !e.shiftKey && !e.altKey && e.key === ',') {
        e.preventDefault()
        setSettingsOpen(o => !o)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      unsubscribe()
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [])
  const [sidebarWidth, setSidebarWidth] = useState<number>(readSidebarWidth)
  // Everything positioned off `--sidebar-width` animates, for the open/close
  // slide. While the edge is being DRAGGED that same animation is a lag — see
  // `.app-layout--resizing` in outliner.css — so the drag turns it off.
  const [resizing, setResizing] = useState(false)
  const layoutRef = useRef<HTMLDivElement>(null)
  // The titlebar's frosted band is driven by the main column's scroll
  // position. The two are siblings here, so this is a prop, not a context.
  const { ref: mainRef, scrolled, onScroll: onMainScroll } = useScrolledUnderChrome()
  // The same element, as an object ref, for the scroll history.
  const mainEl = useRef<HTMLElement | null>(null)
  const mainRefs = useCallback(
    (el: HTMLElement | null) => {
      mainEl.current = el
      mainRef(el)
    },
    [mainRef],
  )

  const handleResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startWidth = sidebarWidth
    let latest = startWidth
    setResizing(true)

    const onMove = (ev: MouseEvent) => {
      const next = Math.min(
        SIDEBAR_MAX_WIDTH,
        Math.max(SIDEBAR_MIN_WIDTH, startWidth + (ev.clientX - startX)),
      )
      if (next === latest) return
      latest = next
      // Straight to the DOM, not through state. `--sidebar-width` lives on
      // this element and every consumer reads it from there, so a drag needs
      // to change exactly one custom property — whereas a `setState` per
      // mousemove re-renders the whole outline under it, which is what made
      // the drag stutter.
      layoutRef.current?.style.setProperty('--sidebar-width', `${next}px`)
    }
    const onUp = () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      document.body.style.removeProperty('cursor')
      document.body.style.removeProperty('user-select')
      // One render at the end, to settle React's own view of the width and
      // persist it. Same value the DOM already carries, so nothing moves.
      setResizing(false)
      setSidebarWidth(latest)
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    // While dragging, force the resize cursor everywhere and disable
    // text-selection so the user doesn't accidentally select content.
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }, [sidebarWidth])

  // Persist the final width on every settled change. We capture it in
  // the mouseup handler too, but this also covers programmatic changes.
  useEffect(() => {
    keepSidebarWidth(sidebarWidth)
  }, [sidebarWidth])

  return (
    <NavigationProvider initialTabs={kept.initialTabs} onTabsChange={kept.onTabsChange}>
      <WritingModeProvider value={writing}>
      <SidePaneProvider keepAs={kept.keepAs}>
      <HistoryProvider>
      <PropertyDefinitionsProvider>
      <LooksProvider>
      <FileNodesProvider>
      <LinkTints />
      <LinkIcons />
      <SiteIcons />
      <SettingsActions openAt={openSettingsAt} />
      <WritingModeActions />
      <DayYears />
      <div
        ref={layoutRef}
        data-writing-mode={writing.on ? 'on' : undefined}
        className={
          `app-layout${sidebarOpen && !writing.on ? '' : ' app-layout--sidebar-hidden'}`
          + (resizing ? ' app-layout--resizing' : '')
        }
        style={{ ['--sidebar-width' as string]: `${sidebarWidth}px` }}
      >
        {/* Thin drag strip across the very top of the window, above the
            window-edge inset where neither titlebar reaches. */}
        <div className="window-drag-strip" />
        <GraphBackdrop />
        <MapBackdrop />
        <Sidebar
          open={sidebarOpen}
          onResizeStart={handleResizeStart}
          workspacePath={workspacePath}
          settingsOpen={settingsOpen}
          onToggleSettings={() => { setSettingsOpen(o => !o) }}
        />
        <MainTitlebar
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => { setSidebarOpen(o => !o) }}
          scrolled={scrolled}
        />
        {settingsOpen && (
          <SettingsPane
            at={settingsAt}
            onClose={() => {
              setSettingsOpen(false)
              setSettingsAt(null)
            }}
          />
        )}
        {palette !== null && <CommandPalette actions={palette.actions} onClose={closePalette} />}
        <SortOffDialog />
        <TagJoinDialog />
        <main className="app-main" ref={mainRefs} onScroll={onMainScroll}>
          <div className="app-main-inner">
            <MainContent mainEl={mainEl} />
          </div>
        </main>
        <SidePaneSlot />
      </div>
      <ToastLayer />{/* above MainContent's `key`: a switch of version keeps a toast as it is */}
      </FileNodesProvider>
      </LooksProvider>
      </PropertyDefinitionsProvider>
      </HistoryProvider>
      </SidePaneProvider>
      </WritingModeProvider>
    </NavigationProvider>
  )
}
