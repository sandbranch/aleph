// Settings › Workspace (docs/plans/workspace-settings.md): the workspace's
// own name and emoji, in `.aleph/settings.json` in its folder. The name shows
// in the switcher and the window's title, its folder keeping its own; the
// emoji beside it; both outlive a relaunch. The rest of its settings live
// there too (docs/plans/v2-self-contained-workspace.md): a folder opened with
// none starts from the open workspace's, its name its own, and each keeps
// its own after.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { launchWith, ONE_PROPERTY_ONE_TAG, writeWorkspaceText } from './workspace.js'
import { centreBelow, elementInk, textInk } from './ink.js'
import { present } from '@aleph/shared'

/**
 * A parent folder of its own for a workspace whose name is typed in Settings: the name renames the folder
 * (#1694), which the harness's default place, holding the app's data, can't stand.
 */
function renamableParent(): string {
  return mkdtempSync(join(tmpdir(), 'aleph-e2e-parent-'))
}

/** The window after a rename of the folder (#1694): Settings closed by the reload, and the app painted again. */
async function windowStartedOver(page: Page): Promise<void> {
  await expect(page.locator('.settings-pane')).toHaveCount(0)
  await page.waitForSelector('.sidebar-item-label')
}

async function openWorkspacePage(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+,')
  await expect(page.locator('.settings-pane')).toBeVisible()
  await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Workspace' }).click()
  await expect(page.locator('.settings-pane-title')).toHaveText('Workspace')
}

const trigger = (page: Page) => page.locator('.sidebar-workspace-trigger')

/** Opens the emoji panel, searches, and picks the first result, which must be `emoji`. */
async function pickEmoji(page: Page, search: string, emoji: string): Promise<void> {
  await page.locator('.settings-workspace-emoji').click()
  await expect(page.locator('.emoji-panel.is-drawn')).toBeVisible()
  await page.keyboard.type(search)
  await expect(page.locator('.emoji-panel [role="row"] [frimousse-emoji]').first()).toHaveText(emoji)
  await page.keyboard.press('Enter')
  await expect(page.locator('.emoji-panel')).toHaveCount(0)
}

test('a name and an emoji set in Settings show in the switcher and the title, and outlive a relaunch', async () => {
  const parent = renamableParent()
  const ws = await launchWith(ONE_PROPERTY_ONE_TAG, { parent })
  let { page } = ws
  // The folder takes the name typed (#1694), so the file's place moves with it.
  let where = ws.dir
  const file = () => join(where, '.aleph', 'settings.json')
  const title = () => ws.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()))
  try {
    // The folder's own name until one is given, and nothing written but
    // the home time zone and the numbers' marks the open records
    // (docs/plans/home-time-zone.md; docs/plans/fx2-formula-rows.md, step 8).
    const folder = (await trigger(page).locator('.sidebar-workspace-trigger-name').innerText()).trim()
    await expect.poll(title).toContain(folder)
    expect(existsSync(file()) ? Object.keys(JSON.parse(readFileSync(file(), 'utf8')) as object).sort() : []).toEqual(['numbers', 'timeZone'])

    await openWorkspacePage(page)
    const name = page.getByLabel('Workspace name')
    await expect(name).toHaveAttribute('placeholder', folder)
    await name.fill('Notas de casa')
    await name.press('Enter')
    await expect(trigger(page).locator('.sidebar-workspace-trigger-name')).toHaveText('Notas de casa')
    await expect.poll(title).toContain('Notas de casa')
    // The folder is renamed, and the window starts over with Settings closed.
    where = join(parent, 'Notas de casa')
    await expect.poll(() => existsSync(join(where, 'home.org'))).toBe(true)
    await windowStartedOver(page)
    await openWorkspacePage(page)

    // Aleph's own panel, searched in Portuguese (docs/plans/emoji-panel.md).
    await pickEmoji(page, 'raposa', '🦊')
    await expect(trigger(page).locator('.sidebar-workspace-trigger-emoji')).toHaveText('🦊')
    await expect(page.locator('.settings-workspace-emoji')).toHaveText('🦊')
    // Its remove button sits inside its box (the Inbox, 2026-10-28), on the
    // emoji's line, as far from the box's right as the emoji from its left.
    const emojiBox = present(await page.locator('.settings-workspace-emoji').boundingBox())
    const removeBox = present(await page.getByLabel('Remove the emoji').boundingBox())
    expect(removeBox.x).toBeGreaterThan(emojiBox.x)
    expect(removeBox.x + removeBox.width).toBeLessThan(emojiBox.x + emojiBox.width)
    expect(removeBox.y).toBeGreaterThan(emojiBox.y)
    expect(removeBox.y + removeBox.height).toBeLessThan(emojiBox.y + emojiBox.height)
    const emojiInk = await textInk(page, page.locator('.settings-workspace-emoji'), '🦊')
    const removeInk = await elementInk(page, page.locator('.settings-workspace-emoji-remove .icon'), 0)
    expect(Math.abs(centreBelow(emojiInk, removeInk))).toBeLessThan(0.75)
    expect(Math.abs(emojiInk.left - emojiBox.x - (emojiBox.x + emojiBox.width - removeInk.right))).toBeLessThan(1)
    // A window shows a change at once; the main process keeps it just after.
    await expect
      .poll(() => JSON.parse(readFileSync(file(), 'utf8')) as unknown)
      .toEqual({ name: 'Notas de casa', emoji: '🦊', timeZone: expect.any(String), numbers: expect.any(Object) })

    page = await ws.relaunch()
    await expect(trigger(page).locator('.sidebar-workspace-trigger-name')).toHaveText('Notas de casa')
    await expect(trigger(page).locator('.sidebar-workspace-trigger-emoji')).toHaveText('🦊')

    // Taken off, the folder's name (now the name typed, which the folder took) and no emoji again; the file keeps nothing.
    await openWorkspacePage(page)
    await page.getByLabel('Remove the emoji').click()
    await page.getByLabel('Workspace name').fill('')
    await page.getByLabel('Workspace name').press('Enter')
    await expect(trigger(page).locator('.sidebar-workspace-trigger-name')).toHaveText('Notas de casa')
    await expect(trigger(page).locator('.sidebar-workspace-trigger-emoji')).toHaveCount(0)
    expect(folder).not.toBe('Notas de casa')
    await expect.poll(() => JSON.parse(readFileSync(file(), 'utf8')) as unknown).toEqual({ timeZone: expect.any(String), numbers: expect.any(Object) })
  } finally {
    await ws.close()
    rmSync(parent, { recursive: true, force: true })
  }
})

test('a settings file another app filled with keys Aleph doesn’t know leaves the name and emoji at a relaunch, and gets them back', async () => {
  const parent = renamableParent()
  const ws = await launchWith(ONE_PROPERTY_ONE_TAG, { parent })
  let { page } = ws
  // The name typed renames the folder (#1694).
  const file = join(parent, 'Notas de casa', '.aleph', 'settings.json')
  try {
    await openWorkspacePage(page)
    await page.getByLabel('Workspace name').fill('Notas de casa')
    await page.getByLabel('Workspace name').press('Enter')
    await expect.poll(() => existsSync(file)).toBe(true)
    await windowStartedOver(page)
    await openWorkspacePage(page)
    await pickEmoji(page, 'raposa', '🦊')
    await expect.poll(() => JSON.parse(readFileSync(file, 'utf8')) as object).toMatchObject({ name: 'Notas de casa', emoji: '🦊' })
    // Backlog #1367: a file holding none of the settings' keys, as another app or a sync's conflict leaves one.
    writeFileSync(file, '{"colour": "teal"}\n', 'utf8')
    page = await ws.relaunch()
    await expect(trigger(page).locator('.sidebar-workspace-trigger-name')).toHaveText('Notas de casa')
    await expect(trigger(page).locator('.sidebar-workspace-trigger-emoji')).toHaveText('🦊')
    // The window's first read of the settings writes the index's copy back.
    await expect.poll(() => JSON.parse(readFileSync(file, 'utf8')) as object).toMatchObject({ name: 'Notas de casa', emoji: '🦊' })
  } finally {
    await ws.close()
    rmSync(parent, { recursive: true, force: true })
  }
})

test('a name typed into the settings file by hand shows once the window takes focus (backlog #1403)', async () => {
  const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
  const { page } = ws
  const file = join(ws.dir, '.aleph', 'settings.json')
  try {
    // The open records the home time zone, and nothing else (docs/plans/home-time-zone.md).
    await expect.poll(() => (existsSync(file) ? Object.keys(JSON.parse(readFileSync(file, 'utf8')) as object).sort() : [])).toEqual(['numbers', 'timeZone'])
    // An edit made in the file by hand, as a text editor saves it.
    const held = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    writeFileSync(file, `${JSON.stringify({ name: 'A garden renamed by hand', ...held }, null, 2)}\n`, 'utf8')
    await page.evaluate(() => window.dispatchEvent(new FocusEvent('focus')))
    await expect(trigger(page).locator('.sidebar-workspace-trigger-name')).toHaveText('A garden renamed by hand')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ name: 'A garden renamed by hand' })
  } finally {
    await ws.close()
  }
})

test('a folder opened with no settings starts from the open workspace’s, and each keeps its own after', async () => {
  const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
  const { page } = ws
  const hue = () => page.locator('html').evaluate((el) => el.style.getPropertyValue('--chrome-h'))
  const tint = (chromeHue: number) => ({ chromeHue, chromeSat: 0.25, chromeDepth: 0, accentHue: 30, accentSat: 0.8322 })
  const switchTo = async (name: string) => {
    await trigger(page).click()
    await page
      .locator('.recent-workspace')
      .filter({ has: page.locator('.recent-workspace-name', { hasText: name }) })
      .first()
      .click()
    await expect(trigger(page).locator('.sidebar-workspace-trigger-name')).toHaveText(name, { timeout: 30_000 })
  }
  try {
    await page.evaluate((appearance) => window.aleph.setWorkspaceSettings({ name: 'Casa', appearance }), tint(120))
    await expect.poll(hue).toBe('120')

    // A second workspace on the recent list, a folder of its own with no settings.
    const other = join(ws.dir, 'other')
    mkdirSync(other)
    writeWorkspaceText(other, '')
    const configPath = join(ws.dir, 'userdata', 'config.json')
    const config = JSON.parse(readFileSync(configPath, 'utf8')) as { workspaceDir: string }
    writeFileSync(configPath, JSON.stringify({ ...config, recentWorkspaces: [config.workspaceDir, other] }), 'utf8')

    // It opens in the open workspace's colours, its name its folder's.
    await switchTo('other')
    await expect.poll(hue).toBe('120')
    expect(JSON.parse(readFileSync(join(other, '.aleph', 'settings.json'), 'utf8'))).toEqual({
      appearance: tint(120),
      timeZone: expect.any(String),
      numbers: expect.any(Object),
    })

    // Its own colours from then on, and the first keeps its.
    await page.evaluate((appearance) => window.aleph.setWorkspaceSettings({ appearance }), tint(200))
    await expect.poll(hue).toBe('200')
    await switchTo('Casa')
    await expect.poll(hue).toBe('120')
    await switchTo('other')
    await expect.poll(hue).toBe('200')
  } finally {
    await ws.close()
  }
})

test('the emoji panel opens whole at the first click, with Recent, its tabs and the tone you picked', async () => {
  const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
  let { page } = ws
  try {
    await openWorkspacePage(page)
    const panel = page.locator('.emoji-panel')
    const grid = panel.locator('[role="row"] [frimousse-emoji]')

    // Every frame from the click: the panel shows nothing until its grid is
    // drawn, and shows it within a fifth of a second.
    await page.evaluate(() => {
      const inPage = <T>(v: T | null | undefined): T => {
        if (v === null || v === undefined) throw new Error('expected a value')
        return v
      }
      const w = window as unknown as { __frames: Array<{ t: number; seen: boolean; emoji: number }>; __clickAt: number }
      w.__frames = []
      const start = performance.now()
      const tick = () => {
        const el = document.querySelector<HTMLElement>('.emoji-panel')
        const seen = el !== null && Number(getComputedStyle(el).opacity) > 0.01 && getComputedStyle(el).visibility !== 'hidden'
        w.__frames.push({ t: performance.now(), seen, emoji: el?.querySelectorAll('[frimousse-emoji]').length ?? 0 })
        if (performance.now() - start < 1500) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
      inPage(document.querySelector('.settings-workspace-emoji')).addEventListener('click', () => (w.__clickAt = performance.now()), { once: true })
    })
    await page.locator('.settings-workspace-emoji').click()
    await expect(panel).toHaveClass(/is-drawn/)
    await page.waitForTimeout(1600)
    const { frames, clickAt } = await page.evaluate(() => {
      const w = window as unknown as { __frames: Array<{ t: number; seen: boolean; emoji: number }>; __clickAt: number }
      return { frames: w.__frames, clickAt: w.__clickAt }
    })
    const seen = frames.filter((f) => f.seen)
    expect(seen.length).toBeGreaterThan(0)
    expect(
      seen.every((f) => f.emoji > 0),
      JSON.stringify(seen.slice(0, 3)),
    ).toBe(true)
    // Nine emoji a row fit inside it: the grid scrolls down alone, with no bar or corner along its bottom.
    const sideways = await panel.locator('.emoji-panel-viewport').evaluate((v) => v.scrollWidth - v.clientWidth)
    expect(sideways).toBeLessThanOrEqual(0)
    expect(present(seen[0]).t - clickAt).toBeLessThan(200)
    // The caret is in the search; no Recent before a pick.
    await expect(page.getByLabel('Search emoji')).toBeFocused()
    await expect(panel.getByRole('tab', { name: 'Recent' })).toHaveCount(0)

    // Each picture centred in its cell: a face, which fills its square.
    const cell = grid.first()
    await expect(cell).toHaveText('😀')
    const cellBox = present(await cell.boundingBox())
    const face = await elementInk(page, cell, 0)
    expect(Math.abs((face.top + face.bottom) / 2 - (cellBox.y + cellBox.height / 2)), JSON.stringify({ face, cellBox })).toBeLessThanOrEqual(0.75)

    // A tab jumps to its category, and is marked.
    await panel.getByRole('tab', { name: 'Flags' }).click()
    await expect(panel.getByRole('tab', { name: 'Flags' })).toHaveAttribute('aria-selected', 'true')
    expect(await panel.locator('.emoji-panel-viewport').evaluate((v) => v.scrollTop)).toBeGreaterThan(1000)
    await expect(grid.filter({ hasText: '🏁' })).toHaveCount(1)

    // The footer names the emoji under the pointer, its picture centred on
    // the name's capitals, in both themes.
    await page.keyboard.type('fox')
    await grid.first().hover()
    await expect(panel.locator('.emoji-panel-name')).toHaveText('Fox')
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => {
        document.documentElement.setAttribute('data-theme', t)
      }, theme)
      const picture = await elementInk(page, panel.locator('.emoji-panel-active'), 0)
      const capital = await textInk(page, panel.locator('.emoji-panel-name'), 'F')
      expect(Math.abs(centreBelow(picture, capital)), `${theme}: ${JSON.stringify(picture)} ${JSON.stringify(capital)}`).toBeLessThanOrEqual(0.75)
    }
    await page.evaluate(() => {
      document.documentElement.removeAttribute('data-theme')
    })

    // The tone, cycled to medium, tones what's shown and what's picked.
    const tone = panel.locator('.emoji-panel-tone')
    for (let i = 0; i < 3; i++) await tone.click()
    await expect(tone).toHaveAttribute('aria-label', 'Skin tone: Medium skin tone')
    await page.getByLabel('Search emoji').fill('waving hand')
    await expect(grid.first()).toHaveText('👋🏽')
    await page.keyboard.press('Enter')
    await expect(trigger(page).locator('.sidebar-workspace-trigger-emoji')).toHaveText('👋🏽')

    // Recent holds the pick, untoned and drawn in the tone, first; the tone
    // outlives a relaunch.
    page = await ws.relaunch()
    await openWorkspacePage(page)
    await page.locator('.settings-workspace-emoji').click()
    const again = page.locator('.emoji-panel')
    await expect(again).toHaveClass(/is-drawn/)
    await expect(again.getByRole('tab').first()).toHaveAttribute('aria-label', 'Recent')
    await expect(again.locator('[frimousse-category]:not(:has([frimousse-category-header-sizer])) .emoji-panel-head').first()).toHaveText('Recent')
    await expect(again.locator('[role="row"] [frimousse-emoji]').first()).toHaveText('👋🏽')
    await expect(again.locator('.emoji-panel-tone')).toHaveAttribute('aria-label', 'Skin tone: Medium skin tone')

    // Escape closes it; the emoji stays.
    await page.keyboard.press('Escape')
    await expect(page.locator('.emoji-panel')).toHaveCount(0)
    await expect(page.locator('.settings-workspace-emoji')).toHaveText('👋🏽')
  } finally {
    await ws.close()
  }
})

test('Settings › Workspace names the zone the files write their times in, and follows the workspace', async () => {
  const ws = await launchWith(ONE_PROPERTY_ONE_TAG)
  const { page } = ws
  const zone = page.getByTestId('workspace-time-zone')
  const switchTo = async (name: string) => {
    await trigger(page).click()
    await page
      .locator('.recent-workspace')
      .filter({ has: page.locator('.recent-workspace-name', { hasText: name }) })
      .first()
      .click()
    await expect(trigger(page).locator('.sidebar-workspace-trigger-name')).toHaveText(name, { timeout: 30_000 })
  }
  try {
    // A workspace with none named: the open writes the Mac's zone.
    const file = join(ws.dir, '.aleph', 'settings.json')
    const mac = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)
    await expect.poll(() => (JSON.parse(readFileSync(file, 'utf8')) as { timeZone: string }).timeZone).toBe(mac)
    await openWorkspacePage(page)
    await expect(zone).toHaveText(mac)
    await expect(page.locator('.settings-item', { has: zone })).toContainText(
      'Every time in this workspace’s files is written in this zone, wherever your Mac is.',
    )
    // Read only: no control in its row.
    await expect(page.locator('.settings-item', { has: zone }).locator('button, input, select')).toHaveCount(0)

    // A second workspace whose settings name another zone.
    const other = join(ws.dir, 'other')
    mkdirSync(join(other, '.aleph'), { recursive: true })
    writeWorkspaceText(other, '')
    const zoneOther = mac === 'Pacific/Auckland' ? 'Europe/Lisbon' : 'Pacific/Auckland'
    writeFileSync(join(other, '.aleph', 'settings.json'), JSON.stringify({ timeZone: zoneOther }), 'utf8')
    const configPath = join(ws.dir, 'userdata', 'config.json')
    const config = JSON.parse(readFileSync(configPath, 'utf8')) as { workspaceDir: string }
    writeFileSync(configPath, JSON.stringify({ ...config, recentWorkspaces: [config.workspaceDir, other] }), 'utf8')
    await switchTo('other')
    await openWorkspacePage(page)
    await expect(zone).toHaveText(zoneOther)
  } finally {
    await ws.close()
  }
})
