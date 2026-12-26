// Custom shortcuts (K2, docs/plans/custom-shortcuts.md): Settings › Shortcuts
// records new keys for an action; they run it, the old keys do nothing, the
// palette shows them, a relaunch keeps them, and Reset all puts the
// defaults back.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { gotoSection, launchWith, type Workspace, workspaceText } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** one two three
${drawer('cs000000-0000-4000-a000-000000000001')}`

const readOrg = (ws: Workspace) => workspaceText(ws.dir)

async function openShortcuts(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+,')
  await expect(page.locator('.settings-pane')).toBeVisible()
  await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Shortcuts' }).click()
}

/** Select the row's last word, `count` characters. */
async function selectEnd(page: Page, count: number): Promise<void> {
  await page.locator('.block-editor-input', { hasText: /^one/ }).first().click()
  await page.keyboard.press('ControlOrMeta+ArrowRight')
  for (let i = 0; i < count; i++) await page.keyboard.press('Shift+ArrowLeft')
}

test('new keys for Bold run it, the old ones do nothing, and a relaunch keeps them', async () => {
  const ws = await launchWith(SOURCE)
  let { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await openShortcuts(page)
    const bold = page.getByLabel('Bold keys')
    await expect(bold).toHaveText('⌘B')
    await bold.click()
    await expect(bold).toHaveText('Type the keys…')
    await page.keyboard.press('ControlOrMeta+Shift+B')
    await expect(bold).toHaveText('⇧⌘B')
    await page.keyboard.press('Escape')
    await expect(page.locator('.settings-pane')).toHaveCount(0)

    // The old keys do nothing now.
    await selectEnd(page, 5)
    await page.keyboard.press('ControlOrMeta+b')
    await page.waitForTimeout(300)
    await expect(page.locator('.em-bold')).toHaveCount(0)
    // The new ones make bold.
    await page.keyboard.press('ControlOrMeta+Shift+B')
    await expect(page.locator('.em-bold')).toHaveText('three')
    await expect.poll(() => readOrg(ws)).toContain('*** one two *three*\n')

    // The palette shows them.
    await selectEnd(page, 3)
    await page.keyboard.press('ControlOrMeta+k')
    await page.keyboard.type('bold')
    await expect(page.locator('.palette-item', { hasText: 'Bold' }).locator('.palette-item-keys')).toHaveText('⇧⌘B')
    await page.keyboard.press('Escape')

    // A relaunch keeps them; Reset all puts ⌘B back.
    page = await ws.relaunch()
    await gotoSection(page, 'Notebook')
    await openShortcuts(page)
    await expect(page.getByLabel('Bold keys')).toHaveText('⇧⌘B')
    await page.getByRole('button', { name: 'Reset all' }).click()
    await expect(page.getByLabel('Bold keys')).toHaveText('⌘B')
  } finally {
    await ws.close()
  }
})

test('keys another action had move, and it says so', async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await openShortcuts(page)
    await page.getByLabel('Italic keys').click()
    await page.keyboard.press('ControlOrMeta+b')
    await expect(page.getByLabel('Italic keys')).toHaveText('⌘B')
    await expect(page.getByLabel('Bold keys')).toHaveText('None')
    await expect(page.locator('.shortcut-notice')).toHaveText('⌘B belonged to Bold, which has no keys now.')
    // Backspace leaves an action with none.
    await page.getByLabel('Underline keys').click()
    await page.keyboard.press('Backspace')
    await expect(page.getByLabel('Underline keys')).toHaveText('None')
  } finally {
    await ws.close()
  }
})

// A default can arrive on keys the person gave away before it: the settings then name Add tag alone (backlog #1735).
test('keys given to Add tag before New tab had them are listed by Add tag alone, and Reset gives them back', async () => {
  const ws = await launchWith(SOURCE)
  const cmdT = process.platform === 'darwin' ? '⌘T' : 'Ctrl+T'
  try {
    const page = await ws.relaunch(async () => {
      const file = join(ws.dir, '.aleph', 'settings.json')
      const settings = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : {}
      mkdirSync(join(ws.dir, '.aleph'), { recursive: true })
      writeFileSync(file, JSON.stringify({ ...settings, shortcuts: { 'row.add-tag': 'Mod+T' } }), 'utf8')
      await Promise.resolve()
    })
    await gotoSection(page, 'Notebook')
    await page.locator('.block-editor-input', { hasText: /^one/ }).first().click()
    await page.keyboard.press('ControlOrMeta+k')
    await page.keyboard.type('new tab')
    const newTab = page.locator('.palette-item', { has: page.getByText('New tab', { exact: true }) })
    await expect(newTab).toBeVisible()
    await expect(newTab.locator('.palette-item-keys')).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('add tag')
    await expect(page.locator('.palette-item', { hasText: 'Add tag' }).locator('.palette-item-keys')).toHaveText(cmdT)
    await page.keyboard.press('Escape')

    await openShortcuts(page)
    // Exact: "Open in new tab" is an action too.
    const newTabKeys = page.getByLabel('New tab keys', { exact: true })
    await expect(newTabKeys).toHaveText('None')
    await page.locator('.settings-item', { has: newTabKeys }).getByRole('button', { name: 'Reset' }).click()
    await expect(newTabKeys).toHaveText(cmdT)
    await expect(page.getByLabel('Add tag keys')).toHaveText('None')
    await expect(page.locator('.shortcut-notice')).toHaveText(`${cmdT} belonged to Add tag, which has no keys now.`)
  } finally {
    await ws.close()
  }
})
