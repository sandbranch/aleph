// The Graph card's body folds and opens on the disclosure's tween
// (design-system rule 2 and D16). It was mounted and unmounted with its
// header's click, so the card went from its open height to its header's in
// one painted frame, and back in one (U4, drift 6). Its Tuning section was a
// native <details>, which does the same: 349 px to 629 px in one frame (drift
// 7). Each frame's height is
// read after layout, just before paint, with the sampler of
// tab-bar-spring.spec.ts: a 1 px probe resized on every animation frame and a
// ResizeObserver made last.

import { expect, test, type Locator, type Page } from '@playwright/test'
import { present } from '@aleph/shared'
import { waitForGraph } from './graph.js'
import { gotoSection, launchWith } from './workspace.js'
import { madeAt } from '../test-support/org-headings.js'

const { drawer } = madeAt('[2026-12-23 Wed 09:00]')
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Orchard plan
${drawer('f6000000-0000-4000-a000-000000000001')}*** Pear trees [[id:f6000000-0000-4000-a000-000000000001][Orchard plan]]
${drawer('f6000000-0000-4000-a000-000000000002')}*** Fence
${drawer('f6000000-0000-4000-a000-000000000003')}`

interface Frame {
  /** Milliseconds from the press. */
  t: number
  /** The card's height. */
  h: number
  body: boolean
}

declare global {
  interface Window {
    /** The frames the sampler is reading; set by `startFrames`. */
    cardFrames: Promise<Frame[]>
  }
}

/** Starts reading every painted frame for `ms`, counted from the next click. */
async function startFrames(page: Page, ms: number): Promise<void> {
  await page.evaluate((ms) => {
    window.cardFrames = new Promise<Frame[]>((resolve) => {
      const frames: Frame[] = []
      let pressAt = Infinity
      document.addEventListener(
        'click',
        () => {
          pressAt = performance.now()
        },
        { capture: true, once: true },
      )
      const start = performance.now()
      const probe = document.createElement('div')
      probe.style.cssText = 'position:fixed;left:-50px;top:0;width:1px;height:1px;pointer-events:none'
      document.body.appendChild(probe)
      const ro = new ResizeObserver(() => {
        const now = performance.now()
        if (now > pressAt) {
          frames.push({
            t: now - pressAt,
            h: document.querySelector('.graph-controls')?.getBoundingClientRect().height ?? NaN,
            body: document.querySelector('.graph-controls-body') !== null,
          })
        }
        if (now - start > ms) {
          ro.disconnect()
          probe.remove()
          resolve(frames)
        }
      })
      ro.observe(probe)
      const flip = () => {
        probe.style.width = probe.style.width === '1px' ? '2px' : '1px'
        if (performance.now() - start < ms + 50) requestAnimationFrame(flip)
      }
      requestAnimationFrame(flip)
    })
  }, ms)
}

const cardHeight = (page: Page) => page.locator('.graph-controls').evaluate((e) => e.getBoundingClientRect().height)
/** The card folded: its header's height and the card's own border. */
const headerHeight = (page: Page) =>
  page.locator('.graph-controls').evaluate((card) => {
    const style = getComputedStyle(card)
    const header = card.querySelector('.graph-controls-header')?.getBoundingClientRect().height ?? NaN
    return header + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth)
  })

/** Clicks `target` with the sampler running, and returns the frames from the press. */
async function clickWith(page: Page, target: Locator, ms: number): Promise<Frame[]> {
  await startFrames(page, ms)
  await target.click()
  return page.evaluate(() => window.cardFrames)
}
const clickHeader = (page: Page, ms = 1200) => clickWith(page, page.locator('.graph-controls-header'), ms)
/** The Tuning section's header, whatever element draws it. */
const tuningHeader = (page: Page) => page.locator('.graph-tuning > :first-child')
const clickTuning = (page: Page, ms = 1200) => clickWith(page, tuningHeader(page), ms)

/** The heights `hs` run from `from` to `to`: they end there, at least one lies 60 px from both, and none turns back by more than 1 px. */
function expectTween(hs: number[], from: number, to: number) {
  expect(hs.length).toBeGreaterThan(3)
  expect(Math.abs(present(hs[hs.length - 1]) - to)).toBeLessThanOrEqual(1)
  expect(hs.some((h) => Math.abs(h - from) > 60 && Math.abs(h - to) > 60)).toBe(true)
  const way = Math.sign(to - from)
  for (let i = 1; i < hs.length; i++) expect((present(hs[i]) - present(hs[i - 1])) * way).toBeGreaterThan(-1)
}

async function openGraph(page: Page) {
  await gotoSection(page, 'Graph')
  await waitForGraph(page)
  await expect(page.locator('.graph-controls-body')).toBeVisible()
  await expect.poll(() => cardHeight(page)).toBeGreaterThan(200)
}

test('the card folds and opens over a tween, not in one frame', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await openGraph(page)
    const open = await cardHeight(page)
    const shut = await headerHeight(page)

    // The fold.
    const fold = await clickHeader(page)
    expectTween(
      fold.map((f) => f.h),
      open,
      shut,
    )
    await expect(page.locator('.graph-controls-body')).toHaveCount(0)
    await expect(page.locator('.graph-controls--collapsed')).toHaveCount(1)
  } finally {
    await ws.close()
  }
})

test('the card opens over a tween, ending at the height it had', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await openGraph(page)
    const open = await cardHeight(page)
    const shut = await headerHeight(page)
    await clickHeader(page)
    await expect.poll(() => cardHeight(page)).toBeLessThanOrEqual(shut + 1)

    const opening = await clickHeader(page)
    expectTween(
      opening.map((f) => f.h),
      shut,
      open,
    )
    await expect(page.locator('.graph-controls-body')).toBeVisible()
    expect(Math.abs((await cardHeight(page)) - open)).toBeLessThanOrEqual(1)
  } finally {
    await ws.close()
  }
})

test('under reduced motion the card folds within the quick tween and never grows back', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openGraph(page)
    const shut = await headerHeight(page)
    const fold = await clickHeader(page, 800)
    const hs = fold.map((f) => f.h)
    // `quick` is 120 ms; the last frame at the header's height comes within it, with a frame or two of slack.
    const reached = fold.find((f) => Math.abs(f.h - shut) <= 1)
    expect(reached).toBeDefined()
    expect(present(reached).t).toBeLessThan(250)
    for (let i = 1; i < hs.length; i++) expect(present(hs[i]) - present(hs[i - 1])).toBeLessThan(1)
    expect(Math.abs(present(hs[hs.length - 1]) - shut)).toBeLessThanOrEqual(1)
  } finally {
    await ws.close()
  }
})

test('at rest the body keeps its padding and its gap', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await openGraph(page)
    const at = await page.evaluate(() => {
      const top = (selector: string) => document.querySelector(selector)?.getBoundingClientRect()
      const card = top('.graph-controls')
      const rows = [...document.querySelectorAll('.graph-controls-body .graph-control-row')].map((e) => e.getBoundingClientRect())
      const box = top('.graph-search-box')
      const [first, second] = rows
      if (!card || !box || !first || !second) throw new Error('the card is not open')
      return { rowTop: first.top - card.top, gap: second.top - first.bottom, searchLeft: box.left - card.left }
    })
    expect(at.rowTop).toBeCloseTo(BEFORE.rowTop, 0)
    expect(at.searchLeft).toBeCloseTo(BEFORE.searchLeft, 0)
    expect(at.gap).toBeCloseTo(BEFORE.gap, 0)
  } finally {
    await ws.close()
  }
})

/** Read on the build before the change (b244a85d0), in the same invented workspace. */
const BEFORE = { rowTop: 44, searchLeft: 13, gap: 8 }

const TUNING_ROWS = '.graph-tuning-body .graph-tuning-row'

test('Tuning opens over a tween, not in one frame', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await openGraph(page)
    const closed = await cardHeight(page)
    const frames = await clickTuning(page)
    const hs = frames.map((f) => f.h)
    const open = present(hs[hs.length - 1])
    expect(open - closed).toBeGreaterThan(120)
    expectTween(hs, closed, open)
    await expect(page.locator(TUNING_ROWS).first()).toBeVisible()
  } finally {
    await ws.close()
  }
})

test('Tuning closes over a tween, ending at the height it had', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await openGraph(page)
    const closed = await cardHeight(page)
    await clickTuning(page)
    await expect(page.locator(TUNING_ROWS).first()).toBeVisible()
    await expect.poll(() => cardHeight(page)).toBeGreaterThan(closed + 120)
    // The open tween ends within about 300 ms; wait for it before reading the open height.
    await page.waitForTimeout(500)
    const open = await cardHeight(page)
    const frames = await clickTuning(page)
    expectTween(
      frames.map((f) => f.h),
      open,
      closed,
    )
    expect(Math.abs((await cardHeight(page)) - closed)).toBeLessThanOrEqual(1)
  } finally {
    await ws.close()
  }
})

test('under reduced motion Tuning opens within the quick tween and never shrinks', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openGraph(page)
    const closed = await cardHeight(page)
    const frames = await clickTuning(page, 800)
    const hs = frames.map((f) => f.h)
    const open = present(hs[hs.length - 1])
    expect(open - closed).toBeGreaterThan(120)
    const reached = frames.find((f) => Math.abs(f.h - open) <= 1)
    expect(reached).toBeDefined()
    expect(present(reached).t).toBeLessThan(250)
    for (let i = 1; i < hs.length; i++) expect(present(hs[i]) - present(hs[i - 1])).toBeGreaterThan(-1)
  } finally {
    await ws.close()
  }
})

for (const theme of ['light', 'dark'] as const) {
  test(`at rest Tuning keeps its sliders' places and its chevron starts at their edge, in the ${theme} theme`, async () => {
    const ws = await launchWith(ORG)
    try {
      const { page } = ws
      await page.evaluate((t) => {
        document.documentElement.setAttribute('data-theme', t)
      }, theme)
      await openGraph(page)
      await clickTuning(page, 600)
      await expect(page.locator(TUNING_ROWS).first()).toBeVisible()
      await page.waitForTimeout(600)
      const at = await page.evaluate(() => {
        const card = document.querySelector('.graph-controls')?.getBoundingClientRect()
        const row = document.querySelector('.graph-tuning-body .graph-tuning-row')?.getBoundingClientRect()
        if (!card || !row) throw new Error('Tuning is not open')
        return { left: row.left - card.left, width: row.width }
      })
      expect(at.left).toBeCloseTo(BEFORE_TUNING.left, 0)
      expect(at.width).toBeCloseTo(BEFORE_TUNING.width, 0)

      // The chevron's icon box (its ink edge moves as it turns) starts at the slider labels' left edge.
      const icon = present(await tuningHeader(page).locator('svg').first().boundingBox())
      const label = present(await page.locator('.graph-tuning-label').first().boundingBox())
      expect(Math.abs(icon.x - label.x)).toBeLessThanOrEqual(0.5)
    } finally {
      await ws.close()
    }
  })
}

test('the Tuning header says whether it is open', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await openGraph(page)
    const header = page.getByRole('button', { name: 'Tuning' })
    await expect(header).toHaveAttribute('aria-expanded', 'false')
    await header.click()
    await expect(header).toHaveAttribute('aria-expanded', 'true')
  } finally {
    await ws.close()
  }
})

/** Read on the build before the change (6b372e201): the first slider row, in the same invented workspace. */
const BEFORE_TUNING = { left: 13, width: 194 }
