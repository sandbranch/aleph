import { RANK } from '../lib/visible-rows.js'
import { pageDepth } from '../lib/calendar.js'
import { useMemo, useRef, useState } from 'react'
import { useHistory } from '../contexts/HistoryContext.js'
import { HistoryBar } from './HistoryBar.js'
import { AnimatePresence } from 'motion/react'
import { DAYS_BLOCK_ID, LIBRARY_BLOCK_ID, TRAIL_KIND } from '@aleph/shared'
import { usePageBlock } from '../hooks/useBlock.js'
import { useHoistNavigation } from '../hooks/useHoistNavigation.js'
import { BlockPropertiesSection } from './BlockPropertiesSection.js'
import { SearchSetupPanel } from './SearchSetupPanel.js'
import { InverseRelationsSection } from './InverseRelationsSection.js'
import { RelatedSection } from './RelatedSection.js'
import { TrailAgainSection } from './TrailAgainSection.js'
import { LibraryFilterContext, type LibraryFilterState, type LibraryFilterValue } from './LibraryFilter.js'
import { BreadcrumbBar } from './BreadcrumbBar.js'
import { ReferencesSection } from './ReferencesSection.js'
import { OutlinerShell } from './outliner/OutlinerShell.js'
import { OutlinerInner } from './outliner/OutlinerInner.js'
import { HoistTitle } from './outliner/HoistTitle.js'
import { PageCover } from './outliner/PageCover.js'
import { CalendarTitle } from './outliner/CalendarTitle.js'
import { MadeInLine, PageViewCard, PageViewLine, SectionTitle } from './outliner/PageLines.js'
import { DayStream, type DayStreamHandle } from './DayStream.js'
import { DayControls } from './DayControls.js'
import { PageViewOptionsProvider } from '../contexts/PageViewOptions.js'
import { useCalendarContinuous } from '../hooks/useCalendarView.js'
import { useWritingMode } from '../contexts/WritingModeContext.js'
import '../styles/outliner.css'

interface OutlinerProps {
  rootId: string
  initialHoistId?: string | undefined
  initialHoistStack?: string[] | undefined
  /** Where the path starts in `initialHoistStack` (`AppView`'s `pathFrom`). */
  initialPathFrom?: number | undefined
  title?: string | undefined
  /**
   * The continuous calendar's own outliner (VZ2): it stays on the Calendar's
   * list whatever day the view names, and lands the list on that day.
   */
  stream?: boolean | undefined
  /** The day the view names, for the list to land on; null for none. */
  landingDayId?: string | null | undefined
}

// Marquee selection, selection actions, and outliner keyboard shortcuts
// now live in `components/outliner/canvasHooks.ts`. They're invoked by
// `OutlinerShell` so every top-level outline view gets them by default.
export function Outliner({ rootId, initialHoistId, initialHoistStack, initialPathFrom, title, stream = false, landingDayId = null }: OutlinerProps) {
  const dayStreamRef = useRef<DayStreamHandle>(null)
  const { hoistedBlockId, hoistStack, pathFrom, hoist, navigateTo, navigateToDate, navigateAbsolute, hoistFocusedBlock, unhoistOneLevel, refreshHoistPath } = useHoistNavigation({
    rootId, initialHoistId, initialHoistStack, initialPathFrom, stream, dayStreamRef,
  })

  // The Library's filter (O7), All or Orphans, set on its View… panel.
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilterValue>('all')
  const libraryFilterState = useMemo<LibraryFilterState | null>(
    () => (rootId === LIBRARY_BLOCK_ID ? { value: libraryFilter, set: setLibraryFilter } : null),
    [rootId, libraryFilter],
  )

  const isCalendar = rootId === DAYS_BLOCK_ID
  // Whether the hoisted block is a search node — drives the swap of the
  // "block properties" sidebar pane for the search setup panel and the
  // child-list source (computed results vs. stored children, handled
  // inside OutlinerInner).
  const { block: hoistedBlock } = usePageBlock(hoistedBlockId)
  const isSearchKindHoisted = hoistedBlock?.kind === 'search'

  const historyOpen = useHistory().state !== null
  // Writing mode shows the title and the rows and leaves the page's other furniture out (docs/plans/writing-mode.md).
  const writing = useWritingMode().on

  // calendarDepth: 0=root, 1=year, 2=month, 3=day, >3=inside a day block
  const calendarDepth = isCalendar ? pageDepth(hoistedBlockId, hoistStack, rootId) : -1
  // The Calendar's own page in the continuous mode is every day in one list
  // (VZ2, docs/plans/virtualization.md); a past version keeps its pages.
  const { continuous } = useCalendarContinuous()
  const dayStream = isCalendar && calendarDepth === 0 && (stream || continuous) && !historyOpen
  const showCalendarTitle = isCalendar && calendarDepth >= 0 && calendarDepth <= 3 && !dayStream
  const showHoistTitle = hoistedBlockId !== rootId && !showCalendarTitle && !dayStream

  // Whether the page's title offers View…: a section's, a hoisted node's, a
  // day's; a year and a month list the calendar.
  // Whether the page is titled by its node (`HoistTitle`), which takes a cover above it.
  const hoistTitled = title ? hoistedBlockId !== rootId : showHoistTitle
  const pageTakesView = Boolean(title) || (showCalendarTitle ? calendarDepth === 3 : showHoistTitle)

  // Per-view collapse storage key. Each section root (calendar/library/
  // properties and any standalone block view) keeps its own expansion state
  // so a node expanded in one workspace view doesn't appear expanded
  // everywhere. Default is collapsed; the persisted set tracks expanded keys.
  const storageKey = `aleph:outliner-expanded:${rootId}`

  return (
    <LibraryFilterContext.Provider value={libraryFilterState}>
      <PageViewOptionsProvider pageId={hoistedBlockId}>
        <OutlinerShell
          collapseStorageKey={storageKey}
          defaultCollapsed
          hoistedBlockId={hoistedBlockId}
          onHoistFocused={hoistFocusedBlock}
          onUnhoist={unhoistOneLevel}
        >
          {/* A node's page opens with its cover, flush against the title bar's bottom edge, its path under it, directly above the title (your word, 2026-12-16). */}
          {hoistTitled && !writing && <PageCover key={`cover:${hoistedBlockId}`} blockId={hoistedBlockId} />}
          {/* A past page's bar first, above its path (your Inbox, 2026-10-18). */}
          {historyOpen && <HistoryBar />}
          {!writing && (
            <BreadcrumbBar
              hoistStack={hoistStack}
              pathFrom={pathFrom}
              rootId={rootId}
              hoistedBlockId={hoistedBlockId}
              onNavigate={navigateTo}
              days={dayStream}
              trailing={dayStream ? <DayControls stream={dayStreamRef} /> : undefined}
            />
          )}
          {title && hoistedBlockId === rootId ? (
            <SectionTitle title={title} blockId={rootId} />
          ) : title && hoistedBlockId !== rootId ? (
            <AnimatePresence mode="popLayout" initial={false}>
              <HoistTitle key={hoistedBlockId} blockId={hoistedBlockId} ancestorIds={hoistStack} onHoist={hoist} onDeleted={unhoistOneLevel} onRelocated={refreshHoistPath} />
            </AnimatePresence>
          ) : showCalendarTitle ? (
            <CalendarTitle hoistedBlockId={hoistedBlockId} hoistStack={hoistStack} rootId={rootId} onNavigateToDate={navigateToDate} />
          ) : showHoistTitle ? (
            <AnimatePresence mode="popLayout" initial={false}>
              <HoistTitle key={hoistedBlockId} blockId={hoistedBlockId} ancestorIds={hoistStack} onHoist={hoist} onDeleted={unhoistOneLevel} onRelocated={refreshHoistPath} />
            </AnimatePresence>
          ) : null}
          {showHoistTitle && !writing && <MadeInLine blockId={hoistedBlockId} />}
          {/* The page's View options, in line under its title and above its Properties (the answer of 2026-12-09). */}
          {pageTakesView && !writing && <PageViewCard key={hoistedBlockId} blockId={hoistedBlockId} />}
          {hoistedBlockId !== rootId && !writing && (
            <BlockPropertiesSection
              blockId={hoistedBlockId}
              onHoist={hoist}
              ancestorIds={[hoistedBlockId]}
            />
          )}
          {hoistedBlockId !== rootId && isSearchKindHoisted && !writing && (
            // A search node's setup, under its Properties (its tags bind fields
            // as any node's do, 2026-10-11) and above its results.
            <SearchSetupPanel key={hoistedBlockId} blockId={hoistedBlockId} />
          )}
          {/* On a page whose title offers View… (`pageTakesView`). */}
          {pageTakesView && !writing && <PageViewLine blockId={hoistedBlockId} />}
          {dayStream ? (
            <DayStream onHoist={hoist} onNavigateAbsolute={navigateAbsolute} handle={dayStreamRef} landingDayId={landingDayId} />
          ) : (
            <OutlinerInner
              hoistedBlockId={hoistedBlockId}
              hoistStack={hoistStack}
              onHoist={hoist}
              listsCalendar={isCalendar && calendarDepth <= 2}
            />
          )}
          {hoistedBlockId !== rootId && !writing && hoistedBlock?.kind === TRAIL_KIND && (
            // A trail's question asked live, under its rows (TQ3).
            <TrailAgainSection key={`again-${hoistedBlockId}`} trailId={hoistedBlockId} />
          )}
          {hoistedBlockId !== rootId && !writing && (
            // What points at the page's node, by name: below its content,
            // above References, under Relations (your answer of 2026-11-17).
            <InverseRelationsSection blockId={hoistedBlockId} atPage onHoist={hoist} onNavigateAbsolute={navigateAbsolute} />
          )}
          {hoistedBlockId !== rootId && !writing && (
            <ReferencesSection
              key={`refs-${hoistedBlockId}`}
              blockId={hoistedBlockId}
              rank={RANK.referencesAtRoot}
              // The place you came through, which the page already shows; a jump
              // came through none, so References lists every place.
              currentParentId={hoistStack.length > pathFrom ? hoistStack[hoistStack.length - 1] ?? null : null}
              onHoist={hoist}
              onNavigateAbsolute={navigateAbsolute}
            />
          )}
          {hoistedBlockId !== rootId && !writing && (
            // The blocks nearest the page in meaning that nothing ties to it (RB1).
            <RelatedSection key={`related-${hoistedBlockId}`} blockId={hoistedBlockId} onHoist={hoist} onNavigateAbsolute={navigateAbsolute} />
          )}
        </OutlinerShell>
      </PageViewOptionsProvider>
    </LibraryFilterContext.Provider>
  )
}
