import { useCallback } from 'react'
import { generateKeyBetween, type Placement, nowDate } from '@aleph/shared'
import { useDataVersion } from '../contexts/DataVersion.js'
import { localDataService } from '../services/local-data-service.js'
import { recordMovePlacement } from '../services/history/index.js'
import { nameLastDestination, rememberAction } from '../lib/last-action.js'
import { formatBlockLabel } from '../lib/calendar.js'

/**
 * Repeat does a Move to… again (backlog #144): remembers the destination as
 * it was picked, and names it once it is read, for the palette's entry.
 */
export function rememberMoveTo(destinationId: string): void {
  rememberAction({ kind: 'move-to', destinationId, label: '' })
  void localDataService.getBlock(destinationId).then(
    (block) => { nameLastDestination(destinationId, formatBlockLabel(block.content)) },
    () => { /* why: the entry reads "Move to…" without the name. */ },
  )
}

/**
 * `move to…` (O2, [126]): send a row's placement to the end of another
 * block's children, as one undoable step. The main process refuses a
 * destination inside the block itself; the promise rejects with its error.
 */
export function useMoveTo(): (placement: Placement, destinationId: string) => Promise<void> {
  const { bump } = useDataVersion()
  return useCallback(async (placement, destinationId) => {
    const children = await localDataService.getChildren(destinationId)
    const last = children[children.length - 1]?.placement.position ?? null
    const position = generateKeyBetween(last, null)
    await recordMovePlacement(
      placement.id,
      placement.parentId,
      placement.position,
      destinationId,
      position,
    )
    rememberMoveTo(destinationId)
    bump()
  }, [bump])
}

/**
 * Bring back on… (backlog #128): the block placed last on a day, the day made
 * if it has no page yet, as one undoable step. Nothing changes where the
 * block stands on that day already.
 */
export function useBringBackOn(): (blockId: string, year: number, month: number, day: number) => Promise<void> {
  const { bump } = useDataVersion()
  return useCallback(async (blockId, year, month, day) => {
    rememberAction({ kind: 'bring-back', year, month, day })
    const placed = await localDataService.placeOnDay(blockId, year, month, day)
    if (placed !== null) bump()
  }, [bump])
}

/** The days Bring back on… offers: today and every day after it, on this computer's clock. */
export function fromToday(year: number, month: number, day: number): boolean {
  const now = nowDate()
  return new Date(year, month - 1, day) >= new Date(now.getFullYear(), now.getMonth(), now.getDate())
}
