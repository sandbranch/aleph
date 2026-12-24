// The Trash (TV1, docs/plans/trash-view.md): a trashed row listed with where
// it was, its rows opening under it read-only, restored to its place with
// one undo step; after a relaunch, listed at once from the index, which
// keeps its rows (EA4, docs/plans/ea4-trash-from-the-index.md); deleted for
// good, and the trash emptied; with the app's data gone, listed from the
// folder's trash file.

import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { textInk, elementInk } from './ink.js'
import { gotoSection, launchOn, type Workspace, workspaceText, quitApp } from './workspace.js'
import { lineEndKey } from './line-keys.js'
import { present } from '@aleph/shared'
import { drawer } from '../test-support/org-headings.js'
import { trashBlock } from './trash.js'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const NOTE = 'af000000-0000-4000-a000-000000000001'

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** A note to lose
${drawer(NOTE)}**** a row under it
${drawer('af000000-0000-4000-a000-000000000002')}*** The next one
${drawer('af000000-0000-4000-a000-000000000003')}`

const readOrg = (ws: Workspace) => workspaceText(ws.dir)
const readTrash = (ws: Workspace) => {
  try {
    return readFileSync(join(ws.dir, '.aleph', 'trash.org'), 'utf8')
  } catch {
    return null
  }
}

async function trashTheNote(ws: Workspace): Promise<void> {
  const { page } = ws
  await gotoSection(page, 'Notebook')
  await page.locator('.block-editor-input', { hasText: /^A note to lose$/ }).click()
  await page.keyboard.press('ControlOrMeta+Shift+Backspace')
  await expect.poll(() => readOrg(ws)).not.toContain(NOTE)
}

test('a trashed row is listed where it was, and Restore puts it back', async () => {
  const ws = await launch(SOURCE)
  const { page } = ws
  try {
    await trashTheNote(ws)
    await gotoSection(page, 'Trash')
    const entry = page.locator('.trash-entry')
    await expect(entry).toHaveCount(1)
    const title = entry.locator('.block-editor-input').first()
    await expect(title).toHaveText('A note to lose')
    await expect(title).toHaveAttribute('contenteditable', 'false')
    // Its rows open under it, read-only: typing changes nothing, and a row
    // under it has no menu; the entry keeps its own.
    await entry.locator('.outline-item-bullet').first().click()
    const under = entry.locator('.outline-item-children .block-editor-input').first()
    await expect(under).toHaveText('a row under it')
    await expect(under).toHaveAttribute('contenteditable', 'false')
    await under.click()
    await page.keyboard.type('x')
    await expect(under).toHaveText('a row under it')
    await under.click({ button: 'right' })
    await expect(page.locator('.block-context-menu-item')).toHaveCount(0)
    await title.click({ button: 'right' })
    await expect(page.locator('.block-context-menu-item', { hasText: 'Restore' })).toBeVisible()
    await page.keyboard.press('Escape')
    await entry.getByRole('button', { name: 'Restore' }).click()
    await expect(page.locator('.trash-empty')).toBeVisible()
    await expect.poll(() => readOrg(ws)).toContain(NOTE)
    expect(readOrg(ws).indexOf(NOTE)).toBeLessThan(readOrg(ws).indexOf('The next one'))
    // One undo puts it back in the trash.
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => readOrg(ws)).not.toContain(NOTE)
  } finally {
    await ws.close()
  }
})

test('after a relaunch the trash lists it from the index, its rows with it; Delete for good and Empty', async () => {
  const ws = await launch(SOURCE)
  try {
    await trashTheNote(ws)
    await expect.poll(() => readTrash(ws)).toContain(NOTE)
    const page = await ws.relaunch()
    // The empty words never show before the list: watched from before the
    // section opens.
    await page.evaluate(() => {
      const seen = new Set<string>()
      ;(window as { __trashSeen?: Set<string> }).__trashSeen = seen
      new MutationObserver(() => {
        if (document.querySelector('.trash-empty')) seen.add('empty')
      }).observe(document.body, { childList: true, subtree: true, characterData: true })
    })
    await gotoSection(page, 'Trash')
    const entry = page.locator('.trash-entry')
    await expect(entry.locator('.block-editor-input').first()).toHaveText('A note to lose')
    expect(await page.evaluate(() => [...((window as { __trashSeen?: Set<string> }).__trashSeen ?? [])])).toEqual([])
    await entry.locator('.outline-item-bullet').first().click()
    await expect(entry.locator('.outline-item-children .block-editor-input').first()).toHaveText('a row under it')
    await entry.getByRole('button', { name: 'Delete for good' }).click()
    // The question names the entry, and what Undo can't bring back.
    const dialog = page.locator('.confirm-dialog')
    await expect(dialog.locator('.confirm-title')).toHaveText('Delete “A note to lose” for good?')
    await expect(dialog.locator('.confirm-body')).toHaveText('It is deleted for good, with whatever only it holds. Undo can’t bring it back. History keeps every earlier version of your notes.')
    await page.getByRole('button', { name: 'Delete for good' }).last().click()
    await expect(page.locator('.trash-empty')).toHaveText('The Trash is empty. Nodes you delete wait here.')
  } finally {
    await ws.close()
  }
})

// V2 and EA4: the folder carries the trash in `.aleph/trash.org`, so a new
// Mac or a moved folder, with no index, lists the row and restores it.
test('with the app’s data gone, the folder’s trash file lists the row, and Restore puts it back', async () => {
  const ws = await launch(SOURCE)
  try {
    await trashTheNote(ws)
    const page = await ws.reopen()
    await gotoSection(page, 'Trash')
    const entry = page.locator('.trash-entry')
    await expect(entry).toHaveCount(1)
    await expect(entry.locator('.block-editor-input').first()).toHaveText('A note to lose')
    await entry.getByRole('button', { name: 'Restore' }).click()
    await expect(page.locator('.trash-empty')).toBeVisible()
    await expect.poll(() => readOrg(ws)).toContain(NOTE)
    await expect.poll(() => readTrash(ws)).toBe('')
  } finally {
    await ws.close()
  }
})

test('a trashed row is as wide as in the outline, with its actions on its path’s line', async () => {
  // Your look, 2026-10-21: beside its time and two text buttons, a long
  // row wrapped in half the column. Now the row keeps an outline row's
  // width, the actions sit at the right of the path's line, the path folds
  // before them, and Restore and Delete for good are icons shown on hover.
  // The same text sits twice in the file: at the top of Home, measured in
  // the outline, and under a deep path, trashed.
  const LONG = 'af000000-0000-4000-a000-000000000010'
  const text = 'A long row that wraps in the outline, '.repeat(6).trim()
  let deep = ''
  for (let i = 0; i < 8; i++) {
    deep += `${'*'.repeat(i + 3)} A level of the path with a long name ${i}\n${drawer(`af000000-0000-4000-a000-00000000002${i}`)}`
  }
  const source = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** ${text}
${drawer('af000000-0000-4000-a000-000000000011')}${deep}${'*'.repeat(11)} ${text}
${drawer(LONG)}`
  const ws = await launch(source)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const outlineWidth = await page
      .locator('.block-editor-input', { hasText: text })
      .first()
      .evaluate((el) => el.getBoundingClientRect().width)
    await trashBlock(page, LONG)
    await expect.poll(() => readOrg(ws)).not.toContain(LONG)
    await gotoSection(page, 'Trash')
    const entry = page.locator('.trash-entry')
    await expect(entry).toHaveCount(1)
    await expect(entry.locator('.crumb-more')).toBeVisible()
    const boxes = await entry.evaluate((el) => {
      const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
      const box = (sel: string) => {
        const r = inPage(el.querySelector(sel)).getBoundingClientRect()
        return { top: r.top, bottom: r.bottom, left: r.left, width: r.width }
      }
      const crumbs = [...el.querySelectorAll('.crumb-slot:not(.crumb-slot--folded)')].map((c) => c.getBoundingClientRect().right)
      return {
        text: box('.block-editor-input').width,
        line: box('.trash-entry-line'),
        row: box('.references-entry-row'),
        actions: box('.trash-entry-action'),
        crumbsRight: Math.max(...crumbs),
      }
    })
    expect(Math.abs(boxes.text - outlineWidth)).toBeLessThan(2)
    expect(boxes.actions.top).toBeGreaterThanOrEqual(boxes.line.top - 1)
    expect(boxes.actions.bottom).toBeLessThanOrEqual(boxes.row.top + 8)
    expect(boxes.crumbsRight).toBeLessThanOrEqual(boxes.actions.left)
    // Icons alone, at rest out of sight, shown while the entry is pointed at.
    const restore = entry.getByRole('button', { name: 'Restore' })
    await expect(restore).toHaveText('')
    await page.mouse.move(1, 1)
    await expect(restore).toHaveCSS('opacity', '0')
    await entry.hover()
    await expect(restore).toHaveCSS('opacity', '1')
  } finally {
    await ws.close()
  }
})

// The answers, 2026-11-13, with the Trash open: entries sit under a heading
// for the day they went, newest first, and keep no time of their own; a path
// that is a section alone names it beside its icon; no path ends in a
// chevron; a path's first word sits on its row's text edge, over its first
// letter, in the Trash as in References.
test('entries sit under the day they went, each path on its row’s text edge, ending at its last crumb, a section alone named', async () => {
  const DEEP = 'af000000-0000-4000-a000-000000000031'
  const source = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Bring the umbrella
${drawer(NOTE)}*** Projects
${drawer('af000000-0000-4000-a000-000000000030')}**** Write the plan
${drawer(DEEP)}`
  const ws = await launch(source)
  try {
    let page = ws.page
    await gotoSection(page, 'Notebook')
    await trashBlock(page, NOTE)
    await expect.poll(() => readTrash(ws) ?? '').toContain(NOTE)
    // Two days back, in the folder's trash file, which a fresh index reads;
    // written with the app shut, which writes the file as it quits.
    await quitApp(ws.app)
    const before = new Date(new Date(NOW).getTime() - 2 * 86_400_000)
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
    const pad = (n: number) => String(n).padStart(2, '0')
    const stamp = `[${before.getFullYear()}-${pad(before.getMonth() + 1)}-${pad(before.getDate())} ${String(days[before.getDay()])} 10:00]`
    writeFileSync(join(ws.dir, '.aleph', 'trash.org'), present(readTrash(ws)).replace(/:TRASHED: \[[^\]]+\]/u, `:TRASHED: ${stamp}`))
    // The files alone: the document between devices, which keeps the trash
    // too, would bring back the time it went.
    rmSync(join(ws.dir, '.aleph', 'document'), { recursive: true, force: true })
    rmSync(join(ws.dir, '.aleph', 'devices'), { recursive: true, force: true })
    page = await ws.reopen()
    await gotoSection(page, 'Notebook')
    await trashBlock(page, DEEP)
    await gotoSection(page, 'Trash')
    const heads = page.locator('.trash-day')
    const month = before.toLocaleDateString('en-GB', { month: 'long' })
    const weekday = before.toLocaleDateString('en-GB', { weekday: 'long' })
    await expect(heads).toHaveText(['Today', `${weekday}, ${before.getDate()} ${month}`])
    const entries = page.locator('.trash-entry')
    await expect(entries.locator(':scope > .references-entry-row .block-editor-input')).toHaveText(['Write the plan', 'Bring the umbrella'])
    await expect(page.locator('.trash-entry-when')).toHaveCount(0)
    // Home > Projects, no chevron after Projects; Home alone, named.
    const deep = entries.nth(0)
    await expect(deep.locator('.crumbs--compact .crumb-sep:visible')).toHaveCount(1)
    const lone = entries.nth(1)
    await expect(lone.locator('.crumb--named')).toHaveText('Notebook')
    await expect(lone.locator('.crumbs--compact .crumb-sep:visible')).toHaveCount(0)
    // Each path's icon over its row's first letter, to the pixel's three quarters.
    for (const entry of [deep, lone]) {
      const editor = entry.locator(':scope > .references-entry-row .block-editor-input').first()
      const first = present(((await editor.textContent()) ?? '').trim()[0])
      const letter = await textInk(page, editor, first)
      const icon = await elementInk(page, entry.locator('.crumbs--compact .crumb-slot').first().locator('.icon').first(), 0)
      expect(Math.abs(icon.left - letter.left), `${first}: ${icon.left} ${letter.left}`).toBeLessThanOrEqual(0.75)
    }
  } finally {
    await ws.close()
  }
})

// A row an undo takes away is gone for good (the answer of 2026-11-13,
// take-away.ts): the row you made, and the row you made under it, leave
// nothing in the Trash, and Redo makes them again as they were.
test('a row you made, undone, leaves nothing in the Trash, and Redo makes it again', async () => {
  const ws = await launch(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const next = page.locator('.block-editor-input', { hasText: /^The next one$/ })
    await next.click()
    await page.keyboard.press(lineEndKey)
    // Each key once the row it makes holds the caret.
    const focused = page.locator('.block-editor-input:focus')
    await page.keyboard.press('Enter')
    await expect(focused).toHaveText('')
    await page.keyboard.type('A row I made')
    await expect(focused).toHaveText('A row I made')
    await page.keyboard.press('Enter')
    await expect(focused).toHaveText('')
    await page.keyboard.press('Tab')
    await page.waitForTimeout(200)
    await page.keyboard.type('and one under it')
    await expect.poll(() => readOrg(ws)).toMatch(/\*\*\* A row I made\n:PROPERTIES:[^*]*\*\*\*\* and one under it\n/)

    // Undo until the row is gone.
    for (let i = 0; i < 12 && readOrg(ws).includes('A row I made'); i++) {
      await page.keyboard.press('ControlOrMeta+z')
      await page.waitForTimeout(250)
    }
    await expect.poll(() => readOrg(ws)).not.toContain('A row I made')
    await expect(page.locator('.block-editor-input', { hasText: /^A row I made$/ })).toHaveCount(0)
    expect(readTrash(ws) ?? '').not.toContain('A row I made')
    await gotoSection(page, 'Trash')
    await expect(page.locator('.trash-empty')).toBeVisible()

    // Redo makes them again, the row under it in its place.
    await gotoSection(page, 'Notebook')
    for (let i = 0; i < 12 && !readOrg(ws).includes('and one under it'); i++) {
      await page.keyboard.press('ControlOrMeta+Shift+z')
      await page.waitForTimeout(250)
    }
    await expect.poll(() => readOrg(ws)).toMatch(/\*\*\* A row I made\n:PROPERTIES:[^*]*\*\*\*\* and one under it\n/)
    await expect(page.locator('.block-editor-input', { hasText: /^A row I made$/ })).toHaveCount(1)
    expect(readTrash(ws) ?? '').not.toContain('A row I made')
  } finally {
    await ws.close()
  }
})

// A pin is no place (backlog #1811). A pinned row under a deleted row stays
// live, kept by its pin; once Unpin takes the pin off, it goes to the Trash
// with the row it hung under, as a load of the files reads it. A node under
// it that a live page holds too is down to that one place, and leaves the
// Library, in the window and after a rebuild alike.
const OLD = 'af000000-0000-4000-a000-000000000011'
const DRAFT = 'af000000-0000-4000-a000-000000000012'
const IDEA = 'af000000-0000-4000-a000-000000000013'
const PINNED_UNDER_A_DELETED_ROW = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Old project
${drawer(OLD)}**** Draft notes
${drawer(DRAFT)}***** Loose idea
${drawer(IDEA)}*** Ideas
${drawer('af000000-0000-4000-a000-000000000014')}**** [[id:${IDEA}][Loose idea]]
** Library
${drawer('00000000-0000-0000-0000-000000000002')}** Favorites
${drawer('00000000-0000-0000-0000-000000000006')}*** [[id:${DRAFT}][Draft notes]]
`

/** The texts of the Library's own rows. */
const libraryRows = (page: import('@playwright/test').Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.outline-item-row[data-parent-block-id="00000000-0000-0000-0000-000000000002"]')].map((row) =>
      (row.querySelector('.block-editor-input, .pill-widget')?.textContent ?? '').replace(/\u200B/g, '').trim(),
    ),
  )

test('a pinned row under a deleted row goes to the Trash with it once unpinned, and what it held leaves the Library, after a rebuild too', async () => {
  const ws = await launch(PINNED_UNDER_A_DELETED_ROW)
  try {
    let page = ws.page
    await gotoSection(page, 'Library')
    await expect.poll(() => libraryRows(page)).toEqual(['Loose idea'])
    await trashBlock(page, OLD)
    await expect.poll(() => readOrg(ws)).not.toContain(OLD)
    // Kept by its pin, Draft notes still holds Loose idea: two places.
    await expect.poll(() => libraryRows(page)).toEqual(['Loose idea'])

    const pinRow = page.locator('.sidebar-pin > .outline-item > .outline-item-row', { has: page.locator('.sidebar-row-name', { hasText: /^Draft notes$/ }) })
    await pinRow.click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Unpin from sidebar' }).click()
    await expect(pinRow).toHaveCount(0)
    await expect.poll(() => libraryRows(page)).toEqual([])
    await gotoSection(page, 'Trash')
    await expect(page.locator('.trash-entry .block-editor-input').first()).toHaveText('Old project')

    // A reopen builds the index from the folder.
    page = await ws.reopen()
    await gotoSection(page, 'Library')
    await expect.poll(() => libraryRows(page)).toEqual([])
    await gotoSection(page, 'Trash')
    await expect(page.locator('.trash-entry .block-editor-input').first()).toHaveText('Old project')
  } finally {
    await ws.close()
  }
})

// A pill row (a node placed by reference) under a row, with both deleted,
// kept the reference in the trash file only in the index: after a rebuild
// from the folder, Restore brought it back as a plain place (backlog #1815).
const HOLDER = 'af000000-0000-4000-a000-000000000021'
const PILLED = 'af000000-0000-4000-a000-000000000022'
const A_PILL_ROW = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** A reading list
${drawer(HOLDER)}**** [[ref:${PILLED}][A book to find]]
**** after it
${drawer('af000000-0000-4000-a000-000000000023')}*** A book to find
${drawer(PILLED)}`

test('a pill row under a deleted row, deleted too, comes back a pill row after a rebuild and Restore', async () => {
  const ws = await launch(A_PILL_ROW)
  try {
    let page = ws.page
    await trashBlock(page, PILLED)
    await trashBlock(page, HOLDER)
    await expect.poll(() => readOrg(ws)).not.toContain(HOLDER)
    await expect.poll(() => readTrash(ws) ?? '').toContain(`[[ref:${PILLED}]`)
    // A reopen builds the index from the folder, the trash file with it.
    page = await ws.reopen()
    await gotoSection(page, 'Trash')
    for (const title of ['A reading list', 'A book to find']) {
      const entry = page.locator('.trash-entry').filter({ has: page.locator('.block-editor-input', { hasText: new RegExp(`^${title}$`) }) }).first()
      await entry.hover()
      await entry.getByRole('button', { name: 'Restore' }).click()
      await expect(entry).toHaveCount(0)
    }
    await expect.poll(() => readOrg(ws)).toContain(`**** [[ref:${PILLED}][A book to find]]\n`)
  } finally {
    await ws.close()
  }
})
