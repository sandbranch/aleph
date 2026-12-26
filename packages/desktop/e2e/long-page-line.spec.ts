// The line you are on holds still on a page of 1,200 rows (backlog #2021), read
// in every painted frame. In writing mode an arrow up brings in a row the
// window has never measured, above the view: the hold and the window each moved
// the page for it, so the line stood 4 px off for a frame. An Enter's row stays
// from the frame it is made: a key pressed as a list read landed took it away
// for a few frames, with the caret, and letters or a stray row went to the
// page's end. A scroll with no writing mode moves the rows by what it scrolled:
// a row let go far above it took its estimate back, and the view moved with it.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, launchWith, workspaceText, type Workspace } from './workspace.js'
import { offNow, PAGE, startLineFrames, stopLineFrames, worst } from './line-frames.js'
import { clickAtEnd } from './rows.js'
import { drawer } from '../test-support/org-headings.js'

const LONG = 'e2021000-0000-4000-b000-000000000001'
const rowId = (i: number) => `e2021000-0000-4000-a000-${String(i).padStart(12, '0')}`
const N = 1_200
const SOURCE =
  `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer('00000000-0000-0000-0000-000000000008')}` +
  `*** See [[id:${LONG}][The long page]]\n${drawer(rowId(0))}*** The long page\n${drawer(LONG)}` +
  Array.from({ length: N }, (_, i) => `**** Row ${i + 1}\n${drawer(rowId(i + 1))}`).join('')

/** The long page open, and `text`'s row in the middle of the view, reached from the page's top or its end. */
async function openAt({ page }: Workspace, text: string, from: 'top' | 'end'): Promise<void> {
  await gotoSection(page, 'Notebook')
  await page.locator('.inline-link', { hasText: 'The long page' }).click()
  await expect(page.locator(`${PAGE} .block-editor-input`, { hasText: /^Row 1$/ })).toBeVisible()
  const row = page.locator(`${PAGE} .block-editor-input`, { hasText: new RegExp(`^${text}$`) })
  await expect
    .poll(
      async () => {
        await page.locator(PAGE).evaluate((el, end) => {
          if (end) el.scrollTo({ top: el.scrollHeight })
          else el.scrollBy({ top: 600 })
        }, from === 'end')
        return row.count()
      },
      { intervals: [60], timeout: 30_000 },
    )
    .toBe(1)
  await row.evaluate((el) => {
    el.scrollIntoView({ block: 'center' })
  })
  await clickAtEnd(row)
  await expect(row).toBeFocused()
}

async function startWriting(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.getByRole('dialog', { name: 'Actions' })).toBeVisible()
  await page.keyboard.type('Start writing mode')
  await page.keyboard.press('Enter')
  await expect(page.locator('.app-layout[data-writing-mode]')).toHaveCount(1)
  await expect.poll(() => offNow(page)).toBeLessThanOrEqual(1)
}

test('in writing mode, forty arrows up from the end of the page keep the line at its height in every painted frame', async () => {
  test.setTimeout(90_000)
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await openAt(ws, `Row ${N}`, 'end')
    await startWriting(page)
    await startLineFrames(page)
    for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowUp', { delay: 30 })
    await page.waitForTimeout(150)
    const { off, frames } = worst(await stopLineFrames(page))
    expect(frames).toBeGreaterThan(40)
    expect(off).toBeLessThanOrEqual(1)
  } finally {
    await ws.close()
  }
})

for (const writing of [true, false]) {
  test(`${writing ? 'in writing mode' : 'on the page as it is'}, twenty lines typed in its middle each keep their row, their caret and every letter`, async () => {
    test.setTimeout(90_000)
    const ws = await launchWith(SOURCE)
    const { page } = ws
    try {
      await openAt(ws, 'Row 600', 'top')
      if (writing) await startWriting(page)
      await startLineFrames(page)
      const lines = Array.from({ length: 20 }, (_, i) => `Line ${i + 1}`)
      for (const line of lines) {
        await page.keyboard.press('Enter')
        await page.keyboard.type(line, { delay: 15 })
      }
      await page.waitForTimeout(150)
      const frames = await stopLineFrames(page)
      expect(frames.filter((f) => f.mid === null)).toHaveLength(0)
      // In the files: the lines right under row 600, and no row more anywhere.
      const inFiles = () => [...workspaceText(ws.dir).matchAll(/^\*{4} ?(.*)$/gm)].map((m) => m[1] ?? '')
      await expect.poll(() => inFiles().includes('Line 20'), { timeout: 10_000 }).toBe(true)
      expect(inFiles()).toEqual([
        ...Array.from({ length: 600 }, (_, i) => `Row ${i + 1}`),
        ...lines,
        ...Array.from({ length: 600 }, (_, i) => `Row ${i + 601}`),
      ])
    } finally {
      await ws.close()
    }
  })
}

test('a scroll through its middle with no writing mode moves the rows by what it scrolled, frame by frame', async () => {
  test.setTimeout(90_000)
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await openAt(ws, 'Row 560', 'top')
    // One row's height a frame: each row leaving the window, or let go, shows as a jump of its own.
    const jumps = await page.locator(PAGE).evaluate(async (el) => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
      const tops = () =>
        new Map([...el.querySelectorAll<HTMLElement>('.outline-window-item')].map((item) => [item.textContent, item.getBoundingClientRect().top]))
      const out: number[] = []
      let before = tops()
      for (let i = 0; i < 120; i++) {
        el.scrollTop += 28
        await frame()
        await frame()
        const now = tops()
        const moved = [...now].flatMap(([text, top]) => {
          const was = before.get(text)
          return was === undefined || top < 0 || top > window.innerHeight ? [] : [top - was + 28]
        })
        out.push(moved.length === 0 ? Infinity : Math.max(...moved.map(Math.abs)))
        before = now
      }
      return out
    })
    expect(Math.max(...jumps)).toBeLessThanOrEqual(1)
  } finally {
    await ws.close()
  }
})
