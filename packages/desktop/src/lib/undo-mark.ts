// The mark an undo or a redo leaves on what it changed
// (docs/plans/u3b-rows-undo-views.md, item 3; design-system D44).
//
// Every row on screen that shows a block the step touched, and the row of
// each placement it touched, takes the accent wash at once and loses it over
// `--motion-mark`, so you see what changed even where your eyes weren't. So
// does the hoisted title, when the step touched the block it shows.
//
// A Web Animation, so the CSS animations on the same element (the breathing
// caret on a focused title, the bell on a row) keep running. Its one
// keyframe sits at offset 0, the wash at full strength in the first painted
// frame; a lone keyframe with no offset would land at 1 and play backwards.
// With no keyframe at 1 the animation ends on the element's own background,
// a selected row's included, so it fades to whatever the row rests on in
// either theme. It changes colour alone, so reduced motion
// keeps it at its length; at `quick` it would be gone before the eye found
// it. `data-undo-mark` says a mark is playing, for the specs.

import { token, tokenMs } from './css-tokens.js'

const MARK_ID = 'undo-mark'

export function markTouched(touched: { blocks: readonly string[]; placements: readonly string[] }): void {
  const selectors = [
    ...touched.blocks.map((id) => `.outline-item-row[data-row-block-id="${CSS.escape(id)}"]`),
    ...touched.blocks.map((id) => `.hoist-title[data-block-id="${CSS.escape(id)}"]`),
    // A formula's title at rest is its name and value, its editor out of sight (#1493).
    ...touched.blocks.map((id) => `.hoist-title-run:has(> .hoist-title[data-block-id="${CSS.escape(id)}"]) > .formula-rest`),
    ...touched.placements.map((id) => `.outline-item-row[data-placement-id="${CSS.escape(id)}"]`),
  ]
  if (selectors.length === 0) return
  const rows = document.querySelectorAll<HTMLElement>(selectors.join(','))
  if (rows.length === 0) return
  const duration = tokenMs('--motion-mark')
  const wash = token('--accent-wash')
  const easing = token('--ease-out') || 'ease-out'
  for (const row of rows) {
    // Nothing to play where nothing animates (jsdom).
    if (typeof row.animate !== 'function') continue
    // A mark still playing gives way to this one.
    for (const a of row.getAnimations()) if (a.id === MARK_ID) a.cancel()
    row.setAttribute('data-undo-mark', '')
    const mark = row.animate([{ backgroundColor: wash, offset: 0 }], { duration, easing })
    const done = () => {
      // A newer mark on the same row owns the attribute now.
      if (row.getAnimations().some((a) => a !== mark && a.id === MARK_ID && a.playState === 'running')) return
      row.removeAttribute('data-undo-mark')
    }
    mark.id = MARK_ID
    void mark.finished.then(done, done)
  }
}
