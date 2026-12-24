// A web link's pill selected by a press, in a row and in a page's title (backlog #75).
// One hook holds the gesture, so the two surfaces cannot drift: the pill's
// selection, the state of its toolbar, Edit link and Keep page's panel, and
// the keys and the clipboard while it is selected (docs/plans/web-link-pill.md,
// docs/plans/web-link-pill-in-title.md). It holds state and draws nothing:
// `components/WebLinkPillSlots.tsx` draws the toolbar, the panel and Edit
// link from what it returns.
import { useCallback, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, RefObject } from 'react'
import { ensureTrailingTextNode, isWebPill, removeAtomFromEditor, setCursorBesideChip } from '../lib/editor-dom.js'
import { keptPagesOf } from '../lib/ipc.js'
import { ringRowBell } from '../lib/row-bell.js'
import { useChipSelection } from './useChipSelection.js'

/** What a surface adds to a web link's pill: its file chips, and in a row its kept page in place. */
interface WebLinkPillArgs {
  divRef: RefObject<HTMLElement | null>
  blockId: string
  readOnly: boolean
  /** The surface's file chips, which share the one selection with the web links. */
  otherChips: { onRemove: (chip: HTMLElement) => void; onActivate: (chip: HTMLElement) => void }
  /** The kept page shown under the row: the toolbar's Show page, and Alt+press. */
  inPlace?: { shownPage: string | null; toggle: (pageId: string) => void; open: (pageId: string) => void } | undefined
}

/** Backspace on a selected chip: it leaves the editor, which saves as typing does. */
export function removeChip(el: HTMLElement | null, chip: HTMLElement): void {
  if (!el?.contains(chip)) return
  removeAtomFromEditor(chip)
  ensureTrailingTextNode(el)
  el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContent' }))
}

/** Alt+press: the address's newest kept page, shown in place; the bell where it has none. */
function showKeptPage(pill: HTMLElement, editor: HTMLElement, toggle: (pageId: string) => void): void {
  void keptPagesOf(pill.dataset['href'] ?? '').then(
    (pages) => {
      if (pages[0] !== undefined) toggle(pages[0].id)
      else ringRowBell(editor)
    },
    () => undefined,
  )
}

/**
 * A press on a web link's pill selects it and shows its toolbar, the caret
 * parked after it, as a chip's press does; a double press opens Edit link
 * (Cmd+click opened it before this runs). A primary press beside it takes the
 * selection away. Alt shows its kept page in place, as a link to a node's
 * Alt+click shows its node, where the surface has a place for it (a title has
 * none). True when the press was the pill's.
 */
function pressWebPill(
  e: ReactMouseEvent<HTMLElement>,
  d: {
    readOnly: boolean
    inPlace: WebLinkPillArgs['inPlace']
    clearChipSelection: () => void
    selectChip: (chip: HTMLElement) => void
    setLinkPill: (pill: HTMLElement) => void
    setWebLabelAnchor: (pill: HTMLElement) => void
  },
): boolean {
  const pill = e.target instanceof Element ? e.target.closest<HTMLElement>('.web-link[data-href], .auto-link[data-href]') : null
  if (pill === null || e.button !== 0 || d.readOnly || !e.currentTarget.contains(pill)) {
    if (e.button === 0) d.clearChipSelection()
    return false
  }
  e.preventDefault()
  if (e.altKey && d.inPlace !== undefined) {
    showKeptPage(pill, e.currentTarget, d.inPlace.toggle)
    return true
  }
  e.currentTarget.focus()
  setCursorBesideChip(pill, 'right')
  if (e.detail > 1) {
    d.clearChipSelection()
    d.setWebLabelAnchor(pill)
    return true
  }
  d.selectChip(pill)
  d.setLinkPill(pill)
  return true
}

export function useWebLinkPill({ divRef, blockId, readOnly, otherChips, inPlace }: WebLinkPillArgs) {
  // The pill whose toolbar shows, the pill Edit link edits, and the address whose
  // Keep page panel shows; each ask opens the panel afresh, a second keep of
  // the same address too.
  const [linkPill, setLinkPill] = useState<HTMLElement | null>(null)
  const [webLabelAnchor, setWebLabelAnchor] = useState<HTMLElement | null>(null)
  const [keeping, setKeeping] = useState<{ url: string; title: string; ask: number } | null>(null)
  // What differs between a row and a title, held for the stable callbacks below.
  const latest = useRef({ otherChips, inPlace })
  latest.current = { otherChips, inPlace }
  const activateRef = useRef<(chip: HTMLElement) => void>(() => {})
  const { handleChipKeyDown, handleChipClipboard, selectChip, clearChipSelection } = useChipSelection({
    divRef,
    onRemove: (chip) => {
      if (isWebPill(chip)) removeChip(divRef.current, chip)
      else latest.current.otherChips.onRemove(chip)
    },
    onActivate: (chip) => {
      activateRef.current(chip)
    },
    // A press shows the toolbar, an arrow against the pill selects it alone;
    // any other selection, or none, takes the toolbar away.
    onSelect: () => {
      setLinkPill(null)
    },
  })
  // Enter on a web link's pill opens Edit link; any other chip is the surface's.
  activateRef.current = (chip) => {
    if (isWebPill(chip)) {
      clearChipSelection()
      setWebLabelAnchor(chip)
    } else latest.current.otherChips.onActivate(chip)
  }
  const press = useCallback(
    (e: ReactMouseEvent<HTMLElement>): boolean =>
      pressWebPill(e, { readOnly, inPlace: latest.current.inPlace, clearChipSelection, selectChip, setLinkPill, setWebLabelAnchor }),
    [readOnly, clearChipSelection, selectChip],
  )
  const keepLink = (url: string, pill: HTMLElement | null) => {
    setKeeping((was) => ({ url, title: (pill?.textContent ?? '').trim() || url, ask: (was?.ask ?? 0) + 1 }))
  }
  return {
    // What the slots draw from.
    divRef,
    blockId,
    inPlace,
    toolbarPill: readOnly ? null : linkPill,
    webLabelAnchor,
    keeping,
    closeLabel: () => {
      setWebLabelAnchor(null)
    },
    closeKeep: () => {
      setKeeping(null)
    },
    kept: (pageId: string) => {
      latest.current.inPlace?.open(pageId)
    },
    // What the surface wires.
    handleChipKeyDown,
    handleChipClipboard,
    selectChip,
    clearChipSelection,
    press,
    keepLink,
    setWebLabelAnchor,
  }
}

/** What the hook returns, which `WebLinkPillSlots` draws from. */
export type WebLinkPill = ReturnType<typeof useWebLinkPill>
