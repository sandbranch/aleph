// A node's icon (docs/plans/page-icons-and-covers.md, part 2; backlog #12):
// an emoji from the Settings emoji panel, kept in the file as `:ICON:`,
// drawn before the node's name wherever the name shows (the page's title,
// its rows, links and pills to it, crumbs, the sidebar's pins, tabs, ⌘F's
// results), never part of the name, so the caret never enters it. Add icon
// at the title's top right, a click on the icon, Icon… in a row's menu and
// "Add icon…" in the palette open the panel; Remove takes it away; each is
// one undo step. A tag, a day and an image node offer none.

import { expect, test } from '@playwright/test'
import type { Locator, Page } from 'playwright'
import { present } from '@aleph/shared'
import { gotoSection, launchWith, type Workspace, workspaceText } from './workspace.js'
import { lineStartKey } from './line-keys.js'
import { drawer } from '../test-support/org-headings.js'
import { editorOf, rowOf } from './rows.js'
import { centreBelow, elementInk, inkIn, textInk } from './ink.js'

const TRIP = 'ic000000-0000-4000-a000-000000000001'
const TENT = 'ic000000-0000-4000-a000-000000000002'
const ASK = 'ic000000-0000-4000-a000-000000000003'
const RANGER = 'ic000000-0000-4000-a000-000000000004'
const PHOTO = 'ic000000-0000-4000-a000-000000000005'
const CAMPING = 'ic000000-0000-4000-a000-000000000006'

const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Trip plans
${drawer(TRIP)}**** Pack the tent
${drawer(TENT)}*** Ask about [[id:${TRIP}][Trip plans]] at lunch
${drawer(ASK)}*** Call the ranger
${drawer(RANGER)}*** [[file:assets/ridge.png][ridge.png]]
${drawer(PHOTO)}** Favorites
${drawer('00000000-0000-0000-0000-000000000006')}*** [[id:${TRIP}][Trip plans]]
** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** camping
${drawer(CAMPING)}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}`

/**
 * How far, in CSS px, an icon's middle may stand from its name's capitals':
 * the drop is set for Apple Color Emoji (`.node-icon`); Linux's Noto draws
 * its picture lower, by 1.5 to 2 px at a row's and a title's size.
 */
const ON_CAPITALS = process.platform === 'darwin' ? 1 : 2.5

/**
 * The rule for marks beside text (docs/testing.md): the icon's ink within
 * 0.75 px of the capitals' on the Mac, where the drops are set. Linux's Noto
 * draws its picture lower, so it keeps ON_CAPITALS' room.
 */
const ON_NAME = process.platform === 'darwin' ? 0.75 : 2.5

const main = (page: Page): Locator => page.locator('.app-main:not(.app-main--side)')
const mainRow = (page: Page, id: string): Locator => main(page).locator(`.outline-item-row[data-row-block-id="${id}"]`).first()
const menuLabels = (page: Page) => page.locator('.block-context-menu-item').allTextContents()

const drawerOf = (ws: Workspace, blockId: string): string => {
  const text = workspaceText(ws.dir)
  const at = text.indexOf(`:ID: ${blockId}`)
  return at === -1 ? '' : text.slice(at, text.indexOf(':END:', at))
}

/** What a link to `id` draws before its label (`lib/link-icons.ts`). */
const linkIcon = (page: Page, id: string) =>
  page.evaluate((target) => {
    const link = document.querySelector(`.inline-link[data-link-id="${target}"]`)
    return link === null ? null : getComputedStyle(link, '::before').content
  }, id)

/** The panel open, `search` typed, and its first result, which must be `emoji`, picked. */
async function pick(page: Page, search: string, emoji: string): Promise<void> {
  await expect(page.locator('.emoji-panel.is-drawn')).toBeVisible()
  await page.keyboard.type(search)
  await expect(page.locator('.emoji-panel [role="row"] [frimousse-emoji]').first()).toHaveText(emoji)
  await page.keyboard.press('Enter')
  await expect(page.locator('.emoji-panel')).toHaveCount(0)
}

async function openPage(page: Page, id: string, title: string): Promise<void> {
  await mainRow(page, id).locator('.outline-item-bullet').first().dblclick()
  await expect(main(page).locator('.hoist-title')).toHaveText([title])
}

test('an icon picked on a page shows before its name wherever the name shows, and leaves with Remove, each one undo step', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await openPage(page, TRIP, 'Trip plans')
    await main(page).locator('.hoist-title-wrapper').hover()
    await main(page).locator('.page-add-icon').click()
    await pick(page, 'compass', '🧭')

    // Before the title, and not in it: the file keeps it in the drawer.
    await expect(main(page).locator('.node-icon--title')).toHaveText('🧭')
    await expect(main(page).locator('.hoist-title')).toHaveText(['Trip plans'])
    await expect(main(page).locator('.page-add-icon')).toHaveCount(0)
    // It stands on the title's capitals.
    const titleIcon = await elementInk(page, main(page).locator('.node-icon--title'), 0)
    const titleCaps = await textInk(page, main(page).locator('.hoist-title'), 'T')
    expect(Math.abs(centreBelow(titleIcon, titleCaps))).toBeLessThan(ON_CAPITALS)
    await expect.poll(() => drawerOf(ws, TRIP)).toContain(':ICON: 🧭')
    expect(workspaceText(ws.dir)).toContain('*** Trip plans\n')

    // The caret never enters it: the line's start puts it before the name's first letter, and Left keeps it there.
    // The Mac's line start is Cmd+Left: its Home key scrolls and leaves the caret where the click put it.
    const title = main(page).locator(`.hoist-title[data-block-id="${TRIP}"]`)
    await title.click()
    await page.keyboard.press(lineStartKey)
    await page.keyboard.press('ArrowLeft')
    const caret = await title.evaluate((el) => {
      const sel = getSelection()
      const at = sel?.anchorNode ?? null
      return { inside: at !== null && el.contains(at), offset: sel?.anchorOffset ?? -1 }
    })
    expect(caret).toEqual({ inside: true, offset: 0 })

    // Its crumb, on a page under it.
    await openPage(page, TENT, 'Pack the tent')
    const crumb = main(page).locator('.breadcrumb-bar .crumb', { hasText: 'Trip plans' })
    await expect(crumb.locator('.node-icon--crumb')).toHaveText('🧭')

    // Its row, a link to it, its pin, and ⌘F's result, from the Notebook's page.
    await main(page).locator('.breadcrumb-bar .crumb').first().click()
    await expect(main(page).locator('.hoist-title')).toHaveCount(0)
    await expect(mainRow(page, TRIP).locator('.node-icon--row')).toHaveText('🧭')
    await page.screenshot({ path: 'test-results/page-icons-rows.png' })
    // In a row too, it stands on the name's capitals.
    const rowIcon = await elementInk(page, mainRow(page, TRIP).locator('.node-icon--row'), 0)
    const rowCaps = await textInk(page, main(page).locator(`.block-editor-input[data-block-id="${TRIP}"]`), 'T')
    expect(Math.abs(centreBelow(rowIcon, rowCaps))).toBeLessThan(ON_CAPITALS)
    await expect(main(page).locator(`.block-editor-input[data-block-id="${TRIP}"]`)).toHaveText('Trip plans')
    await expect.poll(() => linkIcon(page, TRIP)).toBe('"🧭"')
    const pinned = page.locator('.sidebar-section', { has: page.locator('.sidebar-section-title', { hasText: 'Pinned' }) })
    await expect(pinned.locator(`.outline-item-row[data-row-block-id="${TRIP}"] .node-icon--row`)).toHaveText('🧭')
    await page.keyboard.press('ControlOrMeta+f')
    await page.locator('.global-search-input').fill('Trip')
    await expect(page.locator('.global-search-item', { hasText: 'Trip plans' }).first().locator('.node-icon')).toHaveText('🧭')
    await page.keyboard.press('Escape')

    // A tab showing it.
    await mainRow(page, TRIP).click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Open in new tab' }).click()
    await expect(page.locator('.titlebar-tab.is-active .node-icon--tab')).toHaveText('🧭')
    await expect(page.locator('.titlebar-tab.is-active .titlebar-tab-title')).toHaveText('🧭Trip plans')

    // Remove, from the panel the icon opens.
    await main(page).locator('.node-icon--title').click()
    await expect(page.locator('.emoji-panel.is-drawn')).toBeVisible()
    await page.locator('.emoji-panel-remove').click()
    await expect(main(page).locator('.node-icon--title')).toHaveCount(0)
    await expect(page.locator('.titlebar-tab.is-active .node-icon--tab')).toHaveCount(0)
    await expect.poll(() => drawerOf(ws, TRIP)).not.toContain(':ICON:')

    // Undo brings it back everywhere at once, redo takes it away again.
    await page.keyboard.press('ControlOrMeta+z')
    await expect(main(page).locator('.node-icon--title')).toHaveText('🧭')
    await expect(page.locator('.titlebar-tab.is-active .node-icon--tab')).toHaveText('🧭')
    await expect.poll(() => drawerOf(ws, TRIP)).toContain(':ICON: 🧭')
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(main(page).locator('.node-icon--title')).toHaveCount(0)
    await expect.poll(() => drawerOf(ws, TRIP)).not.toContain(':ICON:')
  } finally {
    await ws.close()
  }
})

test('Icon… in a row’s menu and Add icon… in the palette open the panel; a tag, a day and an image offer none', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await editorOf(page, RANGER).click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Icon…' }).click()
    await pick(page, 'telephone', '☎️')
    await expect(rowOf(page, RANGER).locator('.node-icon--row')).toHaveText('☎️')
    await expect.poll(() => drawerOf(ws, RANGER)).toContain(':ICON: ☎️')

    // An image node takes none.
    await rowOf(page, PHOTO).click({ button: 'right' })
    await expect(page.locator('.block-context-menu')).toBeVisible()
    expect(await menuLabels(page)).not.toContain('Icon…')
    await page.keyboard.press('Escape')

    // The palette, for the page in front.
    await openPage(page, TRIP, 'Trip plans')
    await page.mouse.click(1200, 880)
    await page.keyboard.press('ControlOrMeta+k')
    await page.keyboard.type('Add icon')
    await page.getByRole('dialog', { name: 'Actions' }).locator('.palette-item', { hasText: 'Add icon…' }).first().click()
    await pick(page, 'compass', '🧭')
    await expect(main(page).locator('.node-icon--title')).toHaveText('🧭')

    // A tag: none in its row's menu.
    await gotoSection(page, 'Tags')
    await rowOf(page, CAMPING).click({ button: 'right' })
    await expect(page.locator('.block-context-menu')).toBeVisible()
    expect(await menuLabels(page)).not.toContain('Icon…')
    await page.keyboard.press('Escape')

    // A day: none in its title's menu, and no Add icon.
    await gotoSection(page, 'Calendar')
    await main(page).locator('.section-title').hover()
    await expect(main(page).locator('.page-add-icon')).toHaveCount(0)
    await main(page).locator('.section-title').click({ button: 'right' })
    await expect(page.locator('.block-context-menu')).toBeVisible()
    expect(await menuLabels(page)).not.toContain('Icon…')
  } finally {
    await ws.close()
  }
})

test('an emoji typed or pasted into the panel’s search finds itself and does not take the window down (backlog #1663)', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await openPage(page, TRIP, 'Trip plans')
    await main(page).locator('.hoist-title-wrapper').hover()
    await main(page).locator('.page-add-icon').click()
    await expect(page.locator('.emoji-panel.is-drawn')).toBeVisible()
    await page.keyboard.insertText('🧭')
    await expect(page.locator('.emoji-panel [role="row"] [frimousse-emoji]').first()).toHaveText('🧭')
    await expect(page.locator('.emoji-panel')).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(main(page).locator('.node-icon--title')).toHaveText('🧭')
  } finally {
    await ws.close()
  }
})

// The drop a node's icon takes is set from the pixels for each place it draws
// (outliner.css, "A node's icon"): a row's and a suggestion's at the body's
// size and at each heading size of a document, the title's, a crumb's, a
// tab's and a link's, each within 0.75 px of the name's capitals, in both
// themes (backlog #1716: a row's stood 1.0 px low).
const ESSAY = 'ic000000-0000-4000-a000-000000000007'
const part = (n: number) => `ic000000-0000-4000-a000-0000000002${String(n).padStart(2, '0')}`
const PARTS = [1, 2, 3, 4, 5, 6, 7]
const ESSAY_ORG = ORG.replace(
  '** Favorites',
  `*** Essay
${drawer(ESSAY, ':LAYOUT: document\n')}**** Tone one
${drawer(part(1), ':ICON: 🧭\n')}***** Tone two
${drawer(part(2), ':ICON: 🌲\n')}****** Tone three
${drawer(part(3), ':ICON: 🔥\n')}******* Tone four
${drawer(part(4), ':ICON: 📌\n')}******** Tone five
${drawer(part(5), ':ICON: ☎️\n')}********* Tone six
${drawer(part(6), ':ICON: 🧭\n')}****** Tone paragraph
${drawer(part(7), ':ICON: 🧭\n')}** Favorites`,
).replace(`*** Trip plans\n${drawer(TRIP)}`, `*** Trip plans\n${drawer(TRIP, ':ICON: 🧭\n')}`)

/** Waits until `el` has stopped moving: a page's title still settles after it opens. */
async function still(el: Locator): Promise<void> {
  let last = ''
  await expect
    .poll(
      async () => {
        const now = JSON.stringify(await el.boundingBox())
        const same = now === last
        last = now
        return same
      },
      { intervals: [150] },
    )
    .toBe(true)
}

/** How far the icon's ink centre stands below the capitals' of `host`'s first "T". */
async function gapOnCapitals(page: Page, icon: Locator, host: Locator): Promise<number> {
  await still(icon)
  await still(host)
  const ink = await elementInk(page, icon, 0)
  return centreBelow(ink, await textInk(page, host, 'T'))
}

/** The icon a link draws before its label: the ink in the box between the link's left edge and its first "T". */
async function linkGapOnCapitals(page: Page, link: Locator): Promise<number> {
  const at = await link.evaluate((el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
      const i = (n.textContent ?? '').indexOf('T')
      if (i < 0) continue
      const range = document.createRange()
      range.setStart(n, i)
      range.setEnd(n, i + 1)
      const b = range.getBoundingClientRect()
      return { textLeft: b.x, top: el.getBoundingClientRect().y, bottom: b.bottom, size: parseFloat(getComputedStyle(el).fontSize) }
    }
    return null
  })
  if (at === null) throw new Error('no "T" in the link')
  const width = at.size * 1.1
  const ink = await inkIn(page, { x: at.textLeft - width, y: at.top, width: width - 1, height: at.bottom - at.top })
  if (ink === null) throw new Error('the link draws no icon')
  return centreBelow(ink, await textInk(page, link, 'T'))
}

for (const theme of ['light', 'dark'] as const) {
  test(`a node's icon stands on its name's capitals within 0.75 px in a row, a heading, a suggestion, a link, a crumb, a tab and the title, ${theme}`, async () => {
    const ws = await launchWith(ESSAY_ORG)
    const { page } = ws
    try {
      await page.evaluate((t) => {
        document.documentElement.setAttribute('data-theme', t)
      }, theme)
      await gotoSection(page, 'Notebook')
      const gaps: Record<string, number> = {}
      const park = () => page.mouse.move(1200, 880)

      // A row, and a link to the page in another row.
      await expect(mainRow(page, TRIP).locator('.node-icon--row')).toHaveText('🧭')
      await expect.poll(() => linkIcon(page, TRIP)).toBe('"🧭"')
      await park()
      gaps['row'] = await gapOnCapitals(
        page,
        mainRow(page, TRIP).locator('.node-icon--row'),
        main(page).locator(`.block-editor-input[data-block-id="${TRIP}"]`),
      )
      gaps['link'] = await linkGapOnCapitals(page, mainRow(page, ASK).locator(`.inline-link[data-link-id="${TRIP}"]`))

      // The suggestions of ⌘F: the title's icon in its first line.
      await page.keyboard.press('ControlOrMeta+f')
      await page.locator('.global-search-input').fill('Trip')
      const found = page.locator('.global-search-item', { hasText: 'Trip plans' }).first()
      await expect(found.locator('.node-icon')).toHaveText('🧭')
      await park()
      // The panel is still coming in as its first results draw, so a read
      // counts only when the result stood still through it.
      await expect(async () => {
        const before = await found.boundingBox()
        const textBox = await found.evaluate((el) => {
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
          for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
            const i = (n.textContent ?? '').indexOf('T')
            if (i < 0) continue
            const range = document.createRange()
            range.setStart(n, i)
            range.setEnd(n, i + 1)
            const b = range.getBoundingClientRect()
            return { x: b.x + 1, y: b.y + 2, width: b.width - 2, height: b.height - 4 }
          }
          return null
        })
        // The typed word's band sits behind that "T": the band's corner is no ink, the letter is.
        const caps = await inkIn(page, present(textBox))
        const searchIcon = await elementInk(page, found.locator('.node-icon'), 0)
        expect(await found.boundingBox(), 'the result stood still while it was read').toEqual(before)
        gaps['suggestion'] = centreBelow(searchIcon, present(caps))
      }).toPass({ intervals: [150], timeout: 10_000 })
      await page.keyboard.press('Escape')

      // The page's own title and, on a page under it, the crumb to it.
      await openPage(page, TRIP, 'Trip plans')
      await park()
      gaps['title'] = await gapOnCapitals(page, main(page).locator('.node-icon--title'), main(page).locator('.hoist-title'))
      await openPage(page, TENT, 'Pack the tent')
      const crumb = main(page).locator('.breadcrumb-bar .crumb', { hasText: 'Trip plans' })
      await park()
      gaps['crumb'] = await gapOnCapitals(page, crumb.locator('.node-icon--crumb'), crumb)

      // A document's headings at each size, and its paragraph.
      await main(page).locator('.breadcrumb-bar .crumb').first().click()
      await openPage(page, ESSAY, 'Essay')
      await park()
      for (const n of PARTS) {
        const row = main(page)
          .locator(`.outline-item-row[data-row-block-id="${part(n)}"]`)
          .first()
        const icon = row.locator('.node-icon--row')
        await expect(icon).toHaveCount(1)
        const size = await icon.evaluate((el) => getComputedStyle(el).fontSize)
        gaps[`document row ${n} (${size})`] = await gapOnCapitals(page, icon, row.locator('.block-editor-input').first())
      }
      await main(page).locator('.breadcrumb-bar .crumb').first().click()

      // A tab.
      await mainRow(page, TRIP).click({ button: 'right' })
      await page.locator('.block-context-menu-item', { hasText: 'Open in new tab' }).click()
      const tab = page.locator('.titlebar-tab.is-active')
      await expect(tab.locator('.node-icon--tab')).toHaveText('🧭')
      await park()
      gaps['tab'] = await gapOnCapitals(page, tab.locator('.node-icon--tab'), tab.locator('.titlebar-tab-title'))

      for (const [place, gap] of Object.entries(gaps)) {
        expect.soft(Math.abs(gap), `${place}: ${gap} px from its capitals`).toBeLessThanOrEqual(ON_NAME)
      }
      expect(Object.keys(gaps)).toHaveLength(6 + PARTS.length)
    } finally {
      await ws.close()
    }
  })
}
