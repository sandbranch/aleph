// What the phone needs to draw the Template rows a Calendar day draws from no
// block, as the Mac draws them (backlog #1586, docs/plans/calendar-tags.md,
// part 5): the tag each Calendar level gives (Settings › Calendar), the
// Template row each copy was made from (`:TEMPLATE_SOURCE:`), and the
// Template rows a node keeps out (`:TEMPLATE_DELETED:`). With them the phone
// runs the Mac's copying (`../services/template-broadcast.ts`) for a day, as
// `drawnTemplateOf` does, and draws each row it would copy where the copy
// would stand: on a day the snapshot holds, and on one it holds no node for.
//
// Read once a build: the three settings' rows, the copies' sources from the
// writer's model, and one statement for the rows kept out. Nothing is read a
// node at a time.

import type { Database } from 'better-sqlite3'
import { present, type CalendarLevel, type GraphSnapshot, type SnapshotCalendarTags } from '@aleph/shared'
import type { SerializeData } from '@aleph/org'
import { getCalendarTags } from '../services/calendar-tags.js'

/** The Template rows each node keeps out, in the order it took them out. */
const DECLINED = 'SELECT block_id, source_id FROM block_template_declines ORDER BY block_id, created_at, rowid'
const LEVELS: readonly CalendarLevel[] = ['year', 'month', 'day']

/**
 * `snapshot` with the tag each Calendar level gives, each copy's
 * `templateSource` and each node's `templateDeleted`, read from `db`, which
 * the build reads in one transaction, and `data`, the writer's model of it.
 * A level whose tag the snapshot lists no tag for is left out, and so is a
 * Template row it holds no node for: every id it names is a node it holds.
 */
export function withTemplates(db: Database, data: SerializeData, snapshot: GraphSnapshot): GraphSnapshot {
  const held = (id: string): boolean => Object.hasOwn(snapshot.nodes, id)
  const given = getCalendarTags(db)
  const levels: SnapshotCalendarTags = {}
  for (const level of LEVELS) {
    const tag = given[level]
    if (tag !== null && Object.hasOwn(snapshot.tags, tag.name)) levels[level] = tag.name
  }
  if (Object.keys(levels).length > 0) snapshot.calendarTags = levels
  for (const [id, source] of data.templateSources) {
    if (held(id) && held(source)) present(snapshot.nodes[id]).templateSource = source
  }
  for (const [id, source] of db.prepare(DECLINED).raw().all() as Array<[string, string]>) {
    if (!held(id) || !held(source)) continue
    const node = present(snapshot.nodes[id])
    node.templateDeleted = [...(node.templateDeleted ?? []), source]
  }
  return snapshot
}
