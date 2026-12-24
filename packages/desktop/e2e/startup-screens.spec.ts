// The startup screens without a card (#1380, docs/plans/startup-screens.md):
// every screen before the workspace stands alone in the middle of the window,
// on the page's ground, with no card, border or shadow; its title is centred,
// the column sits a little above the middle and scrolls in a short window; a
// path in its sentence takes a line of its own before it breaks. Each screen
// fades out when it leaves, once what comes is drawn under it: the opening
// wait over the workspace (here), and over the failure that replaces it
// (opening-card.spec.ts).

import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, openSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, parse } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { APP, HIDDEN_WINDOW, quitApp, writeWorkspaceText } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

const SOURCE =
  `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}` +
  `** Home\n${drawer('00000000-0000-0000-0000-000000000008')}` +
  `*** A row to open to\n${drawer('1e000000-0000-4000-a000-000000000001')}`

interface Launched {
  app: ElectronApplication
  page: Page
  root: string
}

async function launch(config: (root: string) => object | null, env: Record<string, string> = {}): Promise<Launched> {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'aleph-e2e-startup-')))
  const userData = join(root, 'userdata')
  mkdirSync(userData)
  const written = config(root)
  if (written !== null) writeFileSync(join(userData, 'config.json'), JSON.stringify(written), 'utf8')
  const app = await electron.launch({
    executablePath: APP,
    args: [`--user-data-dir=${userData}`],
    env: { ...process.env, ALEPH_BACKGROUND: HIDDEN_WINDOW, ...env } as Record<string, string>,
  })
  const page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) w.setContentSize(1100, 720)
  })
  return { app, page, root }
}

async function close({ app, root }: Launched): Promise<void> {
  await quitApp(app)
  rmSync(root, { recursive: true, force: true })
}

function workspaceIn(root: string): string {
  const dir = join(root, 'Notes')
  mkdirSync(dir)
  writeWorkspaceText(dir, SOURCE)
  return dir
}

/** What the layout test reads off a screen: the column's box, its title's centre, the ground's colour and the page's. */
function measure(page: Page) {
  return page.evaluate(() => {
    const column = document.querySelector<HTMLElement>('.startup-layer:not(.is-leaving) .workspace-setup-content')
    const title = document.querySelector<HTMLElement>('.startup-layer:not(.is-leaving) .workspace-setup-title')
    const ground = document.querySelector<HTMLElement>('.startup-layer:not(.is-leaving) .workspace-setup')
    if (column === null || title === null || ground === null) throw new Error('no startup screen')
    const style = getComputedStyle(column)
    // The page's ground, resolved by the same engine.
    const probe = document.createElement('div')
    probe.style.background = 'var(--color-bg)'
    document.body.append(probe)
    const page = getComputedStyle(probe).backgroundColor
    probe.remove()
    const box = column.getBoundingClientRect()
    const range = document.createRange()
    range.selectNodeContents(title)
    const words = range.getBoundingClientRect()
    return {
      border: style.borderTopWidth,
      shadow: style.boxShadow,
      background: style.backgroundColor,
      ground: getComputedStyle(ground).backgroundColor,
      page,
      width: window.innerWidth,
      height: window.innerHeight,
      columnMiddle: box.top + box.height / 2,
      titleCentre: words.left + words.width / 2,
      titleAlign: getComputedStyle(title).textAlign,
    }
  })
}

for (const theme of ['light', 'dark']) {
  test(`Welcome stands alone in the middle of the window, on the page's ground, with no card (${theme})`, async () => {
    const testInfo = test.info()
    const launched = await launch(() => null)
    const { page } = launched
    try {
      await expect(page.locator('.workspace-setup-title')).toHaveText('Welcome to Aleph', { timeout: 30_000 })
      await page.evaluate((t) => {
        document.documentElement.setAttribute('data-theme', t)
      }, theme)
      await page.waitForTimeout(300)
      const m = await measure(page)
      expect(m.border).toBe('0px')
      expect(m.shadow).toBe('none')
      expect(m.background).toBe('rgba(0, 0, 0, 0)')
      expect(m.ground).toBe(m.page)
      expect(m.titleAlign).toBe('center')
      expect(Math.abs(m.titleCentre - m.width / 2)).toBeLessThanOrEqual(1)
      // A little above the middle, never below it.
      expect(m.columnMiddle).toBeLessThan(m.height / 2)
      expect(m.columnMiddle).toBeGreaterThan(m.height / 2 - 0.06 * m.height)
      await page.screenshot({ path: testInfo.outputPath(`welcome-${theme}.png`) })
    } finally {
      await close(launched)
    }
  })
}

test('a short window scrolls the screen and cuts none of it off at the top', async () => {
  const launched = await launch(() => null)
  const { app, page } = launched
  try {
    await expect(page.locator('.workspace-setup-title')).toHaveText('Welcome to Aleph', { timeout: 30_000 })
    await app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) w.setContentSize(1100, 320)
    })
    await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(320)
    const at = await page.evaluate(() => {
      // The shown screen's: the ground before it may still be fading out over it.
      const ground = document.querySelector<HTMLElement>('.startup-layer:not(.is-leaving) .workspace-setup')
      const title = ground?.querySelector<HTMLElement>('.workspace-setup-title')
      if (ground == null || title == null) throw new Error('no screen')
      ground.scrollTop = 0
      return { titleTop: title.getBoundingClientRect().top, scrolls: ground.scrollHeight > ground.clientHeight }
    })
    expect(at.scrolls).toBe(true)
    expect(at.titleTop).toBeGreaterThanOrEqual(0)
  } finally {
    await close(launched)
  }
})

test('a path that fits on a line takes a line of its own, unbroken', async () => {
  const launched = await launch((root) => {
    // A path short enough for the 440 px column, which holds about 59 of the
    // path's characters (12 px Geist Mono): a folder at the top of the disk,
    // named after the test's own and never made. Under tmpdir() the path took
    // 95 characters on the Mac (/private/var/folders/…/T/…), so it broke onto
    // two lines whatever the screen did (2026-12-22).
    const gone = join(parse(root).root, basename(root), 'gone', 'Notebook')
    return { workspaceDir: gone, recentWorkspaces: [gone] }
  })
  const { page } = launched
  try {
    await expect(page.locator('.workspace-setup-title')).toHaveText('Can’t find the workspace', { timeout: 30_000 })
    // As tall as the same box holding one letter: one line.
    const heights = await page.evaluate(() => {
      const code = document.querySelector<HTMLElement>('.workspace-setup-path')
      const sentence = code?.parentElement
      if (code === null || sentence == null) throw new Error('no path')
      const one = code.cloneNode() as HTMLElement
      one.textContent = 'x'
      code.after(one)
      // The same path held on one line, to check the test's premise: it fits the column.
      const unbroken = code.cloneNode(true) as HTMLElement
      unbroken.style.whiteSpace = 'nowrap'
      unbroken.style.maxWidth = 'none'
      code.after(unbroken)
      const out = {
        path: code.getBoundingClientRect().height,
        line: one.getBoundingClientRect().height,
        wide: unbroken.getBoundingClientRect().width,
        column: sentence.clientWidth,
      }
      one.remove()
      unbroken.remove()
      return out
    })
    expect(heights.wide, "the test's path fits the column on one line").toBeLessThan(heights.column)
    expect(Math.abs(heights.path - heights.line)).toBeLessThanOrEqual(0.5)
  } finally {
    await close(launched)
  }
})

test('a path longer than the column breaks between its words and keeps its full stop on its last line (#1756)', async () => {
  // Lengths a character apart, so one of them fills its last line whatever the font.
  for (const extra of [0, 1, 2, 3, 4, 5]) {
    const launched = await launch((root) => {
      const gone = join(parse(root).root, basename(root), 'a folder of a fair length', 'another folder', `the last one${'n'.repeat(extra)}`, 'Notebook')
      return { workspaceDir: gone, recentWorkspaces: [gone] }
    })
    const { page } = launched
    try {
      await expect(page.locator('.workspace-setup-title')).toHaveText('Can’t find the workspace', { timeout: 30_000 })
      const read = await page.evaluate(() => {
        const code = document.querySelector('.workspace-setup-path code')
        const stop = code?.nextSibling
        if (code == null || stop == null) throw new Error('no path')
        // The path's lines, from where each of its characters stands.
        const lines: Array<{ bottom: number; text: string }> = []
        const rectOf = (node: Node, i: number) => {
          const range = document.createRange()
          range.setStart(node, i)
          range.setEnd(node, i + 1)
          return range.getBoundingClientRect()
        }
        const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT)
        for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
          const text = n.textContent ?? ''
          for (let i = 0; i < text.length; i++) {
            const { bottom } = rectOf(n, i)
            const last = lines.at(-1)
            if (last !== undefined && Math.abs(last.bottom - bottom) < 4) last.text += text.charAt(i)
            else lines.push({ bottom, text: text.charAt(i) })
          }
        }
        const mark = rectOf(stop, 0)
        return { lines: lines.map((l) => l.text), mark: stop.textContent, gap: Math.abs(mark.bottom - (lines.at(-1)?.bottom ?? 0)) }
      })
      expect(read.lines.length, "the test's path is longer than a line").toBeGreaterThan(1)
      for (const line of read.lines.slice(0, -1)) expect(line).toMatch(/[\\/ ]$/)
      expect(read.mark).toBe('.')
      expect(read.gap, 'the full stop stands on the last line').toBeLessThan(4)
    } finally {
      await close(launched)
    }
  }
})

/** Each frame for `ms`: when, the leaving opening wait's opacity (null with none), and whether the workspace's page is there. */
function sampleLeaving(page: Page, ms: number): Promise<Array<{ t: number; opacity: number | null; app: boolean }>> {
  return page.evaluate(
    (span) =>
      new Promise((resolve) => {
        const out: Array<{ t: number; opacity: number | null; app: boolean }> = []
        const start = performance.now()
        const frame = () => {
          const leaving = document.querySelector('.startup-layer.is-leaving .workspace-opening')?.closest<HTMLElement>('.startup-layer') ?? null
          out.push({
            t: performance.now() - start,
            opacity: leaving === null ? null : Number(getComputedStyle(leaving).opacity),
            app: document.querySelector('.app-main') !== null,
          })
          if (performance.now() - start < span) requestAnimationFrame(frame)
          else resolve(out)
        }
        requestAnimationFrame(frame)
      }),
    ms,
  )
}

test('the opening wait fades out over the workspace, which is there under it, then is gone', async () => {
  test.setTimeout(90_000)
  const launched = await launch((root) => ({ workspaceDir: workspaceIn(root) }), { ALEPH_OPEN_PAUSE_MS: '2500' })
  const { page } = launched
  try {
    await expect(page.locator('.workspace-opening-line')).toHaveText('Reading your notes…', { timeout: 30_000 })
    const frames = await sampleLeaving(page, 8_000)
    // From the fade's first frame: the screen held whole until the workspace was drawn.
    const leaving = frames.filter((f) => f.opacity !== null && f.opacity < 0.999)
    expect(leaving.length).toBeGreaterThan(2)
    // The workspace is under the screen from the fade's first frame.
    expect(leaving.every((f) => f.app)).toBe(true)
    const opacities = leaving.map((f) => f.opacity ?? 0)
    // From whole, down, never back up, through values between.
    expect(opacities[0]).toBeGreaterThan(0.5)
    expect(opacities.some((o) => o > 0.05 && o < 0.95)).toBe(true)
    for (let i = 1; i < opacities.length; i++) expect(opacities[i]).toBeLessThanOrEqual((opacities[i - 1] ?? 1) + 0.001)
    const first = leaving[0]?.t ?? 0
    const last = leaving[leaving.length - 1]?.t ?? 0
    console.log(`[motion] the opening wait faded out over ${(last - first).toFixed(0)} ms`)
    expect(last - first).toBeLessThan(700)
    await expect(page.locator('.startup-layer')).toHaveCount(0)
    await expect(page.locator('.app-main').first()).toBeAttached()
  } finally {
    await close(launched)
  }
})

test('with reduced motion, the opening wait still fades out, quickly', async () => {
  test.setTimeout(90_000)
  const launched = await launch((root) => ({ workspaceDir: workspaceIn(root) }), { ALEPH_OPEN_PAUSE_MS: '2500' })
  const { page } = launched
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(page.locator('.workspace-opening-line')).toHaveText('Reading your notes…', { timeout: 30_000 })
    const frames = await sampleLeaving(page, 8_000)
    const leaving = frames.filter((f) => f.opacity !== null && f.opacity < 0.999)
    expect(leaving.length).toBeGreaterThan(0)
    const span = (leaving[leaving.length - 1]?.t ?? 0) - (leaving[0]?.t ?? 0)
    console.log(`[motion] under reduced motion the opening wait faded out over ${span.toFixed(0)} ms`)
    expect(span).toBeLessThan(400)
    await expect(page.locator('.startup-layer')).toHaveCount(0)
  } finally {
    await close(launched)
  }
})

/**
 * A workspace whose folder doesn't answer: its settings, the first file an
 * open reads, are a pipe nothing writes to, so opening them waits, as macOS
 * holds the first read of the Documents folder behind its question. `answer`
 * puts a file in their place and lets the held read go.
 */
function heldWorkspace(root: string): { dir: string; answer: () => void } {
  const dir = workspaceIn(root)
  const settings = join(dir, '.aleph', 'settings.json')
  mkdirSync(join(dir, '.aleph'), { recursive: true })
  execFileSync('mkfifo', [settings])
  return {
    dir,
    answer: () => {
      const pipe = join(root, 'pipe')
      renameSync(settings, pipe)
      writeFileSync(settings, '{}')
      // Opened to read and write, it waits for no reader, and the one held on it goes on. It closes with the test's process.
      openSync(pipe, 'r+')
    },
  }
}

// Filed from a relaunch whose window never showed (backlog #34): the first
// read of the folder waited on macOS's question, and held the window, its
// first paint and Quit with it.
test('a folder that doesn’t answer holds neither the window nor Quit, and the workspace opens once it does', async () => {
  let held: ReturnType<typeof heldWorkspace> | undefined
  const launched = await launch((root) => {
    held = heldWorkspace(root)
    return { workspaceDir: held.dir, recentWorkspaces: [held.dir] }
  })
  const { page } = launched
  try {
    await expect(page.locator('.workspace-setup-title')).toHaveText('Opening Notes…', { timeout: 15_000 })
    held?.answer()
    await page.locator('.sidebar-item-label', { hasText: 'Notebook' }).first().click({ timeout: 15_000 })
    await expect(page.locator('.block-editor-input', { hasText: 'A row to open to' })).toBeVisible({ timeout: 15_000 })
  } finally {
    await close(launched)
  }
})

test('Quit while the folder doesn’t answer ends the app', async () => {
  const launched = await launch((root) => {
    const { dir } = heldWorkspace(root)
    return { workspaceDir: dir, recentWorkspaces: [dir] }
  })
  const { app, page, root } = launched
  const main = app.process()
  try {
    await expect(page.locator('.workspace-setup-title')).toHaveText('Opening Notes…', { timeout: 15_000 })
    const ended = new Promise((resolve) => main.once('exit', resolve))
    await app
      .evaluate(({ app: a }) => {
        a.quit()
      })
      .catch(() => undefined)
    await Promise.race([
      ended,
      new Promise((_, reject) =>
        setTimeout(() => {
          reject(new Error('the app is still running 10 s after Quit'))
        }, 10_000),
      ),
    ])
  } finally {
    main.kill('SIGKILL')
    rmSync(root, { recursive: true, force: true })
  }
})
