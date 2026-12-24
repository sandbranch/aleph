// A search node whose `:QUERY:` line an edit outside Aleph broke (#1477):
// its panel says the search can't be read, where the node listed nothing
// with no word why, and the line stays as written until the search is
// edited, when a clause replaces it.

import { expect, test } from '@playwright/test'
import { gotoSection, launchWith, workspaceText } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

const SEARCH = 'fd477000-0000-4000-a000-000000000099'
// A relation clause with no relation, as the hand edit that found it left one.
const LINE = '{"filter":{"kind":"all","children":[{"kind":"relation","target":"x"}]}}'

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Finds
${drawer(SEARCH, `:KIND: search\n:QUERY: ${LINE}\n`)}*** A river walk
${drawer('fd477000-0000-4000-a000-000000000001')}`

test('a search whose line can’t be read says so, and keeps its line until a clause replaces it', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await page.locator(`.outline-item-row[data-row-block-id="${SEARCH}"] .outline-item-toggle`).first().click()
    const panel = page.locator('.search-setup-panel')
    await expect(panel.locator('.search-setup-error')).toHaveText('Aleph can’t read what this search looks for. Add a filter to set it again.')
    await expect(panel.locator('.search-setup-empty')).toHaveCount(0)
    // Opening it wrote nothing.
    await page.waitForTimeout(1000)
    expect(workspaceText(ws.dir)).toContain(`:QUERY: ${LINE}`)

    // A clause replaces it, and the line with it.
    await panel.locator('.search-setup-actions button', { hasText: '+ Kind' }).click()
    await expect(panel.locator('.search-setup-error')).toHaveCount(0)
    await expect.poll(() => workspaceText(ws.dir)).toContain('{"kind":"block-kind"')
    expect(workspaceText(ws.dir)).not.toContain(LINE)
  } finally {
    await ws.close()
  }
})
