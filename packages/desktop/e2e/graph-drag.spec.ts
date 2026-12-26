// Dragging a graph node fast.
//
// Filed 2026-09-26: the tooltip flashed in and out, and the node and its
// edges dropped to their inactive colour for a moment before going back to
// accent. The node follows the pointer a tick behind, so a fast drag slipped
// off it and the hover handlers fired over and over.

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { graphCamera, graphNode, graphScene, waitForGraph, waitForSettled, worldPositions } from './graph.js'
import { fileHolding, gotoSection, launchWith } from './workspace.js'
import { present } from '@aleph/shared'
import { drawer } from '../test-support/org-headings.js'

const id = (n: number) => `aa000000-0000-4000-a000-0000000009${String(n).padStart(2, '0')}`
let rows = ''
for (let i = 1; i <= 6; i++) rows += `*** N${i} [[id:${id((i % 6) + 1)}][N${(i % 6) + 1}]]\n${drawer(id(i))}`
const ORG = `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer('00000000-0000-0000-0000-000000000008')}${rows}`

test('a node dragged fast keeps its highlight, and its tooltip waits for the release', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Graph')
    const nodeId = present((await waitForGraph(page)).nodes[0]).id
    await page.waitForTimeout(2500) // the layout settles
    // Every frame: whether the node is in the highlight, and a tooltip
    // coming up.
    await page.evaluate((watched) => {
      const w = window as unknown as { __log: string[]; __stop?: () => void }
      const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
      const view = inPage(document.querySelector('.graph-view')) as HTMLElement & { __graphNow: () => { nodes: Array<{ id: string; lit: boolean }> } }
      w.__log = []
      let on = true
      let hadTip = document.querySelector('.graph-tooltip') !== null
      function sample() {
        if (!on) return
        const node = view.__graphNow().nodes.find(n => n.id === watched)
        w.__log.push(node?.lit ? 'on' : 'off')
        const hasTip = document.querySelector('.graph-tooltip') !== null
        if (hasTip && !hadTip) w.__log.push('tip+')
        hadTip = hasTip
        requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
      w.__stop = () => { on = false }
    }, nodeId)

    const { sx: x, sy: y } = await graphNode(page, nodeId)
    await page.mouse.move(x, y)
    await page.waitForTimeout(300)
    await expect(page.locator('.graph-tooltip')).toHaveCount(1)
    await page.evaluate(() => { (window as unknown as { __log: string[] }).__log = [] })
    await page.mouse.down()
    for (let i = 1; i <= 12; i++) await page.mouse.move(x + i * 25, y + i * 10)
    await page.waitForTimeout(300)
    const during = await page.evaluate(() => (window as unknown as { __log: string[] }).__log.slice())
    expect(during).toContain('on')
    expect(during).not.toContain('off')
    expect(during).not.toContain('tip+')
    await page.mouse.up()
    await expect(page.locator('.graph-tooltip')).toHaveCount(1)
    await page.evaluate(() => { (window as unknown as { __stop: () => void }).__stop() })
  } finally {
    await ws.close()
  }
})

// Filed 2026-10-01, twice: holding a node still sent its neighbours flying
// about; then, once the drag stopped touching the simulation, it stopped
// reaching anything else, and a node could be dropped on top of another.
// The simulation then ran during a drag, and its neighbours wobbled under
// the pointer the whole time (the report, 2026-11-09). Now a press moves
// nothing, a drag moves its node alone, and the release reaches past it:
// the neighbourhood settles around the drop, collision keeps nodes off each
// other, and everything is at rest soon after.
test('a press moves nothing, a drag moves its node alone, and the release settles the rest with no node on another', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await page.waitForTimeout(2500) // the layout settles

    const n1 = await graphNode(page, id(1))
    const x = n1.sx
    const y = n1.sy
    await page.mouse.move(x, y)
    await page.waitForTimeout(300)
    const before = await worldPositions(page)
    await page.mouse.down()
    await page.waitForTimeout(800)
    const held = await worldPositions(page)
    for (const [k, p] of Object.entries(before)) {
      expect(Math.hypot(present(held[k])[0] - p[0], present(held[k])[1] - p[1]), `${k} moved under a press`).toBeLessThan(0.01)
    }
    await page.mouse.up()
    await page.waitForTimeout(400)

    // Drag N1 onto its neighbour N2 and drop it right there.
    const n2 = await graphNode(page, id(2))
    const tx = n2.sx
    const ty = n2.sy
    await page.mouse.down()
    for (let i = 1; i <= 12; i++) await page.mouse.move(x + ((tx - x) * i) / 12, y + ((ty - y) * i) / 12)
    await page.waitForTimeout(400)
    // Under the drag the rest of the graph holds still.
    const dragging = await worldPositions(page)
    expect(Math.hypot(present(dragging[id(1)])[0] - present(before[id(1)])[0], present(dragging[id(1)])[1] - present(before[id(1)])[1])).toBeGreaterThan(10)
    for (const n of [2, 3, 4, 5, 6]) {
      const k = id(n)
      expect(Math.hypot(present(dragging[k])[0] - present(before[k])[0], present(dragging[k])[1] - present(before[k])[1]), `${k} moved under the drag`).toBeLessThan(0.01)
    }
    await page.mouse.up()
    await page.waitForTimeout(2000) // the simulation cools and re-pins

    const after = await worldPositions(page)
    const moved = (k: string) => Math.hypot(present(after[k])[0] - present(before[k])[0], present(after[k])[1] - present(before[k])[1])
    expect(moved(id(1))).toBeGreaterThan(10)
    // The release reached past the dragged node itself.
    const others = [2, 3, 4, 5, 6].filter(n => moved(id(n)) > 1)
    expect(others.length).toBeGreaterThan(0)
    // Nothing rests on another node: the drop landed on N2, and collision
    // pushed it out from under.
    const ids = Object.keys(after)
    for (let a = 0; a < ids.length; a++) {
      for (let b = a + 1; b < ids.length; b++) {
        const A = present(after[present(ids[a])])
        const B = present(after[present(ids[b])])
        expect(Math.hypot(A[0] - B[0], A[1] - B[1]), `${String(ids[a])} rests on ${String(ids[b])}`).toBeGreaterThan(8)
      }
    }
    // And everything is at rest: two reads apart agree.
    await page.waitForTimeout(300)
    const later = await worldPositions(page)
    for (const k of ids) {
      expect(Math.hypot(present(later[k])[0] - present(after[k])[0], present(later[k])[1] - present(after[k])[1])).toBeLessThan(0.05)
    }
  } finally {
    await ws.close()
  }
})

test('a middle-button drag pans the graph, from a node too', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await page.waitForTimeout(2500)
    const before = await worldPositions(page)
    const was = await graphNode(page, id(1))
    await page.mouse.move(was.sx, was.sy)
    await page.mouse.down({ button: 'middle' })
    for (let i = 1; i <= 10; i++) await page.mouse.move(was.sx + i * 10, was.sy + i * 5)
    await page.mouse.up({ button: 'middle' })
    await page.waitForTimeout(300)
    const after = await graphNode(page, id(1))
    // The node rode the camera across the screen, and stayed where it was
    // in the layout.
    expect(after.sx - was.sx).toBeGreaterThan(80)
    expect(after.sy - was.sy).toBeGreaterThan(40)
    const now = await worldPositions(page)
    for (const [k, p] of Object.entries(before)) {
      expect(Math.hypot(present(now[k])[0] - p[0], present(now[k])[1] - p[1])).toBeLessThan(0.01)
    }
  } finally {
    await ws.close()
  }
})

test('any vertical scroll zooms; a horizontal-dominant one pans sideways', async () => {
  // The way Obsidian reads a graph: wheel and two-finger swipe alike zoom
  // around the pointer, and panning is dragging. A notched wheel (whole
  // 120-unit ticks, integer delta) zooms per notch; continuous input zooms
  // by its pixels; a scroll that is mostly horizontal pans, which keeps the
  // wheel tilt and Shift+scroll useful.
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await page.waitForTimeout(2000)
    await page.mouse.move(700, 450)

    const rest = await graphCamera(page)
    // A notched mouse wheel, up: zoom in, a full notch's worth.
    await page.mouse.wheel(0, -120)
    await page.waitForTimeout(200)
    const notched = await graphCamera(page)
    expect(notched.k).toBeGreaterThan(rest.k * 1.1)

    // A trackpad swipe's fractional vertical delta zooms too.
    await page.mouse.wheel(0.4, -40.5)
    await page.waitForTimeout(200)
    const swiped = await graphCamera(page)
    expect(swiped.k).toBeGreaterThan(notched.k * 1.05)

    // Mostly-horizontal input pans sideways and holds the zoom.
    await page.mouse.wheel(80.5, 10.5)
    await page.waitForTimeout(200)
    const panned = await graphCamera(page)
    expect(panned.k).toBeCloseTo(swiped.k, 5)
    expect(panned.x).not.toBeCloseTo(swiped.x, 1)
  } finally {
    await ws.close()
  }
})

/** The places the folder carries, by node id (V2): written a second after the last save, a group a file (EA14d, part 5). */
function savedPlaces(dir: string): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>()
  const groups = join(dir, '.aleph', 'graph-places')
  if (!existsSync(groups)) return out
  for (const name of readdirSync(groups)) {
    try {
      for (const [id, xy] of Object.entries(JSON.parse(readFileSync(join(groups, name), 'utf8')) as Record<string, [number, number]>)) out.set(id, xy)
    } catch {
      // A group being written: the next poll reads it.
    }
  }
  return out
}

/** Drags a node some 160 px right, by the pointer. */
async function dragNode(page: Page, nodeId: string): Promise<void> {
  const { sx: x, sy: y } = await graphNode(page, nodeId)
  await page.mouse.move(x, y)
  await page.mouse.down()
  for (let i = 1; i <= 8; i++) await page.mouse.move(x + i * 20, y + i * 6)
  await page.mouse.up()
}

/**
 * Drags a node as far as `dragNode`, away from the graph's middle: on a ring
 * the drop lands where no node lies, whatever the layout's spread. A drop
 * on another node loosens that one too, and saves it as placed by hand
 * (lib/graph-drop.ts); on the wider ring of #2066 the drag to the right
 * landed on a neighbour.
 */
async function dragNodeOutward(page: Page, nodeId: string): Promise<void> {
  const nodes = (await graphScene(page)).nodes
  const mx = nodes.reduce((sum, n) => sum + n.sx, 0) / nodes.length
  const my = nodes.reduce((sum, n) => sum + n.sy, 0) / nodes.length
  const { sx: x, sy: y } = await graphNode(page, nodeId)
  const away = Math.hypot(x - mx, y - my) || 1
  const ux = (x - mx) / away
  const uy = (y - my) / away
  const step = Math.hypot(20, 6)
  await page.mouse.move(x, y)
  await page.mouse.down()
  for (let i = 1; i <= 8; i++) await page.mouse.move(x + i * step * ux, y + i * step * uy)
  await page.mouse.up()
}

/** Drags a node, and answers the place the folder carries for it once the drop has settled. */
async function dragAndSave(page: Page, dir: string, nodeId: string): Promise<[number, number]> {
  await page.waitForTimeout(2500) // the layout settles, and saves
  const was = savedPlaces(dir).get(nodeId)
  await dragNode(page, nodeId)
  await expect.poll(() => {
    const now = savedPlaces(dir).get(nodeId)
    return now !== undefined && (was === undefined || Math.abs(now[0] - was[0]) > 60)
  }, { timeout: 10_000 }).toBe(true)
  await page.waitForTimeout(2500) // the drop's neighbourhood settles, and saves
  return present(savedPlaces(dir).get(nodeId))
}

// Node places are no undo step (2026-11-12, at the word): Cmd+Z after a
// drag leaves the node where it was let go, and Reset layout asks first,
// since nothing brings the places back.
test('a drag is no undo step, and Reset layout asks before it clears the places', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Graph')
    const nodeId = present((await waitForGraph(page)).nodes[0]).id
    const dropped = await dragAndSave(page, ws.dir, nodeId)

    await page.keyboard.press('ControlOrMeta+z')
    await page.waitForTimeout(2500)
    expect(savedPlaces(ws.dir).get(nodeId)).toEqual(dropped)

    const reset = page.locator('.graph-controls-action', { hasText: 'Reset layout' })
    const dialog = page.locator('.confirm-dialog')
    await reset.click()
    await expect(dialog).toContainText('Reset the layout?')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
    await page.waitForTimeout(2500)
    expect(savedPlaces(ws.dir).get(nodeId)).toEqual(dropped)

    await reset.click()
    await dialog.getByRole('button', { name: 'Reset layout' }).click()
    await expect(dialog).toHaveCount(0)
    const elsewhere = () => {
      const now = savedPlaces(ws.dir).get(nodeId)
      return now?.[0] !== dropped[0] || now[1] !== dropped[1]
    }
    await expect.poll(elsewhere, { timeout: 15_000 }).toBe(true)
    await page.waitForTimeout(2500) // the new layout settles, and saves
    await page.keyboard.press('ControlOrMeta+z')
    await page.waitForTimeout(2500)
    expect(elsewhere()).toBe(true)
  } finally {
    await ws.close()
  }
})

// V2 (docs/plans/v2-self-contained-workspace.md): the layout has a copy in
// the folder's `.aleph/graph-places/`, so with the app's data gone, as
// on a new Mac or after a move, a dragged node is where it was left.
test('a dragged node keeps its place with the app’s data gone, the folder carrying the layout', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await gotoSection(page, 'Graph')
    const nodeId = present((await waitForGraph(page)).nodes[0]).id
    const dragged = await dragAndSave(page, ws.dir, nodeId)

    const reopened = await ws.reopen()
    await gotoSection(reopened, 'Graph')
    await waitForGraph(reopened)
    await expect.poll(async () => {
      const now = await graphNode(reopened, nodeId)
      return Math.abs(now.x - dragged[0]) < 1 && Math.abs(now.y - dragged[1]) < 1
    }, { timeout: 10_000 }).toBe(true)
  } finally {
    await ws.close()
  }
})

// E84 (docs/plans/e84-graph-drag-saves.md): a drop saves what a person
// placed, the node dragged and the nodes pushed from under it, as their own
// places, which reach the folder's files a second after. A neighbour its
// settle moved is a layout place, kept in the index: its file holds the old
// place until the close writes it, and a relaunch shows every node where the
// drop left it.
test('a drop saves its dragged node and what lies under it, leaves a neighbour’s place out of the files until the close, and loses no place across a relaunch', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    const apart = (a: readonly [number, number] | undefined, b: readonly [number, number] | undefined) =>
      a === undefined || b === undefined ? Infinity : Math.hypot(a[0] - b[0], a[1] - b[1])
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    // The first layout settles, its finish gliding for about half a second, and its files are written.
    await waitForSettled(page)
    await expect.poll(() => [1, 2, 3, 4, 5, 6].every(n => savedPlaces(ws.dir).has(id(n))), { timeout: 10_000 }).toBe(true)
    const before = await worldPositions(page)
    const filedBefore = savedPlaces(ws.dir)
    await dragNodeOutward(page, id(1))
    await expect.poll(() => apart(savedPlaces(ws.dir).get(id(1)), filedBefore.get(id(1))), { timeout: 10_000 }).toBeGreaterThan(60)
    await page.waitForTimeout(2500) // the drop's neighbourhood settles, and saves
    const after = await worldPositions(page)
    const neighbours = Object.keys(after).filter(k => k !== id(1) && apart(after[k], before[k]) > 1)
    expect(neighbours.length).toBeGreaterThan(0)
    // A neighbour's new place is in no file yet.
    const filedAfter = savedPlaces(ws.dir)
    for (const k of neighbours) expect(filedAfter.get(k), `${k} in the files after the drop`).toEqual(filedBefore.get(k))

    const relaunched = await ws.relaunch()
    await gotoSection(relaunched, 'Graph')
    await waitForGraph(relaunched)
    await relaunched.waitForTimeout(2500)
    const kept = await worldPositions(relaunched)
    for (const k of Object.keys(after)) expect(apart(kept[k], after[k]), `${k} across the relaunch`).toBeLessThan(1)
    // The close wrote each neighbour's place.
    const filedAtClose = savedPlaces(ws.dir)
    for (const k of neighbours) expect(apart(filedAtClose.get(k), after[k]), `${k} in the files after the close`).toBeLessThan(1)
  } finally {
    await ws.close()
  }
})

// E84's follow-up (the user's answer of 2026-12-02): an open that finds new
// nodes beside placed ones settles them there as layout places, which the
// shared document never holds. Their files wait for the close, as a drop's
// neighbours' do, and a relaunch on the kept index and a reopen from the
// folder alone show each where the settle left it.
test('an open settles new nodes beside placed ones as layout, out of the files until the close, and a relaunch and a reopen lose none', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    const apart = (a: readonly [number, number] | undefined, b: readonly [number, number] | undefined) =>
      a === undefined || b === undefined ? Infinity : Math.hypot(a[0] - b[0], a[1] - b[1])
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await page.waitForTimeout(2500) // the first layout settles, and its files are written
    const placed = await worldPositions(page)
    // Four new rows, each linking to N1, written from outside with the Graph open.
    const fresh = [7, 8, 9, 10].map(id)
    const file = fileHolding(ws.dir, id(6))
    writeFileSync(file, readFileSync(file, 'utf8') + fresh.map((k, i) => `*** N${String(i + 7)} [[id:${id(1)}][N1]]\n${drawer(k)}`).join(''), 'utf8')
    await expect
      .poll(async () => {
        const shown = await worldPositions(page)
        return fresh.filter(k => k in shown).length
      }, { timeout: 15_000 })
      .toBe(4)
    await waitForSettled(page)
    await page.waitForTimeout(2500) // a save's files would be written a second after
    const after = await worldPositions(page)
    // The nodes placed before stayed; the new ones are near N1, and in no file yet.
    for (const k of Object.keys(placed)) expect(apart(after[k], placed[k]), `${k} held`).toBeLessThan(1)
    const filed = savedPlaces(ws.dir)
    for (const k of fresh) {
      expect(apart(after[k], after[id(1)]), `${k} beside N1`).toBeLessThan(400)
      expect(filed.has(k), `${k} in the files before the close`).toBe(false)
    }

    const relaunched = await ws.relaunch()
    await gotoSection(relaunched, 'Graph')
    await waitForGraph(relaunched)
    await relaunched.waitForTimeout(2500)
    const kept = await worldPositions(relaunched)
    for (const k of Object.keys(after)) expect(apart(kept[k], after[k]), `${k} across the relaunch`).toBeLessThan(1)
    // The close wrote each new node's place.
    const filedAtClose = savedPlaces(ws.dir)
    for (const k of fresh) expect(apart(filedAtClose.get(k), after[k]), `${k} in the files after the close`).toBeLessThan(1)

    // The index gone, the folder alone: the same places.
    const reopened = await ws.reopen()
    await gotoSection(reopened, 'Graph')
    await waitForGraph(reopened)
    await reopened.waitForTimeout(2500)
    const read = await worldPositions(reopened)
    for (const k of Object.keys(after)) expect(apart(read[k], after[k]), `${k} across the reopen`).toBeLessThan(1)
  } finally {
    await ws.close()
  }
})

// A tooltip over a node near the window's edge opens on the side with room
// (the word of 2026-11-13): it ran 61px past the bottom before.
test('a tooltip over a node at the bottom-right corner stays inside the window', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await page.waitForTimeout(2500)
    const view = page.viewportSize() ?? (await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight })))
    const was = await graphNode(page, id(1))
    // Pan N1 to 30px from the bottom-right corner.
    const to = { x: view.width - 30, y: view.height - 30 }
    await page.mouse.move(was.sx, was.sy)
    await page.mouse.down({ button: 'middle' })
    for (let i = 1; i <= 12; i++) await page.mouse.move(was.sx + ((to.x - was.sx) * i) / 12, was.sy + ((to.y - was.sy) * i) / 12)
    await page.mouse.up({ button: 'middle' })
    await page.waitForTimeout(400)
    const at = await graphNode(page, id(1))
    expect(Math.abs(at.sx - to.x)).toBeLessThan(6)
    await page.mouse.move(at.sx - 2, at.sy - 2)
    await page.mouse.move(at.sx, at.sy)
    const tooltip = page.locator('.graph-tooltip')
    await expect(tooltip).toBeVisible()
    await page.waitForTimeout(200)
    const box = present((await tooltip.boundingBox()))
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(view.width)
    expect(box.y + box.height).toBeLessThanOrEqual(view.height)
    // It opened above and left of the pointer, the side with room.
    expect(box.y + box.height).toBeLessThan(at.sy)
  } finally {
    await ws.close()
  }
})
