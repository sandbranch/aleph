// Cmd+F in the packaged app (docs/plans/s3-search-box.md): one list, what the
// text holds, a typo and a note included, and what the semantic index finds,
// merged and ranked (the word, 2026-10-14); one list for the arrow
// keys; and Cmd+Enter, a link to the result at the caret of the row being
// edited.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { present, type SemanticStatus } from '@aleph/shared'
import { colourDistance, mainColour } from './ink.js'
import { gotoSection, launchWith, type Workspace, workspaceText } from './workspace.js'
import { madeAt } from '../test-support/org-headings.js'

const STAMP = '[2026-09-30 Wed 10:00]'
const { heading } = madeAt(STAMP)
const block = (id: string, text: string, note = '') => `${heading(3, text, id)}${note ? `${note}\n` : ''}`
const TIRED = 'cc000000-0000-4000-a000-000000000001'
const TIRED_EN = 'cc000000-0000-4000-a000-000000000006'
const SHOP = 'cc000000-0000-4000-a000-000000000002'
const MEETING = 'cc000000-0000-4000-a000-000000000003'
const COD = 'cc000000-0000-4000-a000-000000000004'
const DRAFT = 'cc000000-0000-4000-a000-000000000005'
const LONG = 'cc000000-0000-4000-a000-000000000007'
/** A long row whose match lies past its line's cut. */
const LONG_TEXT =
  'Notes of the evening, 2026-10-21: the garden stays tidy through the year, every bed weeded in a quarter hour or less; the shed becomes a folder of .org files, a visit tending only the beds that changed.'

const ORG = `* Root
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000001
:CREATED: ${STAMP}
:END:
** Library
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000002
:CREATED: ${STAMP}
:END:
${block(TIRED, 'Estou estoirado, hoje deito-me cedo')}${block(TIRED_EN, "i'm beat. off to bed")}${block(SHOP, 'Loja online Marenor')}${block(MEETING, 'Reunião de equipa', 'Decidimos as acções da próxima semana')}${block(COD, 'Receita de bacalhau com natas')}${block(DRAFT, 'Escrever sobre')}${block(LONG, LONG_TEXT)}** Home
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000008
:CREATED: ${STAMP}
:END:
`

/**
 * Two letters that start a word in two of the rows here ("Reunião", "Receita")
 * and no month or weekday name, in English or Portuguese: the search matches
 * word starts, the Calendar makes the current month on launch, and a month page
 * draws no `.hoist-title`. ("de" ranked December first in December.)
 */
const TWO_LETTERS = 're'

async function indexed(page: Page): Promise<void> {
  await expect.poll(async () => {
    const s = await page.evaluate(() =>
      (window as unknown as { aleph: { invoke: (c: string, a: unknown) => Promise<SemanticStatus> } }).aleph.invoke('semantic_status', {}))
    return s.total > 0 && s.indexed === s.total && !s.indexing
  }, { timeout: 60_000, intervals: [500] }).toBe(true)
}

async function openSearch(page: Page, query: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+f')
  await page.locator('.global-search-input').fill(query)
}

const titles = (page: Page) => page.locator('.global-search-item .suggestion-row-title').allInnerTexts()
const labels = (page: Page) => page.locator('.global-search-group-label').allInnerTexts()
/** The list has answered what's typed: a row, or "No results". */
const answered = (page: Page) => expect(page.locator('.global-search-item, .global-search-empty').first()).toBeVisible({ timeout: 10_000 })
const org = (ws: Workspace) => workspaceText(ws.dir)
/** Home's part of the file: its heading to the end, Home being the last section. */
const home = (ws: Workspace) => org(ws).split('\n** Home\n')[1] ?? ''
/** The rows of the page in view with no text. */
const emptyRows = (page: Page) => page.locator('.block-editor-input', { hasText: /^$/ }).count()

/** A new empty row on Home, from the + at its end, with the caret in it. */
async function newRowOnHome(page: Page): Promise<void> {
  await gotoSection(page, 'Notebook')
  await page.locator('.outline-item-add-row').last().click()
  await expect(page.locator('.block-editor-input:focus')).toHaveText('')
}

/**
 * The Library's own page. The menu returns to the last page walked to in
 * it, whose first crumb is "Library"; a result Cmd+F opened is a jump, which
 * the Library doesn't remember.
 */
async function libraryRoot(page: Page): Promise<void> {
  await gotoSection(page, 'Library')
  const crumb = page.locator('.breadcrumb-bar .crumb', { hasText: 'Library' }).first()
  if (await crumb.count() > 0) await crumb.click()
  await expect(page.locator('.section-title', { hasText: 'Library' })).toBeVisible()
}

let ws: Workspace

// Each case launches its own app, so it passes or fails alone as it does in
// the suite. The two cases that search by meaning wait for the semantic index.
test.beforeEach(async () => {
  ws = await launchWith(ORG)
})
test.afterEach(async () => ws.close())

test('meaning finds a note that shares no word with the query', async () => {
  // English, and the Portuguese note ranks too. A lone word in the notes'
  // own language ("cansado") is the model's weak case: it put "Escrever
  // sobre" first, the tired notes second.
  await indexed(ws.page)
  await openSearch(ws.page, 'tired')
  await answered(ws.page)
  expect(["i'm beat. off to bed", 'Estou estoirado, hoje deito-me cedo']).toContain((await titles(ws.page))[0])
  // One list: no group headings.
  expect(await labels(ws.page)).toEqual([])
})

test('the list answers a prefix as you type, and a typo, and a word in a note', async () => {
  await openSearch(ws.page, 'Ma')
  await expect.poll(() => titles(ws.page)).toContain('Loja online Marenor')
  await ws.page.locator('.global-search-input').fill('marenro')
  await expect.poll(async () => (await titles(ws.page))[0]).toBe('Loja online Marenor')
  await ws.page.locator('.global-search-input').fill('accoes')
  await expect.poll(async () => (await titles(ws.page))[0]).toBe('Reunião de equipa')
})

// The answer, 2026-10-13: a result marks the words it shares with what was
// typed, accents, case and a plural aside; one found by meaning alone, none.
test('a result marks the words it shares with the query, and a result by meaning alone marks none', async () => {
  const marks = (page: Page) => page.locator('.global-search-item .suggestion-row-hit').allInnerTexts()
  await indexed(ws.page)
  await openSearch(ws.page, 'reunioes EQUIPA')
  await expect.poll(async () => (await titles(ws.page))[0]).toBe('Reunião de equipa')
  expect(await ws.page.locator('.global-search-item').first().locator('.suggestion-row-hit').allInnerTexts()).toEqual(['Reunião', 'equipa'])
  await ws.page.locator('.global-search-input').fill('tired')
  await expect.poll(async () => (await titles(ws.page))[0]).not.toBe('Reunião de equipa')
  expect(await marks(ws.page)).toEqual([])
})

// A long row's match lay past its line's cut, and the
// result showed none of it.
test('a long row’s result starts its line a few words before its match, which shows', async () => {
  await openSearch(ws.page, 'a folder of .org files')
  const item = ws.page.locator('.global-search-item').filter({ hasText: 'folder of .org files' }).first()
  await expect(item).toBeVisible()
  const title = item.locator('.suggestion-row-title')
  await expect(title).toHaveText(/^…\S/u)
  const hit = item.locator('.suggestion-row-hit').first()
  await expect(hit).toHaveText('a folder of .org files')
  // Inside the line, left of its cut.
  const line = present(await title.boundingBox())
  const mark = present(await hit.boundingBox())
  expect(mark.x + mark.width).toBeLessThanOrEqual(line.x + line.width)
})

// The answer, 2026-10-20: a result listed for its name marks as much of it
// as was typed, the last word's start too.
test('a name the query starts is marked as far as it was typed', async () => {
  await openSearch(ws.page, 'reuni')
  await expect.poll(async () => (await titles(ws.page))[0]).toBe('Reunião de equipa')
  expect(await ws.page.locator('.global-search-item').first().locator('.suggestion-row-hit').allInnerTexts()).toEqual(['Reuni'])
  await ws.page.locator('.global-search-input').fill('receita de b')
  await expect.poll(async () => (await titles(ws.page))[0]).toBe('Receita de bacalhau com natas')
  expect(await ws.page.locator('.global-search-item').first().locator('.suggestion-row-hit').allInnerTexts()).toEqual(['Receita de b'])
})

// Your look, 2026-11-13: the open chip's wash all but vanished behind the
// marked words in dark, 0.02 to 0.04 from its ground, on the selected row
// least. A mark stands out from its row in both themes, the selected row and
// the next alike.
test('a mark stands out from its row in both themes, the selected row too', async () => {
  const page = ws.page
  const before = await page.evaluate(() => document.documentElement.getAttribute('data-theme'))
  try {
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t) }, theme)
      await openSearch(page, TWO_LETTERS)
      const marked = page.locator('.global-search-item:has(.suggestion-row-hit)')
      await expect.poll(() => marked.count()).toBeGreaterThanOrEqual(2)
      await expect(marked.first()).toHaveClass(/global-search-item--selected/)
      for (const item of [marked.nth(0), marked.nth(1)]) {
        const band = await mainColour(page, present(await item.locator('.suggestion-row-hit').first().boundingBox()))
        const ground = await mainColour(page, present(await item.boundingBox()))
        expect(colourDistance(band, ground), `${theme}: ${String(band)} on ${String(ground)}`).toBeGreaterThan(0.07)
      }
      await page.keyboard.press('Escape')
      await expect(page.locator('.global-search-modal')).toHaveCount(0)
    }
  } finally {
    await page.evaluate((t) => {
      if (t === null) document.documentElement.removeAttribute('data-theme')
      else document.documentElement.setAttribute('data-theme', t)
    }, before)
  }
})

test('the arrow keys run down the list, and Enter opens the result', async () => {
  // Two letters: the text search, which lists several here.
  await openSearch(ws.page, TWO_LETTERS)
  await expect.poll(async () => (await titles(ws.page)).length, { timeout: 10_000 }).toBeGreaterThan(1)
  const first = (await titles(ws.page))[0]
  await ws.page.keyboard.press('ArrowDown')
  const chosen = await ws.page.locator('.global-search-item--selected .suggestion-row-title').innerText()
  expect(chosen).not.toBe(first)
  await ws.page.keyboard.press('Enter')
  await expect(ws.page.locator('.hoist-title')).toHaveText(chosen)
})

// A row the results brought under the resting pointer took the selection,
// and Enter opened it (the backlog, 2026-10-23).
test('Enter opens the best match wherever the pointer rests', async () => {
  await openSearch(ws.page, TWO_LETTERS)
  await expect.poll(async () => (await titles(ws.page)).length, { timeout: 10_000 }).toBeGreaterThan(1)
  const second = present(await ws.page.locator('.global-search-item').nth(1).boundingBox())
  await ws.page.keyboard.press('Escape')
  await expect(ws.page.locator('.global-search-modal')).toHaveCount(0)
  // The pointer rests where the second result will show, and the box opens.
  await ws.page.mouse.move(second.x + second.width / 2, second.y + second.height / 2)
  await openSearch(ws.page, TWO_LETTERS)
  await expect.poll(async () => (await titles(ws.page)).length, { timeout: 10_000 }).toBeGreaterThan(1)
  // The hover a row under the pointer gets lands at a frame after it shows.
  await ws.page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const first = present((await titles(ws.page))[0])
  await expect(ws.page.locator('.global-search-item--selected .suggestion-row-title')).toHaveText(first)
  await ws.page.keyboard.press('Enter')
  // From one page to another the titles cross-fade: one title, once it ends.
  await expect(ws.page.locator('.hoist-title')).toHaveText([first])
  await ws.page.mouse.move(0, 0)
  // Reopened for the afterEach's Escape.
  await ws.page.keyboard.press('ControlOrMeta+f')
})

test('Cmd+Enter links the result at the caret of the row being edited, and undo takes it out', async () => {
  await libraryRoot(ws.page)
  await ws.page.locator('.block-editor-input', { hasText: /^Escrever sobre$/ }).click()
  await ws.page.keyboard.press('ControlOrMeta+ArrowRight')
  await ws.page.keyboard.type(' a ')
  await openSearch(ws.page, 'loja online')
  await expect(ws.page.locator('.global-search-footer')).toContainText('Insert a link')
  await expect.poll(async () => (await titles(ws.page))[0]).toBe('Loja online Marenor')
  await ws.page.keyboard.press('ControlOrMeta+Enter')
  await expect(ws.page.locator('.global-search-modal')).toHaveCount(0)
  await expect.poll(() => org(ws), { timeout: 10_000 }).toContain(`*** Escrever sobre a [[id:${SHOP}][Loja online Marenor]]`)
  await ws.page.keyboard.press('ControlOrMeta+z')
  await expect.poll(() => org(ws), { timeout: 10_000 }).not.toContain(`[[id:${SHOP}]`)
  // Reopened for the afterEach's Escape.
  await ws.page.keyboard.press('ControlOrMeta+f')
})

// TASKS.md, 2026-10-08: the box took the caret, and the empty row the + had
// just made went to the trash on its way out, leaving Cmd+Enter nothing to
// link into.
test('Cmd+Enter links the result into an empty row the + just made', async () => {
  await newRowOnHome(ws.page)
  await openSearch(ws.page, 'loja online')
  await expect(ws.page.locator('.global-search-footer')).toContainText('Insert a link')
  await expect.poll(async () => (await titles(ws.page))[0]).toBe('Loja online Marenor')
  await ws.page.keyboard.press('ControlOrMeta+Enter')
  await expect(ws.page.locator('.global-search-modal')).toHaveCount(0)
  await expect.poll(() => home(ws), { timeout: 10_000 }).toContain(`[[id:${SHOP}]`)
  // Reopened for the afterEach's Escape.
  await ws.page.keyboard.press('ControlOrMeta+f')
})

test('Escape from the box puts the caret back in the empty row it was opened from', async () => {
  await newRowOnHome(ws.page)
  const before = await emptyRows(ws.page)
  await openSearch(ws.page, 'loja')
  await ws.page.keyboard.press('Escape')
  await expect(ws.page.locator('.global-search-modal')).toHaveCount(0)
  await expect(ws.page.locator('.block-editor-input:focus')).toHaveText('')
  expect(await emptyRows(ws.page)).toBe(before)
  await ws.page.keyboard.type('voltei')
  await expect(ws.page.locator('.block-editor-input:focus')).toHaveText('voltei')
  // Reopened for the afterEach's Escape.
  await ws.page.keyboard.press('ControlOrMeta+f')
})

test('opening a result from an empty row leaves no empty row behind', async () => {
  await newRowOnHome(ws.page)
  await openSearch(ws.page, 'bacalhau')
  await expect.poll(async () => (await titles(ws.page))[0]).toBe('Receita de bacalhau com natas')
  await ws.page.keyboard.press('Enter')
  await expect(ws.page.locator('.hoist-title')).toHaveText('Receita de bacalhau com natas')
  await gotoSection(ws.page, 'Notebook')
  await expect.poll(() => emptyRows(ws.page)).toBe(0)
  // Reopened for the afterEach's Escape.
  await ws.page.keyboard.press('ControlOrMeta+f')
})

// ↑ in the empty field goes back through the
// searches that opened a result, newest first, kept across a relaunch.
test('↑ in the empty field brings back the recent searches, ↓ the newer ones', async () => {
  const own = await launchWith(ORG)
  try {
    let page = own.page
    const field = () => page.locator('.global-search-input')
    const opened = async (query: string) => {
      await openSearch(page, query)
      await expect.poll(async () => (await titles(page)).length, { timeout: 10_000 }).toBeGreaterThan(0)
      await page.keyboard.press('Enter')
      await expect(page.locator('.global-search-modal')).toHaveCount(0)
    }
    await opened('bacalhau')
    await opened('Marenor')
    // Typed and left: no search to keep.
    await openSearch(page, 'equipa')
    await page.keyboard.press('Escape')
    await expect(page.locator('.global-search-modal')).toHaveCount(0)

    await page.keyboard.press('ControlOrMeta+f')
    await expect(field()).toHaveValue('')
    await page.keyboard.press('ArrowUp')
    await expect(field()).toHaveValue('Marenor')
    await page.keyboard.press('ArrowUp')
    await expect(field()).toHaveValue('bacalhau')
    // The oldest stays.
    await page.keyboard.press('ArrowUp')
    await expect(field()).toHaveValue('bacalhau')
    await page.keyboard.press('ArrowDown')
    await expect(field()).toHaveValue('Marenor')
    await page.keyboard.press('ArrowDown')
    await expect(field()).toHaveValue('')

    // Run again, a search moves to the top; and kept across a relaunch.
    await page.keyboard.press('Escape')
    await opened('bacalhau')
    page = await own.relaunch()
    await page.keyboard.press('ControlOrMeta+f')
    await expect(field()).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(field()).toHaveValue('bacalhau')
    await page.keyboard.press('ArrowUp')
    await expect(field()).toHaveValue('Marenor')
    // Once typed, the arrows move through the results.
    await page.keyboard.type('x')
    await expect(field()).toHaveValue('Marenorx')
    await page.keyboard.press('ArrowUp')
    await expect(field()).toHaveValue('Marenorx')
    await page.keyboard.press('Escape')
  } finally {
    await own.close()
  }
})

test('the line that says search by meaning is getting ready moves no result as it comes', async () => {
  const { page } = ws
  // The index is ready in seconds here, so the main process answers for it: nothing
  // until `readyLine` lets it, then an index that has a way to go.
  await ws.app.evaluate(({ ipcMain }) => {
    const handlers: unknown = Reflect.get(ipcMain, '_invokeHandlers')
    const real: unknown = handlers instanceof Map ? handlers.get('aleph:invoke') : undefined
    if (typeof real !== 'function') throw new Error('no invoke handler')
    const held = new Promise<void>((resolve) => { Reflect.set(globalThis, 'readyLine', resolve) })
    ipcMain.removeHandler('aleph:invoke')
    ipcMain.handle('aleph:invoke', async (e, channel: string, args: unknown) => {
      if (channel !== 'semantic_status') return Reflect.apply(real, undefined, [e, channel, args]) as unknown
      await held
      return { value: { model: 'a model', indexed: 3, total: 25, indexing: true }, upTo: null }
    })
  })
  await openSearch(page, TWO_LETTERS)
  await answered(page)
  const line = page.locator('.global-search-status')
  const tops = () => page.locator('.global-search-item').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top))
  // The list stands: the same places on two reads, once the panel has come in.
  await expect.poll(async () => {
    const a = await tops()
    await page.waitForTimeout(200)
    return JSON.stringify(a) === JSON.stringify(await tops())
  }).toBe(true)
  const before = await tops()
  await expect(page.getByText('Search by meaning is getting ready')).toHaveCount(0)
  await ws.app.evaluate(() => {
    const release: unknown = Reflect.get(globalThis, 'readyLine')
    if (typeof release === 'function') Reflect.apply(release, undefined, [])
  })
  await expect(page.getByText('Search by meaning is getting ready: 3 of 25 nodes…')).toBeVisible()
  expect(await tops()).toEqual(before)
  await expect(line).toBeInViewport({ ratio: 1 })
})
