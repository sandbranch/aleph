import { useCallback, useEffect, useId, useRef } from 'react'
import { displayTagName, generateKeyBetween, isLongWriteCancelled } from '@aleph/shared'
import { useDataVersion } from '../contexts/DataVersion.js'
import { useOutlinerContext } from '../contexts/OutlinerContext.js'
import { useSelectionContext } from '../contexts/SelectionContext.js'
import { useProvideActions } from '../lib/action-registry.js'
import { effectiveKeys, eventMatches, isRecordingKeys } from '../lib/keymap.js'
import { forgetLastAction, lastAction, repeatName, type LastAction } from '../lib/last-action.js'
import { ringRowBell } from '../lib/row-bell.js'
import { topMostSelected } from '../lib/selection-rows.js'
import type { KnownRow, RowsModel } from '../lib/visible-rows.js'
import { historyStore, recordMovePlacement } from '../services/history/index.js'
import { localDataService } from '../services/local-data-service.js'
import { setFieldOnBlocks } from './useSetField.js'

/**
 * Repeat (backlog #144, docs/plans/repeat-last-action.md): one key does the
 * last tag added or taken off, Move to…, Bring back on… or property set again, on the row
 * with the caret or on a selection of two or more rows, as one undo step.
 *
 * A property set to a value (part 2) goes through the rows toolbar's write
 * (#112, part 3, `setFieldOnBlocks`): a row that lacks the property is
 * skipped, and a toast says how many rows changed.
 *
 * Mounted by each outline's shell, which owns the selection and the rows.
 */
export function useRepeatLast(containerRef: React.RefObject<HTMLDivElement>): void {
  const { rows } = useOutlinerContext()
  const { selectedIds, clear } = useSelectionContext()
  const { bump } = useDataVersion()
  const latest = useRef({ rows, selectedIds, clear, bump })
  latest.current = { rows, selectedIds, clear, bump }

  const repeat = useCallback(() => {
    const { rows: model, selectedIds: selected, clear: clearSelection, bump: refresh } = latest.current
    void repeatLast(model, selected, clearSelection, refresh)
  }, [])

  // Whether this outline is where the press or the palette's entry lands: the
  // caret is in it, or rows of it are selected with the caret nowhere.
  const holdsFocus = useCallback((): boolean => {
    const active = document.activeElement
    const container = containerRef.current
    if (container === null) return false
    if (active !== null && container.contains(active)) return true
    return latest.current.selectedIds.size > 0 && (active === null || active === document.body)
  }, [containerRef])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const keys = effectiveKeys('row.repeat')
      if (keys === undefined || isRecordingKeys() || !eventMatches(keys, e)) return
      const active = document.activeElement
      // Real form fields keep their keys.
      if (active !== null && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return
      if (!holdsFocus()) return
      e.preventDefault()
      repeat()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [holdsFocus, repeat])

  const offer = useId()
  useProvideActions(`repeat:${offer}`, () => {
    const last = lastAction()
    if (last === null || !holdsFocus()) return []
    return [{ id: 'row.repeat', name: repeatName(last), group: 'Row' as const, run: repeat }]
  })
}

async function repeatLast(model: RowsModel, selected: ReadonlySet<string>, clear: (end: 'acted') => void, bump: () => void): Promise<void> {
  const action = lastAction()
  const caret = model.rowAt(document.activeElement)
  const many = selected.size >= 2
  const chosen: KnownRow[] = many ? model.known().filter((r) => selected.has(r.key)) : caret === null ? [] : [caret]
  // Nothing remembered, or no row to act on: heard and refused, on the row it would have changed.
  const bell = () => {
    ringRowBell((caret ?? chosen.find((r) => r.el !== null))?.el ?? chosen[0]?.el ?? model.visible()[0]?.el)
  }
  if (action === null || chosen.length === 0) {
    bell()
    return
  }
  const changed = await repeatOn(action, chosen, many ? topMostSelected(model, selected) : chosen)
  if (changed === null) forgetLastAction()
  else if (changed > 0) {
    bump()
    if (many && action.kind === 'move-to') clear('acted')
  }
  if (changed === null || changed === 0) bell()
}

/**
 * Does `action` on the rows, as one undo step. Resolves to how many rows
 * changed, or null when the tag or node it names is gone since.
 */
async function repeatOn(action: LastAction, rows: readonly KnownRow[], placed: readonly KnownRow[]): Promise<number | null> {
  const blockIds = [...new Set(rows.flatMap((r) => (r.blockId === null ? [] : [r.blockId])))]
  // A row that stands in a list of its own, and can leave it: a value row, a day and its like stay.
  const places = placed.filter((r) => r.placementId !== null && r.parentBlockId !== null && r.blockId !== null && r.propertyValueId === null && !r.placeFixed)
  switch (action.kind) {
    case 'tag':
    case 'untag': {
      const { tag } = action
      if (!(await localDataService.searchTags(displayTagName(tag))).includes(tag)) return null
      // One call either way, as Add tag and Remove tag on the rows' toolbar make it (#112).
      if (action.kind === 'tag') {
        const tagged = await historyStore.batch('repeat-tag', () => localDataService.addTagToBlocks(tag, blockIds), blockIds[0] ?? null)
        return tagged.length
      }
      const carriers = (await localDataService.selectionFacts(blockIds)).tags.find((t) => t.tag === tag)?.blockIds ?? []
      if (carriers.length === 0) return 0
      await historyStore.batch('repeat-untag', () => localDataService.removeTagFromBlocks(tag, carriers), carriers[0] ?? null)
      return carriers.length
    }
    // A property set to the same value, through the toolbar's one path; a
    // row without the property is skipped, and the toast counts the rest.
    case 'field': {
      const { kind: _kind, ...set } = action
      try {
        return (await setFieldOnBlocks(blockIds, set)).rows.length
      } catch (err) {
        if (isLongWriteCancelled(err)) return 0
        return null // why: the property was deleted since, so the repeat forgets it.
      }
    }
    case 'move-to': {
      const { destinationId } = action
      if (!(await localDataService.existingBlocks([destinationId])).includes(destinationId)) return null
      const moving = places.filter((r) => r.parentBlockId !== destinationId && r.blockId !== destinationId)
      return historyStore.batch(
        'repeat-move-to',
        async () => {
          let changed = 0
          for (const row of moving) {
            const parentId = row.parentBlockId ?? ''
            const own = (await localDataService.getChildren(parentId)).find((c) => c.placement.id === row.placementId)
            if (own === undefined) continue
            const kids = await localDataService.getChildren(destinationId)
            const position = generateKeyBetween(kids[kids.length - 1]?.placement.position ?? null, null)
            try {
              await recordMovePlacement(own.placement.id, parentId, own.placement.position, destinationId, position)
              changed++
            } catch (err) {
              // why: the main process refuses a destination inside the row itself; that row stays.
              console.error('repeat: move to… refused', err)
            }
          }
          return changed
        },
        moving[0]?.blockId ?? null,
      )
    }
    case 'bring-back': {
      const ids = [...new Set(places.flatMap((r) => (r.blockId === null ? [] : [r.blockId])))]
      return historyStore.batch(
        'repeat-bring-back',
        async () => {
          let changed = 0
          for (const id of ids) {
            if ((await localDataService.placeOnDay(id, action.year, action.month, action.day)) !== null) changed++
          }
          return changed
        },
        ids[0] ?? null,
      )
    }
  }
}
