// A version of History arrives whole (backlog #1831,
// docs/plans/history-first-frame.md): opening it, Older, Newer, a version
// from the list, Restore and Close each go from one page to the next, with no
// painted frame that has an empty title, no rows, an open row without its
// rows, or two versions at once. The same for the reload toast's "Show what
// changed" pressed with a version already in view (backlog #1906). A toast on
// screen keeps its own course through a switch: one answered, or sent away,
// only fades, and one being read is neither drawn again nor held longer
// (backlog #2090).

import { readFileSync, writeFileSync } from 'node:fs'
import { loadavg } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, launchWith } from './workspace.js'
import { madeAt } from '../test-support/org-headings.js'
import { rowWithText } from './rows.js'
import { present } from '@aleph/shared'

const STAMP = '[2026-10-08 Thu 09:00]'
const { drawer } = madeAt(STAMP, STAMP)
const id = (n: number) => `h4000000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`
const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Project
${drawer(id(1))}**** Kickoff
${drawer(id(2))}**** Plan
${drawer(id(3))}***** Step one
${drawer(id(4))}***** Step two
${drawer(id(5))}**** Budget
${drawer(id(6))}`

interface Frame {
  /** Milliseconds from the press. */
  t: number
  title: string
  /** Each row's text, with what the version marks it. */
  rows: string[]
  /** The toast, when one is drawn: which element it is, counted from 1 as each is first seen, and how opaque. */
  toast: { n: number; opacity: number } | null
}

declare global {
  interface Window {
    /** Ends the reading of frames and returns them; set by `watch`. */
    historyFrames: () => Frame[]
  }
}

/**
 * Reads every painted frame from the next click: a 1 px probe changes width
 * on every animation frame, and a ResizeObserver reads the page when it sees
 * the change, after layout and just before paint (as `tab-frames.ts`). The
 * first frame is the page as it was before the press.
 */
async function watch(page: Page): Promise<void> {
  await page.evaluate(() => {
    const toasts: Element[] = []
    const toast = (): Frame['toast'] => {
      const el = document.querySelector('.toast')
      if (el === null) return null
      if (!toasts.includes(el)) toasts.push(el)
      return { n: toasts.indexOf(el) + 1, opacity: Number(getComputedStyle(el).opacity) }
    }
    const read = (t: number): Frame => ({
      toast: toast(),
      t,
      title: (document.querySelector('.app-main .section-title, .app-main .hoist-title')?.textContent ?? '').trim(),
      rows: [...document.querySelectorAll<HTMLElement>('.app-main .outline-item-row[data-placement-id]')].map((row) => {
        const text = (row.querySelector('.block-editor-input, .clone-pill')?.textContent ?? '').trim()
        const mark = /is-history-\w+/.exec(row.className)?.[0]
        return mark === undefined ? text : `${text} (${mark.slice('is-history-'.length)})`
      }),
    })
    const frames: Frame[] = [read(-1)]
    let pressAt = Infinity
    const onClick = () => {
      pressAt = performance.now()
    }
    document.addEventListener('click', onClick, { capture: true, once: true })
    const probe = document.createElement('div')
    probe.style.cssText = 'position:fixed;left:-50px;top:0;width:1px;height:1px;pointer-events:none'
    document.body.appendChild(probe)
    let on = true
    const ro = new ResizeObserver(() => {
      const now = performance.now()
      if (now > pressAt) frames.push(read(Math.round(now - pressAt)))
    })
    ro.observe(probe)
    const flip = () => {
      probe.style.width = probe.style.width === '1px' ? '2px' : '1px'
      if (on) requestAnimationFrame(flip)
    }
    requestAnimationFrame(flip)
    window.historyFrames = () => {
      on = false
      ro.disconnect()
      probe.remove()
      document.removeEventListener('click', onClick, { capture: true })
      return frames
    }
  })
}

const sigOf = (f: Frame) => JSON.stringify([f.title, f.rows])

/** The frames as runs of the same page: `from ms: title [rows] ×frames`. */
function runs(frames: Frame[]): string {
  const out: Array<{ t: number; sig: string; n: number; f: Frame }> = []
  for (const f of frames) {
    const last = out[out.length - 1]
    if (last?.sig === sigOf(f)) last.n++
    else out.push({ t: f.t, sig: sigOf(f), n: 1, f })
  }
  return out.map((r) => `\n    ${r.t}ms ×${r.n}: ${r.f.title === '' ? '(no title)' : r.f.title} [${r.f.rows.join(' · ')}]`).join('')
}

/**
 * Runs `press` (one click) and holds every painted frame after it, until
 * `landed` and a moment more, to the old page or the new one, each whole.
 */
async function whole(page: Page, name: string, press: () => Promise<void>, landed: () => Promise<unknown>): Promise<Frame[]> {
  await watch(page)
  await press()
  await landed()
  await page.waitForTimeout(600)
  const frames = await page.evaluate(() => window.historyFrames())
  const before = present(frames[0])
  const after = present(frames[frames.length - 1])
  // The switch: the first frame from which the page is as it ends.
  let at = frames.length - 1
  while (at > 1 && sigOf(present(frames[at - 1])) === sigOf(after)) at--
  console.log(`${name}: ${frames.length - 1} frames, the switch at ${present(frames[at]).t}ms, load ${(loadavg()[0] ?? 0).toFixed(1)}${runs(frames)}`)
  const seen = `${name}: ${runs(frames)}`
  expect(sigOf(after), `${name}: the page changed`).not.toBe(sigOf(before))
  for (const f of frames) {
    expect.soft(f.title, seen).not.toBe('')
    expect.soft(f.rows.length, seen).toBeGreaterThan(0)
    expect.soft([sigOf(before), sigOf(after)], seen).toContain(sigOf(f))
  }
  return frames
}

const toasted = (frames: Frame[]): string =>
  frames.map((f) => `\n    ${f.t}ms: ${f.toast === null ? 'none' : `toast ${f.toast.n} at ${f.toast.opacity.toFixed(2)}`}`).join('')

/** The toast on screen at the press, answered or sent away by it, only fades: never drawn again, and gone at the end. */
function leftOnce(frames: Frame[], name: string): void {
  const seen = `${name}: ${toasted(frames)}`
  expect(present(frames[0]).toast, seen).not.toBeNull()
  let opacity = 1
  for (const f of frames) {
    expect(f.toast?.n ?? 1, seen).toBe(1)
    expect(f.toast?.opacity ?? 0, seen).toBeLessThanOrEqual(opacity)
    opacity = f.toast?.opacity ?? 0
  }
  expect(present(frames[frames.length - 1]).toast, seen).toBeNull()
}

/** The toast being read at the press is the same one, whole, in every frame. */
function carriedOn(frames: Frame[], name: string): void {
  for (const f of frames) expect(f.toast, `${name}: ${toasted(frames)}`).toEqual({ n: 1, opacity: 1 })
}

test('History, Older, Newer, a version, Restore and Close each switch from one whole page to the next', async () => {
  const ws = await launchWith(SOURCE)
  try {
    let page = ws.page
    await gotoSection(page, 'Notebook')
    await rowWithText(page, 'Project').locator('.outline-item-bullet').first().dblclick()
    await expect(page.locator('.hoist-title')).toContainText('Project')
    await rowWithText(page, 'Plan').locator('.outline-item-toggle').first().click()
    await expect(rowWithText(page, 'Step one')).toBeVisible()

    // Three versions, each a quit's.
    const relaunch = async () => {
      await page.waitForTimeout(1_500)
      page = await ws.relaunch()
      await expect(page.locator('.hoist-title')).toContainText('Project')
      await expect(rowWithText(page, 'Step two')).toBeVisible()
    }
    const append = async (row: string, text: string) => {
      await rowWithText(page, row).locator('.block-editor-input').click()
      await page.keyboard.press('ControlOrMeta+ArrowRight')
      await page.keyboard.type(text)
    }
    await append('Budget', ' one')
    await relaunch()
    await rowWithText(page, 'Kickoff').locator('.block-editor-input').click()
    await page.keyboard.press('ControlOrMeta+Shift+Backspace')
    await expect(rowWithText(page, 'Kickoff')).toHaveCount(0)
    await relaunch()
    await append('Step one', ' two')
    await relaunch()

    const bar = page.locator('.history-bar')
    const button = (name: string) => bar.locator('.btn', { hasText: name })
    const menuHistory = page.locator('.block-context-menu-item', { hasText: 'History' })
    const detail = () => expect(page.locator('.history-bar-when')).toBeVisible()
    /** The page shows this row, marked so or not at all. */
    const shows = (text: string) => () => expect(rowWithText(page, text)).toBeVisible()

    await page.locator('.hoist-title').click({ button: 'right' })
    await whole(
      page,
      'open from the title',
      () => menuHistory.click(),
      async () => {
        await detail()
        // A version draws its rows closed.
        await expect(rowWithText(page, 'Step two')).toHaveCount(0)
      },
    )
    await whole(page, 'Older', () => button('Older').click(), shows('Kickoff'))
    await whole(
      page,
      'Older again',
      () => button('Older').click(),
      () => expect(rowWithText(page, 'Kickoff')).not.toHaveClass(/is-history-removed/),
    )
    await whole(
      page,
      'Newer',
      () => button('Newer').click(),
      () => expect(rowWithText(page, 'Kickoff')).toHaveClass(/is-history-removed/),
    )
    await page.locator('.history-bar-when').click()
    const oldest = page.locator('.history-menu .app-menu-item').last()
    await expect(oldest).toBeVisible()
    await whole(page, 'a version from the list', () => oldest.click(), shows('Budget'))
    await whole(
      page,
      'Restore',
      () => button('Restore').click(),
      async () => {
        await expect(bar).toHaveCount(0)
        await expect(rowWithText(page, 'Kickoff')).toBeVisible()
        // Today's page again, with the row left open.
        await expect(rowWithText(page, 'Step two')).toBeVisible()
      },
    )

    // From a row's menu, on a page other than the node's.
    await append('Budget', ' three')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(1_500)
    await page.locator('.breadcrumb-bar .crumb', { hasText: 'Notebook' }).first().click()
    await expect(page.locator('.section-title')).toHaveText('Notebook')
    await rowWithText(page, 'Project').click({ button: 'right' })
    await whole(
      page,
      "open from a row's menu",
      () => menuHistory.click(),
      async () => {
        await detail()
        await expect(page.locator('.hoist-title')).toHaveText(['Project'])
      },
    )
    await button('Older').click()
    await expect(rowWithText(page, 'Budget three')).toHaveCount(0)
    await whole(
      page,
      'Close',
      () => button('Close').click(),
      async () => {
        await expect(bar).toHaveCount(0)
        await expect(rowWithText(page, 'Budget three')).toBeVisible()
        await expect(rowWithText(page, 'Step two')).toBeVisible()
      },
    )
  } finally {
    await ws.close()
  }
})

const WITH_ELSEWHERE = `${SOURCE}*** Elsewhere
${drawer(id(7))}**** Notes
${drawer(id(8))}`

test('Show what changed, with a version in view, switches from that version to the next in one frame', async () => {
  const ws = await launchWith(WITH_ELSEWHERE)
  try {
    let page = ws.page
    await gotoSection(page, 'Notebook')
    await rowWithText(page, 'Project').locator('.outline-item-bullet').first().dblclick()
    await expect(page.locator('.hoist-title')).toContainText('Project')
    await rowWithText(page, 'Budget').locator('.block-editor-input').click()
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    await page.keyboard.type(' one')
    await page.waitForTimeout(1_500)
    page = await ws.relaunch()
    await expect(rowWithText(page, 'Budget one')).toBeVisible()

    /** A row written into Home's file by another app, above the row named. */
    const writeOutside = (above: string, text: string) => {
      const file = join(ws.dir, 'home.org')
      const before = readFileSync(file, 'utf8')
      const after = before.replace(new RegExp(`^(\\*+) ${above}$`, 'm'), `$1 ${text}\n$1 ${above}`)
      expect(after).not.toBe(before)
      writeFileSync(file, after)
    }
    const showWhatChanged = page.locator('.toast-action', { hasText: 'Show what changed' })
    /** The reload's toast, its entrance over: from here its opacity can only fall. */
    const said = async () => {
      await expect(page.locator('.toast .toast-text')).toHaveText('Updated from the file: 1 heading')
      await expect(page.locator('.toast')).toHaveCSS('opacity', '1')
    }
    const added = (text: string) => page.locator('.outline-item-row.is-history-added', { hasText: text })

    await page.locator('.hoist-title').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'History' }).click()
    await expect(page.locator('.history-bar-when')).toBeVisible()
    // The version's marks, on the row the last session typed.
    await expect(page.locator('.outline-item-row.is-history-changed', { hasText: 'Budget one' })).toBeVisible()

    // The node in view changes outside Aleph while its version is on screen.
    writeOutside('Kickoff', 'Written outside')
    await said()
    const sameNode = await whole(
      page,
      'the same node',
      () => showWhatChanged.click(),
      () => expect(added('Written outside')).toBeVisible(),
    )
    leftOnce(sameNode, 'the same node')

    // And another node does: History goes there from the past page. Aleph has
    // written the first row's id by then, so the next write names one place.
    await expect.poll(() => readFileSync(join(ws.dir, 'home.org'), 'utf8')).toMatch(/Written outside\n:PROPERTIES:\n:ID: /)
    await page.waitForTimeout(1_500)
    writeOutside('Notes', 'Also outside')
    await said()
    const anotherNode = await whole(
      page,
      'another node',
      () => showWhatChanged.click(),
      async () => {
        await expect(page.locator('.hoist-title')).toHaveText(['Elsewhere'])
        await expect(added('Also outside')).toBeVisible()
      },
    )
    leftOnce(anotherNode, 'another node')

    // A toast that asks, sent away by the press that leaves History.
    await expect.poll(() => readFileSync(join(ws.dir, 'home.org'), 'utf8')).toMatch(/Also outside\n:PROPERTIES:\n:ID: /)
    await page.waitForTimeout(1_500)
    writeOutside('Notes', 'Outside again')
    await said()
    const closed = await whole(
      page,
      'Close, the toast asking',
      () => page.locator('.history-bar .btn', { hasText: 'Close' }).click(),
      async () => {
        await expect(page.locator('.history-bar')).toHaveCount(0)
        await expect(rowWithText(page, 'Outside again')).toBeVisible()
      },
    )
    leftOnce(closed, 'Close, the toast asking')
  } finally {
    await ws.close()
  }
})

test('A toast being read carries on through opening History, Older, Close and Restore', async () => {
  const ws = await launchWith(SOURCE)
  try {
    let page = ws.page
    await gotoSection(page, 'Notebook')
    await rowWithText(page, 'Project').locator('.outline-item-bullet').first().dblclick()
    await expect(page.locator('.hoist-title')).toContainText('Project')
    // Two versions, each a quit's.
    for (const [was, word] of [
      ['Budget', ' one'],
      ['Budget one', ' two'],
    ] as const) {
      await rowWithText(page, was).locator('.block-editor-input').click()
      await page.keyboard.press('ControlOrMeta+ArrowRight')
      await page.keyboard.type(word)
      await page.waitForTimeout(1_500)
      page = await ws.relaunch()
      await expect(rowWithText(page, `${was}${word}`)).toBeVisible()
    }

    const toast = page.locator('.toast')
    /** A file that is no picture, let go on the title: refused in a toast that holds 8 s. */
    const refuse = async (): Promise<number> => {
      await page.locator('.hoist-title').evaluate(async (title) => {
        const data = new DataTransfer()
        data.items.add(new File(['a list'], 'list.txt', { type: 'text/plain' }))
        const fire = (kind: 'dragover' | 'drop') => title.dispatchEvent(new DragEvent(kind, { dataTransfer: data, bubbles: true, cancelable: true }))
        fire('dragover')
        await new Promise((r) => requestAnimationFrame(r))
        fire('drop')
      })
      await expect(toast).toHaveCSS('opacity', '1')
      return Date.now()
    }
    const open = async () => {
      await page.locator('.hoist-title').click({ button: 'right' })
      const frames = await whole(
        page,
        'open History',
        () => page.locator('.block-context-menu-item', { hasText: 'History' }).click(),
        () => expect(page.locator('.history-bar-when')).toBeVisible(),
      )
      carriedOn(frames, 'open History')
    }
    const press = async (button: string, landed: () => Promise<unknown>) => {
      const frames = await whole(page, button, () => page.locator('.history-bar .btn', { hasText: button }).click(), landed)
      carriedOn(frames, button)
    }
    const older = () => press('Older', () => expect(rowWithText(page, 'Budget one two')).toHaveCount(0))
    const today = () => expect(page.locator('.history-bar')).toHaveCount(0)
    /** It leaves 8 s from when it came, whatever was switched meanwhile. */
    const left = async (cameAt: number) => {
      await expect(toast).toHaveCount(0, { timeout: 15_000 })
      expect(Date.now() - cameAt).toBeGreaterThan(7_000)
      expect(Date.now() - cameAt).toBeLessThan(10_000)
    }

    let cameAt = await refuse()
    await open()
    await older()
    await press('Close', today)
    await left(cameAt)

    cameAt = await refuse()
    await open()
    await older()
    await press('Restore', today)
    await left(cameAt)
  } finally {
    await ws.close()
  }
})
