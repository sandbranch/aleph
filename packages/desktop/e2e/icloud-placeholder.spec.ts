// A file a sync service keeps online only keeps its nodes (macedotavares/aleph-backlog#1363 and #1942, docs/plans/icloud-placeholders.md,
// docs/plans/sync-placeholders.md): on macOS 13, iCloud removes a file it keeps online only and writes a small hidden `.<name>.icloud`
// in its place; Nextcloud writes `<name>.nextcloud`, holding one space. The page in it stays on screen, the window says so once the file
// has stayed away a minute, and nothing more is said once the file is back. The window's words name the service, and for Nextcloud,
// which Aleph can't ask for a file, say how to keep the folder on the computer.
//
// The placeholder is written here as the service writes it: the placeholder first, then the file removed. The app's request to iCloud is
// real, and refused, since the folder lies outside iCloud. Nextcloud is never asked. No permission is needed, so it runs everywhere.

import { existsSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { relative } from 'node:path'
import { expect, test } from '@playwright/test'
import { fileHolding, gotoSection, launchWith } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'
import { placeholderOf, type PlaceholderService } from '../test-support/icloud-placeholders.js'

/** The services the spec runs for: the placeholder's bytes, the code the log names the file by, and the words the toast holds. */
const SERVICES: ReadonlyArray<{ service: PlaceholderService; bytes: string; code: string; words: string }> = [
  { service: 'iCloud', bytes: 'bplist00 iCloud placeholder (test)', code: 'CLOUD_ONLY', words: 'iCloud keeps it online only.' },
  {
    service: 'Nextcloud',
    bytes: ' ',
    code: 'NEXTCLOUD_ONLY',
    words: 'Nextcloud keeps it online only, and Aleph can’t download it itself. In Nextcloud, choose “Make always available locally” for the workspace folder.',
  },
]

const PAGE = 'ic000000-0000-4000-a000-000000000001'
const ORG =
  `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer('00000000-0000-0000-0000-000000000008')}` +
  `** Library\n${drawer('00000000-0000-0000-0000-000000000002')}*** A page of October\n${drawer(PAGE)}`

for (const { service, bytes, code, words } of SERVICES) {
  test(`a month ${service} keeps online only keeps its page, says so after a minute, and reads again once it is back`, async () => {
    test.setTimeout(240_000)
    const ws = await launchWith(ORG)
    const { page } = ws
    const lines: string[] = []
    ws.app.on('console', (msg) => lines.push(msg.text()))
    const file = fileHolding(ws.dir, PAGE)
    const name = relative(ws.dir, file)
    const placeholder = placeholderOf(file, service)
    const row = page.locator('.app-main').getByText('A page of October')
    const toast = page.locator('.toast.toast--failed')
    const kept = readFileSync(file)
    const { atime, mtime } = statSync(file)
    /** The service's download: the file's own bytes and times back, then the placeholder removed. */
    const bringBack = () => {
      writeFileSync(file, kept)
      utimesSync(file, atime, mtime)
      rmSync(placeholder)
    }
    try {
      await gotoSection(page, 'Library')
      await expect(row).toBeVisible()
      // Evicted as the service does it.
      writeFileSync(placeholder, bytes)
      rmSync(file)
      await expect.poll(() => lines.some((line) => line.includes(`could not be read (${code})`)), { timeout: 15_000 }).toBe(true)
      await page.waitForTimeout(10_000)
      await expect(row).toBeVisible()
      await expect(toast).toHaveCount(0)
      // Still away after a minute: the window says so, and says which service keeps the file.
      await expect(toast).toContainText(name, { timeout: 100_000 })
      await expect(toast).toContainText(words)
      bringBack()
      await expect.poll(() => lines.some((line) => line.includes('reads again')), { timeout: 60_000 }).toBe(true)
      await expect(row).toBeVisible()
    } finally {
      if (existsSync(placeholder)) bringBack()
      await ws.close()
    }
  })
}
