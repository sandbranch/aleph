// Switching Settings to a section paints the old page, then the new one, and
// never a frame with the content area empty between them (design-system D45:
// a view arrives whole). Every painted frame from the click is read after
// layout and just before paint, as `tab-frames.ts` reads the tab strips.
// Connections and Places once drew nothing until their settings were read
// (backlog #1832).

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { launchWith } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

interface SectionFrame {
  /** Milliseconds from the click. */
  t: number
  title: string
  /** The rail's highlighted item, or '' with no pane. */
  rail: string
  /** What the content area's page opens with: another page, another text. */
  page: string
  /** The content area holds something drawn: an element with a box. */
  drawn: boolean
}

declare global {
  interface Window {
    /** The frames the sampler is reading; set by `startFrames`. */
    sectionFrames: Promise<SectionFrame[]>
  }
}

/** Reads the pane on every painted frame for `ms` from the next click, or from `event` fired on the window. */
async function startFrames(page: Page, ms: number, event: string | null = null): Promise<void> {
  await page.evaluate(
    ([ms, event]) => {
      window.sectionFrames = new Promise<SectionFrame[]>((resolve) => {
        const frames: SectionFrame[] = []
        let pressAt = Infinity
        const press = () => {
          pressAt = performance.now()
        }
        if (event === null) document.addEventListener('click', press, { capture: true, once: true })
        else window.addEventListener(event, press, { capture: true, once: true })
        const start = performance.now()
        const probe = document.createElement('div')
        probe.style.cssText = 'position:fixed;left:-50px;top:0;width:1px;height:1px;pointer-events:none'
        document.body.appendChild(probe)
        const ro = new ResizeObserver(() => {
          const now = performance.now()
          if (now > pressAt) {
            const content = document.querySelector<HTMLElement>('.settings-pane-content')
            const kid = content?.firstElementChild
            frames.push({
              t: now - pressAt,
              title: document.querySelector('.settings-pane-title')?.textContent.trim() ?? '',
              rail: document.querySelector('.settings-pane-nav .sidebar-item--active')?.textContent.trim() ?? '',
              page: kid?.textContent.slice(0, 60) ?? '',
              drawn: kid !== null && kid !== undefined && kid.getBoundingClientRect().height > 0,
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
    },
    [ms, event] as const,
  )
}

const readFrames = (page: Page) => page.evaluate(() => window.sectionFrames)
const pageNow = (page: Page) => page.evaluate(() => document.querySelector('.settings-pane-content')?.firstElementChild?.textContent.slice(0, 60) ?? '')

test('switching Settings to a section never paints the content area empty', async () => {
  const ws = await launchWith(
    `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer('00000000-0000-0000-0000-000000000008')}*** A row of yours\n${drawer('cn000000-0000-4000-a000-000000000001')}`,
  )
  const { page } = ws
  try {
    await page.keyboard.press('ControlOrMeta+,')
    await expect(page.locator('.settings-pane')).toBeVisible()
    await expect(page.locator('.settings-pane-content > *').first()).toBeVisible()
    const rows = await page.locator('.settings-pane-nav .sidebar-item').allInnerTexts()
    const labels = rows.map((r) => r.trim())
    // Every section after the one the pane opens on, and back to it.
    const order = labels.slice(1).concat(labels.slice(0, 1))
    const report: string[] = []
    for (const label of order) {
      const was = await pageNow(page)
      await startFrames(page, 700)
      await page.locator('.settings-pane-nav .sidebar-item', { hasText: new RegExp(`^\\s*${label}\\s*$`) }).click()
      await expect(page.locator('.settings-pane-title')).toHaveText(label)
      const frames = await readFrames(page)
      const first = frames[0]
      const arrived = frames.find((f) => f.page !== was && f.drawn)
      report.push(
        `${label}: rail and title at ${first === undefined ? 'never' : first.t.toFixed(0)} ms, new page first drawn at ${arrived === undefined ? 'never' : arrived.t.toFixed(0)} ms`,
      )
      // The press is answered in the first painted frame: the rail and the title name the section.
      const late = frames.filter((f) => f.rail !== label || f.title !== label)
      expect.soft(late, `${label}: frames where the rail or title is not the clicked section, ${JSON.stringify(late)}`).toEqual([])
      const empty = frames.filter((f) => !f.drawn)
      expect.soft(empty, `${label}: frames with the content area empty, ${JSON.stringify(empty)}`).toEqual([])
      expect.soft(arrived, `${label}: never drawn`).toBeDefined()
    }
    console.log(report.join('\n'))
  } finally {
    await ws.close()
  }
})

// Opening Settings straight onto a section that reads first (the Map's card
// with no places does it): measured, not asserted, since the pane's own entrance covers it.
test('opening Settings onto Places: the frames from the request', async () => {
  const ws = await launchWith(`* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer('00000000-0000-0000-0000-000000000008')}`)
  const { page } = ws
  try {
    await startFrames(page, 700, 'aleph:open-settings-at')
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('aleph:open-settings-at', { detail: { section: 'places', row: '' } }))
    })
    await expect(page.locator('.settings-pane-content > *').first()).toBeVisible()
    const frames = await readFrames(page)
    const firstDrawn = frames.find((f) => f.drawn)
    const lines = frames.slice(0, 8).map((f) => `${f.t.toFixed(0)} ms rail=${f.rail} title=${f.title} drawn=${String(f.drawn)}`)
    console.log(`Opened onto Places, first drawn at ${firstDrawn === undefined ? 'never' : firstDrawn.t.toFixed(0)} ms\n${lines.join('\n')}`)
  } finally {
    await ws.close()
  }
})
