// A disclosure header's chevron stands on the centre of its label's capitals,
// within 0.75px, closed and open, in both themes, read from the pixels
// (macedotavares/aleph-backlog#1839; the alignment rule of docs/testing.md).
// `DisclosureToggle` is shared by Properties, a search's Search, the
// References headers and the Graph card's Tuning, so two of its places stand
// for all: a References header ("Mentioned in") and the Graph card's Tuning.
// The label's reference is its first capital, a run with no descender.

import { expect, test, type Locator, type Page } from '@playwright/test'
import { present } from '@aleph/shared'
import { centreBelow, inkIn, textInk } from './ink.js'
import { waitForGraph } from './graph.js'
import { gotoSection, launchWith } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

const THEMES = ['light', 'dark'] as const
const ORCHARD = 'f7000000-0000-4000-a000-000000000001'
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Orchard plan
${drawer(ORCHARD)}*** Pear trees [[id:${ORCHARD}][Orchard plan]]
${drawer('f7000000-0000-4000-a000-000000000002')}*** Fence
${drawer('f7000000-0000-4000-a000-000000000003')}`

async function setTheme(page: Page, theme: string): Promise<void> {
  await page.evaluate((t) => {
    document.documentElement.setAttribute('data-theme', t)
  }, theme)
  await page.waitForTimeout(500)
}

/** How far the chevron's ink centre stands below the label's first capital's, in CSS px. */
async function chevronBelowCapital(page: Page, toggle: Locator): Promise<number> {
  const label = toggle.locator('.disclosure-toggle-label')
  const text = (await label.innerText()).trim()
  const capital = present(/[A-Z]/.exec(text))[0]
  const capitalInk = await textInk(page, label, capital)
  const icon = present(await toggle.locator('.disclosure-toggle-icon').boundingBox())
  const chevron = await inkIn(page, { x: icon.x - 1, y: icon.y - 1, width: icon.width + 2, height: icon.height + 2 })
  if (chevron === null) throw new Error('the chevron draws nothing')
  return centreBelow(chevron, capitalInk)
}

/** Reads the header closed and open, in both themes. */
async function expectCentred(page: Page, toggle: Locator, name: string): Promise<void> {
  const scale = await page.evaluate(() => window.devicePixelRatio)
  for (const state of ['closed', 'open'] as const) {
    const open = state === 'open'
    if (((await toggle.getAttribute('aria-expanded')) === 'true') !== open) {
      await toggle.click()
      await page.waitForTimeout(600)
      await expect(toggle).toHaveAttribute('aria-expanded', String(open))
    }
    for (const theme of THEMES) {
      await setTheme(page, theme)
      const dy = await chevronBelowCapital(page, toggle)
      console.log(`${name} chevron against its label's capital, ${state}, ${theme}, scale ${scale}: ${dy.toFixed(2)}px`)
      expect(Math.abs(dy), `${name}, ${state}, ${theme}: ${dy.toFixed(2)}px`).toBeLessThanOrEqual(0.75)
    }
  }
}

test("the References header's chevron stands on its label's capitals, closed and open, both themes", async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await page.locator(`.outline-item-row[data-row-block-id="f7000000-0000-4000-a000-000000000001"] .outline-item-bullet`).first().dblclick()
    await expect(page.locator('.hoist-title')).toHaveText(['Orchard plan'])
    const toggle = page.locator('.references-section .disclosure-toggle', { hasText: 'Mentioned in' }).first()
    await toggle.waitFor()
    await expectCentred(page, toggle, 'References')
  } finally {
    await ws.close()
  }
})

test("the Graph card's Tuning chevron stands on its label's capitals, closed and open, both themes", async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    const toggle = page.locator('.graph-tuning .disclosure-toggle')
    await toggle.waitFor()
    await expectCentred(page, toggle, 'Tuning')
  } finally {
    await ws.close()
  }
})
