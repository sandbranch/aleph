// Tag inheritance, end to end (T7, docs/plans/t7-tag-inheritance.md).
//
// The roadmap's verification: `#task` binds priority and due-date,
// `#engineering_task` binds repo, and once the child extends `#task` a block
// tagged `#engineering_task` has all three. The link is set on the child's
// `◦ Extends` row, reaches the file as `:EXTENDS:`, survives a reopen, and
// one undo takes it back with the fields it seeded. The child's Fields lists
// the inherited fields first, marked with their tag; the parent's References
// lists the child; the picker refuses a tag below.

import { expect, test } from '@playwright/test'
import { gotoSection, launchWith, type Workspace, workspaceText } from './workspace.js'
import type { Page } from 'playwright'
import { drawer } from '../test-support/org-headings.js'

const FIX = 'ec000000-0000-4000-a000-000000000001'
const DOCS = 'ec000000-0000-4000-a000-000000000002'
const TASK = 'ec000000-0000-4000-a000-0000000000a1'
const ENG = 'ec000000-0000-4000-a000-0000000000a2'
const PRIORITY = 'ec000000-0000-4000-a000-0000000000b1'
const DUE = 'ec000000-0000-4000-a000-0000000000b2'
const REPO = 'ec000000-0000-4000-a000-0000000000b3'
const ENG_FIELDS = 'ec000000-0000-4000-a000-0000000000c2'

function workspace(engExtra = ''): string {
  return `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Fix login  :engineering_task:
${drawer(FIX)}*** Write docs  :task:
${drawer(DOCS)}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** task
${drawer(TASK, ':COLOR: teal\n')}**** Fields
${drawer('ec000000-0000-4000-a000-0000000000c1', ':KIND: fields\n')}***** [[ref:${PRIORITY}][priority]]
***** [[ref:${DUE}][due-date]]
*** engineering_task
${drawer(ENG, `:COLOR: neutral\n${engExtra}`)}**** Fields
${drawer(ENG_FIELDS, ':KIND: fields\n')}***** [[ref:${REPO}][repo]]
** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** priority
${drawer(PRIORITY, ':TYPE: free\n:MULTI: false\n')}*** due-date
${drawer(DUE, ':TYPE: free\n:MULTI: false\n')}*** repo
${drawer(REPO, ':TYPE: free\n:MULTI: false\n')}`
}

const org = (ws: Workspace) => workspaceText(ws.dir)

function row(page: Page, blockId: string) {
  return page
    .locator('.outline-item-row')
    .filter({ has: page.locator(`.block-editor-input[data-block-id="${blockId}"]`) })
    .first()
}

const extendsRow = (page: Page) => page.locator('.settings-row').filter({ hasText: 'Extends' }).first()

/** The field names under a Home row, once it is open. */
/** A block's fields: the names in its table, and its empty optional ones as their chips in the tray. */
async function fieldsOf(page: Page, blockId: string): Promise<string[]> {
  const item = page.locator('.outline-item').filter({ has: row(page, blockId) }).first()
  const names = await item.locator('.property-table-key').allInnerTexts()
  // The tray ends with + Add property since 2026-12-20 (backlog #3), which is no field waiting.
  const chips = await item.locator('.property-tray .dashed-add-button').filter({ hasNotText: /^\+ Add property$/ }).allInnerTexts()
  return [...names, ...chips].map(n => n.trim()).sort()
}

async function openRow(page: Page, blockId: string) {
  await row(page, blockId).locator('.outline-item-bullet').first().click()
  await page.waitForTimeout(400)
}

async function openTagFromRow(page: Page, blockId: string, tag: string) {
  await gotoSection(page, 'Notebook')
  await row(page, blockId).locator('.block-tag', { hasText: tag }).click()
  await expect(page.locator('.hoist-title')).toHaveText([tag])
}

test('extending #task gives a child tag\'s blocks its fields, in the file, after a reopen, and undo takes it back', async () => {
  const ws = await launchWith(workspace())
  try {
    let page = ws.page
    await openTagFromRow(page, FIX, 'engineering task')
    await expect(extendsRow(page).locator('.settings-row-value')).toHaveText('None')

    await extendsRow(page).locator('.settings-row-value').click()
    await page.locator('.picker-popover .picker-item', { hasText: /^task$/ }).click()
    await page.keyboard.press('Escape')
    await expect(extendsRow(page).locator('.settings-row-value .block-tag-name')).toHaveText(['task'])

    // The inherited fields come first in Fields, each marked with its tag.
    await openRow(page, ENG_FIELDS)
    const inherited = page.locator('.inherited-field-row')
    await expect(inherited).toHaveCount(2)
    await expect(inherited.locator('.clone-pill')).toHaveText(['priority', 'due-date'])
    await expect(inherited.first().locator('.inherited-field-source .block-tag-name')).toHaveText('task')
    await expect.poll(() => org(ws)).toContain(':COLOR: neutral\n:EXTENDS: task\n')

    // A block tagged #engineering_task has all three.
    await gotoSection(page, 'Notebook')
    await openRow(page, FIX)
    await expect.poll(() => fieldsOf(page, FIX)).toEqual(['+ Due Date', '+ Priority', '+ Repo'])

    // One undo takes the link and the fields it brought.
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => fieldsOf(page, FIX)).toEqual(['+ Repo'])
    await expect.poll(() => org(ws)).not.toContain(':EXTENDS:')
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect.poll(() => fieldsOf(page, FIX)).toEqual(['+ Due Date', '+ Priority', '+ Repo'])
    await expect.poll(() => org(ws)).toContain(':EXTENDS: task\n')

    page = await ws.reopen()
    await openTagFromRow(page, FIX, 'engineering task')
    await expect(extendsRow(page).locator('.settings-row-value .block-tag-name')).toHaveText(['task'])
    await openRow(page, ENG_FIELDS)
    await expect(page.locator('.inherited-field-row')).toHaveCount(2)
  } finally {
    await ws.close()
  }
})

test('the parent lists the child in References, and its picker refuses a tag below it', async () => {
  const ws = await launchWith(workspace(':EXTENDS: task\n'))
  try {
    const { page } = ws
    await openTagFromRow(page, DOCS, 'task')

    const extendedBy = page.locator('.references-section').filter({ hasText: 'Extended by' })
    await expect(extendedBy).toBeVisible()
    await expect(extendedBy.locator(`.block-editor-input[data-block-id="${ENG}"]`)).toBeVisible()

    await extendsRow(page).locator('.settings-row-value').click()
    const below = page.locator('.picker-popover .picker-item', { hasText: 'engineering task' })
    await expect(below).toContainText('extends this')
    await below.click()
    await page.keyboard.press('Escape')
    await expect(extendsRow(page).locator('.settings-row-value')).toHaveText('None')
    await page.waitForTimeout(1500)
    expect(org(ws).match(/:EXTENDS:/g)).toHaveLength(1)
  } finally {
    await ws.close()
  }
})
