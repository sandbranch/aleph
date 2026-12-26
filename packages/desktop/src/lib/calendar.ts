// ---------------------------------------------------------------------------
// Calendar formatting helpers — shared across Outliner, OutlineItem, and the
// references / breadcrumb components.
// ---------------------------------------------------------------------------

import { DAYS_BLOCK_ID, TAGS_BLOCK_ID, calendarLabel, dateBlockLabel, displayTagName, readDayHeading, type AncestorEntry, type CalendarLevel, type DayYear } from '@aleph/shared'
import { contentToPlainText } from './render-links.js'

// The day's name is `@aleph/shared`'s, so the main process names it the same.
export { MONTH_NAMES } from '@aleph/shared'

/** The calendar level `depth` levels under Calendar: 1 a year, 2 a month, 3 a day. */
export function calendarLevelAt(depth: number): CalendarLevel | null {
  return depth === 1 ? 'year' : depth === 2 ? 'month' : depth === 3 ? 'day' : null
}

/**
 * How deep the page `hoistedBlockId` sits under its view's root: 0 the root's
 * own page, and in the Calendar 1 a year, 2 a month, 3 a day, and more inside
 * a day. `hoistStack` holds the nodes above the page, the root among them or not.
 */
export function pageDepth(hoistedBlockId: string, hoistStack: readonly string[], rootId: string): number {
  return hoistedBlockId === rootId ? 0 : hoistStack.filter((id) => id !== rootId).length + 1
}

/** A row's calendar level, from where it sits. `ancestors` run root → parent. */
function calendarLevelOf(ancestors: readonly AncestorEntry[]): CalendarLevel | null {
  const days = ancestors.findIndex((a) => a.blockId === DAYS_BLOCK_ID)
  return days === -1 ? null : calendarLevelAt(ancestors.length - days)
}

/** A day's heading as a local date, or null when it names none. */
export function dayHeadingDate(content: string): Date | null {
  const day = readDayHeading(content)
  return day === null ? null : new Date(day.y, day.m - 1, day.d)
}

// Unified label formatter: a calendar row renders in Aleph's own form
// ("2026", "September", "Friday, 8 May") when the ancestor chain places it
// under Calendar; everything else falls back to the canonical plain-text
// content. This is the helper to reach for from surfaces that today still
// show raw content (autocomplete results, search results, sidebar pinned
// tree) instead of the formatted form. Returns "" only for empty content —
// callers can decide how to render the empty case (e.g. "(untitled)").
// `withYear` 'never' for a link's label: the link draws a day's year after
// it (lib/day-years.ts).
export function formatBlockLabel(content: string, ancestors: AncestorEntry[] = [], withYear: DayYear = 'other-years'): string {
  // A tag's block, directly under the Tags anchor: its name, with spaces.
  if (ancestors[ancestors.length - 1]?.blockId === TAGS_BLOCK_ID) return displayTagName(content)
  const level = calendarLevelOf(ancestors)
  // A Date value's own block (DT1) reads as the cell shows it.
  return (level === null ? null : calendarLabel(level, content, withYear)) ?? dateBlockLabel(content) ?? contentToPlainText(content)
}
