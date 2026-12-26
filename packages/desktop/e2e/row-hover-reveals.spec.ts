// What a row's hover reveals beside its bullet fades over `quick` (120 ms), as
// the bullet does (design-system rule 2, D32; U4 item A): the add row's label,
// a reference count and a binding's `required` word. Each runs one transition
// of the property its hover changes, whose midpoint lies between its two ends,
// entering and leaving. The add row's + has its own spec (add-row-hover).
// Both themes.

import { expect, test } from '@playwright/test'
import type { Locator, Page } from 'playwright'
import { gotoSection, launchWith, ONE_PROPERTY_ONE_TAG } from './workspace.js'
import { present } from '@aleph/shared'
import { rowWithText } from './rows.js'

async function gotoTagsRoot(page: Page) {
  await gotoSection(page, 'Tags')
  const crumb = page.locator('.breadcrumb-bar .crumb', { hasText: 'Tags' }).first()
  if ((await crumb.count()) > 0) {
    await crumb.click()
    await page.waitForTimeout(500)
  }
}

interface Frame {
  transitions: string[]
  value: string
}

/** In the next animation frame: the transitions running on `el` and its computed `property`. */
function nextFrame(el: Locator, property: string) {
  return el.evaluate(
    (node, prop) =>
      new Promise<Frame>((resolve) => {
        requestAnimationFrame(() => {
          const transitions = node
            .getAnimations()
            .filter((a): a is CSSTransition => a instanceof CSSTransition)
            .map((a) => `${a.transitionProperty} ${String(a.effect?.getComputedTiming().duration)}`)
          resolve({ transitions, value: getComputedStyle(node).getPropertyValue(prop) })
        })
      }),
    property,
  )
}

/** Holds the running transition at its midpoint, reads the property there, and lets it run on. */
function midpoint(el: Locator, property: string) {
  return el.evaluate((node, prop) => {
    const t = node.getAnimations().find((a): a is CSSTransition => a instanceof CSSTransition)
    if (!t) throw new Error('no transition')
    t.pause()
    t.currentTime = 60
    const value = getComputedStyle(node).getPropertyValue(prop)
    t.play()
    return value
  }, property)
}

/** A colour or a number as channels: a colour through a canvas pixel (the engine reports oklch and oklab). */
function channels(page: Page, css: string) {
  return page.evaluate((c) => {
    if (/^[\d.]+$/.test(c.trim())) return [Number(c)]
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('no canvas')
    ctx.fillStyle = c
    ctx.fillRect(0, 0, 1, 1)
    return Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3))
  }, css)
}

/** Every channel of `mid` lies between the same channel of `a` and `b`, and `mid` is neither end. */
async function between(page: Page, mid: string, a: string, b: string) {
  const [m, x, y] = [await channels(page, mid), await channels(page, a), await channels(page, b)]
  const same = (p: number[], q: number[]) => p.every((v, i) => Math.abs(v - (q[i] ?? NaN)) < 1e-6)
  const inside = m.every((v, i) => {
    const lo = Math.min(x[i] ?? NaN, y[i] ?? NaN)
    const hi = Math.max(x[i] ?? NaN, y[i] ?? NaN)
    return v >= lo - 1e-6 && v <= hi + 1e-6
  })
  return inside && !same(m, x) && !same(m, y)
}

/** The pointer in the row, clear of the element that fades, and out of the window again. */
async function checkReveal(page: Page, row: Locator, el: Locator, property: string, expected: string) {
  await page.mouse.move(2, 2)
  await page.waitForTimeout(300)
  const rest = await nextFrame(el, property)

  const box = present(await row.boundingBox())
  await page.mouse.move(box.x + box.width / 2, box.y + Math.min(12, box.height / 2))
  const entered = await nextFrame(el, property)
  expect(entered.transitions, `one ${expected} transition runs as the pointer enters`).toEqual([expected])
  const mid = await midpoint(el, property)
  await page.waitForTimeout(300)
  const settledIn = await nextFrame(el, property)
  expect(settledIn.value, 'the hover changes it').not.toBe(rest.value)
  expect(await between(page, mid, rest.value, settledIn.value), `${mid} lies between ${rest.value} and ${settledIn.value}`).toBe(true)

  await page.mouse.move(2, 2)
  const left = await nextFrame(el, property)
  expect(left.transitions, `one ${expected} transition runs as the pointer leaves`).toEqual([expected])
  const midOut = await midpoint(el, property)
  await page.waitForTimeout(300)
  const settledOut = await nextFrame(el, property)
  expect(settledOut.value).toBe(rest.value)
  expect(await between(page, midOut, settledIn.value, rest.value), `${midOut} lies between ${settledIn.value} and ${rest.value}`).toBe(true)
}

/** The `task` tag's page, its Fields open: the add row with its label, and `status`'s binding. */
async function openTaskTag(page: Page) {
  await gotoTagsRoot(page)
  await rowWithText(page, 'task').locator('.outline-item-bullet').first().dblclick()
  await page.waitForTimeout(700)
  if ((await rowWithText(page, 'status').count()) === 0) {
    await rowWithText(page, 'Fields').locator('.outline-item-bullet').first().click()
    await page.waitForTimeout(400)
  }
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`a row's hover reveals fade over quick (${scheme})`, () => {
    test("the add row's label", async () => {
      const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
      try {
        const { page } = ws
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' })
        await openTaskTag(page)
        const addRow = page.locator('.outline-item-add-row', { hasText: 'Add property' })
        await expect(addRow).toBeVisible()
        await checkReveal(page, addRow, addRow.locator('.outline-item-add-label'), 'color', 'color 120')
      } finally {
        await ws.close()
      }
    })

    test("a binding's required word", async () => {
      const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
      try {
        const { page } = ws
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' })
        await openTaskTag(page)
        const binding = rowWithText(page, 'status')
        await expect(binding.locator('.binding-required-word')).toBeVisible()
        await checkReveal(page, binding, binding.locator('.binding-required-word'), 'color', 'color 120')
      } finally {
        await ws.close()
      }
    })

    test("a reference count's opacity", async () => {
      const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
      try {
        const { page } = ws
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' })
        await gotoSection(page, 'Properties')
        const row = rowWithText(page, 'status')
        const count = row.locator('.block-reference-count')
        await expect(count).toHaveText('1')
        await checkReveal(page, row, count, 'opacity', 'opacity 120')
      } finally {
        await ws.close()
      }
    })
  })
}
