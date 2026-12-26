// The row's menu reads by theme (your ask, 2026-10-09: too many entries,
// group them and add separators): the pill under the pointer; what the
// block holds; what it is; where it sits; where to see it; the surface's
// own entries; Delete. A divider follows each group that has an entry.
//
// It draws them in two columns (backlog #1625): what changes the block on
// the left, where to see it on the right, the pill's entries leading across
// both and Delete closing across both, so it fits a laptop's window whole.

import { expect, test } from '@playwright/test'
import { gotoSection, launchWith } from './workspace.js'
import type { Locator, Page } from 'playwright'
import { drawer } from '../test-support/org-headings.js'
import { present } from '@aleph/shared'

const DUNE = 'mg000000-0000-4000-a000-000000000001'

const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** a plain row
*** Read [[id:${DUNE}][Dune]] next
** Library
${drawer('00000000-0000-0000-0000-000000000002')}*** Dune
${drawer(DUNE)}`

/** The groups, in order; an entry the row doesn't offer is left out. */
const GROUPS: string[][] = [
  ['Edit label'],
  // Icon… since 2026-12-16 (a node's icon), Add property… since 2026-12-20 (backlog #3).
  ['Add tag', 'Add property…', 'Add note', 'Edit note', 'Add checkbox', 'Remove checkbox', 'Attach file…', 'Other names…', 'Icon…'],
  ['Turn into search node', 'Turn into plain block', 'Turn into code block', 'Turn into text', 'Language…'],
  ['Move to…', 'Bring back on…', 'Duplicate', 'Put under a new row', 'Unwrap'],
  ['View…', 'Open in new tab', 'Open to the side', 'Open in main view', 'Pin to sidebar', 'Unpin from sidebar', 'Show in graph', 'Connect…', 'History', 'Copy link'],
]

/** The menu as drawn, the left column before the right: labels, with '—' for each divider and for the rule between the columns. */
const drawn = (page: Page) =>
  page
    .locator('.block-context-menu')
    .locator('.block-context-menu-item, .block-context-menu-divider, .block-context-menu-column + .block-context-menu-column')
    .evaluateAll((els) =>
      els.map((el) =>
        el.classList.contains('block-context-menu-item')
          ? (el.querySelector('.block-context-menu-label')?.textContent ?? el.textContent).trim()
          : '—',
      ),
    )

function expected(present: string[]): string[] {
  const out: string[] = []
  for (const group of GROUPS) {
    const here = group.filter((label) => present.includes(label))
    if (here.length === 0) continue
    out.push(...here, '—')
  }
  out.push('Delete block')
  return out
}

test('the row menu groups its entries by theme, a divider after each group', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const row = page.locator('.block-editor-input', { hasText: 'a plain row' }).first()
    await row.click({ button: 'right' })
    // It opens once the graph's membership is read, a frame or two on.
    await expect(page.locator('.block-context-menu')).toBeVisible()
    const menu = await drawn(page)
    const labels = menu.filter((m) => m !== '—')
    // Every entry offered belongs to a group, and the groups come in order.
    expect(menu).toEqual(expected(labels))
    expect(labels).toEqual(expect.arrayContaining(['Add tag', 'Move to…', 'History', 'Delete block']))
    await page.keyboard.press('Escape')

    // On a pill: its own entries lead, then the block's.
    await page.locator(`.block-editor-input .inline-link[data-link-id="${DUNE}"]`).first().click({ button: 'right' })
    await expect(page.locator('.block-context-menu')).toBeVisible()
    const onPill = await drawn(page)
    expect(onPill.slice(0, 2)).toEqual(['Edit label', '—'])
    expect(onPill).toEqual(expected(onPill.filter((m) => m !== '—')))
  } finally {
    await ws.close()
  }
})

/** The menu once it has grown open from the pointer (D29): a box read while it grows is smaller. */
async function grown(menu: Locator) {
  await expect(menu).toBeVisible()
  await menu.evaluate((el) =>
    Promise.all(el.getAnimations({ subtree: true }).filter((a) => a.timeline instanceof DocumentTimeline).map((a) => a.finished)),
  )
}

/** The window's content at a size: a laptop's, or one too narrow for two columns. */
async function windowAt(ws: Awaited<ReturnType<typeof launchWith>>, width: number, height: number) {
  await ws.app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win === undefined) throw new Error('expected a window')
    win.setContentSize(size.width, size.height)
  }, { width, height })
  await ws.page.waitForTimeout(400)
}

test('the row menu draws two columns and fits a laptop window whole, one column in a narrow window', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await windowAt(ws, 1280, 720)
    await gotoSection(page, 'Notebook')
    const menu = page.locator('.block-context-menu')
    const entry = async (label: string) => present(await menu.locator('.block-context-menu-item', { hasText: label }).first().boundingBox())
    await page.locator('.block-editor-input', { hasText: 'a plain row' }).first().click({ button: 'right' })
    await grown(menu)

    // What changes the block on the left, where to see it on the right, side by side.
    await expect(menu.locator('.block-context-menu-column')).toHaveCount(2)
    const [left, right] = await menu.locator('.block-context-menu-column').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect))
    expect(present(right).left).toBeGreaterThan(present(left).right)
    expect(Math.abs(present(right).top - present(left).top)).toBeLessThan(1)
    const addTag = await entry('Add tag')
    const history = await entry('History')
    expect(history.x).toBeGreaterThan(addTag.x + addTag.width)

    // Delete closes the menu across both columns, under the taller.
    const del = await entry('Delete block')
    expect(del.width).toBeGreaterThan(addTag.width + history.width)
    expect(del.y).toBeGreaterThan(Math.max(present(left).bottom, present(right).bottom))

    // Every entry shows, with nothing to scroll and nothing past the window.
    const fits = await menu.evaluate((el) => {
      const list = el.querySelector('.overlay-scroll')
      return list !== null && list.scrollHeight <= list.clientHeight && el.getBoundingClientRect().bottom <= window.innerHeight
    })
    expect(fits).toBe(true)
    await page.keyboard.press('Escape')

    // On a pill, its entries lead across both columns.
    await page.locator(`.block-editor-input .inline-link[data-link-id="${DUNE}"]`).first().click({ button: 'right' })
    await grown(menu)
    const editLabel = await entry('Edit label')
    expect(Math.abs(editLabel.width - (await entry('Delete block')).width)).toBeLessThan(1)
    await page.keyboard.press('Escape')

    // A window too narrow for two: the right column under the left.
    await windowAt(ws, 520, 720)
    await page.locator('.block-editor-input', { hasText: 'a plain row' }).first().click({ button: 'right' })
    await grown(menu)
    const narrowTag = await entry('Add tag')
    const narrowHistory = await entry('History')
    expect(Math.abs(narrowHistory.x - narrowTag.x)).toBeLessThan(1)
    expect(narrowHistory.y).toBeGreaterThan(narrowTag.y)
    // It reads as the one list does: a divider where the columns meet.
    const menuOrder = await drawn(page)
    expect(menuOrder).toEqual(expected(menuOrder.filter((m) => m !== '—')))
  } finally {
    await ws.close()
  }
})
