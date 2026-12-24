import { useEffect } from 'react'
import { useWritingMode } from '../contexts/WritingModeContext.js'
import { tokenMs } from '../lib/css-tokens.js'
import { onHoldSignal } from './useTypewriterScroll.js'

// Writing mode's dimming (docs/plans/writing-mode.md, part 3). Every row but
// the caret's, and the title, goes to 35% (`--writing-dim`); the CSS is in
// styles/writing-mode.css and answers `:focus-within` itself, so a key never
// waits on this file. What it adds is what CSS can't see:
//
// - the caret's row keeps its ink while a menu or the palette has the focus
//   (`data-writing-caret`, set where the focus moves, no row draws again);
// - the dimming lifts while the person scrolls by hand and returns with the
//   next key, on the same signal the typewriter hold follows;
// - it lifts while no row has the caret (after Escape, a press on the page's
//   empty room), and comes back with the row that takes it next.
//
// `data-writing-dim` on the layout says the dimming is on; `data-writing-fade`
// says how long its change takes (`quick` as it passes from one row to the
// next, `base` as it comes, lifts or goes).

/** The marks a row or the title takes as the caret's. */
const ROW = '.outline-item-row, .hoist-title-wrapper'

/** A layer over the page that takes the focus for the row: a menu, a popover, a dialog. */
const LAYER = '.overlay-surface, [role="dialog"], [role="menu"], [role="listbox"]'

/** What a focus that moved means for the caret's row. */
export type FocusMeaning = { kind: 'row'; row: Element } | { kind: 'keep' } | { kind: 'clear' }

/**
 * Where a focus that landed on `target` leaves the caret: in a row (that row
 * is the caret's), in a layer over the page or outside the page (a menu, the
 * palette: the row keeps what it had), or in the page's room between rows
 * (no row has the caret).
 */
export function focusMeaning(target: Element, page: Element): FocusMeaning {
  const row = target.closest(ROW)
  if (row !== null && page.contains(row)) return { kind: 'row', row }
  if (!page.contains(target) || target.closest(LAYER) !== null) return { kind: 'keep' }
  return { kind: 'clear' }
}

/** Whether the dimming shows: it needs a row with the caret, and a person who is writing. */
export function dimShows(state: { lifted: boolean; caretRow: Element | null }): boolean {
  return !state.lifted && state.caretRow !== null
}

function page(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.app-main:not(.app-main--side)')
}

/** The dimming of writing mode, mounted once for the window. */
export function useWritingDim(): void {
  const { on } = useWritingMode()
  useEffect(() => {
    const layout = document.querySelector<HTMLElement>('.app-layout')
    if (!on || layout === null) return
    let lifted = false
    let caretRow: Element | null = null
    let shown = false

    const setCaret = (row: Element | null) => {
      if (row === caretRow) return
      caretRow?.removeAttribute('data-writing-caret')
      row?.setAttribute('data-writing-caret', '')
      caretRow = row
    }
    const render = () => {
      const next = dimShows({ lifted, caretRow })
      // The change of the whole look is `base`; the caret passing on is `quick`.
      layout.dataset.writingFade = next === shown ? 'quick' : 'base'
      shown = next
      if (next) layout.dataset.writingDim = ''
      else delete layout.dataset.writingDim
    }
    const move = (row: Element | null) => {
      setCaret(row)
      render()
    }

    const scroller = page()
    const start = document.activeElement
    if (scroller !== null && start instanceof Element) {
      const meaning = focusMeaning(start, scroller)
      if (meaning.kind === 'row') setCaret(meaning.row)
    }
    render()

    const onFocusIn = (e: FocusEvent) => {
      const root = page()
      if (root === null || !(e.target instanceof Element)) return
      const meaning = focusMeaning(e.target, root)
      if (meaning.kind === 'row') move(meaning.row)
      else if (meaning.kind === 'clear') move(null)
    }
    // A focus that left for nothing: Escape, a row gone, a press on the page's
    // room. A layer open over the page, or a window that lost the focus, keeps the row.
    const onFocusOut = (e: FocusEvent) => {
      if (e.relatedTarget !== null) return
      requestAnimationFrame(() => {
        const active = document.activeElement
        if (!document.hasFocus() || (active !== null && active !== document.body)) return
        if (document.querySelector(LAYER) !== null) return
        move(null)
      })
    }
    const stopHold = onHoldSignal((signal, event) => {
      if (signal === 'key') {
        if (lifted) {
          lifted = false
          render()
        }
        return
      }
      // A press lets go only on the page's own scrollbar: a press in a row is a click.
      const scrolled = signal === 'wheel' || event.target === page()
      if (scrolled && !lifted && caretRow !== null) {
        lifted = true
        render()
      }
    })
    document.addEventListener('focusin', onFocusIn, true)
    document.addEventListener('focusout', onFocusOut, true)
    // Going out fades the rows back over `base`; the attribute leaves once that is done.
    return () => {
      stopHold()
      document.removeEventListener('focusin', onFocusIn, true)
      document.removeEventListener('focusout', onFocusOut, true)
      setCaret(null)
      delete layout.dataset.writingDim
      layout.dataset.writingFade = 'base'
      window.setTimeout(
        () => {
          if (layout.dataset.writingDim === undefined && layout.dataset.writingMode === undefined) delete layout.dataset.writingFade
        },
        tokenMs('--motion-base') + 60,
      )
    }
  }, [on])
}
