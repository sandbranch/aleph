import { MONTH_NAMES, formatDayLabel, labelOf, type BlockWithPlacement, present, nowDate } from '@aleph/shared'
import { formatBlockLabel } from './calendar.js'
import { parseNaturalDate } from './natural-dates.js'
import { firstActive } from './near-rows.js'

/**
 * A row of the @ menu: a result, and the label its link takes. A date typed
 * in words is a row with no result: picking it links its day, made when it
 * has none yet (docs/plans/datetime.md, DT2).
 */
export interface MentionRow {
  result: BlockWithPlacement | null
  label: string
  /** For a row of one of the node's other names: its main name, shown beside it. */
  mainName?: string
  /** The day a date row links, made when picked. */
  day?: { y: number; m: number; d: number }
  /**
   * A date row's name in the menu: its label, with the year for a day of
   * another year, as the link shows it on screen.
   */
  shown?: string
}

/**
 * The row the @ menu starts on: the first found as typed. When every row
 * was found by what was typed may have meant (a typo, a word inside
 * another, S5), none: Enter then creates what was typed, as with no row,
 * and ↓ reaches them (your answer of 2026-10-27).
 */
export function firstMentionRow(rows: readonly MentionRow[]): number {
  return firstActive(rows.map((row) => ({ near: row.result?.near !== undefined })))
}

/**
 * The @ menu's rows: each result's own, labelled with its title (`labelOf`, the
 * one rule: a formula by its name, or its text after the `=`), then one per
 * other name the query matched where its own name didn't, whose link takes
 * that name (docs/plans/other-names.md). A query that is a date in words ("next
 * friday", "amanhã") puts that day first. The results hold no calendar days
 * (docs/plans/datetree-names.md): the date row links its day, made when it
 * has none yet.
 */
export function mentionRows(results: readonly BlockWithPlacement[], query: string | null = null, now = nowDate()): MentionRow[] {
  const rows: MentionRow[] = []
  for (const result of results) {
    const label = labelOf(result.block.content, result.block.kind, (text) => formatBlockLabel(text, result.ancestors)) || result.block.id.slice(0, 8)
    rows.push({ result, label })
    for (const name of result.matchedNames ?? []) rows.push({ result, label: name, mainName: label })
  }
  const date = query === null ? null : parseNaturalDate(query, now)
  if (date === null) return rows
  const { y, m, d } = date.start
  // The link's label names no year: the link draws it on screen for a day
  // of another year (lib/day-years.ts), and a label naming it too showed it
  // twice (backlog #1514). The menu names it, as the link will show it.
  const month = present(MONTH_NAMES[m - 1])
  const label = formatDayLabel(d, month, y, 'never')
  return [{ result: null, label, day: { y, m, d }, shown: formatDayLabel(d, month, y) }, ...rows]
}
