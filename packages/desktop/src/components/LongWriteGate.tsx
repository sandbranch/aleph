import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { longWriteBar, longWriteEnd, longWriteText, useLongWrite, type HeardWrite } from '../hooks/useLongWrite.js'
import { pushOverlay } from '../lib/overlay-stack.js'
import { holdRow, isRowHeld, releaseRow } from '../lib/row-hold.js'
import { clearStatus, showStatus, type StatusEnd, type ToastAction } from '../lib/toast.js'

// The window while a large write of your own lands (EA15b part 3,
// docs/plans/ea15-the-budgets.md, step 8; design-system D103). Your answer of
// 2026-11-22: block, and show the count. Every call waits its turn behind
// such a write, so a key or a click taken meanwhile would act on rows the
// write has not finished with. A change of many nodes made outside Aleph
// lands the same way (part 4, step 7: `Reading 412 of 1,465 nodes changed
// outside Aleph…`), and the window waits for it as it waits for your own:
// a list on screen can stand between its old rows and its new ones until
// the last slice, and the reload's toast takes the line's place as it lands.
// A reload that goes in turns shows the line before it has a count (part 4b,
// step 7: `Reading what changed outside Aleph…`), from 0.3 s in, the window
// waiting the same way; the count takes its place in the same line when the
// slices start, with no motion and no gap.
//
// States and motion. Hidden: nothing, and the window takes every key and
// click. Shown, once the write has run 0.3 s with as long to go
// (`useLongWrite`): the toast rises 8px and fades in over `base` (motion
// rule 4) with the write's count, the app's root is inert, the pointer shows
// progress, and no key or click lands. Counting: the line's text changes in
// place, with no motion (rule 2: nothing the person did), its digits of one
// width so the line keeps its size. Ended: the toast says the whole count
// and fades out over `slow`, and the window takes input again in the same
// commit, the caret back in the row it was in. Reduced motion: the toast
// fades, with no rise.
//
// EA15d part 3 (docs/plans/ea15d-waiting-screens.md, §4.2; design-system
// D145). Bar: from 5 s in, a 2px bar along the toast's lower edge, fading in
// over `base` and stepping at once with each report. Time left: from 5 s in
// with more than 15 s to go, ", about a minute left" after the count, in
// place. Done: the line says what it did in the past tense ("Removed the
// tag from 5,110 nodes") as it fades out. Failed: a step threw and the write
// rolled back; the line says what it couldn't do, the window takes input
// again in the same commit, and the toast holds 8 s before it fades out.
//
// EA15d part 4 (§4.2's Cancel; design-system D145). Running: the pill takes
// the asking toast's width and carries `Cancel`, its keys Esc. The gate lets
// through what reaches the pill (a pointer or key event inside `.toast`) and
// takes Esc for the Cancel. Saving: the last slice ran and the commit is
// next, so `Cancel` fades out over `quick` and keeps its place. Cancelling:
// `Putting everything back…` at once, in place, its button faded out; the
// window stays shut and the caret's row held until the rollback ends.
// Cancelled: `Cancelled. Nothing changed.` holds 3 s, the window taking
// input again in the same commit. A reload from outside has no Cancel: its
// files changed already.
//
// EA15d part 5 (§4.3; design-system D145). Another device's large change
// is a quiet line: the same pill, `Reading changes from Studio Mac…`, then
// `Taking in 1,200 of 4,300 nodes from Studio Mac…`, then `Took in 4,300
// nodes from Studio Mac`, and the window stays usable. The gate shuts for a
// blocking write only (`LongWriteProgress.blocking`): no inert root, no held
// keys, no progress pointer, no Cancel, no bar, no time left. The pill rises
// 8px and fades in over `base` (reduced motion: fade only) once the take has
// run 0.3 s with 0.3 s to go, its count changes in place, and its end holds
// 3 s as a toast does before it fades out over `slow`. A change of your own
// that starts meanwhile takes the pill in place (its text replaces the
// take's, the window shuts as for any large write); the take's line returns
// with its next report when your change ends and it still runs. A take that
// couldn't finish says so and holds 8 s; one stopped by a switch or a quit
// leaves as it was.

/** What a key or a pointer starts, stopped at the window before anything hears it. */
const HELD_BACK = [
  'keydown',
  'keypress',
  'keyup',
  'beforeinput',
  'paste',
  'cut',
  'drop',
  'dragstart',
  'pointerdown',
  'mousedown',
  'mouseup',
  'click',
  'dblclick',
  'auxclick',
  'contextmenu',
] as const

/** What reaches the pill passes: its Cancel is pressed there. */
const atPill = (e: Event): boolean => e.target instanceof Element && e.target.closest('.toast') !== null

/** Marks the document while the gate is shut: the pointer shows progress (primitives.css). */
const GATE_ATTRIBUTE = 'data-long-write'

/** The line's words, and whether it draws its bar, for the write heard now. */
function lineOf(heard: HeardWrite | null): { text: string | null; bar: boolean } {
  if (heard === null) return { text: null, bar: false }
  return { text: longWriteText(heard.progress, heard.ran, heard.cancelling), bar: longWriteBar(heard.progress, heard.ran, heard.cancelling) }
}

/** What the gate does for the write heard now. */
function gateOf(heard: HeardWrite | null) {
  const write = heard?.progress ?? null
  const live = write !== null && !write.ended
  const blocking = write?.blocking === true
  return {
    write,
    // A write that blocks shuts the window; another device's take shows its line and shuts nothing.
    shown: live && blocking,
    quiet: live && !blocking,
    quietEnded: write !== null && write.ended && !blocking,
    done: write?.done ?? 0,
    total: write?.total ?? 0,
    // A write of your own carries Cancel; past its last slice, or once pressed, the button has left.
    ownKind: blocking && write.kind !== 'outside',
    cancellable: write?.cancellable === true && heard?.cancelling !== true,
  }
}

export function LongWriteGate() {
  const heard = useLongWrite()
  const { write, shown, quiet, quietEnded, done, total, ownKind, cancellable } = gateOf(heard)
  const { text, bar } = lineOf(heard)
  // The press, as it stands now: Esc reaches it through the gate's listener.
  const cancel = useRef<() => void>(() => {})
  cancel.current = heard?.cancel ?? (() => {})
  const actions = useMemo<ToastAction[]>(
    () =>
      ownKind
        ? [
            {
              label: 'Cancel',
              keys: 'Escape',
              run: () => {
                cancel.current()
              },
              gone: !cancellable,
            },
          ]
        : [],
    [ownKind, cancellable],
  )
  // The line's last words, for the commit that ends it: what the write did, that it was cancelled, or what it couldn't do.
  const last = useRef<{ text: string | null; end: StatusEnd }>({ text, end: 'done' })
  last.current = { text, end: write === null ? 'done' : longWriteEnd(write) }

  useEffect(() => {
    if ((shown || quiet) && text !== null) showStatus(text, bar ? { done, total } : undefined, actions)
  }, [shown, quiet, text, bar, done, total, actions])

  // A quiet take's end: its line leaves as the take says, the window having stayed open throughout.
  useEffect(() => {
    if (quietEnded) clearStatus(last.current.text, last.current.end)
  }, [quietEnded, text])

  // Shut before the frame that shows the line is painted, and open again in
  // the commit that ends it.
  useLayoutEffect(() => {
    if (!shown) return
    const root = document.getElementById('root')
    // The caret's row, and where the caret stands in it. An inert root lets
    // go of the focus: the row is held meanwhile, so what leaving it does
    // (an empty row trashed, a sole link made a clone) never runs, and the
    // caret returns to it when the write ends.
    const active = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
    const selection = window.getSelection()
    const range = selection !== null && selection.rangeCount > 0 ? selection.getRangeAt(0).cloneRange() : null
    // A row's own editor alone, and one nothing holds already (Cmd+F's box, the file picker).
    const held = active !== null && active.classList.contains('block-editor-input') && !isRowHeld(active)
    if (held) holdRow(active)
    root?.setAttribute('inert', '')
    document.documentElement.setAttribute(GATE_ATTRIBUTE, '')
    const holdBack = (e: Event): void => {
      if (atPill(e)) return
      // Esc is the pill's Cancel: it goes to the overlay stack below, where the
      // gate sits as the topmost layer, so no other overlay hears it.
      if (e.type === 'keydown' && (e as KeyboardEvent).key === 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    // The gate is not dismissed by Esc: its handler cancels the write, or does
    // nothing when the write can't be cancelled, and Esc reaches nothing beneath.
    const leaveStack = pushOverlay(() => {
      cancel.current()
    })
    for (const type of HELD_BACK) window.addEventListener(type, holdBack, true)
    return () => {
      leaveStack()
      for (const type of HELD_BACK) window.removeEventListener(type, holdBack, true)
      document.documentElement.removeAttribute(GATE_ATTRIBUTE)
      root?.removeAttribute('inert')
      clearStatus(last.current.text, last.current.end)
      if (active === null) return
      if (active.isConnected) {
        active.focus({ preventScroll: true })
        if (range !== null && range.startContainer.isConnected && range.endContainer.isConnected) {
          const now = window.getSelection()
          now?.removeAllRanges()
          now?.addRange(range)
        }
      }
      // Let go with the caret back in it, or with the row gone: nothing is left to settle.
      if (held) releaseRow(active, false)
    }
  }, [shown])

  return null
}
