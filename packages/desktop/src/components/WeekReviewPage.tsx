import { useCallback, useState } from 'react'
import {
  ACTIVITY_RETENTION_DAYS,
  DAY_NAMES,
  MONTH_NAMES,
  WEEK_NAMED_CAP,
  WEEK_TAG_SHOWN,
  addIsoDays,
  nowDate,
  type ReferenceEntry,
  type WeekDayCount,
  type WeekList,
  type WeekReview,
  type WeekTagGroup,
  type WeekVisit,
} from '@aleph/shared'
import { seenPathFrom, useNavigationContext } from '../contexts/NavigationContext.js'
import { useHoldReveal } from '../contexts/RevealGate.js'
import { useRowList } from '../contexts/RowsModelContext.js'
import { ExpansionDepthBoundary } from '../contexts/ExpansionDepthContext.js'
import { useOpenDay, useWeekReview, useWeekReviewGroup } from '../hooks/useWeekReview.js'
import { useRememberedState } from '../hooks/useRememberedState.js'
import { usePrefetchPage } from '../hooks/usePrefetchPage.js'
import { openSettingsAt } from '../lib/open-settings.js'
import { SETTINGS } from '../lib/settings-catalog.js'
import { RANK } from '../lib/visible-rows.js'
import { OutlinerShell } from './outliner/OutlinerShell.js'
import { ListedBlockEntry } from './ListedBlockEntry.js'
import { CollapsibleBody } from './CollapsibleBody.js'
import { ShowMoreRows } from './ShowMoreRows.js'
import { EmptyState } from './EmptyState.js'
import { Button } from './buttons/Button.js'
import { Icon } from './Icon.js'
import '../styles/outliner.css'

// The weekly review (docs/plans/weekly-review.md): a week's tasks finished,
// nodes made and pages gone back to, each name the node's own row. Arrows go
// to the week before and after. It writes nothing of its own.

/** The three lists, in their order on the page: what ranks their rows. */
const FINISHED = RANK.children
const MADE = RANK.children + 1
const VISITED = RANK.children + 2

type Hoist = (blockId: string, ancestorIds: string[], fullPath?: string[]) => void
type Absolute = (blockId: string, fullPath: string[]) => void

interface Gestures {
  onHoist: Hoist
  onNavigateAbsolute: Absolute
}

const entryKey = (entry: ReferenceEntry) => entry.placement.id

const counted = (n: number, one: string) => `${n.toLocaleString('en')} ${n === 1 ? one : `${one}s`}`

/** "This week", or "Week of 14 December", with its year when it isn't this one. */
function weekTitle({ week, thisWeek }: WeekReview): string {
  if (week === thisWeek) return 'This week'
  const [y, m, d] = week.split('-').map(Number) as [number, number, number]
  const name = `Week of ${d} ${String(MONTH_NAMES[m - 1])}`
  return y === nowDate().getFullYear() ? name : `${name} ${y}`
}

/** The page of a week, `week` its Monday, this week for null. */
export function WeekReviewPage({ week }: { week: string | null }) {
  const review = useWeekReview(week)
  // The view's cross-fade waits for the one read, so the page draws whole.
  useHoldReveal(review === null)
  const gestures = useReviewGestures()
  return (
    <div className="week-review">
      <WeekHeader review={review} />
      {review !== null && (
        <OutlinerShell
          collapseStorageKey="aleph:outliner-expanded:week-review"
          defaultCollapsed
          onHoistFocused={gestures.openFocused}
          onUnhoist={gestures.back}
          className="outliner week-review-lists"
        >
          <ExpansionDepthBoundary>
            <WeekLists key={review.week} review={review} {...gestures} />
          </ExpansionDepthBoundary>
        </OutlinerShell>
      )}
    </div>
  )
}

/** How a row of the review opens: its bullet, a crumb, Cmd+. and Cmd+Shift+. . */
function useReviewGestures() {
  const { navigateToBlock, jumpToBlock, navigateBack } = useNavigationContext()
  const prefetchPage = usePrefetchPage()
  const onNavigateAbsolute = useCallback<Absolute>(
    (blockId, path) => {
      navigateToBlock(blockId, path, seenPathFrom(path), 'reference')
    },
    [navigateToBlock],
  )
  const onHoist = useCallback<Hoist>(
    (blockId, ancestorIds, fullPath) => {
      const path = fullPath ?? ancestorIds
      if (path.length === 0) {
        void jumpToBlock(blockId, 'link')
        return
      }
      void prefetchPage(blockId).then(() => {
        onNavigateAbsolute(blockId, path)
      })
    },
    [jumpToBlock, prefetchPage, onNavigateAbsolute],
  )
  const openFocused = useCallback(
    (blockId: string) => {
      void jumpToBlock(blockId, 'link')
    },
    [jumpToBlock],
  )
  const back = useCallback(() => {
    navigateBack()
    return true
  }, [navigateBack])
  return { onHoist, onNavigateAbsolute, openFocused, back }
}

function WeekHeader({ review }: { review: WeekReview | null }) {
  const { navigateToReview } = useNavigationContext()
  return (
    <div className="week-review-header">
      {/* A no-break space holds the line while the week is read. */}
      <div className="section-title">{review === null ? '\u00a0' : weekTitle(review)}</div>
      <div className="week-review-arrows">
        <Button
          variant="ghost"
          size="chrome"
          iconOnly
          aria-label="Week before"
          title="Week before"
          disabled={review === null}
          onClick={() => {
            if (review !== null) navigateToReview(addIsoDays(review.week, -7))
          }}
        >
          <Icon name="chevron_left" size={16} />
        </Button>
        <Button
          variant="ghost"
          size="chrome"
          iconOnly
          aria-label="Week after"
          title="Week after"
          disabled={review === null || review.week >= review.thisWeek}
          onClick={() => {
            if (review !== null) navigateToReview(addIsoDays(review.week, 7))
          }}
        >
          <Icon name="chevron_right" size={16} />
        </Button>
      </div>
    </div>
  )
}

/** Whether all three lists have nothing to show, and nothing to say why. */
function isEmpty({ finished, made, visits }: WeekReview): boolean {
  return finished.total === 0 && made.nodes === 0 && made.rows === 0 && visits.missing === null && visits.pages.length === 0
}

function WeekLists({ review, ...gestures }: { review: WeekReview } & Gestures) {
  if (isEmpty(review)) {
    return <EmptyState className="week-review-empty">Nothing was finished, made or gone back to in this week.</EmptyState>
  }
  return (
    <>
      <Finished review={review} {...gestures} />
      <Made review={review} {...gestures} />
      <WentBack review={review} {...gestures} />
    </>
  )
}

function Heading({ name, count }: { name: string; count?: string | undefined }) {
  return (
    <h2 className="week-review-heading">
      {name}
      {count !== undefined && <span className="week-review-count">{count}</span>}
    </h2>
  )
}

function Finished({ review, ...gestures }: { review: WeekReview } & Gestures) {
  const { total, groups } = review.finished
  return (
    <section className="week-review-list" aria-label="Finished">
      <Heading name="Finished" count={total > 0 ? total.toLocaleString('en') : undefined} />
      {total === 0 && (
        <EmptyState size="list" className="week-review-none">
          No task was finished.
        </EmptyState>
      )}
      <TagGroups week={review.week} list="finished" rank={FINISHED} groups={groups} {...gestures} />
    </section>
  )
}

/** "23 nodes, and 140 rows", either half alone when the other is none. */
function madeCount(nodes: number, rows: number): string | undefined {
  if (nodes > 0 && rows > 0) return `${counted(nodes, 'node')}, and ${counted(rows, 'row')}`
  if (nodes > 0) return counted(nodes, 'node')
  return rows > 0 ? counted(rows, 'row') : undefined
}

function Made({ review, ...gestures }: { review: WeekReview } & Gestures) {
  const { nodes, rows, groups, days } = review.made
  const named = groups.reduce((sum, g) => sum + g.total, 0)
  return (
    <section className="week-review-list" aria-label="Made">
      <Heading name="Made" count={madeCount(nodes, rows)} />
      {nodes === 0 && rows === 0 && (
        <EmptyState size="list" className="week-review-none">
          Nothing was made.
        </EmptyState>
      )}
      <TagGroups week={review.week} list="made" rank={MADE} groups={groups} {...gestures} />
      {nodes > named && <div className="week-review-capped">The first {named.toLocaleString('en')} nodes are named.</div>}
      {days.length > 0 && <RowsByDay days={days} />}
    </section>
  )
}

/** The rows counted and not named, day by day, each day a link to its page. */
function RowsByDay({ days }: { days: WeekDayCount[] }) {
  const open = useOpenDay()
  return (
    <div className="week-review-days">
      <span className="week-review-days-label">Rows by day</span>
      {days.map(({ date, count }) => {
        const [y, m, d] = date.split('-').map(Number) as [number, number, number]
        const weekday = String(DAY_NAMES[new Date(y, m - 1, d).getDay()])
        const name = `${weekday}, ${d} ${String(MONTH_NAMES[m - 1])}: ${counted(count, 'row')}`
        return (
          <Button
            key={date}
            variant="text"
            className="week-review-day"
            aria-label={name}
            title={name}
            onClick={() => {
              open(date)
            }}
          >
            {weekday.slice(0, 3)} {count.toLocaleString('en')}
          </Button>
        )
      })}
    </div>
  )
}

function TagGroups({ week, list, rank, groups, ...gestures }: { week: string; list: WeekList; rank: number; groups: WeekTagGroup[] } & Gestures) {
  return (
    <>
      {groups.map((group, index) => (
        <TagGroup key={group.tag ?? ''} week={week} list={list} rank={rank} index={index} group={group} {...gestures} />
      ))}
    </>
  )
}

/** A tag's rows: the first five, and "5 more" for the rest, which grow in under them. */
function TagGroup({
  week,
  list,
  rank,
  index,
  group,
  onHoist,
  onNavigateAbsolute,
}: {
  week: string
  list: WeekList
  rank: number
  index: number
  group: WeekTagGroup
} & Gestures) {
  const key = `week-review:${week}:${list}:${group.tag ?? ''}`
  const [expanded, setExpanded] = useRememberedState(key, false)
  // Open already as the page mounts (a return to it), the rest are there with the page, with no growth.
  const [openAtMount] = useState(expanded)
  const all = useWeekReviewGroup(week, list, group.tag, expanded)
  useHoldReveal(openAtMount && all === null)
  const first = group.entries
  const shown = new Set(first.map(entryKey))
  const rest = expanded && all !== null ? all.filter((e) => !shown.has(entryKey(e))) : []
  const rows = [...first, ...rest]
  useRowList([rank, index], rows.map(entryKey))
  const row = (entry: ReferenceEntry, i: number) => (
    <ListedBlockEntry
      key={entryKey(entry)}
      entry={entry}
      siblings={rows}
      selfIndex={i}
      onHoist={onHoist}
      onNavigateAbsolute={onNavigateAbsolute}
      showBreadcrumb={false}
    />
  )
  const hidden = group.total - first.length
  const restRows = rest.map((entry, i) => row(entry, first.length + i))
  return (
    <div className="week-review-group">
      <div className="view-group-label">{group.tag === null ? 'No tag' : `#${group.tag}`}</div>
      {first.map(row)}
      {openAtMount ? (
        restRows
      ) : (
        <CollapsibleBody open={rest.length > 0} className="week-review-rest">
          {restRows}
        </CollapsibleBody>
      )}
      {!expanded && hidden > 0 && group.entries.length >= WEEK_TAG_SHOWN && (
        <ShowMoreRows
          stopKey={key}
          count={hidden}
          label={`${hidden.toLocaleString('en')} more`}
          onShow={() => {
            setExpanded(true)
          }}
        />
      )}
      {/* "More" reads no further than the cap, which a long week of tasks passes. */}
      {expanded && list === 'finished' && group.total > WEEK_NAMED_CAP && (
        <div className="week-review-capped">The first {WEEK_NAMED_CAP.toLocaleString('en')} are shown.</div>
      )}
    </div>
  )
}

function WentBack({ review, ...gestures }: { review: WeekReview } & Gestures) {
  const { visits } = review
  return (
    <section className="week-review-list" aria-label="Went back to">
      <Heading name="Went back to" />
      {visits.missing === 'off' && (
        <EmptyState
          size="list"
          className="week-review-none"
          action={
            <Button
              variant="text"
              onClick={() => {
                openSettingsAt('storage', SETTINGS.recordActivity.id)
              }}
            >
              Turn it on in Settings…
            </Button>
          }
        >
          Record activity is off on this computer.
        </EmptyState>
      )}
      {visits.missing === 'old' && (
        <EmptyState size="list" className="week-review-none">
          This week is older than the {ACTIVITY_RETENTION_DAYS} days the activity log keeps on this computer.
        </EmptyState>
      )}
      {visits.missing === null && visits.pages.length === 0 && (
        <EmptyState size="list" className="week-review-none">
          No page was opened on two different days on this computer.
        </EmptyState>
      )}
      {visits.missing === null && <Visits pages={visits.pages} {...gestures} />}
    </section>
  )
}

function Visits({ pages, onHoist, onNavigateAbsolute }: { pages: WeekVisit[] } & Gestures) {
  const entries = pages.map((p) => p.entry)
  useRowList([VISITED, 0], entries.map(entryKey))
  return (
    <>
      {pages.map((page, i) => (
        <ListedBlockEntry
          key={entryKey(page.entry)}
          entry={page.entry}
          siblings={entries}
          selfIndex={i}
          onHoist={onHoist}
          onNavigateAbsolute={onNavigateAbsolute}
          showBreadcrumb={false}
          note={`on ${page.days} days`}
        />
      ))}
    </>
  )
}
