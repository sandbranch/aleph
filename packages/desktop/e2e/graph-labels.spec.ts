// The graph's labels as the camera zooms in (TASKS.md, 2026-10-01).
//
// Zooming in stretches the space between nodes while a label keeps a screen
// size of 11-14px, and each label fades in at the zoom from which it has
// room (lib/graph-labels.ts). This holds the drawing to that model: at every
// zoom, no two labels on screen overlap, none is outside 11-14px, and more
// of the nodes on screen show theirs the further in the camera goes.

import { expect, test, type Page } from '@playwright/test'
import { graphCamera, graphScene, waitForGraph } from './graph.js'
import { gotoSection, launchWith } from './workspace.js'
import { present } from '@aleph/shared'
import { madeAt } from '../test-support/org-headings.js'

const STAMP = '[2026-10-01 Thu 09:00]'
const { drawer } = madeAt(STAMP)
const id = (n: number) => `cd000000-0000-4000-a000-${String(n).padStart(12, '0')}`
const N = 160
let rows = ''
for (let i = 1; i <= N; i++) {
  const a = (i % N) + 1
  const b = ((i * 7) % N) + 1
  // Long enough to wrap: the placement has to account for a second line.
  rows += `*** Entry ${i} about the long walk home [[id:${id(a)}][Entry ${a}]] [[id:${id(b)}][Entry ${b}]]  :t:\n${drawer(id(i))}`
}
const ORG = `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer('00000000-0000-0000-0000-000000000008')}${rows}`

// The labels on screen, their boxes and font sizes, and how many nodes are
// on screen with them.
async function onScreen(page: Page) {
  const [vw, vh] = await page.evaluate(() => [innerWidth, innerHeight])
  const scene = await graphScene(page)
  const labels: Array<{ left: number; right: number; top: number; bottom: number; px: number }> = []
  let nodes = 0
  for (const n of scene.nodes) {
    if (n.hidden) continue
    if (n.sx + n.sr <= 0 || n.sx - n.sr >= vw || n.sy + n.sr <= 0 || n.sy - n.sr >= vh) continue
    nodes++
    if (n.label.opacity < 0.05) continue
    const l = n.label
    labels.push({ left: l.left, right: l.left + l.width, top: l.top, bottom: l.top + l.height, px: l.px })
  }
  return { labels, nodes }
}

test('labels on screen never overlap, and more show as the camera zooms in', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await page.waitForTimeout(3000) // the layout settles and the labels are placed

    // The whole layout on screen, now that it has spread out.
    await page.locator('.graph-controls-action', { hasText: 'Zoom to fit' }).click()
    await page.waitForTimeout(1200) // the fit glides (U4 item H)
    const canvas = present(await page.locator('.graph-canvas').boundingBox())
    await page.mouse.move(canvas.x + canvas.width * 0.6, canvas.y + canvas.height / 2)
    const share: number[] = []
    for (let step = 0; step < 5; step++) {
      const { labels, nodes } = await onScreen(page)
      share.push(labels.length / Math.max(1, nodes))
      for (const l of labels) {
        expect(l.px).toBeGreaterThan(10.9)
        expect(l.px).toBeLessThan(14.1)
      }
      for (let a = 0; a < labels.length; a++) {
        for (let b = a + 1; b < labels.length; b++) {
          const A = present(labels[a])
          const B = present(labels[b])
          const overlap = A.left < B.right - 1 && B.left < A.right - 1 && A.top < B.bottom - 1 && B.top < A.bottom - 1
          expect(overlap, `two labels overlap at zoom ${(await graphCamera(page)).k}`).toBe(false)
        }
      }
      // Twice as close each step.
      await page.keyboard.down('Control')
      for (let i = 0; i < 2; i++) await page.mouse.wheel(0, -50)
      await page.keyboard.up('Control')
      await page.waitForTimeout(400)
    }
    // Of the nodes on screen, a larger share shows its label further in.
    expect(present(share.at(-1))).toBeGreaterThan(present(share[0]))
  } finally {
    await ws.close()
  }
})
