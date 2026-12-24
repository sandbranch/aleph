// Rows travel within their pane (backlog #1910).
//
// A row slides to a new place only in a commit where its travel version
// changed: the version is its `layoutDependency`, and motion measures a row
// only when that changes. Two topics move it. The window's own landing of
// child lists moves `ROW_TRAVEL_TOPIC`, which every row reads, since a child
// list can show in every pane at once. A list landed by its own hook (a
// search node's results, a Properties table, References) moves only the
// topic of the pane it sits in, because the rows it moves and the rows it
// pushes are all in that pane. A pane is the page, a side pane's tab, or the
// sidebar's lists.
//
// Why: a keystroke in a value moves its node's Date edited, which reordered a
// search pinned in the sidebar, and its travel drew every row of the page
// again, 305 renders where the keystroke made 161 before.

import { useCallback, useContext } from 'react'
import { flushSync } from 'react-dom'
import { DataVersionContext, ROW_TRAVEL_TOPIC, useTopicVersion } from './DataVersion.js'
import { useOutlinerContext } from './OutlinerContext.js'
import { RowLayoutScope } from '../lib/row-layout-group.js'

/** The pane a row or a list sits in: the sidebar's lists, a side pane's tab by its layout group, or the page. */
function useTravelPane(): string {
  const { sidebar } = useOutlinerContext()
  const layout = useContext(RowLayoutScope)
  return sidebar ? 'sidebar' : (layout.id ?? 'page')
}

/** The travel topic of one pane. */
function paneTravelTopic(pane: string): string {
  return `${ROW_TRAVEL_TOPIC}:${pane}`
}

/**
 * A row's `layoutDependency`: the travels that reach every pane, and its own
 * pane's. Every row of a pane reads the same value, so a row that remounts
 * elsewhere in its pane in a commit that moved nothing (a navigation, a
 * filter) matches the one that left, and its shared `layoutId` doesn't fly it
 * in from there; in a travel commit the leaving copy still holds the value
 * from before, so Tab's morph does. A row of another pane has layout ids of
 * its own (`lib/row-layout-group.ts`), or none in the sidebar.
 */
export function useRowTravel(): number {
  const everywhere = useTopicVersion(ROW_TRAVEL_TOPIC)
  const here = useTopicVersion(paneTravelTopic(useTravelPane()))
  return everywhere + here
}

/**
 * For a list an edit changes outside a bump's lists (a Properties table, a
 * search node's results): `land(update)` applies the list's state update and
 * moves its pane's travel topic in one commit, so its rows, and the rows it
 * pushes, travel as a child list's do, and the rows of the other panes don't
 * draw again. A list that loads, rather than one an edit moved, sets its
 * state plainly and snaps (motion rule 2).
 */
export function useTravelLanding(): (update: () => void) => void {
  const { bump } = useContext(DataVersionContext)
  const topic = paneTravelTopic(useTravelPane())
  return useCallback(
    (update: () => void) => {
      flushSync(() => {
        update()
        bump([topic])
      })
    },
    [bump, topic],
  )
}
