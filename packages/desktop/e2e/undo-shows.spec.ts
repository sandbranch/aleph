// Undo shows what it changed (docs/plans/u3b-rows-undo-views.md, item 3;
// design-system D44). The caret goes back where it stood when the step
// began, and the rows the step touched take the accent wash for a moment.

import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { gotoSection, launchWith } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'
import { editorWithText } from './rows.js'

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Alpha
*** Bravo one
*** Charlie
*** Delta four
*** Echo
`

/** Focus the row reading `text` and put the caret `offset` characters in. */
async function caretAt(page: Page, text: string, offset: number) {
  await editorWithText(page, text).click()
  await page.evaluate((offset) => {
    const inPage = <T>(v: T | null | undefined): T => {
      if (v === null || v === undefined) throw new Error('expected a value')
      return v
    }
    const el = document.activeElement as HTMLElement
    const range = document.createRange()
    range.setStart(inPage(el.firstChild), offset)
    range.collapse(true)
    const sel = inPage(window.getSelection())
    sel.removeAllRanges()
    sel.addRange(range)
  }, offset)
  await page.waitForTimeout(150)
}

/** The focused row's text and the caret's offset in it. */
function caret(page: Page) {
  return page.evaluate(() => {
    const inPage = <T>(v: T | null | undefined): T => {
      if (v === null || v === undefined) throw new Error('expected a value')
      return v
    }
    const el = document.activeElement as HTMLElement
    const sel = inPage(window.getSelection())
    const pre = document.createRange()
    pre.selectNodeContents(el)
    pre.setEnd(sel.getRangeAt(0).startContainer, sel.getRangeAt(0).startOffset)
    return { text: el.textContent.replace(/\u200b/g, ''), offset: pre.toString().replace(/\u200b/g, '').length }
  })
}

/** The rows that carry the mark, sampled every frame for `ms`. */
function marked(page: Page, ms: number) {
  return page.evaluate(
    (ms) =>
      new Promise<string[]>((resolve) => {
        const seen = new Set<string>()
        const start = performance.now()
        const tick = () => {
          for (const row of document.querySelectorAll('[data-undo-mark]')) {
            seen.add((row.querySelector('.block-editor-input')?.textContent ?? row.textContent).trim())
          }
          if (performance.now() - start < ms) requestAnimationFrame(tick)
          else resolve([...seen].sort())
        }
        requestAnimationFrame(tick)
      }),
    ms,
  )
}

/** The wash's alpha on the marked row in each painted frame, from the next Ctrl/Cmd+Z, read after layout and before paint. */
function washFrames(page: Page, ms: number) {
  return page.evaluate(
    (ms) =>
      new Promise<Array<{ t: number; alpha: number; marked: boolean }>>((resolve) => {
        const frames: Array<{ t: number; alpha: number; marked: boolean }> = []
        let at = Infinity
        document.addEventListener(
          'keydown',
          () => {
            at = performance.now()
          },
          { capture: true, once: true },
        )
        const probe = document.createElement('div')
        probe.style.cssText = 'position:fixed;left:-50px;top:0;width:1px;height:1px;pointer-events:none'
        document.body.appendChild(probe)
        // rgba(r, g, b, a), or the modern forms (`oklab(l a b / a)`), whose alpha is 1 when it has no slash.
        const alphaOf = (c: string) => {
          const slash = /\/\s*([-\d.e]+)(%?)/.exec(c)
          if (slash !== null) return parseFloat(slash[1] ?? '1') / (slash[2] === '%' ? 100 : 1)
          const m = /^rgba\(([^)]+)\)/.exec(c)
          return m === null ? 1 : parseFloat((m[1] ?? '').split(',')[3] ?? '1')
        }
        const start = performance.now()
        const ro = new ResizeObserver(() => {
          const now = performance.now()
          if (now > at) {
            const row = document.querySelector<HTMLElement>('.outline-item-row[data-undo-mark]')
            const target = row ?? document.querySelector<HTMLElement>('.outline-item-row')
            frames.push({ t: now - at, alpha: target === null ? 0 : alphaOf(getComputedStyle(target).backgroundColor), marked: row !== null })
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
      }),
    ms,
  )
}

async function open() {
  const ws = await launchWith(SOURCE)
  await gotoSection(ws.page, 'Notebook')
  return ws
}

async function paste(app: ElectronApplication, page: Page, text: string) {
  await app.evaluate(({ clipboard }, t) => clipboard.writeText(t), text)
  await page.keyboard.press('ControlOrMeta+v')
  await page.waitForTimeout(500)
}

test.describe('undo shows what it changed', () => {
  test('undoing a Tab puts the caret back where it was, and marks the row', async () => {
    const ws = await open()
    try {
      const { page } = ws
      await caretAt(page, 'Charlie', 3)
      await page.keyboard.press('Tab')
      await page.waitForTimeout(400)
      const marks = marked(page, 400)
      await page.keyboard.press('ControlOrMeta+z')
      expect(await marks).toEqual(['Charlie'])
      await expect.poll(() => caret(page)).toEqual({ text: 'Charlie', offset: 3 })
      // The mark goes.
      await page.waitForTimeout(800)
      await expect(page.locator('[data-undo-mark]')).toHaveCount(0)
    } finally {
      await ws.close()
    }
  })

  for (const scheme of ['light', 'dark'] as const) {
    test(`the wash arrives at full strength in the first frame and fades to rest (${scheme})`, async () => {
      const ws = await open()
      try {
        const { page } = ws
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'no-preference' })
        await caretAt(page, 'Charlie', 3)
        await page.keyboard.press('Tab')
        await page.waitForTimeout(400)
        await page.locator('.outline-item-row').first().hover()
        const frames = washFrames(page, 1100)
        await page.keyboard.press('ControlOrMeta+z')
        const all = await frames
        const marked = all.filter((f) => f.marked)
        expect(marked.length, JSON.stringify(all.slice(0, 5))).toBeGreaterThan(20)
        const first = marked[0]
        const last = marked[marked.length - 1]
        if (first === undefined || last === undefined) throw new Error('no marked frame')
        const at = (ms: number) => (marked.find((f) => f.t - first.t >= ms)?.alpha ?? NaN).toFixed(3)
        console.log(
          `wash alpha (${scheme}): first ${first.alpha.toFixed(3)}, 100 ms ${at(100)}, 300 ms ${at(300)}, 500 ms ${at(500)}, last ${last.alpha.toFixed(3)}, ${marked.length} frames`,
        )
        const peak = Math.max(...marked.map((f) => f.alpha))
        expect(peak).toBeGreaterThan(0.05)
        // The first marked frame is the wash at full strength.
        expect(first.alpha).toBeGreaterThanOrEqual(peak * 0.9)
        expect(first.t).toBeLessThan(150)
        // It only fades: no frame is stronger than the one before, past a rounding step.
        for (const [i, f] of marked.entries()) expect(f.alpha, `frame ${i}`).toBeLessThanOrEqual((marked[i - 1]?.alpha ?? 1) + 0.005)
        // About half gone around 300 ms, and the last frames sit at rest with no jump.
        const mid = marked.find((f) => f.t - first.t >= 300)
        expect(mid?.alpha ?? 1).toBeLessThan(peak * 0.75)
        const span = last.t - first.t
        expect(span).toBeGreaterThanOrEqual(500)
        expect(span).toBeLessThanOrEqual(750)
        expect(last.alpha, 'the last marked frame is near rest').toBeLessThan(peak * 0.1)
        const rest = all.filter((f) => !f.marked && f.t > last.t)
        for (const f of rest) expect(f.alpha).toBeLessThan(0.02)
      } finally {
        await ws.close()
      }
    })
  }

  test('undoing a split puts the caret back at the split', async () => {
    const ws = await open()
    try {
      const { page } = ws
      await caretAt(page, 'Delta four', 3)
      await page.keyboard.press('Enter')
      await page.waitForTimeout(400)
      await expect(editorWithText(page, 'ta four')).toHaveCount(1)
      await page.keyboard.press('ControlOrMeta+z')
      await expect.poll(() => caret(page)).toEqual({ text: 'Delta four', offset: 3 })
    } finally {
      await ws.close()
    }
  })

  test('undoing a pasted block of lines puts the caret back where the paste went in', async () => {
    const ws = await open()
    try {
      const { page } = ws
      await caretAt(page, 'Bravo one', 5)
      await paste(ws.app, page, 'x\ny')
      await expect(editorWithText(page, 'Bravox')).toHaveCount(1)
      await page.keyboard.press('ControlOrMeta+z')
      await expect.poll(() => caret(page)).toEqual({ text: 'Bravo one', offset: 5 })
    } finally {
      await ws.close()
    }
  })

  test('undoing a delete brings the row back marked, and redo marks nothing it took', async () => {
    const ws = await open()
    try {
      const { page } = ws
      await editorWithText(page, 'Charlie').click({ modifiers: ['ControlOrMeta'] })
      await page.waitForTimeout(150)
      await page.keyboard.press('Backspace')
      await page.waitForTimeout(400)
      const undoMarks = marked(page, 400)
      await page.keyboard.press('ControlOrMeta+z')
      expect(await undoMarks).toEqual(['Charlie'])
      await page.waitForTimeout(800)
      const redoMarks = marked(page, 400)
      await page.keyboard.press('ControlOrMeta+Shift+z')
      expect(await redoMarks).toEqual([])
    } finally {
      await ws.close()
    }
  })
})
