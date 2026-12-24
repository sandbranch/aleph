// Views cross-fade, and arrive whole (docs/plans/u3b-rows-undo-views.md,
// item 4; design-system D45). A section switch, Back and Forward, and the
// Calendar's days fade a picture of the old view into the new one, which
// has loaded by then: no frame shows a view with no rows, or nothing at all,
// where one did. A hoist keeps its morph and fades its rows in instead. A
// switch into the graph and out of it fades too (TASKS.md, 2026-10-18); the
// graph's own fade is its first build's alone.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { dayHeading, monthHeading, present } from '@aleph/shared'
import { pixelsDiffer } from './ink.js'
import { gotoSection, launchOn } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const BRAVO = 'vf000000-0000-4000-a000-000000000001'
const now = new Date(NOW)

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Alpha
*** Bravo one
${drawer(BRAVO)}**** b1
**** b2
*** Charlie
** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}*** ${now.getFullYear()}
**** ${monthHeading(now.getFullYear(), now.getMonth() + 1)}
***** ${dayHeading(now.getFullYear(), now.getMonth() + 1, now.getDate())}
****** Today's note
`

interface Frame {
  title: string
  rows: Array<{ text: string; opacity: number }>
  fading: boolean
  /** The fade's length, read off the main view's group while it runs. */
  duration: number | null
  /** The graph's own fade (its first build, on its canvases) runs. */
  graphFade: boolean
}

/** Records the main view on every frame for `ms` while `gesture` runs. */
async function record(page: Page, ms: number, gesture: () => Promise<void>): Promise<Frame[]> {
  const frames = page.evaluate((ms) => { const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; return new Promise<Frame[]>((resolve) => {
    const out: Frame[] = []
    const start = performance.now()
    const tick = () => {
      const title = (document.querySelector('.app-main .section-title, .app-main .hoist-title')?.textContent ?? '').trim()
      const rows = [...document.querySelectorAll<HTMLElement>('.app-main .outline-item-row[data-placement-id]')].map((row) => ({
        text: (row.querySelector('.block-editor-input')?.textContent ?? '').trim(),
        opacity: Math.round(parseFloat(getComputedStyle(inPage(row.closest('.outline-item'))).opacity) * 100) / 100,
      }))
      const fades = document.getAnimations().filter((a) => (a.effect as KeyframeEffect | null)?.pseudoElement?.includes('view-transition') === true)
      const group = fades.find((a) => (a.effect as KeyframeEffect).pseudoElement === '::view-transition-group(main-view)')
      const duration = group === undefined ? null : Number(inPage(group.effect).getTiming().duration)
      const graphFade = document.getAnimations().some((a) => (a as CSSAnimation).animationName === 'aleph-fade-in' && ((a.effect as KeyframeEffect | null)?.target as Element | null)?.classList.contains('graph-canvas') === true)
      out.push({ title, rows, fading: fades.length > 0, duration, graphFade })
      if (performance.now() - start < ms) requestAnimationFrame(tick)
      else resolve(out)
    }
    requestAnimationFrame(tick)
  }) }, ms)
  await page.waitForTimeout(30)
  await gesture()
  return frames
}

/** Every frame shows a view with a title and rows, and a fade ran. */
function arrivesWhole(frames: Frame[], titles: [string, string]) {
  for (const f of frames) {
    expect(f.title, JSON.stringify(frames.map((x) => [x.title, x.rows.length]))).not.toBe('')
    expect(f.rows.length, `${f.title}: ${JSON.stringify(frames.map((x) => [x.title, x.rows.length]))}`).toBeGreaterThan(0)
  }
  expect(present(frames[0]).title).toContain(titles[0])
  expect(present(frames[frames.length - 1]).title).toContain(titles[1])
  expect(frames.some((f) => f.fading)).toBe(true)
  // Over `slow`, long enough to be seen (TASKS.md, 2026-10-18).
  expect(frames.find((f) => f.duration !== null)?.duration).toBe(280)
  expect(present(frames[frames.length - 1]).fading).toBe(false)
}

const sidebar = (page: Page, label: string) => page.locator('.sidebar-item-label', { hasText: label }).first()

/** Today's page title: its date (D109, 2026-10-28). */
const TODAY = `${now.toLocaleDateString('en-GB', { weekday: 'long' })}, ${now.getDate()} ${now.toLocaleDateString('en-GB', { month: 'long' })}`

test.describe('views cross-fade', () => {
  test('section switches, Back and Forward arrive whole under a fade', async () => {
    const ws = await launch(SOURCE)
    try {
      const { page } = ws
      await gotoSection(page, 'Notebook')
      arrivesWhole(await record(page, 700, () => sidebar(page, 'Calendar').click()), ['Notebook', TODAY])
      await page.waitForTimeout(200)
      arrivesWhole(await record(page, 700, () => sidebar(page, 'Notebook').click()), [TODAY, 'Notebook'])
      await page.waitForTimeout(200)
      arrivesWhole(await record(page, 700, () => page.keyboard.press('ControlOrMeta+[')), ['Notebook', TODAY])
      await page.waitForTimeout(200)
      arrivesWhole(await record(page, 700, () => page.keyboard.press('ControlOrMeta+]')), [TODAY, 'Notebook'])
    } finally {
      await ws.close()
    }
  })

  test("the Calendar's next day fades in whole", async () => {
    const ws = await launch(SOURCE)
    try {
      const { page } = ws
      await gotoSection(page, 'Calendar')
      await expect(page.locator('.block-editor-input', { hasText: "Today's note" })).toBeVisible()
      const frames = await record(page, 700, () => page.locator('button', { hasText: 'Next day' }).click())
      // The next day is empty: its title changes, and no frame is blank.
      for (const f of frames) expect(f.title).not.toBe('')
      expect(frames.some((f) => f.fading)).toBe(true)
      expect(present(frames[frames.length - 1]).title).not.toContain('Today')
    } finally {
      await ws.close()
    }
  })

  test("a hoist runs no fade of the view, and its rows fade in under the title's morph", async () => {
    const ws = await launch(SOURCE)
    try {
      const { page } = ws
      await gotoSection(page, 'Notebook')
      const frames = await record(page, 700, () =>
        page.locator(`.outline-item-row[data-row-block-id="${BRAVO}"] .outline-item-bullet`).first().dblclick())
      expect(frames.some((f) => f.fading)).toBe(false)
      const first = present(frames.find((f) => f.title === 'Bravo one'))
      expect(first.rows.map((r) => r.text)).toEqual(['b1', 'b2'])
      // Still fading in when the title first shows, and opaque by the end: a
      // row that popped in would be opaque from its first frame. The fade
      // runs on the clock, so a slow first frame after the hoist finds it
      // further along (0.6 at worst seen), and a bound below that was a
      // frame-timing race (TASKS.md, Tests & tooling, 2026-10-15).
      expect(present(first.rows[0]).opacity).toBeLessThan(1)
      expect(present(frames[frames.length - 1]).rows.every((r) => r.opacity === 1)).toBe(true)
    } finally {
      await ws.close()
    }
  })

  // The Inbox of 2026-11-19, with a recording: a clone's page opened with
  // no flight. A clone row rests as a pill, with no editor, and its bullet
  // recorded nothing for the title to fly in from.
  test("a clone row's hoist flies its title in from the pill", async () => {
    const CLONE = 'vf000000-0000-4000-a000-000000000002'
    const ws = await launch(SOURCE.replace('*** Charlie\n', `*** Charlie\n*** A node in two places\n${drawer(CLONE)}`).replace("****** Today's note\n", `****** Today's note\n****** [[id:${CLONE}][A node in two places]]\n`))
    try {
      const { page } = ws
      /** The title's transform on each frame for 700 ms after a double click on `bullet`. */
      const flight = async (bullet: ReturnType<Page['locator']>) => {
        const frames = page.evaluate(() => new Promise<string[]>((resolve) => {
          const out: string[] = []
          const start = performance.now()
          const tick = () => {
            const morph = document.querySelector<HTMLElement>('.app-main .hoist-title-morph')
            if (morph !== null) out.push(morph.style.transform)
            if (performance.now() - start < 700) requestAnimationFrame(tick)
            else resolve(out)
          }
          requestAnimationFrame(tick)
        }))
        await bullet.dblclick()
        return frames
      }
      // From its day, then from Home: the second open found no row by the
      // place the node was last opened from, and only the bullet's own
      // record could say where the pill stood.
      for (const section of ['Calendar', 'Notebook']) {
        await gotoSection(page, section)
        await page.waitForTimeout(400)
        const bullet = page.locator(`.app-main .outline-item-row[data-row-block-id="${CLONE}"] .outline-item-bullet`).first()
        await expect(bullet).toHaveAttribute('data-glyph', 'diamond')
        const transforms = await flight(bullet)
        // The title's first frame stands where the pill stood, smaller, and it settles in place.
        expect(transforms[0], section).toMatch(/scale\(0\.\d+\)/)
        expect(transforms[transforms.length - 1]).toMatch(/none|translateX\(0px\) translateY\(0px\) scale\(1\)/)
        await page.keyboard.press('ControlOrMeta+[')
        await page.waitForTimeout(400)
      }
    } finally {
      await ws.close()
    }
  })

  // The old view's picture holds the graph's canvas, a fixed child of the
  // main column, so the graph fades out as a view does (TASKS.md, 2026-10-18).
  test('a switch into the graph and out of it fades, and the graph’s own fade is its first build’s', async () => {
    const ws = await launch(SOURCE)
    try {
      const { page } = ws
      await gotoSection(page, 'Notebook')
      await record(page, 700, () => sidebar(page, 'Graph').click())
      await expect(page.locator('.graph-view:not(.graph-view--loading)')).toBeVisible()
      await page.waitForTimeout(400)
      for (let visit = 0; visit < 2; visit++) {
        const out = await record(page, 700, () => sidebar(page, 'Notebook').click())
        expect(out.some((f) => f.fading)).toBe(true)
        expect(out.find((f) => f.duration !== null)?.duration).toBe(280)
        expect(present(out[out.length - 1]).fading).toBe(false)
        await page.waitForTimeout(200)
        // The kept scene comes back under the view's fade alone: its own
        // was its first build's.
        const into = await record(page, 700, () => sidebar(page, 'Graph').click())
        expect(into.some((f) => f.fading)).toBe(true)
        expect(into.some((f) => f.graphFade)).toBe(false)
        expect(present(into[into.length - 1]).fading).toBe(false)
        await page.waitForTimeout(200)
      }
    } finally {
      await ws.close()
    }
  })

  // The Inbox, 2026-11-13, with a recording: the graph flashed over the
  // sidebar on its way in and on its way out. The fade's pictures draw above
  // the whole window, and the graph is a full-window layer of the main
  // column; they are cut at the sidebar's edge. Read mid-fade, the sidebar's
  // strip is the same with the pictures as without them; uncut, the graph's
  // nodes show there, which proves the graph reaches under the sidebar.
  test('the graph never shows over the sidebar while a fade runs', async () => {
    const many = Array.from({ length: 120 }, (_, i) => `**** Row ${i} [[id:${BRAVO}][Bravo one]]\n`).join('')
    const ws = await launch(SOURCE.replace('*** Charlie\n', `*** Charlie\n${many}`))
    try {
      const { page } = ws
      await gotoSection(page, 'Notebook')
      await sidebar(page, 'Graph').click()
      await expect(page.locator('.graph-view:not(.graph-view--loading)')).toBeVisible()
      await page.waitForTimeout(1500)
      // Panned left, so the graph runs under the sidebar, as a big one does.
      await page.mouse.move(700, 600)
      await page.mouse.down()
      await page.mouse.move(250, 600, { steps: 10 })
      await page.mouse.up()
      await page.waitForTimeout(500)
      const look = async (gesture: () => Promise<void>) => {
        await gesture()
        await page.waitForFunction(() => document.getAnimations().some((a) => (a.effect as KeyframeEffect | null)?.pseudoElement === '::view-transition-group(main-view)'), null, { polling: 'raf', timeout: 5_000 })
        await page.evaluate(() => {
          // Every animation, the sidebar item's hover and active fades
          // with the fade's, so nothing moves between the three pictures.
          for (const a of document.getAnimations()) {
            a.pause()
            if ((a.effect as KeyframeEffect | null)?.pseudoElement?.includes('view-transition') === true) a.currentTime = 100
          }
        })
        const [edge, height] = await page.evaluate(() => { const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; return [inPage(document.querySelector('aside.sidebar')).getBoundingClientRect().right, innerHeight] })
        const clip = { x: 0, y: 60, width: Math.floor(edge) - 2, height: height - 60 }
        const strip = (css: string) => page.evaluate((css) => {
          let el = document.getElementById('fade-probe')
          if (el === null) { el = document.createElement('style'); el.id = 'fade-probe'; document.head.appendChild(el) }
          el.textContent = css
        }, css).then(() => page.screenshot({ clip }))
        const cut = await strip('')
        const none = await strip('::view-transition-group(main-view) { visibility: hidden !important; }')
        const whole = await strip('::view-transition-group(main-view) { clip-path: none !important; }')
        await strip('')
        await page.evaluate(() => { for (const a of document.getAnimations()) a.play() })
        await page.waitForFunction(() => !document.documentElement.classList.contains('view-fading'), null, { timeout: 5_000 })
        expect(await pixelsDiffer(page, cut, none)).toBeLessThanOrEqual(4)
        expect(await pixelsDiffer(page, whole, none)).toBeGreaterThan(20)
      }
      // Out of the graph: the old view's picture holds it.
      await look(() => sidebar(page, 'Notebook').click())
      await page.waitForTimeout(300)
      // Into it: the new view's.
      await look(() => sidebar(page, 'Graph').click())
    } finally {
      await ws.close()
    }
  })

  // The pictures draw above the whole window, Settings included, and its
  // frosted glass can't blur a picture of its own (TASKS.md, 2026-10-08).
  test('a switch under the Settings window runs no fade, and the window stays on top', async () => {
    const ws = await launch(SOURCE)
    try {
      const { page } = ws
      await gotoSection(page, 'Notebook')
      await page.keyboard.press('ControlOrMeta+,')
      await expect(page.locator('.settings-pane')).toBeVisible()
      const frames = await record(page, 700, () => sidebar(page, 'Calendar').click())
      expect(frames.some((f) => f.fading)).toBe(false)
      await expect(page.locator('.block-editor-input', { hasText: "Today's note" })).toBeVisible()
      await expect(page.locator('.settings-pane')).toBeVisible()
      // Closed, a switch fades again.
      await page.keyboard.press('Escape')
      await expect(page.locator('.settings-pane')).toHaveCount(0)
      const after = await record(page, 700, () => sidebar(page, 'Notebook').click())
      expect(after.some((f) => f.fading)).toBe(true)
    } finally {
      await ws.close()
    }
  })
})
