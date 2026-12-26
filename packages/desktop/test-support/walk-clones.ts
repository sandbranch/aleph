// The writer's walk's clone (`writer-workspace.ts`), as the app makes one
// (backlog #1944): moved out of the walk's file, which stands at its limit of
// lines.

import type { Ctx } from '../electron/main/services/context.js'
import { isCalendarBlock } from '../electron/main/services/calendar-blocks.js'
import { createPlacement } from '../electron/main/services/placement-edits.js'

/**
 * `id` cloned under `parent` at `position`, unless it is a year, a month or
 * a day. The app clones none of those: `convertToClone` refuses a date, a
 * copy of a year or a month is refused and a day's is its date link, and a
 * calendar row takes no drag. The walk cloned a month under a row that then
 * went to the Trash, a shape no gesture makes. The walk picks both blocks
 * before this is asked, so a seed's numbers fall as they did.
 */
export function cloneAsTheAppDoes(ctx: Ctx, id: string, parent: string, position: string): void {
  if (!isCalendarBlock(ctx.db, id)) createPlacement(ctx, id, parent, position)
}
