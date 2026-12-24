import { useEffect, useMemo, type CSSProperties } from 'react'
import { CAPTURE_SHADOW_ROOM, DAYS_BLOCK_ID, formatDayLabel, MONTH_NAMES, type BlockWithPlacement, present, nowDate } from '@aleph/shared'
import { NavigationProvider } from './contexts/NavigationContext.js'
import { HistoryProvider } from './contexts/HistoryContext.js'
import { PropertyDefinitionsProvider } from './contexts/PropertyDefinitionsContext.js'
import { LooksProvider } from './contexts/LooksProvider.js'
import { FileNodesProvider } from './contexts/FileNodesContext.js'
import { useOutlinerContext } from './contexts/OutlinerContext.js'
import { ExpansionDepthBoundary } from './contexts/ExpansionDepthContext.js'
import { LinkTints } from './components/LinkTints.js'
import { LinkIcons } from './components/LinkIcons.js'
import { DayYears } from './components/DayYears.js'
import { Icon } from './components/Icon.js'
import { OutlineItem } from './components/OutlineItem.js'
import { OutlinerShell } from './components/outliner/OutlinerShell.js'
import { SectionIcon } from './components/SectionIcon.js'
import { TooltipLayer } from './components/TooltipLayer.js'
import { useDrawnCaret } from './hooks/useDrawnCaret.js'
import { useSelectionAtoms } from './hooks/useSelectionAtoms.js'
import { useCustomShortcuts } from './hooks/useCustomShortcuts.js'
import { useQuickCapture } from './hooks/useQuickCapture.js'
import { onPasteAsClones, onSelectAll, triggerPaste } from './lib/ipc.js'
import type { RowGestures } from './lib/row-gestures.js'
import { Button } from './components/buttons/Button.js'

// Quick capture's window (W2, docs/plans/tabs-and-windows.md): one row, a
// draft until Enter or the Add button lands it at the end of today's day node
// (docs/plans/capture-draft.md), drawn by `OutlineItem` as any row is (rule
// §10), with its tags, mentions, note and task box; the draft's data service
// answers for it. Escape and Cmd+W put the window away and keep the draft;
// the menu's Delete throws it away. It holds one row, so Shift+Enter makes
// none and Backspace on an empty one does nothing. Its menu keeps what the
// row holds and Delete.

export default function CaptureApp() {
  useDrawnCaret()
  useSelectionAtoms()
  useCustomShortcuts()
  // The Edit menu's Select All, whose Cmd+A the menu takes: the focused
  // field's text, the draft's or the tag picker's. The draft is one row, so
  // a second press has nothing wider to take (2026-10-11).
  useEffect(
    () =>
      onSelectAll(() => {
        const active = document.activeElement as HTMLElement | null
        if (active !== null && (active.isContentEditable || active.tagName === 'INPUT')) document.execCommand('selectAll')
      }),
    [],
  )
  // Paste as Clones: the draft is one row and holds none, so a paste, as
  // Cmd+V's; it went to the main window (2026-10-11).
  useEffect(() => onPasteAsClones(() => void triggerPaste()), [])
  return (
    <NavigationProvider logViews={false}>
      <HistoryProvider>
        <PropertyDefinitionsProvider>
          <LooksProvider>
            <FileNodesProvider>
              <LinkTints />
              <LinkIcons />
              <DayYears />
              <CaptureBox />
              <TooltipLayer />
            </FileNodesProvider>
          </LooksProvider>
        </PropertyDefinitionsProvider>
      </HistoryProvider>
    </NavigationProvider>
  )
}

const noop = () => {}
const NO_ANCESTORS: string[] = []

/** The row menu's entries the capture offers: what the row holds, and Delete. */
const CAPTURE_MENU = new Set(['edit-label', 'add-tag', 'note', 'checkbox', 'attach-file', 'delete'])
const captureOffers = (id: string) => CAPTURE_MENU.has(id) || id.startsWith('set-field-')

function CaptureBox() {
  const { row, shown, land, putAway, discard } = useQuickCapture()
  const gestures = useMemo<RowGestures>(
    () => ({
      onEnter: () => land(),
      onEnterEmpty: () => land(),
      onShiftEnter: noop,
      onBackspaceEmpty: noop,
      onBlur: noop,
      onDelete: () => void discard(),
      menuOffers: captureOffers,
      onEditorKeyDown: (e, row) => {
        if (e.key !== 'Escape' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false
        // An open `@`, `#` or `/` menu takes Escape first: the editor closes it.
        if (row.mentionActive || row.tagActive || document.querySelector('.mention-autocomplete') !== null) return false
        e.preventDefault()
        void putAway()
        return true
      },
    }),
    [land, putAway, discard],
  )
  const now = nowDate()
  const day = formatDayLabel(now.getDate(), present(MONTH_NAMES[now.getMonth()]), now.getFullYear())
  return (
    <div className="capture-root" style={{ '--capture-room': `${CAPTURE_SHADOW_ROOM}px` } as CSSProperties}>
      <div className="capture-window">
        <div className="capture-where">
          <SectionIcon section="calendar" />
          <span className="capture-where-today">Today</span>
          <span>{day}</span>
        </div>
        {row !== null && (
          <div className="capture-entry">
            <OutlinerShell collapseStorageKey={null} className="outliner capture-outline">
              <ExpansionDepthBoundary>
                <CaptureRowItem key={row.block.id} row={row} gestures={gestures} shown={shown} />
              </ExpansionDepthBoundary>
            </OutlinerShell>
            <Button
              variant="primary"
              iconOnly
              className="capture-add"
              aria-label="Add to today"
              title="Add to today (Enter)"
              // The row keeps the caret until the capture ends, which saves it.
              onMouseDown={(e) => {
                e.preventDefault()
              }}
              onClick={() => void land()}
            >
              <Icon name="arrow_enter_left" size={20} />
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}

// The draft sits under the calendar, where it lands, with no day of its own
// yet, so none is made to show it. Its ancestors are none: under the Days
// anchor in its chain, it would be drawn as a year.
function CaptureRowItem({ row, gestures, shown }: { row: BlockWithPlacement; gestures: RowGestures; shown: number }) {
  const { requestFocus } = useOutlinerContext()
  // Each time the window comes back to the row, the caret goes back into it.
  useEffect(() => {
    requestFocus(row.block.id)
  }, [row.block.id, requestFocus, shown])
  return (
    <OutlineItem
      item={row}
      parentBlockId={DAYS_BLOCK_ID}
      grandparentBlockId={null}
      siblings={[row]}
      selfIndex={0}
      ancestorIds={NO_ANCESTORS}
      onHoist={noop}
      parentIsCalendarBlock
      rowGestures={gestures}
      decorationOverrides={{ hoistable: false }}
    />
  )
}
