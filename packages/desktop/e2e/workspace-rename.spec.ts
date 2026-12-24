// Renaming a workspace renames its folder (#1694, docs/plans/rename-the-folder.md,
// part 3): a name typed in Settings › Workspace moves the folder to the name's
// form, in the same place, and the window comes back on the same page with the
// same tabs. A name another folder holds leaves the folder, and a line under the
// row says so.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from 'playwright'
import { gotoSection, launchWith } from './workspace.js'
import { madeAt } from '../test-support/org-headings.js'

const STAMP = '[2026-12-09 Wed 09:00]'
const { drawer } = madeAt(STAMP)
const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Harbour plan
${drawer('r1694000-0000-4000-a000-000000000001')}**** A first step
${drawer('r1694000-0000-4000-a000-000000000002')}*** Garden notes
${drawer('r1694000-0000-4000-a000-000000000003')}`

const tabs = (page: Page) => page.locator('.main-titlebar .titlebar-tab .titlebar-tab-title')
const front = (page: Page) => page.locator('.main-titlebar .titlebar-tab.is-active .titlebar-tab-title')
const main = (page: Page) => page.locator('.app-main:not(.app-main--side)')
const side = (page: Page) => page.locator('.side-pane')
const row = (scope: Locator, title: string) =>
  scope.locator('.outline-item-row[data-row-key]', { has: scope.page().locator('.block-editor-input', { hasText: new RegExp(`^${title}$`) }) }).first()

async function fromRowMenu(page: Page, title: string, item: string) {
  await row(main(page), title).click({ button: 'right' })
  await page.locator('.block-context-menu-item', { hasText: item }).click()
}

async function typeName(page: Page, name: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+,')
  await expect(page.locator('.settings-pane')).toBeVisible()
  await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Workspace' }).click()
  const field = page.getByLabel('Workspace name')
  await field.fill(name)
  await field.press('Enter')
}

test('a name typed in Settings renames the folder, the same page and tabs return, and a relaunch opens there', async () => {
  // The workspace lives in a parent of its own: the app's data stays outside the folder that moves.
  const parent = mkdtempSync(join(tmpdir(), 'aleph-e2e-rename-'))
  const ws = await launchWith(SOURCE, { parent })
  try {
    let page = ws.page
    await gotoSection(page, 'Notebook')
    await fromRowMenu(page, 'Garden notes', 'Open to the side')
    await fromRowMenu(page, 'Harbour plan', 'Open in new tab')
    await expect(tabs(page)).toHaveText(['Notebook', 'Harbour plan'])
    await expect(side(page).locator('.hoist-title')).toHaveText(['Garden notes'])

    await typeName(page, 'Harbour studio')

    // The folder has the name, in the same place, and the old one is gone.
    await expect.poll(() => readdirSync(parent)).toEqual(['Harbour studio'])
    expect(existsSync(join(parent, 'Harbour studio', 'home.org'))).toBe(true)
    // The window starts over, Settings closed, on the same page and tabs, and the switcher says the new name.
    await expect(page.locator('.settings-pane')).toHaveCount(0)
    await expect(tabs(page)).toHaveText(['Notebook', 'Harbour plan'])
    await expect(front(page)).toHaveText('Harbour plan')
    await expect(row(main(page), 'A first step')).toBeVisible()
    await expect(side(page).locator('.hoist-title')).toHaveText(['Garden notes'])
    await expect(page.locator('.sidebar-workspace-trigger-name')).toHaveText('Harbour studio')
    // The index went with the folder: nothing was read from the files again.
    expect(ws.lastOpen()).toBe('kept')

    // A relaunch opens on the renamed folder, with the same tabs.
    page = await ws.relaunch()
    await expect(tabs(page)).toHaveText(['Notebook', 'Harbour plan'])
    await expect(side(page).locator('.hoist-title')).toHaveText(['Garden notes'])
    await expect(page.locator('.sidebar-workspace-trigger-name')).toHaveText('Harbour studio')
    expect(ws.lastOpen()).toBe('kept')
    expect(readdirSync(parent)).toEqual(['Harbour studio'])
  } finally {
    await ws.close()
    rmSync(parent, { recursive: true, force: true })
  }
})

test('a name another folder already holds is set, the folder keeps its own, and a line says so', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'aleph-e2e-rename-'))
  const ws = await launchWith(SOURCE, { parent })
  try {
    const { page } = ws
    mkdirSync(join(parent, 'Taken name'))
    const folder = readdirSync(parent).find((name) => name !== 'Taken name') ?? ''
    await typeName(page, 'Taken name')

    const notice = page.locator('.workspace-rename-notice')
    await expect(notice).toContainText('The name is set.')
    await expect(notice).toContainText(`still called “${folder}”`)
    await expect(notice).toContainText('another folder called “Taken name” is already beside it')
    // The name shows, the window stays where it was, and nothing on the disk moved.
    await expect(page.locator('.sidebar-workspace-trigger-name')).toHaveText('Taken name')
    await expect(page.locator('.settings-pane')).toBeVisible()
    expect(readdirSync(parent).sort()).toEqual([folder, 'Taken name'].sort())

    // Typing another name takes the line away.
    await page.getByLabel('Workspace name').fill('Taken name two')
    await page.getByLabel('Workspace name').press('Enter')
    await expect.poll(() => readdirSync(parent).sort()).toEqual(['Taken name', 'Taken name two'])
  } finally {
    await ws.close()
    rmSync(parent, { recursive: true, force: true })
  }
})
