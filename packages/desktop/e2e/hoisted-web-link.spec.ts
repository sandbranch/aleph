// Cmd+click on a web link opens it in the browser wherever a web link shows,
// a page you have opened (hoisted) included: a link in one of its rows, and a
// link that is the page's own title, which is written in the title's line
// and not in a row (the backlog's "Cmd+Click on hoisted weblink"). The same
// press on a node's link still opens a new tab, and a plain press opens
// nothing. A plain press on one selects it as it does in a row: its toolbar
// shows, Enter and Edit link, the arrows, Backspace, Remove link and copy all
// work in the title (backlog #75).

import { expect, test, type Locator, type Page } from '@playwright/test'
import { gotoSection, launchWith, type Workspace, workspaceText } from './workspace.js'
import { present } from '@aleph/shared'
import { drawer } from '../test-support/org-headings.js'

const PAGE = 'hw000000-0000-4000-a000-000000000001'
const BARE = 'hw000000-0000-4000-a000-000000000003'

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** read [[https://example.com/k][the kept page]] now
${drawer(PAGE)}**** see [[https://example.com/a][the site]] here
${drawer('hw000000-0000-4000-a000-000000000002')}*** https://example.com/bare
${drawer(BARE)}`

async function fakeBrowser(ws: Workspace) {
  await ws.app.evaluate(({ shell }) => {
    const opened: string[] = []
    ;(globalThis as { __opened?: string[] }).__opened = opened
    shell.openExternal = async (url: string) => {
      opened.push(url)
    }
  })
  return () => ws.app.evaluate(() => (globalThis as { __opened?: string[] }).__opened ?? [])
}

const main = '.app-main:not(.app-main--side)'

/** Opens a row's page by a double click on its bullet. */
async function hoist(page: Page, id: string, title: string) {
  await page.locator(`${main} .outline-item-row[data-row-block-id="${id}"] .outline-item-bullet`).first().dblclick()
  await expect(page.locator(`${main} .hoist-title`)).toHaveText([title])
}

test('Cmd+click on a web link in a page you have opened opens it, in a row and in the title', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    const opened = await fakeBrowser(ws)
    await gotoSection(page, 'Notebook')
    await hoist(page, PAGE, 'read the kept page now')
    const tabs = page.locator('.titlebar-tab')
    const tabCount = await tabs.count()

    // A link in one of the page's rows.
    await page
      .locator(`${main} .outline-item-row .web-link`)
      .first()
      .click({ modifiers: ['ControlOrMeta'] })
    await expect.poll(opened).toEqual(['https://example.com/a'])

    // A link that is the page's own title.
    const titleLink = page.locator(`${main} .hoist-title .web-link`)
    await expect(titleLink).toHaveCount(1)
    await titleLink.click({ modifiers: ['ControlOrMeta'] })
    await expect.poll(opened).toEqual(['https://example.com/a', 'https://example.com/k'])

    // A plain press opens nothing, and neither opens a tab.
    await titleLink.click()
    await page.waitForTimeout(300)
    expect(await opened()).toHaveLength(2)
    await expect(tabs).toHaveCount(tabCount)
  } finally {
    await ws.close()
  }
})

test('Cmd+click on a page that is one web address opens it from the title', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    const opened = await fakeBrowser(ws)
    await gotoSection(page, 'Notebook')
    await hoist(page, BARE, 'https://example.com/bare')
    const titleLink = page.locator(`${main} .hoist-title .auto-link, ${main} .hoist-title .web-link`)
    await expect(titleLink).toHaveCount(1)
    await titleLink.click({ modifiers: ['ControlOrMeta'] })
    await expect.poll(opened).toEqual(['https://example.com/bare'])
    await titleLink.click()
    await page.waitForTimeout(300)
    expect(await opened()).toHaveLength(1)
  } finally {
    await ws.close()
  }
})

const toolbar = (page: Page) => page.locator('.floating-toolbar[aria-label="Link"]')
const title = (page: Page) => page.locator(`${main} .hoist-title`)
const saved = async (ws: Workspace, text: string) => expect.poll(() => workspaceText(ws.dir), { timeout: 5000 }).toContain(text)

/** Where `text` is drawn in `el`: its first character's left edge, its middle, its last's right edge. */
async function textBox(el: Locator, text: string) {
  return el.evaluate((root, word) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = (node.textContent ?? '').indexOf(word)
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + word.length)
      const r = range.getBoundingClientRect()
      const y = r.top + r.height / 2
      return { start: { x: r.left + 1, y }, mid: { x: r.left + r.width / 2, y }, end: { x: r.right - 1, y } }
    }
    throw new Error(`no "${word}"`)
  }, text)
}

test('a press on a web link in a page title selects it and shows its toolbar, as in a row', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await fakeBrowser(ws)
    await gotoSection(page, 'Notebook')
    await hoist(page, PAGE, 'read the kept page now')
    const tabs = page.locator('.titlebar-tab')
    const tabCount = await tabs.count()
    const link = title(page).locator('.web-link')
    await link.click()
    await expect(link).toHaveAttribute('data-selected', 'true')
    await expect(toolbar(page)).toBeVisible()
    // A title has no card to switch, so no preview button.
    expect(
      await toolbar(page)
        .locator('button')
        .evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label'))),
    ).toEqual(['Open link', 'Copy address', 'Keep page', 'Edit link', 'Remove link'])
    // The toolbar sits clear of the pill: a title is near the top of the view,
    // where the toolbar flips below its anchor (FloatingToolbar, D15).
    const bar = present(await toolbar(page).boundingBox())
    const pill = present(await link.boundingBox())
    expect(bar.y + bar.height <= pill.y || bar.y >= pill.y + pill.height).toBe(true)

    // Cmd+C on the selected pill copies its link as Org writes it.
    await ws.app.evaluate(({ clipboard }) => clipboard.writeText(''))
    await page.keyboard.press('ControlOrMeta+c')
    await expect.poll(() => ws.app.evaluate(({ clipboard }) => clipboard.readText())).toBe('[[https://example.com/k][the kept page]]')

    // Escape takes the toolbar away and the title keeps the focus.
    await page.keyboard.press('Escape')
    await expect(toolbar(page)).toHaveCount(0)
    await expect(link).not.toHaveAttribute('data-selected', 'true')
    await expect(title(page)).toBeFocused()

    // A press to the right of the title's line takes it away too.
    await link.click()
    await expect(toolbar(page)).toBeVisible()
    const box = present(await title(page).boundingBox())
    await page.mouse.click(box.x + box.width - 4, box.y + box.height / 2)
    await expect(toolbar(page)).toHaveCount(0)
    await expect(link).not.toHaveAttribute('data-selected', 'true')
    await expect(tabs).toHaveCount(tabCount)
  } finally {
    await ws.close()
  }
})

test('Enter on a selected web link in a page title opens Edit link, and its Remove link leaves the label', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await hoist(page, PAGE, 'read the kept page now')
    const editor = page.locator('.link-label-editor')
    const label = editor.getByLabel('Link label')
    const link = title(page).locator('.web-link')
    await link.click()
    await page.keyboard.press('Enter')
    await expect(label).toBeFocused()
    await expect(editor.getByLabel('Link address')).toHaveValue('https://example.com/k')
    await label.fill('Docs')
    await page.keyboard.press('Enter')
    await saved(ws, '*** read [[https://example.com/k][Docs]] now')
    await expect(title(page)).toHaveText('read Docs now')

    await link.click()
    await toolbar(page).locator('[data-action="link.remove"]').click()
    await saved(ws, '*** read Docs now')
    await expect(title(page).locator('.web-link')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('the caret steps over a web link in a page title, Backspace takes it in two steps, and a bare address takes a press', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await hoist(page, PAGE, 'read the kept page now')
    const link = title(page).locator('.web-link')
    const word = await textBox(title(page), 'read')
    await page.mouse.click(word.end.x + 1, word.end.y)
    await page.keyboard.press('ArrowRight')
    // Against it, an arrow selects it whole, and no toolbar shows.
    await page.keyboard.press('ArrowRight')
    await expect(link).toHaveAttribute('data-selected', 'true')
    await expect(toolbar(page)).toHaveCount(0)
    await page.keyboard.press('ArrowRight')
    await expect(link).not.toHaveAttribute('data-selected', 'true')
    await page.keyboard.type('!')
    await saved(ws, '*** read [[https://example.com/k][the kept page]]! now')
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('Backspace')
    await expect(link).toHaveAttribute('data-selected', 'true')
    await saved(ws, '*** read [[https://example.com/k][the kept page]]! now')
    await page.keyboard.press('Backspace')
    await saved(ws, '*** read ! now')
    await expect(title(page).locator('.web-link')).toHaveCount(0)
  } finally {
    await ws.close()
  }

  // A title that is one bare address: a press selects it, Escape steps out,
  // and what is typed lands after it.
  const bare = await launchWith(SOURCE)
  try {
    await gotoSection(bare.page, 'Notebook')
    await hoist(bare.page, BARE, 'https://example.com/bare')
    const pill = title(bare.page).locator('.auto-link, .web-link')
    await pill.click()
    await expect(pill).toHaveAttribute('data-selected', 'true')
    await expect(toolbar(bare.page)).toBeVisible()
    await bare.page.keyboard.press('Escape')
    await expect(toolbar(bare.page)).toHaveCount(0)
    await bare.page.keyboard.type('!')
    await saved(bare, '*** https://example.com/bare!')
  } finally {
    await bare.close()
  }
})

test('a right-click on a web link in a page title offers the link’s own group first, as in a row', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    const opened = await fakeBrowser(ws)
    await gotoSection(page, 'Notebook')
    await hoist(page, PAGE, 'read the kept page now')
    const link = title(page).locator('.web-link')
    const items = page.locator('.block-context-menu-item')
    const open = async (on: Locator, item: string) => {
      await on.click({ button: 'right' })
      await items.filter({ hasText: item }).first().click()
      await expect(items).toHaveCount(0)
    }

    await link.click({ button: 'right' })
    await expect(items.first()).toHaveText('Open link')
    // Its group, less the preview and Show page, which a title has no place for.
    expect((await items.allInnerTexts()).slice(0, 5).map((t) => t.trim())).toEqual(['Open link', 'Copy address', 'Keep page…', 'Edit link…', 'Remove link'])
    await items.first().click()
    await expect.poll(opened).toEqual(['https://example.com/k'])

    // Beside the link, the title's menu holds the node's entries alone.
    const beside = await textBox(title(page), 'read')
    await page.mouse.click(beside.mid.x, beside.mid.y, { button: 'right' })
    await expect(items.first()).toBeVisible()
    await expect(items.filter({ hasText: 'Open link' })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(items).toHaveCount(0)

    await open(link, 'Keep page…')
    await expect(page.locator('.hoist-title-wrapper .web-embed')).toBeVisible()
    await open(link, 'Edit link…')
    await expect(page.locator('.link-label-editor')).toBeVisible()
    await page.keyboard.press('Escape')
    await open(link, 'Remove link')
    await saved(ws, 'read the kept page now')
    await expect(link).toHaveCount(0)

    // A title that is one address alone: a press on the link has the group, with no Remove link.
    await page.locator(`${main} .breadcrumb-bar .crumb`).first().click()
    await hoist(page, BARE, 'https://example.com/bare')
    await title(page).locator('.auto-link, .web-link').click({ button: 'right' })
    await expect(items.first()).toHaveText('Open link')
    await expect(items.filter({ hasText: 'Remove link' })).toHaveCount(0)
  } finally {
    await ws.close()
  }
})
