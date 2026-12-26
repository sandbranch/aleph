// Any field on any node (docs/plans/ad-hoc-keys.md, backlog #3): Add property… on an untagged row, a new name made a
// Text property, a value typed and kept across a relaunch; `name::` typed at the start of a row making the row its
// parent's field, the row itself the value, and one undo putting it back as typed.

import { expect, test, type Page } from '@playwright/test'
import { gotoSection, launchWith, workspaceText } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

const IDEA = 'f0003000-0000-4000-a000-000000000001'
const DRAFT = 'f0003000-0000-4000-a000-000000000002'

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** A loose idea
${drawer(IDEA)}**** first draft
${drawer(DRAFT)}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}`

interface Invoke {
  aleph: { invoke: (c: string, a: unknown) => Promise<unknown> }
}

async function invoke(page: Page, channel: string, args: unknown): Promise<unknown> {
  return page.evaluate(([c, a]) => (window as Window & Invoke).aleph.invoke(c, a), [channel, args] as const)
}

const rowOf = (page: Page, title: string) =>
  page.locator('.app-main .outline-item-row', { has: page.locator('.block-editor-input', { hasText: new RegExp(`^${title}$`) }) }).first()

/** The fields `blockId` holds, as `[name, how many values]`. */
async function fieldsOf(page: Page, blockId: string): Promise<Array<[string, number]>> {
  const fields = (await invoke(page, 'get_block_properties', { blockId })) as Array<{ key: string; values: unknown[] }>
  return fields.map((f) => [f.key, f.values.length])
}

test('Add property… gives an untagged row a new property, and its value stays across a relaunch', async () => {
  const ws = await launchWith(SOURCE)
  try {
    await gotoSection(ws.page, 'Notebook')
    await rowOf(ws.page, 'A loose idea').click({ button: 'right' })
    await ws.page.locator('.block-context-menu-item', { hasText: 'Add property…' }).click()
    await expect(ws.page.locator('.picker-popover')).toBeVisible()
    await ws.page.keyboard.type('Mood')
    await expect(ws.page.locator('.picker-item').first()).toContainText('Create property')
    await ws.page.keyboard.press('Enter')
    // The caret is on the new field's + row: the first key starts its value.
    await ws.page.keyboard.type('calm')
    await expect.poll(() => workspaceText(ws.dir)).toMatch(/Mood\]\]\n[\s\S]*calm/)
    await expect.poll(() => fieldsOf(ws.page, IDEA)).toEqual([['Mood', 1]])
    const page = await ws.relaunch()
    await expect.poll(() => fieldsOf(page, IDEA)).toEqual([['Mood', 1]])
  } finally {
    await ws.close()
  }
})

// A property no tag uses opens with References showing the node that holds it (backlog #1745): the section hid when
// none of its other groups had entries, and its check left Held by out.
test('a property only held by hand opens with References listing the node that holds it under Held by', async () => {
  const ws = await launchWith(SOURCE)
  try {
    await gotoSection(ws.page, 'Notebook')
    await rowOf(ws.page, 'A loose idea').click({ button: 'right' })
    await ws.page.locator('.block-context-menu-item', { hasText: 'Add property…' }).click()
    await expect(ws.page.locator('.picker-popover')).toBeVisible()
    await ws.page.keyboard.type('Mood')
    await expect(ws.page.locator('.picker-item').first()).toContainText('Create property')
    await ws.page.keyboard.press('Enter')
    await ws.page.keyboard.type('calm')
    await expect.poll(() => fieldsOf(ws.page, IDEA)).toEqual([['Mood', 1]])
    await gotoSection(ws.page, 'Properties')
    await rowOf(ws.page, 'Mood').locator('.outline-item-bullet').first().dblclick()
    await expect(ws.page.locator('.hoist-title')).toHaveText(['Mood'])
    const heldBy = ws.page.locator('.references-section .references-subsection').filter({ hasText: 'Held by' })
    await expect(heldBy.locator('.block-editor-input', { hasText: /^A loose idea$/ })).toBeVisible()
  } finally {
    await ws.close()
  }
})

test('name:: typed at the start of a row makes the row its parent’s field, and one undo puts it back', async () => {
  const ws = await launchWith(SOURCE)
  try {
    await gotoSection(ws.page, 'Notebook')
    const idea = rowOf(ws.page, 'A loose idea')
    await expect(idea).toBeVisible()
    if (!(await rowOf(ws.page, 'first draft').isVisible())) await idea.locator('.outline-item-bullet').first().click()
    const draft = rowOf(ws.page, 'first draft').locator('.block-editor-input')
    await draft.click()
    // Home scrolls on the Mac; the arrow keys put the caret at the start on both systems.
    for (const _ of 'first draft') await ws.page.keyboard.press('ArrowLeft')
    await ws.page.keyboard.type('Status::')
    // The row is the value: it keeps its id, under the field in the parent's Properties.
    await expect.poll(() => workspaceText(ws.dir)).toMatch(new RegExp(`Status\\]\\]\\n\\*+ first draft\\n:PROPERTIES:\\n:ID: ${DRAFT}\\n`))
    await expect.poll(() => fieldsOf(ws.page, IDEA)).toEqual([['Status', 1]])
    await ws.page.keyboard.press('ControlOrMeta+z')
    await expect(rowOf(ws.page, 'Status::first draft')).toBeVisible()
    // The file holds no field for the node again: the row is back as typed, and the value is gone.
    await expect.poll(() => workspaceText(ws.dir)).not.toMatch(/Status\]\]/)
    await expect.poll(async () => (await fieldsOf(ws.page, IDEA)).filter(([, values]) => values > 0)).toEqual([])
  } finally {
    await ws.close()
  }
})

const WALK = 'f0003000-0000-4000-a000-000000000003'
const WITH_KEY = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** An evening walk
${drawer(WALK)}**** Properties
:PROPERTIES:
:KIND: properties
:END:
***** Subject
****** calm
** Properties
${drawer('00000000-0000-0000-0000-000000000005')}`

test('a key no property defines comes off its node with Backspace, and one undo brings it back', async () => {
  const ws = await launchWith(WITH_KEY)
  try {
    await gotoSection(ws.page, 'Notebook')
    await expect.poll(() => fieldsOf(ws.page, WALK)).toEqual([['Subject', 1]])
    await rowOf(ws.page, 'An evening walk')
      .locator('.outline-item-bullet')
      .first()
      .click({ modifiers: ['Alt'] })
    const key = ws.page.locator('.property-table-key-adhoc .property-table-key-name', { hasText: 'Subject' })
    await expect(key).toBeVisible()
    await key.click()
    await ws.page.keyboard.press('Backspace')
    await expect.poll(() => fieldsOf(ws.page, WALK)).toEqual([])
    await ws.page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => fieldsOf(ws.page, WALK)).toEqual([['Subject', 1]])
  } finally {
    await ws.close()
  }
})
