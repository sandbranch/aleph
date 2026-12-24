// A task's box that a gesture of yours makes fades in over `quick` while the
// text beside it takes its place at once (design-system rule 1, D23; U4 item
// C). A box a page's load brings stands at once (rule 2). Every painted frame
// is read before paint, by the sampler of tab-frames.ts' kind.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, launchWith } from './workspace.js'
import { rowOf, rowWithText } from './rows.js'
import { present } from '@aleph/shared'
import { drawer } from '../test-support/org-headings.js'

const ID = (n: number) => `u4c00000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`
const WATER = ID(1)
const GLAZIER = ID(2)
const MANUAL = ID(3)
const DRAWER = ID(4)
const ERRANDS = ID(5)

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Water the ferns
${drawer(WATER)}*** TODO Call the glazier
${drawer(GLAZIER)}*** Read the manual
${drawer(MANUAL)}*** Sort the drawer
${drawer(DRAWER)}*** Errands
${drawer(ERRANDS)}**** TODO Post the letter
${drawer(ID(6))}**** TODO Buy stamps
${drawer(ID(7))}**** TODO Return the book
${drawer(ID(8))}`

interface RowFrame {
  /** The box's computed opacity, or null where the row has none. */
  opacity: number | null
  left: number
  top: number
}

interface Frame {
  /** Milliseconds from the gesture's event. */
  t: number
  rows: Record<string, RowFrame>
}

declare global {
  interface Window {
    /** The frames the sampler is reading; set by `startFrames`. */
    boxFrames: Promise<Frame[]>
  }
}

type Event = 'keydown' | 'mousedown'

/**
 * Every painted frame for `ms` from the next `event`: for each block, its
 * box's opacity, its editor's left edge and its row's top. A 1 px probe
 * changes width on every animation frame, and a ResizeObserver made last
 * reads the rows when it sees the change.
 */
async function startFrames(page: Page, ids: string[], event: Event, ms = 500): Promise<void> {
  await page.evaluate(
    ([ids, event, ms]) => {
      window.boxFrames = new Promise<Frame[]>((resolve) => {
        const frames: Frame[] = []
        let at = Infinity
        document.addEventListener(
          event,
          () => {
            at = performance.now()
          },
          { capture: true, once: true },
        )
        const probe = document.createElement('div')
        probe.style.cssText = 'position:fixed;left:-50px;top:0;width:1px;height:1px;pointer-events:none'
        document.body.appendChild(probe)
        const ro = new ResizeObserver(() => {
          const now = performance.now()
          if (now > at) {
            const rows: Record<string, RowFrame> = {}
            for (const id of ids) {
              const row = document.querySelector<HTMLElement>(`.outline-item-row[data-row-block-id="${id}"]`)
              const box = row?.querySelector<HTMLElement>('.task-checkbox') ?? null
              const input = row?.querySelector<HTMLElement>('.block-editor-input') ?? null
              rows[id] = {
                opacity: box === null ? null : Number(getComputedStyle(box).opacity),
                left: input?.getBoundingClientRect().left ?? NaN,
                top: row?.getBoundingClientRect().top ?? NaN,
              }
            }
            frames.push({ t: now - at, rows })
          }
          if (now - at > ms) {
            ro.disconnect()
            probe.remove()
            resolve(frames)
          }
        })
        ro.observe(probe)
        const flip = () => {
          probe.style.width = probe.style.width === '1px' ? '2px' : '1px'
          if (probe.isConnected) requestAnimationFrame(flip)
        }
        requestAnimationFrame(flip)
      })
    },
    [ids, event, ms] as const,
  )
}

const readFrames = (page: Page) => page.evaluate(() => window.boxFrames)

/** The frames from the first one that holds the box of `id`. */
function fromBox(frames: Frame[], id: string): Frame[] {
  const first = frames.findIndex((f) => f.rows[id]?.opacity != null)
  expect(first, `a frame with the box of ${id}`).toBeGreaterThanOrEqual(0)
  return frames.slice(first)
}

/** What a box that fades in over quick looks like, from its first frame on. */
function expectFade(frames: Frame[], id: string, others: string[]): void {
  const from = fromBox(frames, id)
  const first = present(from[0])
  expect(first.t).toBeLessThan(100)
  expect(present(first.rows[id]).opacity).toBeLessThanOrEqual(0.5)
  const ops = from.map((f) => present(f.rows[id]).opacity ?? 1)
  for (let i = 1; i < ops.length; i++) expect(present(ops[i]), `frame ${i}`).toBeGreaterThanOrEqual(present(ops[i - 1]) - 0.02)
  expect(ops.some((o) => o > 0.1 && o < 0.9)).toBe(true)
  const whole = from.find((f) => (present(f.rows[id]).opacity ?? 0) >= 0.99)
  expect(whole, 'a frame at full opacity').toBeDefined()
  expect(present(whole).t - first.t).toBeLessThanOrEqual(250)
  // The text takes its place in the first frame, and nothing travels.
  const lastLeft = present(present(frames[frames.length - 1]).rows[id]).left
  expect(Math.abs(present(first.rows[id]).left - lastLeft)).toBeLessThanOrEqual(0.5)
  for (const other of others) {
    for (const f of frames) expect(present(f.rows[other]).opacity ?? 1).toBeGreaterThanOrEqual(0.99)
  }
  for (const other of [id, ...others]) {
    const top = present(present(frames[0]).rows[other]).top
    for (const f of frames) expect(Math.abs(present(f.rows[other]).top - top)).toBeLessThanOrEqual(0.5)
  }
}

async function cmdEnterOnWater(page: Page): Promise<void> {
  await gotoSection(page, 'Notebook')
  const text = rowOf(page, WATER).locator('.block-editor-input')
  await text.click()
  await page.keyboard.press('End')
  await startFrames(page, [WATER, GLAZIER], 'keydown')
  await page.keyboard.press('ControlOrMeta+Enter')
  expectFade(await readFrames(page), WATER, [GLAZIER])
}

test('Cmd+Enter on a plain row fades its box in while the text takes its place', async () => {
  const ws = await launchWith(SOURCE)
  try {
    await cmdEnterOnWater(ws.page)
  } finally {
    await ws.close()
  }
})

test('the same under reduced motion', async () => {
  const ws = await launchWith(SOURCE)
  try {
    await ws.page.emulateMedia({ reducedMotion: 'reduce' })
    await cmdEnterOnWater(ws.page)
  } finally {
    await ws.close()
  }
})

test("a page's boxes stand at once", async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await startFrames(page, [ID(6), ID(7), ID(8)], 'mousedown')
    await rowWithText(page, 'Errands').locator('.outline-item-bullet').first().dblclick()
    await expect(page.locator('.hoist-title')).toContainText('Errands')
    const frames = await readFrames(page)
    expect(frames.some((f) => f.rows[ID(6)]?.opacity != null)).toBe(true)
    for (const f of frames) for (const r of Object.values(f.rows)) expect(r.opacity ?? 1).toBeGreaterThanOrEqual(0.99)
  } finally {
    await ws.close()
  }
})

test("the menu's Add checkbox fades the box in", async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await rowOf(page, MANUAL).locator('.block-editor-input').click({ button: 'right' })
    const item = page.locator('.block-context-menu-item', { hasText: 'Add checkbox' })
    await expect(item).toBeVisible()
    await startFrames(page, [MANUAL, GLAZIER], 'mousedown')
    await item.click()
    expectFade(await readFrames(page), MANUAL, [GLAZIER])
  } finally {
    await ws.close()
  }
})

test("a selection's Cmd+Enter fades both boxes in together", async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await rowOf(page, MANUAL)
      .locator('.block-editor-input')
      .click({ modifiers: ['ControlOrMeta'] })
    await rowOf(page, DRAWER)
      .locator('.block-editor-input')
      .click({ modifiers: ['ControlOrMeta'] })
    await startFrames(page, [MANUAL, DRAWER], 'keydown')
    await page.keyboard.press('ControlOrMeta+Enter')
    const frames = await readFrames(page)
    const both = frames.filter((f) => f.rows[MANUAL]?.opacity != null && f.rows[DRAWER]?.opacity != null)
    expect(both.length).toBeGreaterThan(0)
    const first = present(both[0])
    expect(present(first.rows[MANUAL]).opacity).toBeLessThanOrEqual(0.5)
    expect(present(first.rows[DRAWER]).opacity).toBeLessThanOrEqual(0.5)
    for (const f of both) {
      expect(Math.abs((present(f.rows[MANUAL]).opacity ?? 0) - (present(f.rows[DRAWER]).opacity ?? 0))).toBeLessThanOrEqual(0.1)
    }
  } finally {
    await ws.close()
  }
})
