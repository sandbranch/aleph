// Writing mode from where Aleph opens, and its dimming frame by frame. The View
// menu's item starts the mode on Today, in the paged Calendar and in the
// continuous one, on the Notebook and on a node, and is grey on a page the mode
// doesn't take, where it did nothing and said nothing (backlog #2094). Every
// change of the dimming is a fade to be seen: a row passes through the inks
// between over `slow`, with no frame taking more than a fifth of the way, where
// the first took over half (backlog #2095).

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, launchOn, launchWith, type Workspace } from './workspace.js'
import { PAGE } from './line-frames.js'
import { editorWithText } from './rows.js'
import { CALENDAR_NOW, continuous } from './calendar-days.js'
import { drawer } from '../test-support/org-headings.js'

const id = (n: number) => `wm209500-0000-4000-a000-${String(n).padStart(12, '0')}`
const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Harbour log
${drawer(id(0))}${Array.from({ length: 12 }, (_, i) => `**** Mooring ${i + 1}\n${drawer(id(i + 1))}`).join('')}`

const MODE = '.app-layout[data-writing-mode="on"]'
const DIM = 0.35

const item = ({ app }: Workspace) =>
  app.evaluate(({ Menu }) => {
    const it = Menu.getApplicationMenu()?.getMenuItemById('writing-mode')
    return { checked: it?.checked, enabled: it?.enabled }
  })

/** The View menu's Writing Mode, picked: a grey item does nothing, as in the menu itself. */
const pick = ({ app }: Workspace) =>
  app.evaluate(({ Menu }) => {
    const it = Menu.getApplicationMenu()?.getMenuItemById('writing-mode')
    if (it?.enabled === true) (it.click as () => void).call(it)
  })

/** In by the menu, and out by it. */
async function inAndOut(ws: Workspace): Promise<void> {
  await expect.poll(() => item(ws)).toEqual({ checked: false, enabled: true })
  await pick(ws)
  await expect(ws.page.locator(MODE)).toHaveCount(1)
  await expect.poll(() => item(ws)).toEqual({ checked: true, enabled: true })
  await pick(ws)
  await expect(ws.page.locator(MODE)).toHaveCount(0)
  await expect.poll(() => item(ws)).toEqual({ checked: false, enabled: true })
}

test('the View menu starts writing mode on Today as Aleph opens, on the Notebook and on a node, and is grey where the mode can’t go', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    // As it opens, before anything else is pressed.
    await expect(page.locator(`${PAGE} .section-title`)).toBeVisible()
    await inAndOut(ws)
    // The mode leaves the day's title alone above its rows, and dims it as a row has the caret.
    const nav = page.locator(`${PAGE} .calendar-nav, ${PAGE} .section-title-wrapper .page-view-button`)
    await expect(nav).toHaveCount(2)
    await page.locator(`${PAGE} .outline-item-add-row, ${PAGE} .block-editor-input`).first().click()
    await page.keyboard.type('Harbour walk')
    await pick(ws)
    await expect(page.locator(MODE)).toHaveCount(1)
    await expect(nav).toHaveCount(0)
    await expect(page.locator(`${PAGE} .section-title`)).toHaveCSS('opacity', String(DIM))
    await pick(ws)
    await expect(nav).toHaveCount(2)
    await expect(page.locator(`${PAGE} .section-title`)).toHaveCSS('opacity', '1')
    for (const section of ['Library', 'Tags', 'Graph']) {
      await gotoSection(page, section)
      await expect.poll(() => item(ws), section).toEqual({ checked: false, enabled: false })
    }
    await gotoSection(page, 'Notebook')
    await inAndOut(ws)
    await editorWithText(page, 'Harbour log').click()
    await page.keyboard.press('ControlOrMeta+.')
    await expect(page.locator(`${PAGE} .hoist-title`)).toContainText('Harbour log')
    await inAndOut(ws)
  } finally {
    await ws.close()
  }
})

test('the continuous Calendar takes the mode too, from the same menu item', async () => {
  const ws = await launchOn(CALENDAR_NOW)(SOURCE)
  try {
    await continuous(ws.page)
    await inAndOut(ws)
  } finally {
    await ws.close()
  }
})

/** The rows' inks at one frame, in the order asked. */
interface Frame {
  now: number
  inks: number[]
}
interface Recorder {
  inks: Frame[]
}

/** The ink of the rows that read `texts`, at every frame from before `act` until it has settled. */
async function inks(page: Page, texts: string[], act: () => Promise<void>): Promise<Array<Array<{ now: number; ink: number }>>> {
  await page.evaluate(
    ([root, wanted]) => {
      const w = window as Window & Partial<Recorder>
      const frames: Frame[] = []
      w.inks = frames
      const step = (now: number) => {
        // Another recording took its place.
        if (w.inks !== frames) return
        const rows = [...document.querySelectorAll(`${root} .outline-item-row`)]
        frames.push({
          now,
          inks: wanted.map((text) => {
            const row = rows.find((r) => (r.querySelector('.block-editor-input')?.textContent ?? '').replace('\u200B', '') === text)
            return row === undefined ? NaN : Number(getComputedStyle(row).opacity)
          }),
        })
        requestAnimationFrame(step)
      }
      requestAnimationFrame(step)
    },
    [PAGE, texts] as const,
  )
  await act()
  await page.waitForTimeout(700)
  const frames = await page.evaluate(() => {
    const w = window as Window & Partial<Recorder>
    const kept = w.inks ?? []
    w.inks = []
    return kept
  })
  return texts.map((_, i) => frames.map((f) => ({ now: f.now, ink: f.inks[i] ?? NaN })).filter((f) => !Number.isNaN(f.ink)))
}

/** A fade from one ink to the other: between the two for 180 ms at least, and no more than a fifth of the way in 17 ms. */
function expectFade(frames: Array<{ now: number; ink: number }> | undefined, from: number, to: number, what: string): void {
  const all = frames ?? []
  expect(all[0]?.ink, `${what}: before`).toBeCloseTo(from, 2)
  expect(all.at(-1)?.ink, `${what}: after`).toBeCloseTo(to, 2)
  const between = all.filter(({ ink }) => ink > DIM + 0.005 && ink < 0.995)
  const said = between.map(({ ink }) => ink.toFixed(2)).join(' ')
  expect((between.at(-1)?.now ?? 0) - (between[0]?.now ?? 0), `${what}: ms between, ${said}`).toBeGreaterThanOrEqual(180)
  // A frame the Mac dropped counts as the frames it stood for.
  const steps = all.slice(1).map((f, i) => {
    const before = all[i] ?? f
    return Math.abs(f.ink - before.ink) / Math.max(1, Math.round((f.now - before.now) / 17))
  })
  expect(Math.max(...steps), `${what}: the largest step, ${said}`).toBeLessThanOrEqual((1 - DIM) / 5)
}

test('every change of the dimming fades through the inks between: in, row to row, Enter, a scroll, a key, out', async () => {
  test.setTimeout(90_000)
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await gotoSection(page, 'Notebook')
    await editorWithText(page, 'Harbour log').click()
    await page.keyboard.press('ControlOrMeta+.')
    await editorWithText(page, 'Mooring 6').click()
    await expect(editorWithText(page, 'Mooring 6')).toBeFocused()

    const [other] = await inks(page, ['Mooring 9'], () => pick(ws))
    expectFade(other, 1, DIM, 'going in')

    const [left, reached] = await inks(page, ['Mooring 6', 'Mooring 7'], () => page.keyboard.press('ArrowDown'))
    expectFade(left, 1, DIM, 'the row left')
    expectFade(reached, DIM, 1, 'the row reached')

    await page.keyboard.press('ControlOrMeta+ArrowRight')
    const [above] = await inks(page, ['Mooring 7'], () => page.keyboard.press('Enter'))
    expectFade(above, 1, DIM, 'the row above an Enter')

    const box = await page.locator(PAGE).boundingBox()
    if (box === null) throw new Error('no page')
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    const [lifted] = await inks(page, ['Mooring 9'], () => page.mouse.wheel(0, 40))
    expectFade(lifted, DIM, 1, 'a scroll by hand')
    const [back] = await inks(page, ['Mooring 9'], () => page.keyboard.type('x'))
    expectFade(back, 1, DIM, 'the next key')

    const [out] = await inks(page, ['Mooring 9'], () => pick(ws))
    expectFade(out, DIM, 1, 'going out')
    await expect(page.locator('.app-layout[data-writing-fade]')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})
