import { useEffect, useRef } from 'react'
import { useHistory } from '../contexts/HistoryContext.js'
import { useNavigationContext } from '../contexts/NavigationContext.js'
import { pageHasSelection } from '../contexts/SelectionContext.js'
import { useWritingMode } from '../contexts/WritingModeContext.js'
import { useProvideActions } from '../lib/action-registry.js'
import { pageTakesWritingMode } from '../lib/writing-mode.js'
import { onWritingModeMenu, showWindowButtons, tellWritingMode } from '../lib/writing-mode-bridge.js'
import { useBlock } from './useBlock.js'

/** Where the pointer is "at the top edge", in px from the window's top: the window's buttons show above the first, hide below the second. */
const EDGE_SHOWS = 8
const EDGE_HIDES = 48

/** Whether a key press happens in a place that takes text: a row in the edit, the title, a field. */
function inTextPlace(el: Element | null): boolean {
  if (el === null) return false
  return (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement ||
    (el instanceof HTMLElement && el.isContentEditable)
  )
}

/**
 * Writing mode's command (docs/plans/writing-mode.md, part 1): the palette's
 * entry and the key a person gives it in Settings (both through the action
 * registry), the View menu's item, its tick and its grey, leaving when the page is one
 * the mode doesn't take, Escape with no row in the edit, and the window's
 * buttons, hidden until the pointer reaches the top edge.
 */
export function useWritingModeCommand(): void {
  const { on, set } = useWritingMode()
  const { view } = useNavigationContext()
  const pastVersion = useHistory().state !== null
  const blockId = view.type === 'block' ? view.blockId : ''
  const { block } = useBlock(blockId, blockId !== '')
  const node = block === null ? null : { id: block.id, kind: block.kind }
  const canEnter = pageTakesWritingMode(view, node, { pastVersion, unread: false })
  const stays = pageTakesWritingMode(view, node, { pastVersion, unread: true })

  // A page the mode doesn't take (a section, a search node, a past version) leaves it.
  useEffect(() => {
    if (on && !stays) set(false)
  }, [on, stays, set])

  const latest = useRef({ on, canEnter })
  latest.current = { on, canEnter }
  const toggle = useRef(() => {})
  toggle.current = () => {
    if (latest.current.on) set(false)
    else if (latest.current.canEnter) set(true)
  }

  useProvideActions('writing-mode', () =>
    on || canEnter
      ? [
          {
            id: 'app.writing-mode',
            name: on ? 'Leave writing mode' : 'Start writing mode',
            group: 'App',
            run: () => {
              toggle.current()
            },
          },
        ]
      : [],
  )

  // The View menu's item; it asks, and the tick shows what the window decided.
  useEffect(
    () =>
      onWritingModeMenu(() => {
        toggle.current()
        tellWritingMode(latest.current.on, latest.current.on || latest.current.canEnter)
      }),
    [],
  )
  useEffect(() => {
    tellWritingMode(on, on || canEnter)
  }, [on, canEnter])
  useEffect(
    () => () => {
      tellWritingMode(false, false)
    },
    [],
  )

  // Escape with no row in the edit. Escape in a row ends the edit, as everywhere
  // (the row calls preventDefault), so from the text it takes two presses. With
  // rows selected it takes two as well: the outline's own listener lets them go
  // at the first. Whether there were any is read on the way down, since that
  // listener can run before this one or after it.
  useEffect(() => {
    if (!on) return
    let hadSelection = false
    const onKeyDown = () => {
      hadSelection = pageHasSelection()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || hadSelection || e.isComposing || e.defaultPrevented || inTextPlace(document.activeElement)) return
      e.preventDefault()
      set(false)
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [on, set])

  // The window's three buttons: gone, and back while the pointer is at the top edge.
  useEffect(() => {
    if (!on) return
    let shown = false
    showWindowButtons(false)
    const onMove = (e: MouseEvent) => {
      const want = shown ? e.clientY < EDGE_HIDES : e.clientY <= EDGE_SHOWS
      if (want === shown) return
      shown = want
      showWindowButtons(want)
    }
    document.addEventListener('mousemove', onMove)
    return () => {
      document.removeEventListener('mousemove', onMove)
      showWindowButtons(true)
    }
  }, [on])
}
