// Numbered rows (docs/plans/numbered-rows.md, backlog #145): Numbers in View…
// shows each row's place in its list, and the rows under those carry on from
// it. Kept in the node's drawer as `:NUMBERED: t`; off writes nothing. A
// number follows the row it stands before when the row moves. A document
// numbers its headings alone.

import { expect, test } from '@playwright/test'
import type { Locator, Page } from 'playwright'
import { gotoSection, launchWith, type Workspace, workspaceText } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'
import { editorWithText, rowOf } from './rows.js'
import { centreBelow, elementInk, textInk } from './ink.js'

const RECIPE = 'nr000000-0000-4000-a000-000000000001'
const id = (n: number) => `nr000000-0000-4000-a000-0000000001${String(n).padStart(2, '0')}`

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Recipe
${drawer(RECIPE)}**** Shop
${drawer(id(1))}**** Cook
${drawer(id(2))}***** Chop
${drawer(id(3))}***** Fry
${drawer(id(4))}**** Serve
${drawer(id(5))}`

const main = (page: Page): Locator => page.locator('.app-main:not(.app-main--side)')

const drawerOf = (ws: Workspace, blockId: string): string => {
  const text = workspaceText(ws.dir)
  const at = text.indexOf(`:ID: ${blockId}`)
  return at === -1 ? '' : text.slice(at, text.indexOf(':END:', at))
}

/** Each row under the page that shows a number, in order: the number and the row's text. */
const numbered = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.app-main:not(.app-main--side) .outline-item-row[data-row-block-id] > .row-number')].map((el) => {
      const text = el.closest('.outline-item-row')?.querySelector(':scope > .block-title-cell')?.textContent ?? ''
      return `${el.textContent} ${text.replace('\u200b', '').trim()}`
    }),
  )

async function openRecipe(page: Page): Promise<void> {
  await gotoSection(page, 'Notebook')
  await rowOf(page, RECIPE).locator('.outline-item-bullet').first().dblclick()
  await expect(main(page).locator('.hoist-title')).toHaveText(['Recipe'])
}

async function openPanel(page: Page): Promise<Locator> {
  const panel = page.locator('.view-panel-body').first()
  if (!(await panel.isVisible())) await page.locator('.page-view-button').click()
  await expect(panel).toBeVisible()
  return panel
}

const settled = (page: Page) => page.waitForFunction(() => !document.documentElement.classList.contains('view-fading'))

const chip = (page: Page) => main(page).locator('.view-chip', { hasText: 'Numbered' })

test('Numbers in View… numbers the rows and those under them, follows a moved row, and is kept in the drawer', async () => {
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    await openRecipe(page)
    await expect(main(page).locator('.row-number')).toHaveCount(0)

    let panel = await openPanel(page)
    await panel.getByRole('switch', { name: 'Number the nodes' }).click()
    await settled(page)
    await expect(chip(page)).toBeVisible()
    await rowOf(page, id(2)).locator('.outline-item-toggle').first().click()
    await expect.poll(() => numbered(page)).toEqual(['1 Shop', '2 Cook', '2.1 Chop', '2.2 Fry', '3 Serve'])
    await expect.poll(() => drawerOf(ws, RECIPE)).toContain(':NUMBERED: t')

    // A row moved takes the number of the place it lands in.
    await editorWithText(page, 'Serve').click()
    await page.keyboard.press('ControlOrMeta+Shift+ArrowUp')
    await expect.poll(() => numbered(page)).toEqual(['1 Shop', '2 Serve', '3 Cook', '3.1 Chop', '3.2 Fry'])

    // As a document, its headings alone keep a number.
    panel = await openPanel(page)
    await panel.locator('button', { hasText: 'Document' }).first().click()
    await settled(page)
    await expect(panel.getByRole('switch', { name: 'Number the nodes' })).toBeVisible()
    await expect(chip(page)).toBeVisible()
    await expect.poll(() => numbered(page)).toEqual(['1 Cook'])
    await panel.locator('button', { hasText: 'Outline' }).first().click()
    await settled(page)
    await expect(main(page).locator('.row-number').first()).toBeVisible()

    await ws.relaunch()
    await openRecipe(ws.page)
    await expect.poll(() => numbered(ws.page)).toEqual(['1 Shop', '2 Serve', '3 Cook', '3.1 Chop', '3.2 Fry'])

    panel = await openPanel(ws.page)
    await panel.getByRole('switch', { name: 'Number the nodes' }).click()
    await settled(ws.page)
    await expect(main(ws.page).locator('.row-number')).toHaveCount(0)
    await expect(chip(ws.page)).toHaveCount(0)
    await expect.poll(() => drawerOf(ws, RECIPE)).not.toContain(':NUMBERED:')
  } finally {
    await ws.close()
  }
})

const REPORT = 'nr000000-0000-4000-a000-000000000002'
const REPORT_SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Report
${drawer(REPORT, ':LAYOUT: document\n:NUMBERED: t\n')}**** An opening paragraph
${drawer(id(10))}**** FINDINGS
${drawer(id(11))}***** Said
${drawer(id(12))}**** COSTS
${drawer(id(13))}***** HALL
${drawer(id(14))}****** Deposit
${drawer(id(15))}`

async function openPage(page: Page, pageId: string, title: string): Promise<void> {
  await gotoSection(page, 'Notebook')
  await rowOf(page, pageId).locator('.outline-item-bullet').first().dblclick()
  await expect(main(page).locator('.hoist-title')).toHaveText([title])
}

test('a numbered document numbers its headings, as a row gains or loses rows, and nothing selected holds a number', async () => {
  const ws = await launchWith(REPORT_SOURCE)
  try {
    const { page } = ws
    await openPage(page, REPORT, 'Report')
    await expect.poll(() => numbered(page)).toEqual(['1 FINDINGS', '2 COSTS', '2.1 HALL'])

    // Each number stands on its heading's line, in both themes.
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      for (const [n, text] of [
        [11, 'FINDINGS'],
        [13, 'COSTS'],
        [14, 'HALL'],
      ] as const) {
        const row = rowOf(page, id(n))
        const number = await elementInk(page, row.locator(':scope > .row-number'), 0)
        const words = await textInk(page, row.locator('.block-editor-input').first(), text)
        expect(Math.abs(centreBelow(number, words)), `${text} in ${colorScheme}`).toBeLessThanOrEqual(0.75)
      }
    }
    await page.emulateMedia({ colorScheme: null })

    // The number is no part of the row's text: outside its editor, and unselectable.
    await expect(rowOf(page, id(13)).locator('.block-editor-input').first()).toHaveText('COSTS')
    await expect(rowOf(page, id(13)).locator(':scope > .row-number')).toHaveCSS('user-select', 'none')

    // A paragraph given a row under it becomes a heading, and the headings after it count on.
    await editorWithText(page, 'An opening paragraph').click()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Under the opening')
    await page.keyboard.press('Tab')
    await expect.poll(() => numbered(page)).toEqual(['1 An opening paragraph', '2 FINDINGS', '3 COSTS', '3.1 HALL'])
    await page.keyboard.press('Shift+Tab')
    await expect.poll(() => numbered(page)).toEqual(['1 FINDINGS', '2 COSTS', '2.1 HALL'])
  } finally {
    await ws.close()
  }
})

const LONG = 'nr000000-0000-4000-a000-000000000003'
const longId = (n: number) => `nr000000-0000-4000-a001-${String(n).padStart(12, '0')}`
/** 700 rows, every seventh a heading: more than a list's first window brings. */
const LONG_SOURCE =
  `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer('00000000-0000-0000-0000-000000000008')}` +
  `*** Long\n${drawer(LONG, ':LAYOUT: document\n:NUMBERED: t\n')}` +
  Array.from({ length: 700 }, (_, i) =>
    i % 7 === 6 ? `**** Heading ${i}\n${drawer(longId(i))}***** under ${i}\n${drawer(longId(1000 + i))}` : `**** row ${i}\n${drawer(longId(i))}`,
  ).join('')

test('a long document’s headings keep their numbers far down, read by window', async () => {
  const ws = await launchWith(LONG_SOURCE)
  try {
    const { page } = ws
    await openPage(page, LONG, 'Long')
    const last = 'Heading 699'
    await expect
      .poll(async () => {
        await page.evaluate(() => {
          for (const el of document.querySelectorAll('*')) if (el.scrollHeight > el.clientHeight + 100) el.scrollTop = el.scrollHeight
        })
        return (await numbered(page)).at(-1)
      })
      .toBe(`100 ${last}`)
  } finally {
    await ws.close()
  }
})

const FRUIT = 'nr000000-0000-4000-a000-000000000004'
const STATUS = 'nr000000-0000-4000-a000-000000000005'
const TODO = 'nr000000-0000-4000-a000-000000000006'
const DOING = 'nr000000-0000-4000-a000-000000000007'
const GROUPED_SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Fruit
${drawer(FRUIT, ':SORT: text\n:GROUP: field status\n:NUMBERED: t\n')}**** Pear
${drawer(id(20), `:status: [[id:${TODO}][To do]]\n`)}**** Apple
${drawer(id(21), `:status: [[id:${DOING}][Doing]]\n`)}**** Date
${drawer(id(22), `:status: [[id:${TODO}][To do]]\n`)}**** DONE Fig
${drawer(id(23), `:status: [[id:${TODO}][To do]]\n`)}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** status
${drawer(STATUS, ':TYPE: free\n:MULTI: false\n:VALUES: fixed\n')}**** Options
${drawer('nr000000-0000-4000-a000-000000000008', ':KIND: options\n')}***** To do
${drawer(TODO)}***** Doing
${drawer(DOING)}`

test('numbers follow the sort, start again under each group’s head, and close the gap when done tasks hide', async () => {
  const ws = await launchWith(GROUPED_SOURCE)
  try {
    const { page } = ws
    await openPage(page, FRUIT, 'Fruit')
    await expect.poll(() => numbered(page)).toEqual(['1 Date', '2 Fig', '3 Pear', '1 Apple'])
    const panel = await openPanel(page)
    await panel.getByRole('radio', { name: 'Hide' }).click()
    await settled(page)
    await expect.poll(() => numbered(page)).toEqual(['1 Date', '2 Pear', '1 Apple'])
  } finally {
    await ws.close()
  }
})
