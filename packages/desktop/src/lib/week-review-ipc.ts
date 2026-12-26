// The weekly review's reads from the main process, beside `ipc.ts`
// (docs/plans/weekly-review.md).

import type { ReferenceEntry, WeekList, WeekReview } from '@aleph/shared'
import { invoke } from './ipc.js'

/** The three lists of the week of `week`, a Monday's date, this week for null. */
export async function getWeekReview(week: string | null): Promise<WeekReview> {
  return invoke<WeekReview>('week_review', { week })
}

/** Every row of one tag's group of the week, for its "more". */
export async function getWeekReviewGroup(week: string, list: WeekList, tag: string | null): Promise<ReferenceEntry[]> {
  return invoke<ReferenceEntry[]>('week_review_group', { week, list, tag })
}
