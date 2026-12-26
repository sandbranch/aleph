// The opening card (EA15d, docs/plans/ea15d-waiting-screens.md, §4.1;
// design-system D145): a slow open shows nothing for 0.3 s, then names its
// phase, ends the line with the seconds so far once it has stood still 15 s,
// says quitting is safe at 60 s, and is gone when the workspace opens. An
// open whose jobs process dies says where it stopped, with the log beside
// Try again.
//
// Each test starts the app on a folder with no index, so the first open
// runs in the jobs process, slowed by `ALEPH_OPEN_PAUSE_MS` as the load
// starts.

import { expect, test } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { APP, HIDDEN_WINDOW, quitApp, writeWorkspaceText } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

const SOURCE =
  `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}` +
  `** Home\n${drawer('00000000-0000-0000-0000-000000000008')}` +
  `*** A row to open to\n${drawer('1b000000-0000-4000-a000-000000000001')}`

const LONG = 'This is taking longer than usual. Quitting is safe: Aleph picks up where it stopped at the next open.'

async function launchSlow(pauseMs: number): Promise<{ app: ElectronApplication; page: Page; root: string; userData: string }> {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'aleph-e2e-opening-')))
  const dir = join(root, 'Notes')
  mkdirSync(dir)
  writeWorkspaceText(dir, SOURCE)
  const userData = join(root, 'userdata')
  mkdirSync(userData)
  writeFileSync(join(userData, 'config.json'), JSON.stringify({ workspaceDir: dir }), 'utf8')
  const app = await electron.launch({
    executablePath: APP,
    args: [`--user-data-dir=${userData}`],
    env: { ...process.env, ALEPH_BACKGROUND: HIDDEN_WINDOW, ALEPH_OPEN_PAUSE_MS: String(pauseMs) } as Record<string, string>,
  })
  const page = await app.firstWindow()
  return { app, page, root, userData }
}

/** The card's opacity against its entrance's own clock (ms since it began, its 0.3 s delay included), each frame for `ms`. */
function sampleEntrance(page: Page, ms: number): Promise<Array<[number, number]>> {
  return page.evaluate(
    (span) =>
      new Promise<Array<[number, number]>>((resolve) => {
        const card = document.querySelector('.workspace-opening')
        const entrance = card?.getAnimations()[0]
        const samples: Array<[number, number]> = []
        const until = performance.now() + span
        const frame = () => {
          if (card instanceof HTMLElement && entrance !== undefined) {
            samples.push([Number(entrance.currentTime ?? Infinity), Number(getComputedStyle(card).opacity)])
          }
          if (performance.now() < until) requestAnimationFrame(frame)
          else resolve(samples)
        }
        requestAnimationFrame(frame)
      }),
    ms,
  )
}

test('a slow open shows nothing for 0.3 s, then names its phase, gives the seconds at 15 s and says quitting is safe at 60 s, and the card is gone when the workspace opens', async () => {
  test.setTimeout(150_000)
  const { app, page, root } = await launchSlow(64_000)
  try {
    const card = page.locator('.workspace-opening')
    const line = page.locator('.workspace-opening-line')
    await card.waitFor({ state: 'attached', timeout: 30_000 })
    // Hidden for its first 0.3 s, then a fade over `base`, with no rise.
    const samples = await sampleEntrance(page, 700)
    expect(samples.length).toBeGreaterThan(5)
    for (const [at, opacity] of samples) {
      if (at < 290) expect(opacity).toBe(0)
    }
    expect(samples.some(([at, opacity]) => at > 300 && opacity > 0 && opacity < 1)).toBe(true)
    expect(samples.at(-1)?.[1]).toBe(1)
    expect(await card.evaluate((el) => getComputedStyle(el).transform)).toBe('none')
    await expect(page.locator('.workspace-opening .workspace-setup-title')).toHaveText('Opening Notes…')
    await expect(line).toHaveText('Reading your notes…')
    const lineAt = Date.now()
    // The load has no count, so no bar, however long it runs.
    await expect(page.locator('.workspace-opening .progress-bar')).toHaveCount(0)
    // 15 s with no change: the seconds so far end the line, in place.
    await expect(line).toHaveText(/^Reading your notes… (1[5-9]|2\d) s$/u, { timeout: 20_000 })
    expect(Date.now() - lineAt).toBeGreaterThanOrEqual(13_500)
    await expect(page.locator('.workspace-opening-long')).toHaveCount(0)
    // 60 s with no change: a second sentence says quitting is safe.
    await expect(page.locator('.workspace-opening-long')).toHaveText(LONG, { timeout: 50_000 })
    expect(Date.now() - lineAt).toBeGreaterThanOrEqual(58_500)
    await expect(line).toHaveText(/^Reading your notes… 1 min( \d+ s)?$/u)
    // The workspace comes, and the screen fades out over it (#1380).
    await page.waitForSelector('.sidebar-item-label', { timeout: 60_000 })
    await expect(card).toHaveCount(0)
  } finally {
    await quitApp(app)
    rmSync(root, { recursive: true, force: true })
  }
})

test('an open whose jobs process stops says where it stopped, with Show the log beside Try again', async () => {
  test.setTimeout(90_000)
  const { app, page, root, userData } = await launchSlow(30_000)
  try {
    await expect(page.locator('.workspace-opening-line')).toHaveText('Reading your notes…', { timeout: 30_000 })
    // The jobs process stops mid-load, as one out of memory would.
    const pids = await app.evaluate(({ app: electronApp }) =>
      electronApp
        .getAppMetrics()
        .filter((m) => m.type === 'Utility' && m.name === 'Aleph workspace jobs')
        .map((m) => m.pid),
    )
    expect(pids).toHaveLength(1)
    for (const pid of pids) process.kill(pid, 'SIGKILL')
    // The failure comes in at once, under the wait, which fades out over it (#1380).
    const shown = page.locator('.startup-layer:not(.is-leaving)')
    await expect(shown.locator('.workspace-setup-title')).toHaveText('Couldn’t read the workspace', { timeout: 10_000 })
    await expect(page.locator('.workspace-opening')).toHaveCount(0)
    const body = shown.locator('.workspace-setup-sub')
    await expect(body).toContainText('It stopped while reading your notes.')
    await expect(body).not.toContainText('data folder')
    const titles = shown.locator('.workspace-setup-btn-title')
    await expect(titles.nth(0)).toHaveText('Try again')
    await expect(titles.nth(1)).toHaveText('Show the log')
    // The log it shows holds what went wrong.
    const log = join(userData, 'startup-error.log')
    expect(existsSync(log)).toBe(true)
    expect(readFileSync(log, 'utf8')).toMatch(/the job's process stopped/u)
  } finally {
    await quitApp(app)
    rmSync(root, { recursive: true, force: true })
  }
})

test('an open refused for a folder with no permission names it and says why (#2047)', async () => {
  test.setTimeout(60_000)
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'aleph-e2e-refused-')))
  const dir = join(root, 'Notes')
  const library = join(dir, 'library')
  mkdirSync(library, { recursive: true })
  writeWorkspaceText(dir, SOURCE)
  const userData = join(root, 'userdata')
  mkdirSync(userData)
  writeFileSync(join(userData, 'config.json'), JSON.stringify({ workspaceDir: dir }), 'utf8')
  chmodSync(library, 0o000)
  const app = await electron.launch({
    executablePath: APP,
    args: [`--user-data-dir=${userData}`],
    env: { ...process.env, ALEPH_BACKGROUND: HIDDEN_WINDOW } as Record<string, string>,
  })
  try {
    const page = await app.firstWindow()
    const shown = page.locator('.startup-layer:not(.is-leaving)')
    await expect(shown.locator('.workspace-setup-title')).toHaveText('Couldn’t read the workspace', { timeout: 30_000 })
    await expect(shown.locator('.workspace-setup-sub')).toHaveText(
      /as they were, because it couldn’t read the Library folder\. It has no permission to open it\. Try again, or open another workspace\.$/u,
    )
    await page.screenshot({ path: test.info().outputPath('refused.png') })
  } finally {
    await quitApp(app)
    chmodSync(library, 0o755)
    rmSync(root, { recursive: true, force: true })
  }
})
