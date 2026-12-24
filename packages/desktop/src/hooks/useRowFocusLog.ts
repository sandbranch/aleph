// The row holding the caret, for the activity log: one span a row, from the
// caret entering it to the caret leaving it, read from the document's focus
// events, so no row does anything of its own. A
// row is an editor with `data-block-id`: an outline row's text, a pill row,
// or a page's title.
//
// A view change splits the span (`splitRowSpan`), so each part carries the
// page it was on.

import { useEffect } from 'react'
import { reportActivity } from '../services/activity.js'
import { now as clockNow } from '@aleph/shared/clock'

interface Row {
  block: string
  placement: string | null
  title: boolean
}

let open: (Row & { since: number }) | null = null

function rowOf(target: EventTarget | null): Row | null {
  if (!(target instanceof Element)) return null
  const el = target.closest<HTMLElement>('[data-block-id]')
  const block = el?.dataset.blockId
  if (el == null || block === undefined) return null
  return {
    block,
    placement: el.closest<HTMLElement>('[data-row-block-id][data-placement-id]')?.dataset.placementId ?? null,
    title: el.hasAttribute('data-title-row'),
  }
}

function same(a: Row, b: Row): boolean {
  return a.block === b.block && a.placement === b.placement && a.title === b.title
}

function end(at: number): Row | null {
  if (open === null) return null
  const { since, ...row } = open
  open = null
  if (at > since) {
    reportActivity({ kind: 'row', at: since, ms: at - since, block: row.block, placement: row.placement, ...(row.title ? { title: true } : {}) })
  }
  return row
}

/** End the open span at a view change, and go on with the row if it still holds the caret. */
export function splitRowSpan(): void {
  const at = clockNow()
  const row = end(at)
  if (row === null) return
  const now = rowOf(document.activeElement)
  if (now !== null && same(now, row)) open = { ...row, since: at }
}

export function useRowFocusLog(): void {
  useEffect(() => {
    const onIn = (e: FocusEvent) => {
      const row = rowOf(e.target)
      if (row !== null && open !== null && same(row, open)) return
      end(clockNow())
      if (row !== null) open = { ...row, since: clockNow() }
    }
    // Focus moving to another row ends the span at that row's focusin.
    // Leaving the rows, or the window, ends it here.
    const onOut = (e: FocusEvent) => {
      if (rowOf(e.relatedTarget) === null) end(clockNow())
    }
    const onHide = () => end(clockNow())
    document.addEventListener('focusin', onIn)
    document.addEventListener('focusout', onOut)
    window.addEventListener('pagehide', onHide)
    return () => {
      document.removeEventListener('focusin', onIn)
      document.removeEventListener('focusout', onOut)
      window.removeEventListener('pagehide', onHide)
    }
  }, [])
}
