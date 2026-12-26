// The weekly review (docs/plans/weekly-review.md): a week's tasks finished,
// nodes made and pages gone back to. Finished and Made are read from the
// index by the times it keeps, so they hold for any week on every computer;
// Went back to is read from this computer's activity log, which keeps two
// weeks. A week starts on Monday, and its days are the home zone's, so two
// computers agree. Nothing here writes.

import {
  ACTIVITY_RETENTION_DAYS,
  ANCHOR_BLOCK_IDS,
  FORMULA_KIND,
  PROPERTIES_BLOCK_ID,
  TAGS_BLOCK_ID,
  WEEK_NAMED_CAP,
  WEEK_TAG_SHOWN,
  addIsoDays,
  isIsoDate,
  now as clockNow,
  present,
  wallTime,
  dayString,
  weekStartOf,
  zonedInstant,
  type ReferenceEntry,
  type WeekList,
  type WeekReview,
  type WeekTagGroup,
  type WeekVisit,
} from '@aleph/shared'
import { DAYS_BLOCK_ID, FIELDS_KIND, HOME_BLOCK_ID, LIBRARY_BLOCK_ID, OPTIONS_KIND, TEMPLATE_KIND } from '@aleph/org'
import { statement } from '../db/statements.js'
import { readIndexZone } from '../org-file-state.js'
import { CALENDAR_BLOCK_IDS_SQL, isCalendarBlock } from './calendar-blocks.js'
import { AppError, type Ctx } from './context.js'
import { canonicalPlaces } from './holders.js'
import { liveAmong } from './library-filing.js'
import { GRAIN_RADIUS } from './places.js'
import { placementEntries } from './references.js'

const DAY_MS = 24 * 60 * 60 * 1000

/** A day counts for a page open this long on it, and a page counts for this many days. */
const VISIT_MIN_MS = 10_000
const VISIT_MIN_DAYS = 2

/** The rows of every tag's Template, at any depth: the Template's, never your week's. */
const TEMPLATE_ROWS = `tmpl(id) AS (
  SELECT id FROM blocks WHERE kind = '${TEMPLATE_KIND}'
  UNION SELECT p.block_id FROM tmpl CROSS JOIN placements p ON p.parent_id = tmpl.id)`

/** What a tag and a property are set up with: their Fields, their options, a property's rows. */
const SET_UP_ROWS = `config(id) AS (
  SELECT id FROM blocks WHERE kind IN ('${FIELDS_KIND}', '${OPTIONS_KIND}')
  UNION SELECT id FROM property_definitions
  UNION SELECT p.block_id FROM config CROSS JOIN placements p ON p.parent_id = config.id)`

const FILED = `EXISTS (SELECT 1 FROM placements l WHERE l.block_id = b.id AND l.parent_id = '${LIBRARY_BLOCK_ID}')`

const FIRST_TAG = (id: string) => `(SELECT MIN(tag) FROM block_tags WHERE block_id = ${id} AND implied = 0)`

/**
 * The nodes made between `@from` and `@to`, as the list counts them: with
 * text, placed, out of the Trash, and none of what Aleph, a tag, a property
 * or a connected app made. A place made at a grain's reach is one Aleph made
 * from where you were; one you name has a reach of its own.
 */
const MADE = `b.created_at >= @from AND b.created_at < @to
  AND trim(b.content, char(32, 9, 10, 13, 160)) <> ''
  AND b.template_tag IS NULL AND b.template_source_id IS NULL
  AND (b.origin IS NULL OR b.origin NOT LIKE 'mcp %')
  AND (b.geo IS NULL OR b.radius IS NULL OR b.radius NOT IN (${Object.values(GRAIN_RADIUS).join(', ')}))
  AND b.id NOT LIKE '00000000-0000-0000-0000-%'
  AND b.id NOT IN (SELECT block_id FROM trash)
  AND EXISTS (SELECT 1 FROM placements p WHERE p.block_id = b.id)
  AND b.id NOT IN (${CALENDAR_BLOCK_IDS_SQL})
  AND b.id NOT IN (SELECT block_id FROM placements WHERE parent_id IN ('${TAGS_BLOCK_ID}', '${PROPERTIES_BLOCK_ID}'))
  AND b.id NOT IN (SELECT id FROM tmpl)
  AND (b.id NOT IN (SELECT id FROM config) OR ${FILED})
  AND (b.kind IS NOT '${FORMULA_KIND}' OR NOT EXISTS (
    SELECT 1 FROM placements f JOIN placements t ON t.block_id = f.parent_id AND t.parent_id = '${TAGS_BLOCK_ID}' WHERE f.block_id = b.id))`

/** A day, read from its three places up to the Calendar. */
const IS_DAY = (id: string) => `EXISTS (SELECT 1 FROM placements d1
  JOIN placements d2 ON d2.block_id = d1.parent_id
  JOIN placements d3 ON d3.block_id = d2.parent_id
  WHERE d1.block_id = ${id} AND d3.parent_id = '${DAYS_BLOCK_ID}')`

/**
 * A node that stands on its own, which Made names: it has a tag, a page of
 * its own in the Library, or rows under it straight under the Notebook or a day.
 */
const NAMED = `(EXISTS (SELECT 1 FROM block_tags t WHERE t.block_id = b.id AND t.implied = 0)
  OR ${FILED}
  OR (EXISTS (SELECT 1 FROM placements c WHERE c.parent_id = b.id AND c.block_id NOT IN (SELECT block_id FROM trash))
    AND EXISTS (SELECT 1 FROM placements h WHERE h.block_id = b.id AND (h.parent_id = '${HOME_BLOCK_ID}' OR ${IS_DAY('h.parent_id')}))))`

const NAMED_SQL = `WITH RECURSIVE ${TEMPLATE_ROWS}, ${SET_UP_ROWS}
  SELECT b.id AS id, b.created_at AS at, ${FIRST_TAG('b.id')} AS tag
    FROM blocks b INDEXED BY idx_blocks_created_at
   WHERE ${MADE} AND ${NAMED}
   ORDER BY b.created_at, b.id
   LIMIT ${WEEK_NAMED_CAP}`

/**
 * How many the week made, day by day, and how many of each day's it names,
 * all of them counted: `@d1` to `@d6` are the midnights inside the week.
 */
const BY_DAY_SQL = `WITH RECURSIVE ${TEMPLATE_ROWS}, ${SET_UP_ROWS}
  SELECT day, COUNT(*) AS n, SUM(named) AS named FROM (
    SELECT CASE WHEN b.created_at < @d1 THEN 0 WHEN b.created_at < @d2 THEN 1 WHEN b.created_at < @d3 THEN 2
                WHEN b.created_at < @d4 THEN 3 WHEN b.created_at < @d5 THEN 4 WHEN b.created_at < @d6 THEN 5 ELSE 6 END AS day,
           ${NAMED} AS named
      FROM blocks b INDEXED BY idx_blocks_created_at
     WHERE ${MADE})
   GROUP BY day
   ORDER BY day`

/**
 * The tasks done between `@from` and `@to`, and not undone since: by when
 * they were done, or a repeating task's last time, which set its box again.
 * Each once.
 */
const FINISHED_SQL = `WITH RECURSIVE ${TEMPLATE_ROWS}
  SELECT d.id AS id, d.at AS at, ${FIRST_TAG('d.id')} AS tag
    FROM (SELECT id, MAX(at) AS at FROM (
            SELECT id, closed_at AS at FROM blocks WHERE closed_at >= @from AND closed_at < @to AND +task_state = 'done'
            UNION ALL
            SELECT id, last_repeat AS at FROM blocks WHERE last_repeat >= @from AND last_repeat < @to AND +task_state IS NOT NULL)
          GROUP BY id) d
   WHERE d.id NOT IN (SELECT block_id FROM trash)
     AND EXISTS (SELECT 1 FROM placements p WHERE p.block_id = d.id)
     AND d.id NOT IN (SELECT id FROM tmpl)
   ORDER BY d.at, d.id`

/** A node a list holds, in its order, with its first tag. */
interface Listed {
  id: string
  at: number
  tag: string | null
}

/** A week's Monday, its instants and the zone they are read in. */
interface Week {
  zone: string
  week: string
  thisWeek: string
  /** The week's seven midnights and the next Monday's. */
  midnights: number[]
}

/** The week `asked` falls in, this week for null or a week ahead. */
function weekOf(ctx: Ctx, asked: string | null): Week {
  if (asked !== null && !isIsoDate(asked)) throw AppError.invalidInput(`not a date: ${String(asked)}`)
  const zone = readIndexZone(ctx.db)
  const thisWeek = weekStartOf(dayString(wallTime(clockNow(), zone)))
  const wanted = asked === null ? thisWeek : weekStartOf(asked)
  const week = wanted > thisWeek ? thisWeek : wanted
  const [y, m, d] = week.split('-').map(Number) as [number, number, number]
  const midnights = Array.from({ length: 8 }, (_, i) => zonedInstant(y, m, d + i, 0, 0, zone))
  return { zone, week, thisWeek, midnights }
}

/** The week's two instants, as a statement's arguments name them. */
const span = (w: Week) => ({ from: present(w.midnights[0]), to: present(w.midnights[7]) })

function finishedIn(ctx: Ctx, w: Week): Listed[] {
  return statement(ctx.db, FINISHED_SQL).all(span(w)) as Listed[]
}

function namedIn(ctx: Ctx, w: Week): Listed[] {
  return statement(ctx.db, NAMED_SQL).all(span(w)) as Listed[]
}

/** The nodes of `listed` under each tag, the tag with most first, and No tag last. */
function byTag(listed: readonly Listed[]): Array<{ tag: string | null; ids: string[] }> {
  const groups = new Map<string | null, string[]>()
  for (const { id, tag } of listed) {
    const ids = groups.get(tag)
    if (ids === undefined) groups.set(tag, [id])
    else ids.push(id)
  }
  return [...groups]
    .map(([tag, ids]) => ({ tag, ids }))
    .sort((a, b) => Number(a.tag === null) - Number(b.tag === null) || b.ids.length - a.ids.length || (a.tag ?? '').localeCompare(b.tag ?? ''))
}

/** The rows of `ids`, each as a list's entry at its own place, in their order. */
function entriesOf(ctx: Ctx, ids: readonly string[]): ReferenceEntry[] {
  return placementEntries(ctx, canonicalPlaces(ctx, ids))
}

/** Each tag's group with its first rows, all the groups' rows read together. */
function groupsOf(ctx: Ctx, listed: readonly Listed[]): WeekTagGroup[] {
  const groups = byTag(listed)
  const entries = new Map(
    entriesOf(
      ctx,
      groups.flatMap((g) => g.ids.slice(0, WEEK_TAG_SHOWN)),
    ).map((e) => [e.block.id, e]),
  )
  return groups.map(({ tag, ids }) => ({
    tag,
    total: ids.length,
    entries: ids.slice(0, WEEK_TAG_SHOWN).flatMap((id) => entries.get(id) ?? []),
  }))
}

function madeIn(ctx: Ctx, w: Week): WeekReview['made'] {
  const inside = Object.fromEntries([1, 2, 3, 4, 5, 6].map((i) => [`d${i}`, w.midnights[i]]))
  const counted = statement(ctx.db, BY_DAY_SQL).all({ ...span(w), ...inside }) as Array<{ day: number; n: number; named: number }>
  // What Made names is left out of its day's count of rows.
  const days = counted.filter((d) => d.n > d.named).map((d) => ({ date: addIsoDays(w.week, d.day), count: d.n - d.named }))
  return {
    nodes: counted.reduce((sum, d) => sum + d.named, 0),
    rows: days.reduce((sum, d) => sum + d.count, 0),
    groups: groupsOf(ctx, namedIn(ctx, w)),
    days,
  }
}

/**
 * The pages opened on the most days of the week, at least two, each day for
 * ten seconds or more: the most days first, then the most time. The
 * Calendar's own pages and the sections are left out, as in Recent, and so
 * is a page gone since.
 */
function visitsIn(ctx: Ctx, w: Week): WeekReview['visits'] {
  const log = ctx.activity
  if (log?.isRecording() !== true) return { missing: 'off' }
  const { from, to } = span(w)
  if (from < clockNow() - ACTIVITY_RETENTION_DAYS * DAY_MS) return { missing: 'old' }
  const seen = log
    .visits(from, to, w.zone)
    .map(({ page, days }) => {
      const open = days.filter((d) => d.ms >= VISIT_MIN_MS)
      return { page, days: open.length, ms: open.reduce((sum, d) => sum + d.ms, 0) }
    })
    .filter((p) => p.days >= VISIT_MIN_DAYS && !ANCHOR_BLOCK_IDS.has(p.page) && !isCalendarBlock(ctx.db, p.page))
    .sort((a, b) => b.days - a.days || b.ms - a.ms || a.page.localeCompare(b.page))
  const live = liveAmong(
    ctx.db,
    seen.map((p) => p.page),
  )
  const counted = seen.filter((p) => live.has(p.page)).slice(0, WEEK_NAMED_CAP)
  const entries = new Map(
    entriesOf(
      ctx,
      counted.map((p) => p.page),
    ).map((e) => [e.block.id, e]),
  )
  const pages = counted.flatMap((p): WeekVisit[] => {
    const entry = entries.get(p.page)
    return entry === undefined ? [] : [{ entry, days: p.days }]
  })
  return { missing: null, pages }
}

/** A week's three lists, this week's for null. */
export function weekReview(ctx: Ctx, asked: string | null): WeekReview {
  const w = weekOf(ctx, asked)
  const finished = finishedIn(ctx, w)
  return {
    week: w.week,
    thisWeek: w.thisWeek,
    finished: { total: finished.length, groups: groupsOf(ctx, finished) },
    made: madeIn(ctx, w),
    visits: visitsIn(ctx, w),
  }
}

/** Every row of one tag's group, for its "more": `WEEK_NAMED_CAP` at most. */
export function weekReviewGroup(ctx: Ctx, asked: string, list: WeekList, tag: string | null): ReferenceEntry[] {
  const w = weekOf(ctx, asked)
  const listed = list === 'finished' ? finishedIn(ctx, w) : namedIn(ctx, w)
  return entriesOf(
    ctx,
    byTag(listed)
      .find((g) => g.tag === tag)
      ?.ids.slice(0, WEEK_NAMED_CAP) ?? [],
  )
}
