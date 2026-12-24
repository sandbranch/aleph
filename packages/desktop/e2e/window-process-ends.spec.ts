// A window whose page process ends draws its page again (backlog #1822,
// electron/main/page-ends.ts): the window loads its page again by itself, on
// the node it showed, with what was saved, and the activity log says why. A
// page that ends three times in a minute stops on a plain page, whose Try
// again brings the window back. A second window comes back on its own node.

import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from '@playwright/test'
import type { ElectronApplication } from 'playwright'
import { gotoSection, launchWith } from './workspace.js'
import { lineEndKey } from './line-keys.js'
import { drawer } from '../test-support/org-headings.js'
import { rowOf } from './rows.js'

const PROJECT = 'pe000000-0000-4000-a000-000000000001'
const STEP = 'pe000000-0000-4000-a000-000000000002'

const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Lantern repairs
${drawer(PROJECT)}**** Order a new wick
${drawer(STEP)}`

/** What a window draws, read by the main process: its node's title and its rows' text, or its plain page's title. */
interface Drawn {
  title: string | null
  rows: string[]
  stopped: string | null
}

const READ_DRAWN = `({
  title: document.querySelector('.app-main .hoist-title')?.textContent ?? null,
  rows: [...document.querySelectorAll('.app-main .block-editor-input')].map((el) => el.textContent),
  stopped: document.querySelector('.window-gone-title')?.textContent ?? null,
})`

/** The id of the window's page whose address ends with `hash` (`''` for the first window). */
function windowId(app: ElectronApplication, hash: string): Promise<number> {
  return app.evaluate(({ BrowserWindow }, h) => {
    const win = BrowserWindow.getAllWindows().find((w) => new URL(w.webContents.getURL()).hash === h)
    if (win === undefined) throw new Error(`no window at "${h}"`)
    return win.webContents.id
  }, hash)
}

/** End the window's page process, as a crash does. */
function crash(app: ElectronApplication, id: number): Promise<void> {
  return app.evaluate(({ webContents }, i) => {
    webContents.fromId(i)?.forcefullyCrashRenderer()
  }, id)
}

/** What the window draws now; nothing while it has no page to ask. */
function drawn(app: ElectronApplication, id: number, code = READ_DRAWN): Promise<Drawn | null> {
  return app.evaluate(
    async ({ webContents }, { i, js }) => {
      const contents = webContents.fromId(i)
      if (contents === undefined || contents.isCrashed() || contents.isLoading()) return null
      const asked = contents.executeJavaScript(js) as Promise<Drawn>
      return Promise.race([
        asked,
        new Promise<null>((resolve) =>
          setTimeout(() => {
            resolve(null)
          }, 250),
        ),
      ]).catch(() => null)
    },
    { i: id, js: code },
  )
}

/** The activity log's page ends, read beside the running app. */
function ends(dir: string): Array<Record<string, unknown>> {
  const root = join(dir, 'userdata', 'workspaces')
  const key = readdirSync(root).find((k) => existsSync(join(root, k, 'activity.db')))
  if (key === undefined) return []
  const db = new DatabaseSync(join(root, key, 'activity.db'), { readOnly: true })
  try {
    return (db.prepare("SELECT detail FROM activity_events WHERE kind = 'gone' ORDER BY id").all() as Array<{ detail: string }>).map(
      (e) => JSON.parse(e.detail) as Record<string, unknown>,
    )
  } finally {
    db.close()
  }
}

/** Whether a workspace file holds `text`. */
function saved(dir: string, text: string): boolean {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.org') && !f.startsWith('userdata'))
    .some((f) => readFileSync(join(dir, f), 'utf8').includes(text))
}

const onTheNode = { title: 'Lantern repairs', rows: ['Order a new wick and oil'], stopped: null }

test('a window whose page process ends draws the same node again, with what was saved', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page, app } = ws
    await gotoSection(page, 'Notebook')
    await rowOf(page, PROJECT).locator('.outline-item-bullet').first().dblclick()
    await expect(page.locator('.hoist-title').last()).toHaveText('Lantern repairs')
    await rowOf(page, STEP).locator('.block-editor-input').click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.type(' and oil')
    await expect.poll(() => saved(ws.dir, 'Order a new wick and oil')).toBe(true)

    const id = await windowId(app, '')
    await crash(app, id)
    await expect.poll(() => drawn(app, id), { timeout: 2_000, intervals: [50] }).toEqual(onTheNode)
    const logged = ends(ws.dir)
    // The reason is Electron's: `killed` for a forced crash on the Mac, `crashed` elsewhere.
    expect(logged).toMatchObject([{ window: 'main', answer: 'reload' }])
    expect(['killed', 'crashed']).toContain(logged[0]?.['reason'])
    expect(typeof logged[0]?.['exitCode']).toBe('number')
  } finally {
    await ws.close()
  }
})

test('three ends in a minute stop on the plain page, and Try again brings the window back', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page, app } = ws
    await gotoSection(page, 'Notebook')
    await rowOf(page, PROJECT).locator('.outline-item-bullet').first().dblclick()
    await expect(page.locator('.hoist-title').last()).toHaveText('Lantern repairs')
    await rowOf(page, STEP).locator('.block-editor-input').click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.type(' and oil')
    await expect.poll(() => saved(ws.dir, 'Order a new wick and oil')).toBe(true)

    // The theme as the app keeps it, chosen in Settings.
    await page.evaluate(() => {
      localStorage.setItem('aleph.theme', 'dark')
    })
    const id = await windowId(app, '')
    for (let i = 0; i < 2; i++) {
      await crash(app, id)
      await expect.poll(() => drawn(app, id), { timeout: 2_000, intervals: [50] }).toEqual(onTheNode)
    }
    await crash(app, id)
    await expect.poll(() => drawn(app, id), { timeout: 2_000, intervals: [50] }).toEqual({ title: null, rows: [], stopped: 'Aleph couldn’t draw this window' })
    expect(ends(ws.dir).map((e) => e['answer'])).toEqual(['reload', 'reload', 'stop'])

    // The plain page draws in the design system's colours, in the theme the app keeps: its surface is the app's.
    const surface = await drawn(app, id, `getComputedStyle(document.body).backgroundColor !== 'rgba(0, 0, 0, 0)'`)
    expect(surface).toBe(true)
    expect(await drawn(app, id, `document.documentElement.getAttribute('data-theme')`)).toBe('dark')

    await drawn(app, id, `document.getElementById('window-gone-retry').click(), null`)
    await expect.poll(() => drawn(app, id), { timeout: 5_000, intervals: [50] }).toEqual(onTheNode)
  } finally {
    await ws.close()
  }
})

test('a second window comes back on its own node', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page, app } = ws
    await gotoSection(page, 'Notebook')
    const next = app.waitForEvent('window')
    await app.evaluate(({ Menu }) => {
      const file = Menu.getApplicationMenu()?.items.find((i) => i.label === 'File')
      file?.submenu?.items.find((i) => i.label === 'New Window')?.click()
    })
    const second = await next
    await second.waitForSelector('.sidebar-item-label', { timeout: 30_000 })
    await gotoSection(second, 'Notebook')
    await rowOf(second, PROJECT).locator('.outline-item-bullet').first().dblclick()
    await expect(second.locator('.hoist-title').last()).toHaveText('Lantern repairs')

    const id = await windowId(app, '#window')
    await crash(app, id)
    await expect
      .poll(() => drawn(app, id), { timeout: 2_000, intervals: [50] })
      .toEqual({ title: 'Lantern repairs', rows: ['Order a new wick'], stopped: null })
    // The first window was left as it was.
    await expect(page.locator('.hoist-title')).toHaveCount(0)
    expect(ends(ws.dir).map((e) => e['window'])).toEqual(['window'])
  } finally {
    await ws.close()
  }
})
