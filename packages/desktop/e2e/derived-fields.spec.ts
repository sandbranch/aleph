// A block's fields come from its tags (P3,
// docs/plans/p3-tag-changes-without-a-row-per-block.md): an empty field has
// no row, and an optional one waits in the tray until its chip opens it; ×
// on a tag field hides it on that block and the file records it, and the
// order is the tag's.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, launchWith, ONE_PROPERTY_ONE_TAG, openFieldFromTray, type Workspace, workspaceText } from './workspace.js'
import { propertyTexts } from '../test-support/org-text.js'
import { rowWithText } from './rows.js'

const WHERE = 'a1000000-0000-4000-a000-0000000000c1'
// #task binds status (filled on the one block) and where (empty: no row).
const TWO_FIELDS =
  ONE_PROPERTY_ONE_TAG.replace(
    /(\*\*\*\*\* \[\[ref:[^\]]+\]\[status\]\]\n)/,
    `$1***** [[ref:${WHERE}][where]]\n`,
  ) +
  `*** where\n:PROPERTIES:\n:ID: ${WHERE}\n:CREATED: [2026-09-23 Wed 09:03]\n:TYPE: free\n:MULTI: false\n:END:\n`

const org = (ws: Workspace) => workspaceText(ws.dir)

const keys = (page: Page) => page.locator('.property-table-key .clone-pill')
// The tray's chips: since 2026-12-20 the tray ends with + Add property, which is no field waiting (backlog #3, step 1).
const tray = (page: Page) => page.locator('.property-tray .dashed-add-button').filter({ hasNotText: /^\+ Add property$/ })

/** The tagged block, opened so its Properties show. A relaunch keeps it open. */
async function openTask(page: Page) {
  await gotoSection(page, 'Library')
  await page.waitForTimeout(500)
  if ((await page.locator('.block-properties-item').count()) > 0) return
  await rowWithText(page, 'Write the thing').locator('.outline-item-bullet').first().click()
  await page.waitForTimeout(500)
}

test('a tagged block shows its fields, and × hides one into the tray and back', async () => {
  const ws = await launchWith(TWO_FIELDS)
  const { page } = ws
  try {
    await openTask(page)
    // The empty optional field waits in the tray; its chip opens it, caret
    // on its + row.
    await expect(keys(page)).toHaveText(['status'])
    await expect(tray(page)).toHaveText(['+ Where'])
    await tray(page).click()
    await expect(keys(page)).toHaveText(['status', 'where'])
    await expect(tray(page)).toHaveCount(0)
    await expect(page.locator('.property-table-row .outline-item-add-row:focus')).toHaveCount(1)
    expect(org(ws)).not.toContain(':HIDDEN:')

    await keys(page).filter({ hasText: /^where$/ }).click()
    await page.keyboard.press('Backspace')
    await expect(keys(page)).toHaveText(['status'])
    await expect(tray(page)).toHaveText(['+ Where'])
    await expect.poll(() => org(ws)).toContain(':HIDDEN: where\n')

    await tray(page).click()
    await expect(keys(page)).toHaveText(['status', 'where'])
    await expect.poll(() => org(ws)).not.toContain(':HIDDEN:')
  } finally {
    await ws.close()
  }
})

// "Remove from this block" is one undo step: the field comes back with its
// value, and redo takes it off again (TASKS.md, Outliner, "Undo doesn't cover…").
test('undo brings a field taken off a block back, value and all', async () => {
  const ws = await launchWith(TWO_FIELDS)
  const { page } = ws
  try {
    await openTask(page)
    await expect.poll(() => propertyTexts(org(ws), 'status').length).toBe(1)
    await keys(page).filter({ hasText: /^status$/ }).click()
    await page.keyboard.press('Backspace')
    await expect(keys(page)).toHaveCount(0)
    await expect(tray(page)).toHaveText(['+ Status', '+ Where'])
    await expect.poll(() => org(ws)).toContain(':HIDDEN: status\n')
    expect(propertyTexts(org(ws), 'status')).toEqual([])

    await page.keyboard.press('ControlOrMeta+z')
    await expect(keys(page)).toHaveText(['status'])
    await expect(tray(page)).toHaveText(['+ Where'])
    await expect.poll(() => propertyTexts(org(ws), 'status').length).toBe(1)
    expect(org(ws)).not.toContain(':HIDDEN:')

    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(keys(page)).toHaveCount(0)
    await expect.poll(() => org(ws)).toContain(':HIDDEN: status\n')
  } finally {
    await ws.close()
  }
})

// A field taken off slides the rows below it up, as an outline's rows do
// when an edit moves them; they used to snap (TASKS.md, Outliner, "Rows in a
// Properties table snap…").
test('the fields below one taken off slide up', async () => {
  const ws = await launchWith(TWO_FIELDS)
  const { page } = ws
  try {
    await openTask(page)
    await openFieldFromTray(page, 'Where')
    await expect(keys(page)).toHaveText(['status', 'where'])
    const frames = page.evaluate(() => new Promise<number[]>((resolve) => {
      const out: number[] = []
      const t0 = performance.now()
      const tick = () => {
        const el = [...document.querySelectorAll('.property-table-key .clone-pill')].find((e) => e.textContent === 'where')
        if (el) out.push(Math.round(el.getBoundingClientRect().top * 10) / 10)
        if (performance.now() - t0 < 700) requestAnimationFrame(tick)
        else resolve(out)
      }
      requestAnimationFrame(tick)
    }))
    await keys(page).filter({ hasText: /^status$/ }).click()
    await page.keyboard.press('Backspace')
    const tops = await frames
    const distinct = tops.filter((v, i) => i === 0 || v !== tops[i - 1])
    expect(distinct.length).toBeGreaterThan(3)
  } finally {
    await ws.close()
  }
})

test('a hidden field stays hidden after a relaunch', async () => {
  const ws = await launchWith(TWO_FIELDS)
  try {
    await openTask(ws.page)
    await openFieldFromTray(ws.page, 'Where')
    await keys(ws.page).filter({ hasText: /^where$/ }).click()
    await ws.page.keyboard.press('Backspace')
    await expect.poll(() => org(ws)).toContain(':HIDDEN: where\n')

    const page = await ws.relaunch()
    await openTask(page)
    await expect(keys(page)).toHaveText(['status'])
    await expect(tray(page)).toHaveText(['+ Where'])
    expect(org(ws)).toContain(':HIDDEN: where\n')
  } finally {
    await ws.close()
  }
})

test('the fields follow a reorder of the tag\'s Fields', async () => {
  const ws = await launchWith(TWO_FIELDS)
  const { page } = ws
  try {
    await gotoSection(page, 'Tags')
    await rowWithText(page, 'task').locator('.outline-item-bullet').first().click()
    await page.waitForTimeout(400)
    await rowWithText(page, 'Fields').locator('.outline-item-bullet').first().dblclick()
    await page.waitForTimeout(700)
    await rowWithText(page, 'where').locator('.clone-pill').first().click()
    await page.keyboard.press('ControlOrMeta+Shift+ArrowUp')
    // The binding lines under Fields are the `ref:` links; a node's own
    // Properties outline also writes a `[status]` line, with an `id:` link.
    await expect.poll(() => {
      const bindings = [...org(ws).matchAll(/^\*+ \[\[ref:([^\]]+)\]/gm)].map((m) => m[1])
      return bindings.indexOf(WHERE) === 0 && bindings.length === 2
    }).toBe(true)

    await openTask(page)
    await openFieldFromTray(page, 'Where')
    await expect(keys(page)).toHaveText(['where', 'status'])
  } finally {
    await ws.close()
  }
})
