// A file's chip in a page's title takes the presses it takes in a row (backlog
// #1794): one selects it, a double one renames the file, Backspace takes it
// out in two steps. A title has no place under it for a figure, so an image
// opens large over the window; any other file opens in its own app.

import { expect, test, type Page } from '@playwright/test'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gotoSection, launchWith, type Workspace, workspaceText } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

const PAGE = 'tf000000-0000-4000-a000-000000000001'
const PIC = '[[file:assets/pic.png][pic.png]]'
const DOC = '[[file:assets/list.txt][list.txt]]'

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** plan ${PIC} and ${DOC} here
${drawer(PAGE)}**** a row
${drawer('tf000000-0000-4000-a000-000000000002')}`

// A 1×1 red PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

const main = '.app-main:not(.app-main--side)'
const title = (page: Page) => page.locator(`${main} .hoist-title`)
const chip = (page: Page, name: string) => title(page).locator('.file-chip', { hasText: name })
const viewer = (page: Page) => page.locator('.attachment-lightbox--image')
const saved = (ws: Workspace, text: string) => expect.poll(() => workspaceText(ws.dir), { timeout: 5000 }).toContain(text)

let ws: Workspace
let opened: () => Promise<string[]>

test.beforeEach(async () => {
  ws = await launchWith(SOURCE)
  mkdirSync(join(ws.dir, 'assets'), { recursive: true })
  writeFileSync(join(ws.dir, 'assets', 'pic.png'), PNG)
  writeFileSync(join(ws.dir, 'assets', 'list.txt'), 'one\n')
  // The app a file would open in, recorded and never started.
  await ws.app.evaluate(({ shell }) => {
    const paths: string[] = []
    ;(globalThis as { __openedFiles?: string[] }).__openedFiles = paths
    shell.openPath = (path: string) => {
      paths.push(path)
      return Promise.resolve('')
    }
  })
  opened = () => ws.app.evaluate(() => (globalThis as { __openedFiles?: string[] }).__openedFiles ?? [])
  await gotoSection(ws.page, 'Notebook')
  await ws.page.locator(`${main} .outline-item-row[data-row-block-id="${PAGE}"] .outline-item-bullet`).first().dblclick()
  await expect(title(ws.page).locator('.file-chip')).toHaveCount(2)
})
test.afterEach(async () => ws.close())

test('a press on an image in a page title opens it large, and Escape gives the title its chip back', async () => {
  const { page } = ws
  const pic = chip(page, 'pic.png')
  await pic.click()
  await expect(pic).toHaveAttribute('data-selected', 'true')
  await expect(viewer(page)).toBeVisible()
  // Over the window: nothing is put under the title.
  await expect(page.locator(`${main} .attachment-image`)).toHaveCount(0)
  // The keys are the viewer's, so none reaches the title behind it.
  await page.keyboard.type('x')
  await page.keyboard.press('Escape')
  await expect(viewer(page)).toHaveCount(0)
  await expect(title(page)).toBeFocused()
  await expect(pic).toHaveAttribute('data-selected', 'true')

  // Enter on the selected chip is the press.
  await page.keyboard.press('Enter')
  await expect(viewer(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(viewer(page)).toHaveCount(0)
  // The next Escape leaves the chip, the caret after it, and typing lands there.
  await page.keyboard.press('Escape')
  await expect(pic).not.toHaveAttribute('data-selected', 'true')
  await page.keyboard.type('!')
  await saved(ws, `*** plan ${PIC}! and ${DOC} here`)
  expect(await opened()).toEqual([])
})

test('a press on any other file in a page title opens it once in its own app', async () => {
  const { page } = ws
  const doc = chip(page, 'list.txt')
  await doc.click()
  await expect(doc).toHaveAttribute('data-selected', 'true')
  await expect.poll(opened).toHaveLength(1)
  expect((await opened())[0]).toMatch(/assets\/list\.txt$/)
  await expect(viewer(page)).toHaveCount(0)
  // A press on the title's words takes the selection away and opens nothing.
  await title(page).click({ position: { x: 4, y: 12 } })
  await expect(doc).not.toHaveAttribute('data-selected', 'true')
  expect(await opened()).toHaveLength(1)
})

test('a double press on a file in a page title renames it and opens nothing', async () => {
  const { page } = ws
  await chip(page, 'pic.png').dblclick()
  await expect(title(page).locator('.file-chip[data-renaming="true"]')).toHaveCount(1)
  await page.keyboard.type('harbour')
  await page.keyboard.press('Enter')
  await saved(ws, `*** plan [[file:assets/harbour.png][harbour.png]] and ${DOC} here`)
  expect(existsSync(join(ws.dir, 'assets', 'harbour.png'))).toBe(true)
  await expect(chip(page, 'harbour.png')).toHaveCount(1)
  // Past the wait a single press takes before it opens.
  await page.waitForTimeout(400)
  await expect(viewer(page)).toHaveCount(0)

  // The renamed chip opens its file at the new path.
  await chip(page, 'harbour.png').click()
  await expect(viewer(page)).toBeVisible()
  await expect
    .poll(() =>
      viewer(page)
        .locator('img')
        .evaluate((el) => (el as HTMLImageElement).naturalWidth),
    )
    .toBe(1)
})

test('Backspace beside a file in a page title selects it first, then takes it out', async () => {
  const { page } = ws
  const pic = chip(page, 'pic.png')
  await pic.click()
  await page.keyboard.press('Escape')
  await expect(viewer(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(pic).not.toHaveAttribute('data-selected', 'true')
  await page.keyboard.press('Backspace')
  await expect(pic).toHaveAttribute('data-selected', 'true')
  await expect(pic).toHaveCount(1)
  await page.keyboard.press('Backspace')
  await expect(pic).toHaveCount(0)
  await saved(ws, `*** plan and ${DOC} here`)
  // The link went; the file stays.
  expect(existsSync(join(ws.dir, 'assets', 'pic.png'))).toBe(true)
})
