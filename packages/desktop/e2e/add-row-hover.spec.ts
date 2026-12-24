// The add row's + fades with the row's hover over `quick` (120 ms), as the
// bullet does (design-system rule 2, D32; U4 item A). One colour transition,
// whose midpoint lies between its two ends. Both themes.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, launchWith } from './workspace.js'
import { present } from '@aleph/shared'
import { drawer } from '../test-support/org-headings.js'

const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** First row
*** Second row
*** Third row
`

const BULLET = '.app-main .outline-item-add-bullet'

/** In the next animation frame: the colour transitions on the + and its computed colour. */
function nextFrame(page: Page) {
  return page.evaluate(
    (selector) =>
      new Promise<{ transitions: string[]; color: string }>((resolve) => {
        requestAnimationFrame(() => {
          const el = document.querySelector(selector)
          if (!el) throw new Error('no add row')
          const transitions = el
            .getAnimations()
            .filter((a): a is CSSTransition => a instanceof CSSTransition)
            .map((a) => `${a.transitionProperty} ${String(a.effect?.getComputedTiming().duration)}`)
          resolve({ transitions, color: getComputedStyle(el).color })
        })
      }),
    BULLET,
  )
}

/** Holds the running colour transition at its midpoint, reads the colour there, and lets it run on. */
function midpoint(page: Page) {
  return page.evaluate((selector) => {
    const el = document.querySelector(selector)
    if (!el) throw new Error('no add row')
    const t = el.getAnimations().find((a): a is CSSTransition => a instanceof CSSTransition)
    if (!t) throw new Error('no transition')
    t.pause()
    t.currentTime = 60
    const color = getComputedStyle(el).color
    t.play()
    return color
  }, BULLET)
}

/** A CSS colour (the engine reports oklch and oklab) as sRGB channels, through a canvas pixel. */
function rgb(page: Page, css: string) {
  return page.evaluate((c) => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('no canvas')
    ctx.fillStyle = c
    ctx.fillRect(0, 0, 1, 1)
    return Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3))
  }, css)
}

/** Every channel of `mid` lies between the same channel of `a` and `b`, and `mid` is neither end. */
async function between(page: Page, mid: string, a: string, b: string) {
  const [m, x, y] = [await rgb(page, mid), await rgb(page, a), await rgb(page, b)]
  const same = (p: number[], q: number[]) => p.every((v, i) => v === q[i])
  const inside = m.every((v, i) => {
    const lo = Math.min(x[i] ?? NaN, y[i] ?? NaN)
    const hi = Math.max(x[i] ?? NaN, y[i] ?? NaN)
    return v >= lo && v <= hi
  })
  return inside && !same(m, x) && !same(m, y)
}

for (const scheme of ['light', 'dark'] as const) {
  test(`the + fades with the add row's hover over quick, in and out (${scheme})`, async () => {
    const ws = await launchWith(ORG)
    try {
      const { page } = ws
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' })
      await gotoSection(page, 'Notebook')
      const bullet = page.locator(BULLET).first()
      await expect(bullet).toBeVisible()
      await page.mouse.move(2, 2)
      await page.waitForTimeout(300)
      const rest = await nextFrame(page)

      const box = present(await bullet.boundingBox())
      await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2)
      const entered = await nextFrame(page)
      expect(entered.transitions, 'one colour transition of 120 ms runs as the pointer enters').toEqual(['color 120'])
      const mid = await midpoint(page)
      await page.waitForTimeout(300)
      const settledIn = await nextFrame(page)
      expect(settledIn.color, 'the hover darkens the +').not.toBe(rest.color)
      expect(await between(page, mid, rest.color, settledIn.color), `midpoint ${mid} lies between ${rest.color} and ${settledIn.color}`).toBe(true)

      await page.mouse.move(2, 2)
      const left = await nextFrame(page)
      expect(left.transitions, 'one colour transition of 120 ms runs as the pointer leaves').toEqual(['color 120'])
      const midOut = await midpoint(page)
      await page.waitForTimeout(300)
      const settledOut = await nextFrame(page)
      expect(settledOut.color).toBe(rest.color)
      expect(await between(page, midOut, settledIn.color, rest.color), `midpoint ${midOut} lies between ${settledIn.color} and ${rest.color}`).toBe(true)
    } finally {
      await ws.close()
    }
  })
}
