// A menu's leaving copy goes when its fade ends (design-system D29, U4 drift 1).
//
// A leaving overlay plays its fade in a copy inside a closed shadow root. The
// row menu's list scrolls inside `.overlay-scroll`, whose edge fade runs on a
// scroll timeline a copy never moves, so the copy used to wait for the 1,000 ms
// fallback. Each frame here counts the children of the roots whose host is inert.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, launchWith } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Alpha one
*** Alpine two
*** Bravo three
`

interface Sample {
  t: number
  children: number
}

/** Runs in the page before any overlay opens: keeps every shadow root made. */
async function keepRoots(page: Page) {
  await page.evaluate(() => {
    const w: Window & { __leaveRoots?: ShadowRoot[] } = window
    if (w.__leaveRoots) return
    w.__leaveRoots = []
    const attach = Element.prototype.attachShadow
    Element.prototype.attachShadow = function (init) {
      const root = attach.call(this, init)
      w.__leaveRoots?.push(root)
      return root
    }
  })
}

/** Samples the leaving copies for 700 ms while Escape is pressed. */
async function escapeAndCount(page: Page): Promise<Sample[]> {
  const samples = page.evaluate(
    () =>
      new Promise<Sample[]>((resolve) => {
        const roots = (window as Window & { __leaveRoots?: ShadowRoot[] }).__leaveRoots ?? []
        const out: Sample[] = []
        const start = performance.now()
        const tick = () => {
          let children = 0
          for (const root of roots) if ((root.host as HTMLElement).inert) children += root.childElementCount
          out.push({ t: performance.now() - start, children })
          if (performance.now() - start < 700) requestAnimationFrame(tick)
          else resolve(out)
        }
        requestAnimationFrame(tick)
      }),
  )
  await page.keyboard.press('Escape')
  return samples
}

function expectLeaveThenGone(samples: Sample[]) {
  const detail = JSON.stringify(samples.map((s) => [Math.round(s.t), s.children]))
  expect(
    samples.some((s) => s.t < 100 && s.children === 1),
    detail,
  ).toBe(true)
  for (const s of samples.filter((s) => s.t > 250)) expect(s.children, detail).toBe(0)
}

test("the row menu's copy is gone once its fade has ended", async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await keepRoots(page)
    await page.locator('.block-editor-input', { hasText: 'Bravo three' }).first().click({ button: 'right' })
    await page.waitForTimeout(400)
    expectLeaveThenGone(await escapeAndCount(page))
  } finally {
    await ws.close()
  }
})

test("the @ menu's copy is gone once its fade has ended", async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await keepRoots(page)
    await page.locator('.outline-item-add-row').first().click()
    await page.keyboard.type('@Al')
    await expect(page.locator('.mention-autocomplete-item').first()).toBeVisible()
    await page.waitForTimeout(400)
    expectLeaveThenGone(await escapeAndCount(page))
  } finally {
    await ws.close()
  }
})
