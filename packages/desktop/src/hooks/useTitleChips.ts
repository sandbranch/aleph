// The chips in a page's title, pressed as in a row (backlog #1794): a web
// link's pill through `useWebLinkPill`, and a file's chip here. A file's press
// selects it, a double press renames the file, and Backspace takes it out in
// two steps. What differs from a row is where an image shows: a title has no
// place under it for a figure, so a press opens the image large over the
// window (the user's answer, 2026-12-24). Any other file opens in its own app.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, RefObject } from 'react'
import { figureKindOf } from '@aleph/shared'
import { beginChipRename } from '../lib/chip-rename.js'
import { setCursorBesideChip } from '../lib/editor-dom.js'
import { localDataService } from '../services/local-data-service.js'
import { removeChip, useWebLinkPill } from './useWebLinkPill.js'

/** A double press renames, so a single one waits this long before it opens, as in a row. */
const DOUBLE_PRESS_MS = 250

const fileChipAt = (target: EventTarget) => (target instanceof Element ? target.closest<HTMLElement>('.file-chip[data-file-path]') : null)

export function useTitleChips({ divRef, blockId, readOnly }: { divRef: RefObject<HTMLElement | null>; blockId: string; readOnly: boolean }) {
  // The image shown large, and its chip, which takes the selection back after.
  const [image, setImage] = useState<{ path: string; label: string; chip: HTMLElement } | null>(null)
  const waiting = useRef<{ chip: HTMLElement; timer: ReturnType<typeof setTimeout> } | null>(null)

  const open = useCallback(
    (chip: HTMLElement) => {
      const path = chip.dataset['filePath']
      if (path === undefined || chip.dataset['renaming'] === 'true') return
      if (figureKindOf(path) !== 'image') {
        void localDataService.openAsset(path)
        return
      }
      setImage({ path, label: chip.textContent, chip })
      // The keys are the viewer's while it is up: none reaches the title under it.
      divRef.current?.blur()
    },
    [divRef],
  )
  /** Ends the wait: a press on another chip opens the first at once, one on the same chip drops it. */
  const settle = useCallback(
    (pressed: HTMLElement | null) => {
      const was = waiting.current
      if (was === null) return
      clearTimeout(was.timer)
      waiting.current = null
      if (pressed !== null && was.chip !== pressed) open(was.chip)
    },
    [open],
  )
  useEffect(
    () => () => {
      settle(null)
    },
    [settle],
  )

  const pill = useWebLinkPill({
    divRef,
    blockId,
    readOnly,
    otherChips: {
      onRemove: (chip) => {
        removeChip(divRef.current, chip)
      },
      onActivate: (chip) => {
        settle(chip)
        open(chip)
      },
    },
  })
  const { press: pressPill, selectChip, clearChipSelection } = pill

  /** True when the press was a chip's. */
  const press = useCallback(
    (e: ReactMouseEvent<HTMLElement>): boolean => {
      const chip = fileChipAt(e.target)
      if (chip === null || readOnly) return pressPill(e)
      // A name being typed takes its own presses, and a secondary press is the title's menu's.
      if (chip.dataset['renaming'] === 'true' || e.button !== 0) return true
      e.preventDefault()
      settle(chip)
      if (e.detail > 1) return true
      e.currentTarget.focus()
      setCursorBesideChip(chip, 'right')
      selectChip(chip)
      waiting.current = {
        chip,
        timer: setTimeout(() => {
          waiting.current = null
          open(chip)
        }, DOUBLE_PRESS_MS),
      }
      return true
    },
    [readOnly, pressPill, settle, selectChip, open],
  )

  const doublePress = useCallback(
    (e: ReactMouseEvent<HTMLElement>) => {
      const chip = fileChipAt(e.target)
      if (chip === null || readOnly) return
      settle(chip)
      clearChipSelection()
      beginChipRename(chip, () => {})
    },
    [readOnly, settle, clearChipSelection],
  )

  const closeImage = useCallback(() => {
    const chip = image?.chip
    setImage(null)
    if (chip === undefined || divRef.current?.contains(chip) !== true) return
    divRef.current.focus()
    setCursorBesideChip(chip, 'right')
    selectChip(chip)
  }, [image, divRef, selectChip])

  return { pill, press, doublePress, image, closeImage }
}
