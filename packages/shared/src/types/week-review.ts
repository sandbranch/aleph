// The weekly review (docs/plans/weekly-review.md): what a week's three lists
// hold. It is read from the index and the activity log, and writes nothing.

import type { ReferenceEntry } from './block.js'

/** How many rows a tag shows before "5 more" asks for the rest. */
export const WEEK_TAG_SHOWN = 5
/** The most nodes Made names, and the most rows one tag's "more" brings. */
export const WEEK_NAMED_CAP = 500

/** The two lists grouped by tag. */
export type WeekList = 'finished' | 'made'

/** A list's nodes under one tag: its first tag, the one the Graph colours it by; null for none. */
export interface WeekTagGroup {
  tag: string | null
  /** How many of the list's nodes are under the tag. */
  total: number
  /** The first of them, `WEEK_TAG_SHOWN` at most. */
  entries: ReferenceEntry[]
}

/** The rows with text made on one day that the list counts and doesn't name. */
export interface WeekDayCount {
  /** `YYYY-MM-DD`, in the home zone. */
  date: string
  count: number
}

/** A page opened on several days of the week. */
export interface WeekVisit {
  entry: ReferenceEntry
  days: number
}

/** Why Went back to can't answer: Record activity is off, or the week is older than the log keeps. */
export type WeekVisitsMissing = 'off' | 'old'

export interface WeekReview {
  /** The week's Monday, `YYYY-MM-DD`, in the home zone. */
  week: string
  /** This week's Monday, past which there is no week to show. */
  thisWeek: string
  finished: { total: number; groups: WeekTagGroup[] }
  made: {
    /** The nodes named, all of them counted: `groups` holds the first `WEEK_NAMED_CAP` of them. */
    nodes: number
    /** The rows counted by day. */
    rows: number
    groups: WeekTagGroup[]
    /** The days with a row counted, the earliest first. */
    days: WeekDayCount[]
  }
  visits: { missing: WeekVisitsMissing } | { missing: null; pages: WeekVisit[] }
}
