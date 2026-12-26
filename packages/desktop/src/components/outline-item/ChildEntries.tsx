import { Fragment } from 'react'
import type { ReactNode } from 'react'
import type { BlockWithPlacement } from '@aleph/shared'
import type { ViewEntry } from '../../lib/view-rows.js'
import { numbered, useListNumbers } from '../../contexts/RowNumberContext.js'
import type { ListNumbers } from '../../lib/row-number.js'

interface ChildEntriesProps {
  entries: ViewEntry[]
  children: BlockWithPlacement[]
  listedChildren: BlockWithPlacement[]
  firstRun: number | null
  showMore: ReactNode
  numbers: ListNumbers | null
  drawGroup: (group: Extract<ViewEntry, { kind: 'group' }>['group']) => ReactNode
  /** `numbers`: whether the row's list numbers its rows, so the row mounts its number (#2028). */
  drawChild: (
    child: BlockWithPlacement,
    index: number,
    prev: BlockWithPlacement | null | undefined,
    drawn?: BlockWithPlacement[],
    numbers?: boolean,
  ) => ReactNode
}

/** A row's children as its view lays them out: a group's head before its first row (V1, docs/plans/views.md). */
export function ChildEntries({ entries, children, listedChildren, firstRun, showMore, numbers, drawGroup, drawChild }: ChildEntriesProps) {
  const { counts: counted, of: numberOf } = useListNumbers(numbers)
  return entries.map((entry) => {
    if (entry.kind === 'group') {
      return <Fragment key={`group:${entry.group.key}`}>{drawGroup(entry.group)}</Fragment>
    }
    const row =
      listedChildren === children
        ? drawChild(entry.item, entry.index, entry.prev, undefined, counted)
        : drawChild(
            entry.item,
            children.indexOf(entry.item),
            entry.prev !== undefined ? entry.prev : (listedChildren[entry.index - 1] ?? null),
            listedChildren,
            counted,
          )
    const shown = numbered(numberOf(entry.item.placement.id), row, entry.item.block.id)
    return firstRun !== null && entry.index === firstRun - 1 ? (
      <Fragment key={entry.item.block.id}>
        {shown}
        {showMore}
      </Fragment>
    ) : (
      shown
    )
  })
}
