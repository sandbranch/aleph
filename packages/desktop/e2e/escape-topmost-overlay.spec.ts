// Escape closes the topmost overlay alone (backlog #1864): a dialog or a
// popover opened over the Settings window takes the first Escape, Settings
// the second. One rule for every overlay, through lib/overlay-stack.ts.

import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright'
import { gotoSection, launchWith, type Workspace } from './workspace.js'
import { pdfOf, waitForText } from './pdf-fixture.js'
import { trashBlock } from './trash.js'
import { drawer } from '../test-support/org-headings.js'

const ORG = `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer('00000000-0000-0000-0000-000000000008')}`

test('Escape in the clean-up dialog closes the dialog and leaves Settings open; the next closes Settings', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    // A file no node links to, so Storage offers Clean up.
    mkdirSync(join(ws.dir, 'assets'), { recursive: true })
    writeFileSync(join(ws.dir, 'assets', 'unused.txt'), 'nothing links here')
    await page.keyboard.press('ControlOrMeta+,')
    await expect(page.locator('.settings-pane')).toBeVisible()
    await page.locator('.settings-pane-nav button', { hasText: 'Storage' }).click()
    await page.locator('.settings-item .btn', { hasText: 'Clean up…' }).click()
    await expect(page.locator('.confirm-dialog')).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(page.locator('.confirm-dialog')).toHaveCount(0)
    await expect(page.locator('.settings-pane')).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(page.locator('.settings-pane')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('Escape in a popover over Settings closes the popover alone; the next closes Settings', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await page.keyboard.press('ControlOrMeta+,')
    await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'PDFs' }).click()
    await page.locator('.settings-default-tag').click()
    await expect(page.locator('.picker-search')).toBeFocused()

    await page.keyboard.press('Escape')
    await expect(page.locator('.picker-search')).toHaveCount(0)
    await expect(page.locator('.settings-pane')).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(page.locator('.settings-pane')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('Escape in a dialog over the main window closes the dialog and changes nothing else', async () => {
  const NOTE = 'af000000-0000-4000-a000-000000000001'
  const ws = await launchWith(`${ORG}*** A note to lose\n${drawer(NOTE)}`)
  try {
    const { page } = ws
    await trashBlock(page, NOTE)
    await gotoSection(page, 'Trash')
    const entry = page.locator('.trash-entry')
    await expect(entry).toHaveCount(1)
    // The caret is in the entry's title, which answers Escape on the page too.
    await entry.locator('.block-editor-input').first().click()
    await entry.getByRole('button', { name: 'Delete for good' }).click()
    await expect(page.locator('.confirm-dialog')).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(page.locator('.confirm-dialog')).toHaveCount(0)
    // The same view, the entry still listed, nothing deleted.
    await expect(entry).toHaveCount(1)
    await expect(page.locator('.trash-empty')).toHaveCount(0)
    await expect(page.locator('.settings-pane')).toHaveCount(0)

    // A second Escape reaches the page, which leaves the Trash as it was.
    await page.keyboard.press('Escape')
    await expect(page.locator('.confirm-dialog')).toHaveCount(0)
    await expect(entry).toHaveCount(1)
    const trashFile = () => {
      try {
        return readFileSync(join(ws.dir, '.aleph', 'trash.org'), 'utf8')
      } catch {
        return ''
      }
    }
    await expect.poll(trashFile).toContain(NOTE)
  } finally {
    await ws.close()
  }
})

// The lightbox, the PDF viewer, the palette and Cmd+F's search took Escape in
// listeners of their own (the first two at the window, ahead of the stack):
// a dialog over the viewer closed with it, a palette over Settings left
// Settings to close first (backlog #1903).

// A 1×1 red PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

const FILES = `${ORG}*** Harbour at dusk [[file:assets/harbour.png][harbour.png]]\n${drawer('ed000000-0000-4000-a000-000000000001')}*** Tide tables [[file:assets/tides.pdf][tides.pdf]]\n${drawer('ed000000-0000-4000-a000-000000000002')}`

async function openWithFiles(): Promise<Workspace> {
  const ws = await launchWith(FILES)
  const assets = join(ws.dir, 'assets')
  mkdirSync(assets, { recursive: true })
  writeFileSync(join(assets, 'harbour.png'), PNG)
  writeFileSync(join(assets, 'tides.pdf'), pdfOf([['High water at noon'], ['Low water at six']]))
  // An unused file, so Settings › Storage offers Clean up.
  writeFileSync(join(assets, 'unused.txt'), 'nothing links here')
  await gotoSection(ws.page, 'Notebook')
  return ws
}

/** Quick Look: the row's words selected alone, then Space. */
async function lookAt(page: Page, words: string, viewer: string): Promise<void> {
  await page
    .locator('.outline-item-row[data-row-key]', { has: page.locator('.block-editor-input', { hasText: words }) })
    .first()
    .locator('.block-editor-input')
    .first()
    .click({ modifiers: ['ControlOrMeta'], position: { x: 4, y: 6 } })
  await expect(page.locator('.outline-item-row.is-selected')).toHaveCount(1)
  await page.keyboard.press('Space')
  await expect(page.locator(viewer)).toBeVisible()
}

/** Settings opens over the viewer (Cmd+,), and its Clean up asks first. */
async function askCleanUpOver(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+,')
  await expect(page.locator('.settings-pane')).toBeVisible()
  // The viewer's backdrop sits over Settings, so each press is sent to its button itself.
  await page.locator('.settings-pane-nav button', { hasText: 'Storage' }).dispatchEvent('click')
  await page.locator('.settings-item .btn', { hasText: 'Clean up…' }).dispatchEvent('click')
  await expect(page.locator('.confirm-dialog')).toBeVisible()
}

test('Escape in a dialog over the image viewer closes the dialog alone; the next closes Settings, the next the viewer', async () => {
  const ws = await openWithFiles()
  try {
    const { page } = ws
    await lookAt(page, 'Harbour at dusk', '.attachment-lightbox img')
    await askCleanUpOver(page)

    await page.keyboard.press('Escape')
    await expect(page.locator('.confirm-dialog')).toHaveCount(0)
    await expect(page.locator('.settings-pane')).toBeVisible()
    await expect(page.locator('.attachment-lightbox')).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(page.locator('.settings-pane')).toHaveCount(0)
    await expect(page.locator('.attachment-lightbox')).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(page.locator('.attachment-lightbox')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('Escape in a dialog over the PDF viewer closes the dialog alone; the next closes Settings, the next the viewer', async () => {
  const ws = await openWithFiles()
  try {
    const { page } = ws
    await lookAt(page, 'Tide tables', '.attachment-lightbox--pdf')
    await waitForText(page, 1, 'High water at noon')
    await askCleanUpOver(page)

    await page.keyboard.press('Escape')
    await expect(page.locator('.confirm-dialog')).toHaveCount(0)
    await expect(page.locator('.settings-pane')).toBeVisible()
    await expect(page.locator('.attachment-lightbox--pdf')).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(page.locator('.settings-pane')).toHaveCount(0)
    await expect(page.locator('.attachment-lightbox--pdf')).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(page.locator('.attachment-lightbox--pdf')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('Escape in the PDF viewer’s find field clears it first; the next Escape closes the viewer', async () => {
  const ws = await openWithFiles()
  try {
    const { page } = ws
    await lookAt(page, 'Tide tables', '.attachment-lightbox--pdf')
    await waitForText(page, 1, 'High water at noon')
    const find = page.locator('.pdf-viewer-find-input')
    await find.fill('water')
    await expect(page.locator('.pdf-viewer-find-count')).toHaveText('1 of 2')

    await find.press('Escape')
    await expect(find).toHaveValue('')
    await expect(page.locator('.attachment-lightbox--pdf')).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(page.locator('.attachment-lightbox--pdf')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('Escape closes the image viewer and the PDF viewer, each open alone', async () => {
  const ws = await openWithFiles()
  try {
    const { page } = ws
    await lookAt(page, 'Harbour at dusk', '.attachment-lightbox img')
    await page.keyboard.press('Escape')
    await expect(page.locator('.attachment-lightbox')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await lookAt(page, 'Tide tables', '.attachment-lightbox--pdf')
    await page.keyboard.press('Escape')
    await expect(page.locator('.attachment-lightbox')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('Escape in the palette over Settings closes the palette alone; the next closes Settings', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await page.keyboard.press('ControlOrMeta+,')
    await expect(page.locator('.settings-pane')).toBeVisible()
    await page.keyboard.press('ControlOrMeta+k')
    const palette = page.getByRole('dialog', { name: 'Actions' })
    await expect(palette).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(palette).toHaveCount(0)
    await expect(page.locator('.settings-pane')).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(page.locator('.settings-pane')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('Escape in the search over Settings closes the search alone; the next closes Settings', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await page.keyboard.press('ControlOrMeta+,')
    await expect(page.locator('.settings-pane')).toBeVisible()
    await page.keyboard.press('ControlOrMeta+f')
    await expect(page.locator('.global-search-input')).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(page.locator('.global-search-input')).toHaveCount(0)
    await expect(page.locator('.settings-pane')).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(page.locator('.settings-pane')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('Escape closes the palette and the search, each open alone', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await page.keyboard.press('ControlOrMeta+k')
    await expect(page.getByRole('dialog', { name: 'Actions' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: 'Actions' })).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+f')
    await expect(page.locator('.global-search-input')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.global-search-input')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})
