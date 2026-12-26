// A picture iCloud keeps online only under macOS 13's placeholder (backlog
// #1900): the request for it waits until the file lands, then the page shows
// it, with nothing clicked again. While pictures wait, one that is here shows
// at once. The placeholder is a file made by the test; no test can reach
// iCloud.

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { drawer } from '../test-support/org-headings.js'
import { download, evict } from '../test-support/icloud-placeholders.js'
import { editorOf } from './rows.js'
import { gotoSection, launchWith } from './workspace.js'

const ROW = 'b1900000-0000-4000-a000-000000000001'
/** More than a browser asks one server for at once. */
const AWAY = Array.from({ length: 12 }, (_, i) => `away-${String(i)}.png`)

// A 1×1 red PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** From the pier [[file:assets/away-0.png][away-0.png]]
${drawer(ROW)}`

test('a picture kept online only shows once it lands, and holds up no other', async () => {
  test.setTimeout(60_000)
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    const file = (name: string) => join(ws.dir, 'assets', name)
    mkdirSync(join(ws.dir, 'assets'), { recursive: true })
    for (const name of [...AWAY, 'here.png']) writeFileSync(file(name), PNG)
    for (const name of AWAY) evict(file(name))
    await gotoSection(page, 'Notebook')

    await editorOf(page, ROW).locator('.file-chip').click()
    const row = page.locator('.outline-item', { has: editorOf(page, ROW) }).first()
    /** Adds pictures to the page, each marked with how it ended. */
    const ask = (names: string[]) =>
      page.evaluate((all) => {
        for (const name of all) {
          const img = new Image()
          img.dataset['probe'] = name
          img.onload = () => (img.dataset['ended'] = 'shown')
          img.onerror = () => (img.dataset['ended'] = 'failed')
          img.src = `aleph-asset://workspace/assets/${name}`
          document.body.append(img)
        }
      }, names)
    await ask(AWAY)
    await ask(['here.png'])
    await expect(page.locator('img[data-probe="here.png"]')).toHaveAttribute('data-ended', 'shown', { timeout: 5000 })

    if (process.platform !== 'darwin') {
      // Elsewhere nothing fetches iCloud's placeholder: the pictures are missing, and said so at once.
      await expect(page.locator('img[data-probe][data-ended="failed"]')).toHaveCount(AWAY.length)
      return
    }
    await page.waitForTimeout(2000)
    await expect(page.locator('img[data-probe][data-ended]')).toHaveCount(1)
    await expect(row.locator('.attachment-image img')).toHaveCount(0)

    for (const name of AWAY) download(file(name))
    await expect(page.locator('img[data-probe][data-ended="shown"]')).toHaveCount(AWAY.length + 1, { timeout: 10_000 })
    await expect(row.locator('.attachment-image').first()).toBeVisible()
  } finally {
    await ws.close()
  }
})
