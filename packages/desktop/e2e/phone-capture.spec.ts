// The phone's captures (M2, docs/plans/m2-snapshot-and-captures.md): a file
// put in the workspace folder's `captures/`, as iCloud delivers one from the
// phone, shows under its day in the open window with no reload, lands in the
// org file with the capture's own id and time, leaves the folder once filed,
// and is in the snapshot the phone reads (`.aleph/snapshot.json`), under its
// day.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { dayString, PHONE_CAPTURES_DIR, SNAPSHOT_FILE, type GraphSnapshot, type PhoneCapture } from '@aleph/shared'
import { gotoSection, launchOn, workspaceText } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** A home row
${drawer('pc100000-0000-4000-a000-000000000001')}`

const CAPTURE = 'cafe1000-0000-4000-a000-000000000001'

/** Today on the test's clock, as a capture names its day. */
function today(): string {
  const d = new Date(NOW)
  return dayString({ y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() })
}

/** A capture's file, written as a sync delivers one: whole, by a rename. */
function deliver(workspace: string, capture: PhoneCapture): string {
  const folder = join(workspace, PHONE_CAPTURES_DIR)
  mkdirSync(folder, { recursive: true })
  const path = join(folder, `${capture.draft.id}.json`)
  const tmp = join(folder, `.${capture.draft.id}.json.tmp`)
  writeFileSync(tmp, JSON.stringify(capture))
  renameSync(tmp, path)
  return path
}

/** The snapshot as the phone would read it, or null while there is none whole. */
function readSnapshot(workspace: string): GraphSnapshot | null {
  try {
    return JSON.parse(readFileSync(join(workspace, '.aleph', SNAPSHOT_FILE), 'utf8')) as GraphSnapshot
  } catch {
    return null
  }
}

test('a capture put in captures/ shows under its day with no reload, and the snapshot holds it', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  try {
    // The Calendar opens on today.
    await gotoSection(page, 'Calendar')
    await page.evaluate(() => {
      ;(window as unknown as { beforeFiling: boolean }).beforeFiling = true
    })
    // Made an hour ago on the phone, delivered now.
    const createdAt = new Date(NOW).getTime() - 60 * 60_000
    const path = deliver(ws.dir, {
      version: 1,
      day: today(),
      draft: { id: CAPTURE, content: 'Captured on the phone', note: 'On the train', tags: ['idea'], task: 'todo', createdAt },
    })
    const row = page.locator(`.block-editor-input[data-block-id="${CAPTURE}"]`).first()
    await expect(row).toHaveText('Captured on the phone', { timeout: 15_000 })
    // The same page: no window reload.
    expect(await page.evaluate(() => (window as unknown as { beforeFiling?: boolean }).beforeFiling)).toBe(true)

    // In the file with its own id, its tag and its box; then gone from the folder.
    await expect
      .poll(() => workspaceText(ws.dir))
      .toMatch(new RegExp(`\\* TODO Captured on the phone {2}:idea:\\n:PROPERTIES:\\n:ID: ${CAPTURE}\\n:CREATED: \\[`))
    await expect.poll(() => existsSync(path)).toBe(false)

    // The snapshot follows the save, 10 s after the last, and holds the
    // capture under its day: the phone stops showing it as pending.
    await expect
      .poll(
        () => {
          const snapshot = readSnapshot(ws.dir)
          const day = snapshot?.days[today()]
          const node = snapshot?.nodes[CAPTURE]
          return {
            title: node?.title,
            task: node?.task,
            tags: node?.tags,
            underItsDay: day !== undefined && (snapshot?.nodes[day]?.rows ?? []).some(r => r.id === CAPTURE),
          }
        },
        { timeout: 30_000 },
      )
      .toEqual({ title: 'Captured on the phone', task: 'todo', tags: ['idea'], underItsDay: true })
  } finally {
    await ws.close()
  }
})
