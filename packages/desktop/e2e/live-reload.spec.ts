// Live reload (LR1, docs/plans/live-reload.md): an edit made to the org file
// outside Aleph reaches the open window within a second or two, with no
// question and no window reload; a row typed in Aleph in the same second
// survives with its caret; the toast says what came in; and an undo never
// reverts the edit made outside.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { gotoSection, launchWith, type Workspace, workspaceText } from './workspace.js'
import { lineEndKey } from './line-keys.js'
import { editorOf } from './rows.js'
import { writtenValues } from '../test-support/org-text.js'
import { present } from '@aleph/shared'
import { madeAt } from '../test-support/org-headings.js'

const STAMP = '[2026-10-19 Mon 09:00]'
const { drawer, heading } = madeAt(STAMP)
const FIRST = 'lr000000-0000-4000-a000-000000000001'
const SECOND = 'lr000000-0000-4000-a000-000000000002'
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** First row
${drawer(FIRST)}*** Second row
${drawer(SECOND)}`

/** Where the caret stands in the focused editor, in characters from its start. */
const caretOffset = (page: Page) =>
  page.evaluate(() => {
    const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
    const el = document.activeElement as HTMLElement
    const sel = inPage(window.getSelection())
    const range = document.createRange()
    range.selectNodeContents(el)
    range.setEnd(inPage(sel.focusNode), sel.focusOffset)
    return range.toString().length
  })

/** 60 rows a script writes at the end of Home's file, each with its id and its time. */
const outsideRows = () =>
  Array.from({ length: 60 }, (_, i) => heading(1, `Outside row ${i + 1}`, `lr100000-0000-4000-a000-${String(i + 1).padStart(12, '0')}`)).join('')

/**
 * The window readied for a large reload, and its lines recorded: the caret at
 * the end of the first row, as someone reading their notes leaves it; the
 * launch's own saves done, since one still due would load the files itself,
 * in one go, before the watch does; then what the main process logs, a line
 * at a time, which it returns, and every toast the window draws from here on,
 * its class and its text at each change (`toastsSeen`).
 */
async function readyForALargeReload(ws: Workspace): Promise<string[]> {
  const { page } = ws
  await editorOf(page, FIRST).click()
  await page.keyboard.press(lineEndKey)
  await expect(page.locator('.block-editor-input:focus')).toHaveCount(1)
  let stood = workspaceText(ws.dir)
  for (let quiet = 0; quiet < 2000; ) {
    await page.waitForTimeout(250)
    const now = workspaceText(ws.dir)
    quiet = now === stood ? quiet + 250 : 0
    stood = now
  }
  const logged: string[] = []
  const keep = (chunk: Buffer) => void logged.push(...chunk.toString().split('\n'))
  ws.app.process().stdout?.on('data', keep)
  ws.app.process().stderr?.on('data', keep)
  await page.evaluate(() => {
    const seen: string[] = []
    ;(window as unknown as { __toasts: string[] }).__toasts = seen
    const note = () => {
      const all = [...document.querySelectorAll('.toast')].map(el => `${el.className}|${el.querySelector('.toast-text')?.textContent ?? el.textContent ?? ''}`)
      const now = all.length === 0 ? '(none)' : all.join(' + ')
      if (seen.at(-1) !== now) seen.push(now)
    }
    new MutationObserver(note).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'], characterData: true })
  })
  return logged
}

/** Every toast the window drew since `readyForALargeReload`, as `class|text`, `(none)` for none. */
const toastsSeen = (page: Page) => page.evaluate(() => (window as unknown as { __toasts: string[] }).__toasts)

test('a heading written into the file shows in the open window, with no reload, and the toast says so', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  // Home's file, where its rows are level-1 headings (EA12a).
  const org = join(ws.dir, 'home.org')
  try {
    await gotoSection(page, 'Notebook')
    await expect(editorOf(page, SECOND)).toHaveText('Second row')
    await page.evaluate(() => {
      ;(window as unknown as { beforeReload: boolean }).beforeReload = true
    })
    // Claude writes a heading under Home.
    writeFileSync(org, readFileSync(org, 'utf8').replace('* Second row\n', '* Written by Claude\n* Second row\n'))
    await expect(page.locator('.block-editor-input', { hasText: /^Written by Claude$/ })).toBeVisible()
    await expect(page.locator('.toast .toast-text')).toHaveText('Updated from the file: 1 heading')
    // The same page: no window reload.
    expect(await page.evaluate(() => (window as unknown as { beforeReload?: boolean }).beforeReload)).toBe(true)
    // The heading has its id in the file, written back by the load.
    await expect.poll(() => readFileSync(org, 'utf8')).toMatch(/^\* Written by Claude\n:PROPERTIES:\n:ID: /m)
    // It holds, with what changed a click away, till a key or a press elsewhere.
    await expect(page.locator('.toast-action', { hasText: 'Show what changed' })).toBeVisible()
    await page.waitForTimeout(3500)
    await expect(page.locator('.toast')).toHaveCount(1)
    await page.keyboard.press('Shift')
    await expect(page.locator('.toast')).toHaveCount(1)
    await page.mouse.click(600, 300)
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 6000 })
  } finally {
    await ws.close()
  }
})

// The answer, 2026-11-13: the toast carries one action, "Show what
// changed". One place changed: it opens that place in History at the
// reload's version, its rows marked. Several: a list of them, each with how
// many of its rows changed, each opening the same way.
test('Show what changed opens the place in History at the reload’s version, or a list of the places', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  const org = join(ws.dir, 'home.org')
  try {
    await gotoSection(page, 'Notebook')
    await expect(editorOf(page, SECOND)).toHaveText('Second row')
    writeFileSync(org, readFileSync(org, 'utf8').replace('* Second row\n', '* Written by Claude\n* Second row\n'))
    await expect(page.locator('.toast .toast-text')).toHaveText('Updated from the file: 1 heading')
    await page.locator('.toast-action', { hasText: 'Show what changed' }).click()
    await expect(page.locator('.history-bar')).toBeVisible()
    await expect(page.locator('.outline-item-row.is-history-added', { hasText: 'Written by Claude' })).toBeVisible()
    await page.locator('.history-bar button', { hasText: 'Close' }).click()
    await expect(page.locator('.history-bar')).toHaveCount(0)

    // Two places: a row under Home, and one under First row.
    await expect.poll(() => readFileSync(org, 'utf8')).toMatch(/^\* Written by Claude\n:PROPERTIES:\n:ID: /m)
    await page.waitForTimeout(1500)
    const text = readFileSync(org, 'utf8')
      .replace('* Second row\n', '* Also by Claude\n* Second row\n')
      .replace(/(\* First row\n(?::[^\n]*\n)*?:END:\n)/m, '$1** Under the first\n** And another under it\n')
    writeFileSync(org, text)
    await expect(page.locator('.toast .toast-text')).toHaveText('Updated from the file: 2 headings')
    await page.locator('.toast-action', { hasText: 'Show what changed' }).click()
    const entries = page.locator('.toast-menu .toast-menu-item')
    await expect(entries).toHaveCount(2)
    await expect(entries.nth(0)).toContainText('First row')
    await expect(entries.nth(0)).toContainText('2 rows')
    await expect(entries.nth(1)).toContainText('Home')
    await expect(entries.nth(1)).toContainText('1 row')
    // Each entry holds its name, count and path, its highlight around them
    // all; the entries don't overlap, and the list doesn't scroll (the Inbox,
    // 2026-11-13: paths drawn under the next name, a band across two).
    const layout = await page.locator('.toast-menu').evaluate((menu) => {
      const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
      const items = [...menu.querySelectorAll('.toast-menu-item')].map((el) => {
        const box = el.getBoundingClientRect()
        const row = inPage(el.querySelector('.suggestion-row')).getBoundingClientRect()
        return { top: box.top, bottom: box.bottom, rowTop: row.top, rowBottom: row.bottom }
      })
      return { items, scrolls: menu.scrollHeight > menu.clientHeight + 1 }
    })
    for (const it of layout.items) {
      expect(it.rowTop).toBeGreaterThanOrEqual(it.top)
      expect(it.rowBottom).toBeLessThanOrEqual(it.bottom)
    }
    expect(present(layout.items[1]).top).toBeGreaterThanOrEqual(present(layout.items[0]).bottom - 0.5)
    expect(layout.scrolls).toBe(false)
    // The toast stays while the list is open; a pick opens that place.
    await expect(page.locator('.toast')).toHaveCount(1)
    await entries.nth(0).click()
    await expect(page.locator('.history-bar')).toBeVisible()
    await expect(page.locator('.outline-item-row.is-history-added', { hasText: 'Under the first' })).toBeVisible()
  } finally {
    await ws.close()
  }
})

test('a row typed in Aleph and a heading appended to the file in the same second both survive, the caret where it was', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  // Home's file, where its rows are level-1 headings (EA12a).
  const org = join(ws.dir, 'home.org')
  try {
    await gotoSection(page, 'Notebook')
    await editorOf(page, FIRST).click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.type(', typed')
    // Within the save's second, the file gains a heading under Home.
    writeFileSync(org, readFileSync(org, 'utf8').replace('* Second row\n', '* Appended by Claude\n* Second row\n'))
    await expect(page.locator('.block-editor-input', { hasText: /^Appended by Claude$/ })).toBeVisible()
    await expect(editorOf(page, FIRST)).toBeFocused()
    expect(await caretOffset(page)).toBe('First row, typed'.length)
    // Typing goes on in the same row.
    await page.keyboard.type(' still')
    await expect.poll(() => readFileSync(org, 'utf8')).toContain('* First row, typed still\n')
    expect(readFileSync(org, 'utf8')).toContain('Appended by Claude')
  } finally {
    await ws.close()
  }
})

test('an undo never reverts an edit made outside: the step is dropped, with the bell', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  // Home's file, where its rows are level-1 headings (EA12a).
  const org = join(ws.dir, 'home.org')
  try {
    await gotoSection(page, 'Notebook')
    await editorOf(page, SECOND).click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.type(' typed')
    await expect.poll(() => readFileSync(org, 'utf8')).toContain('* Second row typed\n')
    // Claude rewrites the row the step typed into.
    writeFileSync(org, readFileSync(org, 'utf8').replace('* Second row typed\n', '* Rewritten by Claude\n'))
    await expect(page.locator('.toast .toast-text')).toHaveText('Updated from the file: 1 heading')
    await expect(editorOf(page, SECOND)).toHaveText('Rewritten by Claude')
    await editorOf(page, FIRST).click()
    await page.keyboard.press('ControlOrMeta+z')
    await page.waitForTimeout(1500)
    await expect(editorOf(page, SECOND)).toHaveText('Rewritten by Claude')
    expect(readFileSync(org, 'utf8')).toContain('* Rewritten by Claude\n')
  } finally {
    await ws.close()
  }
})

// Today's day holds no rows, so the file never holds it, and a reload built
// the index without it: the page lost its title and its rows' place
// (the backlog, 2026-10-23). The day keeps its id through the rebuild.
test("today's page, a day with no rows, keeps its day through a reload", async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  // Home's file, where its rows are level-1 headings (EA12a).
  const org = join(ws.dir, 'home.org')
  try {
    const title = page.locator('.section-title')
    await expect(page.locator('.section-title-wrapper .today-marker')).toBeVisible()
    const today = await title.textContent()
    writeFileSync(org, readFileSync(org, 'utf8').replace('* Second row\n', '* Written by Claude\n* Second row\n'))
    await expect(page.locator('.toast .toast-text')).toHaveText('Updated from the file: 1 heading')
    await expect(title).toHaveText(present(today))
    // A row made there lands in the day, and the file then holds it.
    await page.locator('.outline-item-add-row').last().click()
    await page.keyboard.type('after the reload')
    await expect.poll(() => workspaceText(ws.dir)).toContain('after the reload')
  } finally {
    await ws.close()
  }
})

// A change of many nodes lands in slices (EA15b part 4, step 7,
// docs/plans/ea15-the-budgets.md): the reload runs through the write line as
// a large write of your own does, and the window shows its count and waits.
// Here 20 headings are many, and a slice is one step with 40 ms before the
// next: 60 rows written into the file take about five seconds to land.
test('a change of many nodes made outside lands in slices: the line counts them, the window waits, and the rows and the toast follow', async () => {
  const ws = await launchWith(ORG, { env: { ALEPH_LONG_ROWS: '20', ALEPH_SLICE_MS: '0', ALEPH_SLICE_PAUSE_MS: '40' } })
  const { page } = ws
  const org = join(ws.dir, 'home.org')
  const LINE = /^Reading (\d+) of 60 nodes changed outside Aleph…$/u
  const toast = page.locator('.toast')
  const outside = page.locator('.app-main .outline-item-row .block-editor-input', { hasText: /^Outside row \d+$/u })
  const typed = page.locator('.app-main .block-editor-input', { hasText: /typed/u })
  try {
    await gotoSection(page, 'Notebook')
    await expect(editorOf(page, SECOND)).toHaveText('Second row')
    const logged = await readyForALargeReload(ws)
    // A script writes 60 rows at the end of Home, each with its id and its time.
    writeFileSync(org, readFileSync(org, 'utf8') + outsideRows())

    // The line shows once the reload has run 0.3 s, with its count.
    await expect(toast).toHaveText(LINE, { timeout: 6000 })
    await expect(toast).toHaveAttribute('role', 'status')
    const first = Number(present(LINE.exec(present(await toast.textContent())))[1])
    // The window takes no key and no click meanwhile: its root is inert.
    await expect(page.locator('#root')).toHaveAttribute('inert', '')
    await expect(page.locator('html')).toHaveAttribute('data-long-write', '')
    await page.keyboard.type(' typed while it lands')
    // The count rises in place: the same line, no second one.
    await expect.poll(async () => Number(LINE.exec((await toast.textContent()) ?? '')?.[1] ?? first)).toBeGreaterThan(first)
    await expect(toast).toHaveCount(1)
    await expect(typed).toHaveCount(0)

    // It goes when the last slice lands: the rows are there, and the reload's toast follows.
    await expect(page.locator('.toast .toast-text')).toHaveText('Updated from the file: 61 headings', { timeout: 15_000 })
    await expect(page.locator('#root')).not.toHaveAttribute('inert', '')
    await expect(page.locator('html')).not.toHaveAttribute('data-long-write', '')
    await expect(outside).toHaveCount(60)
    await expect(typed).toHaveCount(0)
    // One large write of kind `outside`, a step a slice, and the reload says it ran so.
    expect(logged.filter(l => /\[org\] a large write \(outside, 60\) ran in \d+ slices over/u.test(l))).toHaveLength(1)
    expect(logged.filter(l => /\[org\] reloaded 1 file by heading .*, in slices\)/u.test(l))).toHaveLength(1)
    const seen = await toastsSeen(page)
    const counts = seen.filter(s => s.startsWith('toast toast--status|')).map(s => Number(LINE.exec(present(s.split('|')[1]))?.[1]))
    expect(counts.length).toBeGreaterThan(3)
    expect(counts).toEqual([...counts].sort((a, b) => a - b))
    // The reload's toast took the line's place as the last slice landed: the line, then the toast, and nothing else.
    const shown = seen.filter(s => s !== '(none)')
    const toastAt = shown.findIndex(s => s.endsWith('|Updated from the file: 61 headings'))
    expect(toastAt).toBeGreaterThan(3)
    expect(shown.slice(0, toastAt).every(s => /^toast toast--status\|Reading \d+ of 60 nodes changed outside Aleph…$/u.test(s))).toBe(true)
    expect(shown.slice(toastAt).every(s => !s.includes('toast--status') && s.endsWith('|Updated from the file: 61 headings'))).toBe(true)
    // The caret is back in the row it was in: a key types there.
    await expect(page.locator('.block-editor-input:focus')).toHaveCount(1)
    await page.keyboard.type(' typed after')
    await expect(editorOf(page, FIRST)).toHaveText('First row typed after')
    // The file keeps what the script wrote, and takes the row typed after.
    await expect.poll(() => [...workspaceText(ws.dir).matchAll(/^\*+ Outside row \d+$/gmu)].length, { timeout: 15_000 }).toBe(60)
    await expect.poll(() => workspaceText(ws.dir), { timeout: 15_000 }).toContain('First row typed after')
  } finally {
    await ws.close()
  }
})

// A reload that needs more files than the changed ones goes in turns (EA15b
// part 4b, step 7, docs/plans/ea15-the-budgets.md): each try is a task of
// its own, the write line held from the first turn, and the window shows the
// line before the reload knows how many nodes changed. Here a turn waits
// 250 ms, as a slice does, and the reload takes two before it writes: the
// row gone from Home is linked by a Library page, whose month the second try
// reads, and that month is large (6,000 pages, 0.7 MB), so its read is a
// task and its comparison the next.
test('a change outside that needs more files shows its line before its count, then counts, the window waiting throughout', async () => {
  test.setTimeout(240_000)
  const LINKED = 'lr000000-0000-4000-a000-000000000003'
  const filler = Array.from({ length: 6000 }, (_, i) => `*** Filler page ${i + 1}\n${drawer(`lr200000-0000-4000-a000-${String(i + 1).padStart(12, '0')}`)}`).join('')
  const ws = await launchWith(
    `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** First row
${drawer(FIRST)}*** Linked row
${drawer(LINKED)}** Library
${drawer('00000000-0000-0000-0000-000000000002')}*** A page that names the linked row
${drawer('lr000000-0000-4000-a000-000000000005')}**** See [[id:${LINKED}][Linked row]]
${drawer('lr000000-0000-4000-a000-000000000006')}${filler}`,
    { env: { ALEPH_LONG_ROWS: '20', ALEPH_SLICE_MS: '0', ALEPH_SLICE_PAUSE_MS: '250' } },
  )
  const { page } = ws
  const org = join(ws.dir, 'home.org')
  const READING = 'Reading what changed outside Aleph…'
  const LINE = /^Reading (\d+) of 61 nodes changed outside Aleph…$/u
  const toast = page.locator('.toast')
  const outside = page.locator('.app-main .outline-item-row .block-editor-input', { hasText: /^Outside row \d+$/u })
  const typed = page.locator('.app-main .block-editor-input', { hasText: /typed/u })
  try {
    await gotoSection(page, 'Notebook')
    await expect(editorOf(page, LINKED)).toHaveText('Linked row')
    const logged = await readyForALargeReload(ws)
    // A script, in one go: the linked row's heading taken out of Home, and 60 rows written at Home's end.
    const home = readFileSync(org, 'utf8')
    const without = home.replace(/^\*+ Linked row\n:PROPERTIES:\n(?::[^\n]*\n)*?:END:\n/mu, '')
    expect(without).not.toBe(home)
    writeFileSync(org, without + outsideRows())

    // The line shows before the reload has a count: it is reading.
    await page.waitForFunction(reading => (window as unknown as { __toasts: string[] }).__toasts.some(s => s === `toast toast--status|${reading}`), READING, {
      timeout: 15_000,
      polling: 50,
    })
    // The window takes no key and no click from then on: its root is inert.
    await expect(page.locator('#root')).toHaveAttribute('inert', '')
    await expect(page.locator('html')).toHaveAttribute('data-long-write', '')
    await page.keyboard.type(' typed while it reads')
    // The count takes the line's place, and rises in it: the same line, no second one.
    await expect(toast).toHaveText(LINE, { timeout: 10_000 })
    await expect(toast).toHaveAttribute('role', 'status')
    const first = Number(present(LINE.exec(present(await toast.textContent())))[1])
    await page.keyboard.type(' typed while it lands')
    await expect.poll(async () => Number(LINE.exec((await toast.textContent()) ?? '')?.[1] ?? first), { timeout: 20_000 }).toBeGreaterThan(first)
    await expect(toast).toHaveCount(1)
    await expect(page.locator('#root')).toHaveAttribute('inert', '')
    await expect(typed).toHaveCount(0)

    // It goes when the last slice lands: the rows are there, and the reload's toast follows.
    await expect(page.locator('.toast .toast-text')).toHaveText('Updated from the file: 62 headings', { timeout: 120_000 })
    await expect(page.locator('#root')).not.toHaveAttribute('inert', '')
    await expect(page.locator('html')).not.toHaveAttribute('data-long-write', '')
    await expect(outside).toHaveCount(60)
    await expect(typed).toHaveCount(0)
    // Two tries, the first asking for the month and writing nothing; the second one large write.
    expect(logged.filter(l => /\[org\] a large write \(outside, \d+\) ran in \d+ slices over/u.test(l))).toHaveLength(1)
    expect(logged.filter(l => /\[org\] a large write \(outside, 61\) ran in \d+ slices over/u.test(l))).toHaveLength(1)
    expect(logged.filter(l => /\[org\] reloaded 1 file by heading .* in 2 tries, .*, in slices\)/u.test(l))).toHaveLength(1)
    const seen = await toastsSeen(page)
    // The line from its first word to the reload's toast: reading, then counting, and never gone between the two.
    const from = seen.indexOf(`toast toast--status|${READING}`)
    const toastAt = seen.findIndex(s => s.endsWith('|Updated from the file: 62 headings'))
    expect(from).toBeGreaterThanOrEqual(0)
    expect(toastAt).toBeGreaterThan(from + 3)
    const line = seen.slice(from, toastAt).map(s => s.split('|'))
    expect(line.every(([cls]) => cls === 'toast toast--status')).toBe(true)
    const counting = line.findIndex(([, text]) => LINE.test(present(text)))
    expect(counting).toBeGreaterThan(0)
    expect(line.slice(0, counting).every(([, text]) => text === READING)).toBe(true)
    const counts = line.slice(counting).map(([, text]) => Number(LINE.exec(present(text))?.[1]))
    expect(counts.length).toBeGreaterThan(3)
    expect(counts).toEqual([...counts].sort((a, b) => a - b))
    // Nothing showed before the line: the reload drew nothing in its first 0.3 s.
    expect(seen.slice(0, from).every(s => s === '(none)')).toBe(true)
    // The caret is back in the row it was in: a key types there.
    await expect(page.locator('.block-editor-input:focus')).toHaveCount(1)
    await page.keyboard.type(' typed after')
    await expect(editorOf(page, FIRST)).toHaveText('First row typed after')
    // The files keep what the script wrote, and take the row typed after.
    await expect.poll(() => [...workspaceText(ws.dir).matchAll(/^\*+ Outside row \d+$/gmu)].length, { timeout: 15_000 }).toBe(60)
    await expect.poll(() => workspaceText(ws.dir), { timeout: 15_000 }).toContain('First row typed after')
  } finally {
    await ws.close()
  }
})

// A node an edit outside Aleph deleted: its page moves up its path to the
// nearest place still there.
test('a page whose node an edit outside deleted moves up its path', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  // Home's file, where its rows are level-1 headings (EA12a).
  const org = join(ws.dir, 'home.org')
  try {
    await gotoSection(page, 'Notebook')
    const second = page.locator('.outline-item-row').filter({ has: page.locator('.block-editor-input', { hasText: /^Second row$/ }) }).first()
    await second.locator('.outline-item-bullet').first().dblclick()
    await expect(page.locator('.hoist-title')).toContainText('Second row')
    // Claude deletes the row's heading, its drawer with it.
    writeFileSync(org, readFileSync(org, 'utf8').replace(/^\* Second row\n(?::[^\n]*\n)*?:END:\n/m, ''))
    await expect(page.locator('.toast .toast-text')).toHaveText(/^Updated from the file/)
    await expect(page.locator('.hoist-title')).toHaveCount(0)
    await expect(editorOf(page, FIRST)).toHaveText('First row')
  } finally {
    await ws.close()
  }
})

// A file the folder's layout doesn't name (EA12a): iCloud's conflict copy,
// a file put there by hand. The load leaves it out, and the toast names it
// once, as it comes and at the next launch's open.
test('a file the layout doesn’t name is left out, and the toast names it', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    writeFileSync(join(ws.dir, 'home 2.org'), '* A copy iCloud kept\n')
    await expect(page.locator('.toast')).toHaveText('Left out of the workspace: home 2.org')
    await expect(page.locator('.block-editor-input', { hasText: /^A copy iCloud kept$/ })).toHaveCount(0)
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 6000 })
    // Named once a session: the next launch's open names it again, with the one added since.
    mkdirSync(join(ws.dir, 'library'), { recursive: true })
    writeFileSync(join(ws.dir, 'library', 'by hand.org'), '* Put here by hand\n')
    const next = await ws.relaunch()
    await expect(next.locator('.toast')).toHaveText('Left out of the workspace: home 2.org, library/by hand.org')
  } finally {
    await ws.close()
  }
})

// A value typed into the file by hand, as a heading in a Properties outline
// (docs/plans/fields-as-rows.md, Part 2, Verification 2): the open window
// shows it as the row's value, and no row called Properties appears.
test('a value heading typed into a Properties outline by hand is read as the row\'s value', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  const org = join(ws.dir, 'home.org')
  try {
    await gotoSection(page, 'Notebook')
    await expect(editorOf(page, FIRST)).toHaveText('First row')
    const outline = '** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n*** mood\n**** calm, typed in Emacs\n'
    writeFileSync(org, readFileSync(org, 'utf8').replace(`:ID: ${FIRST}\n:CREATED: ${STAMP}\n:END:\n`, `:ID: ${FIRST}\n:CREATED: ${STAMP}\n:END:\n${outline}`))
    await expect(page.locator('.toast .toast-text')).toContainText('Updated from the file')
    await expect(page.locator('.block-editor-input', { hasText: /^Properties$/ })).toHaveCount(0)
    await expect(page.locator('.block-editor-input', { hasText: /^calm, typed in Emacs$/ })).toHaveCount(0)

    // Opened, the row shows its value. The toast comes before the change set
    // that gives the row its field (`onReload` before `notifyGraphChanged`,
    // session/reload.ts), and a bullet with nothing folded under it takes a
    // click as nothing: the click waits for the bullet's folded disc (2026-12-22).
    const bullet = page.locator('.outline-item-row').filter({ has: editorOf(page, FIRST) }).first().locator('.outline-item-bullet').first()
    await expect(bullet).toHaveAttribute('data-collapsed', '')
    await bullet.click()
    const values = page.locator('.property-table')
    await expect(values).toContainText(/mood/i)
    await expect(values).toContainText('calm, typed in Emacs')

    // The row's next save writes the value back with its own id and times,
    // under the property as typed.
    await gotoSection(page, 'Notebook')
    await editorOf(page, FIRST).click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.type(', edited')
    await page.keyboard.press('Escape')
    await expect
      .poll(() => writtenValues(readFileSync(org, 'utf8'), FIRST).map(v => [v.property, v.title, v.id !== null]))
      .toEqual([['mood', 'calm, typed in Emacs', true]])
  } finally {
    await ws.close()
  }
})

// A link with no label typed alone on a heading in Emacs (the user's answer
// of 2026-11-26): the window shows its node there, the node itself with its
// clone mark and its rows, and the save that follows writes the node's name in.
test('a link with no label written into the file shows its node there, and the save writes the name in', async () => {
  const CHILD = 'lr000000-0000-4000-a000-000000000003'
  const HOME = '00000000-0000-0000-0000-000000000008'
  const ws = await launchWith(`* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer(HOME)}*** First row
${drawer(FIRST)}**** A row under the first
${drawer(CHILD)}*** Second row
${drawer(SECOND)}`)
  const { page } = ws
  const org = join(ws.dir, 'home.org')
  /** The rows under `parent` showing `text`, as an editor or, a clone's, as a pill. */
  const rowsOf = (parent: string, text: string) =>
    page.locator(`.app-main .outline-item-row[data-parent-block-id="${parent}"]`, {
      has: page.locator('.block-editor-input, .pill-widget', { hasText: new RegExp(`^${text}\u200b?$`, 'u') }),
    })
  /**
   * Opens a row that holds rows, once its bullet says it hides them. The wait
   * matters: the toast shows as the reload's message reaches the window, and
   * the rows land a beat later, once the window has read them (#1934), so a
   * row's bullet read at the toast can still say it holds nothing.
   */
  const open = async (row: ReturnType<typeof rowsOf>) => {
    const bullet = row.locator('.outline-item-bullet').first()
    await expect(bullet).toHaveAttribute('data-collapsed', '')
    await bullet.click()
  }
  try {
    await gotoSection(page, 'Notebook')
    await expect(rowsOf(HOME, 'First row')).toHaveCount(1)
    // Emacs places the first row under the second, with no label.
    writeFileSync(org, `${readFileSync(org, 'utf8')}** [[id:${FIRST}]]\n`)
    await expect(page.locator('.toast .toast-text')).toContainText('Updated from the file')
    await open(rowsOf(HOME, 'Second row'))
    // The node in both places, each with the clone mark; no row holds the link's text.
    const places = [rowsOf(HOME, 'First row'), rowsOf(SECOND, 'First row')]
    for (const place of places) {
      await expect(place).toHaveCount(1)
      await expect(place.locator('.outline-item-bullet[data-glyph="diamond"]')).toHaveCount(1)
    }
    await expect(page.locator('.app-main .outline-item-row', { hasText: /\[\[id:/u })).toHaveCount(0)
    // Its row under it in the new place, once open: the node's own.
    await open(present(places[1]))
    await expect(page.locator(`.app-main .block-editor-input[data-block-id="${CHILD}"]`)).toHaveCount(1)
    await expect(rowsOf(FIRST, 'A row under the first')).toHaveCount(1)
    // The save after the reload writes the name in as the line's label.
    await expect.poll(() => readFileSync(org, 'utf8')).toContain(`** [[id:${FIRST}][First row]]\n`)
    expect(readFileSync(org, 'utf8')).not.toContain(`[[id:${FIRST}]]\n`)
  } finally {
    await ws.close()
  }
})
