// A sidebar row returns to the last view inside its section. A block opened
// from two sections is two views: a tagged node followed by a link sits under
// the Library, the same node hoisted in the Notebook under the Notebook. Read
// as one view, the Notebook's row did nothing (TASKS.md, Sidebar, 2026-10-05).

import { expect, test, type Page } from '@playwright/test'
import { dayHeading, monthHeading } from '@aleph/shared'
import { gotoSection, launchOn } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const OTAVIO = 'sr000000-0000-4000-a000-000000000001'
const now = new Date(NOW)

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Otavio Sampaio  :pessoa:
${drawer(OTAVIO)}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}*** ${now.getFullYear()}
**** ${monthHeading(now.getFullYear(), now.getMonth() + 1)}
***** ${dayHeading(now.getFullYear(), now.getMonth() + 1, now.getDate())}
****** link para [[id:${OTAVIO}][Otavio Sampaio]]
${drawer('sr000000-0000-4000-a000-000000000002')}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** pessoa
${drawer('sr000000-0000-4000-a000-000000000003')}`

// Otavio in two places outside the Library, the Notebook and Team: a link to him is a
// jump with no path (an answer of 2026-10-08).
const TWO_PLACES = SOURCE.replace(
  '** Calendar',
  `*** Team\n${drawer('sr000000-0000-4000-a000-000000000004')}**** [[id:${OTAVIO}][Otavio Sampaio]]\n** Calendar`,
)

// The page's own rows and titles. Recent lists Otavio once his page has
// opened, as a row like the page's own, so a row or a link is read in the
// main view alone. Two titles stand for a moment while a page gives way to
// another, so a title is read as the list of them (docs/testing.md).
const MAIN = '.app-main:not(.app-main--side)'
const titles = (page: Page) => page.locator('.hoist-title')
const otavioLink = (page: Page) => page.locator(`${MAIN} .inline-link`, { hasText: 'Otavio Sampaio' }).first()

test('the Notebook returns to its own view of a node a link opened from the Library', async () => {
  const ws = await launch(TWO_PLACES)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await page.locator(`${MAIN} .outline-item-row[data-row-block-id="${OTAVIO}"] .outline-item-bullet`).first().dblclick()
    const crumbs = page.locator('.breadcrumb-bar')
    await expect(titles(page)).toHaveText(['Otavio Sampaio'])
    await expect(crumbs).toContainText('Notebook')

    // The link is a jump: with two places outside the Library, no path,
    // and no section lit for a node the Library files
    // (docs/plans/library-out-of-paths.md).
    // Otavio's page lists today's link to him among its references: the
    // Calendar's link is clicked once his page has gone.
    await gotoSection(page, 'Calendar')
    await expect(titles(page)).toHaveCount(0)
    await otavioLink(page).click()
    await expect(titles(page)).toHaveText(['Otavio Sampaio'])
    await expect(crumbs).toHaveCount(0)
    await expect(page.locator('.sidebar-item--active')).toHaveCount(0)

    await page.locator('.sidebar-item', { has: page.locator('.sidebar-item-label', { hasText: /^Notebook$/ }) }).click()
    await expect(page.locator('.sidebar-item--active .sidebar-item-label')).toHaveText('Notebook')
    await expect(crumbs).toContainText('Notebook')
    await expect(crumbs).not.toContainText('Library')
  } finally {
    await ws.close()
  }
})

// Your steps from TASKS.md (Outliner, 2026-10-05): a tagged node created in
// the Notebook, linked from today. Its page opens with no Library in the
// breadcrumbs, and, since the Library holds it, with no path at all (your
// answer of 2026-10-28, which replaced the one of 2026-10-08 for such a
// node); Back returns to today.
test('a link to a tagged node opens it with no path, and Back returns to today', async () => {
  const ws = await launch(SOURCE)
  try {
    const { page } = ws
    await gotoSection(page, 'Calendar')
    await otavioLink(page).click()
    await expect(titles(page)).toHaveText(['Otavio Sampaio'])
    await expect(page.locator('.breadcrumb-bar .crumb')).toHaveCount(0)

    await page.keyboard.press('ControlOrMeta+BracketLeft')
    await expect(titles(page)).toHaveCount(0)
    await expect(otavioLink(page)).toBeVisible()
  } finally {
    await ws.close()
  }
})
