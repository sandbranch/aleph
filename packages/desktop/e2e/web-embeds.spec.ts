// Web embeds (MD3, docs/plans/media-figures.md; docs/plans/web-link-pill.md,
// the words of 2026-11-17): a web link's card stands among its row's
// figures, the link alone on the row or amid its text, once you show it from
// the link's toolbar or the row's menu; nothing is read from a site before.
// Settings › Previews' switch, off as it starts, adds a link's preview
// automatically as the link lands, and each site's switch under it says
// which; it never hides a card that is there. Which cards are open is kept
// per view, out of the file, as an image's figure is. A local server stands
// in for the web.

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { centreBelow, inkIn, textInk } from './ink.js'
import { gotoSection, launchWith, workspaceText } from './workspace.js'
import { lineEndKey } from './line-keys.js'
import { present } from '@aleph/shared'
import { drawer } from '../test-support/org-headings.js'

// A 1×1 PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

let server: Server
let requests: string[] = []
let origin = ''

test.beforeAll(async () => {
  server = createServer((req, res) => {
    requests.push(req.url ?? '')
    // A page behind a sign-in: one answers 401, one sends you to another host's sign-in page.
    if (req.url === '/private') {
      res.writeHead(401, { 'Content-Type': 'text/html' })
      return res.end('<!doctype html><title>Sign in</title>')
    }
    if (req.url === '/folder') {
      res.writeHead(302, { Location: `http://localhost:${(server.address() as AddressInfo).port}/ServiceLogin?continue=x` })
      return res.end()
    }
    if (req.url?.startsWith('/ServiceLogin') === true) {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      return res.end('<!doctype html><html><head><title>Sign in to continue</title></head><body><form><input type="email" name="identifier"></form></body></html>')
    }
    if (req.url === '/empty') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end('<!doctype html><html><head></head><body>nothing here</body></html>')
      return
    }
    // A site's front page naming its icon, as the stand-in serves it (docs/plans/web-link-pill.md).
    if (req.url === '/site/127.0.0.1/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      return res.end('<!doctype html><html><head><link rel="icon" type="image/svg+xml" href="/site-icon.svg"></head><body>home</body></html>')
    }
    if (req.url === '/site-icon.svg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' })
      return res.end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#c03020"/></svg>`)
    }
    if (req.url === '/cover.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' })
      res.end(PNG)
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    return res.end(`<!doctype html><html><head><title>Fallback</title>
<meta property="og:title" content="A Field Guide to Moss">
<meta property="og:description" content="Forty kinds, and where they grow.">
<meta property="og:site_name" content="Moss Society">
<meta property="og:image" content="/cover.png">
</head><body>moss</body></html>`)
  })
  // Every interface, so `localhost` reaches it as a second site.
  await new Promise<void>((resolve) => server.listen(0, resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

test.afterAll(() => {
  server.close()
})

/** Settings › Previews' switch, Add previews automatically, turned `on` or off from the Settings pane. */
async function addAutomatically(page: Page, on = true) {
  await page.keyboard.press('ControlOrMeta+,')
  await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Previews' }).click()
  const toggle = page.getByRole('switch', { name: 'Add link previews automatically' })
  if ((await toggle.getAttribute('aria-checked')) !== String(on)) await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', String(on))
  await page.keyboard.press('Escape')
}

const bar = (page: Page) => page.locator('.floating-toolbar[aria-label="Link"]')
const pills = (within: Page | Locator) => within.locator('.block-editor-input .web-link, .block-editor-input .auto-link')

/** A link's preview shown, or removed, from its toolbar. */
async function switchPreview(page: Page, pill: Locator, to: 'Show preview' | 'Remove preview') {
  await pill.click()
  const button = bar(page).locator('[data-action="link.preview"]')
  await expect(button).toHaveAttribute('aria-label', to)
  await button.click()
}

test('a preview shows once you ask for it, nothing read before; the switch adds none to links already there, and hides none', async () => {
  requests = []
  const source = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** ${origin}/moss
${drawer('md300000-0000-4000-a000-000000000001')}*** [[${origin}/moss][the moss guide]]
${drawer('md300000-0000-4000-a000-000000000003')}*** ${origin}/empty
${drawer('md300000-0000-4000-a000-000000000004')}`
  const ws = await launchWith(source)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    // As it starts: no card, no question, nothing read.
    await expect(pills(page)).toHaveCount(3)
    await page.waitForTimeout(800)
    await expect(page.locator('.web-embed')).toHaveCount(0)
    expect(requests).toEqual([])

    // Shown by hand, from the link's toolbar: its page read then.
    await switchPreview(page, pills(page).first(), 'Show preview')
    const card = page.locator('.web-embed-card')
    await expect(card).toHaveCount(1)
    expect(requests).toContain('/moss')
    await expect(card.locator('.web-embed-card-title')).toHaveText('A Field Guide to Moss')
    await expect(card.locator('.web-embed-card-description')).toHaveText('Forty kinds, and where they grow.')
    await expect(card.locator('.web-embed-card-site')).toHaveText('Moss Society')
    await expect(card.locator('img.web-embed-card-image')).toHaveAttribute('src', /^data:image\/png;base64,/)
    // A page with nothing to show has no card.
    await switchPreview(page, pills(page).nth(2), 'Show preview')
    await expect.poll(() => requests.includes('/empty')).toBe(true)
    await page.waitForTimeout(300)
    await expect(card).toHaveCount(1)

    // The switch: off, with no sites under it; on, the site the card came from, its own switch on.
    await page.keyboard.press('ControlOrMeta+,')
    await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Previews' }).click()
    const auto = page.getByRole('switch', { name: 'Add link previews automatically' })
    await expect(auto).toHaveAttribute('aria-checked', 'false')
    await expect(page.locator('.settings-pane .settings-item-label')).toHaveText(['Add previews automatically'])
    await auto.click()
    await expect(page.locator('.settings-pane .settings-item-label')).toHaveText(['Add previews automatically', '127.0.0.1'])
    await expect(page.getByRole('switch', { name: 'Add previews from 127.0.0.1 automatically' })).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('Escape')
    // On adds none to the links already there…
    await page.waitForTimeout(500)
    await expect(card).toHaveCount(1)
    // …and off hides none.
    await addAutomatically(page, false)
    await expect(card).toHaveCount(1)
    // Nothing of a card in the file.
    expect(workspaceText(ws.dir)).not.toContain('LINK_PREVIEW')
  } finally {
    await ws.close()
  }
})

test('added automatically, a link typed gets its card once its row is left, never while it is typed; a site switched off gets none', async () => {
  requests = []
  const source = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** a row
${drawer('md300000-0000-4000-a000-000000000001')}`
  const ws = await launchWith(source)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await addAutomatically(page)
    await page.locator('.outline-item-add-row').first().click()
    await page.keyboard.type(`${origin}/moss`)
    // Nothing shows, and nothing is read, while the row is edited.
    await page.waitForTimeout(1200)
    await expect(page.locator('.web-embed')).toHaveCount(0)
    expect(requests.filter((r) => r === '/moss')).toEqual([])
    await page.locator('.section-title').first().click()
    await expect(page.locator('.web-embed-card')).toHaveCount(1)
    expect(requests).toContain('/moss')

    // Its site switched off: the card that is there stays, and its next link gets none by itself.
    await page.keyboard.press('ControlOrMeta+,')
    await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Previews' }).click()
    await page.getByRole('switch', { name: 'Add previews from 127.0.0.1 automatically' }).click()
    await page.keyboard.press('Escape')
    await expect(page.locator('.web-embed-card')).toHaveCount(1)
    await page.locator('.block-editor-input', { hasText: /^a row$/ }).click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.type(` and ${origin}/fern too`)
    await page.locator('.section-title').first().click()
    await page.waitForTimeout(600)
    await expect(page.locator('.web-embed-card')).toHaveCount(1)
    // By hand it still shows.
    await switchPreview(page, pills(page.locator('.outline-item-row', { has: page.locator('.block-editor-input', { hasText: /^a row/ }) })).first(), 'Show preview')
    await expect(page.locator('.web-embed-card')).toHaveCount(2)
  } finally {
    await ws.close()
  }
})

test('under a task row, a web embed and a figure start where its text starts, as its note does', async () => {
  // They started under the task's box, 22px short of its text (filed
  // 2026-10-29, beside the fix for a task's note).
  const source = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** TODO ${origin}/moss
${drawer('md300000-0000-4000-a000-000000000011')}*** TODO see the pic [[file:assets/pic.png][pic.png]]
${drawer('md300000-0000-4000-a000-000000000012')}*** see the pic again [[file:assets/pic.png][pic.png]]
${drawer('md300000-0000-4000-a000-000000000013')}`
  const ws = await launchWith(source)
  try {
    const { page } = ws
    mkdirSync(join(ws.dir, 'assets'), { recursive: true })
    writeFileSync(join(ws.dir, 'assets', 'pic.png'), PNG)
    await page.reload()
    await page.waitForSelector('.sidebar-item-label', { timeout: 30_000 })
    await gotoSection(page, 'Notebook')
    const rowWith = (inner: string) => page.locator('.outline-item-row[data-row-key]', { has: page.locator(inner) }).first()
    const left = async (selector: string, row: ReturnType<typeof rowWith>) => present(await row.locator(selector).first().boundingBox()).x

    await switchPreview(page, pills(page).first(), 'Show preview')
    await expect(page.locator('.web-embed-card')).toHaveCount(1)
    const linkRow = rowWith('.web-embed')
    await expect(linkRow.locator('.task-checkbox')).toHaveCount(1)
    expect(Math.abs((await left('.web-embed', linkRow)) - (await left('.block-editor-input', linkRow)))).toBeLessThan(0.5)

    for (const title of ['see the pic', 'see the pic again']) {
      const row = page.locator('.outline-item-row[data-row-key]', { has: page.locator('.block-editor-input', { hasText: new RegExp(`^${title} `) }) }).first()
      await row.locator('.file-chip').click()
      await expect(row.locator('.attachment-image')).toHaveCount(1)
      expect(Math.abs((await left('.attachment-image', row)) - (await left('.block-editor-input', row))), title).toBeLessThan(0.5)
    }
  } finally {
    await ws.close()
  }
})

// The answers of 2026-11-17: a card comes off by its × or Remove preview,
// and Show preview brings it back, read again; which cards are open is kept
// per view, through a reload, and stays as text is typed around the link.
test('a card closes by its × and comes back by Show preview, read again; open, it is kept through a reload and as you type around its link', async () => {
  requests = []
  const ROW = 'md300000-0000-4000-a000-000000000011'
  const source = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** ${origin}/moss
${drawer(ROW)}`
  const ws = await launchWith(source)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await switchPreview(page, pills(page).first(), 'Show preview')
    const card = page.locator('.web-embed-card')
    await expect(card).toHaveCount(1)
    await page.keyboard.press('Escape')
    // Its × waits for the pointer.
    const remove = page.locator('.web-embed-remove')
    await expect(remove).toHaveCSS('opacity', '0')
    await card.hover()
    await expect(remove).toHaveCSS('opacity', '1')
    await remove.click()
    await expect(page.locator('.web-embed-card')).toHaveCount(0)

    // Back from the row's menu, the page read again.
    const reads = requests.filter((r) => r === '/moss').length
    await page.locator('.block-editor-input', { hasText: '/moss' }).click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Show preview' }).click()
    await expect(card).toHaveCount(1)
    expect(requests.filter((r) => r === '/moss').length).toBeGreaterThan(reads)
    // With the card showing, the menu offers to take it off.
    await page.locator('.block-editor-input', { hasText: '/moss' }).click({ button: 'right' })
    await expect(page.locator('.block-context-menu-item', { hasText: 'Remove preview' })).toBeVisible()
    await page.keyboard.press('Escape')

    // Kept per view: open after a reload…
    await page.reload()
    await page.waitForSelector('.sidebar-item-label', { timeout: 30_000 })
    await gotoSection(page, 'Notebook')
    await expect(card).toHaveCount(1)
    // …and as text is typed around the link, which is no longer the row's whole text.
    await pills(page).first().click()
    await page.keyboard.press('Escape')
    await page.keyboard.type(' is the guide')
    await page.locator('.section-title').first().click()
    await expect.poll(() => workspaceText(ws.dir)).toContain(`*** ${origin}/moss is the guide\n`)
    await expect(card).toHaveCount(1)
    // Nothing of it in the file.
    expect(workspaceText(ws.dir)).not.toContain('LINK_PREVIEW')
  } finally {
    await ws.close()
  }
})

// The phone draws a card where the Mac does (backlog #1772): a card shown
// keeps its page's title and site in app data, and its picture, shrunk on
// the window's worker and written by the main process into the folder's
// `.aleph/link-pictures/` by a hash of its address (#1788; the stand-in's
// picture is see-through, so a PNG, of its own size as it is smaller than
// the copy's); the phone's snapshot written after the next save carries
// both, and a card taken off its row forgets its page and removes its picture.
test("a card shown keeps its page and its picture for the phone's snapshot, and one taken off forgets both", async () => {
  const MOSS = `${origin}/moss`
  const PICTURE = `.aleph/link-pictures/${createHash('sha256').update(MOSS).digest('hex').slice(0, 32)}.png`
  const PAGE = { title: 'A Field Guide to Moss', siteName: 'Moss Society', picture: PICTURE }
  const source = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** [[${MOSS}]]
${drawer('md300000-0000-4000-a000-000000000041')}*** A row to type in
${drawer('md300000-0000-4000-a000-000000000042')}`
  const ws = await launchWith(source)
  const read = (path: string): unknown => {
    try {
      return JSON.parse(readFileSync(join(ws.dir, path), 'utf8'))
    } catch {
      // why: not written yet.
      return null
    }
  }
  const kept = () => read('userdata/link-previews.json')
  const carried = () => (read('.aleph/snapshot.json') as { linkPreviews?: unknown } | null)?.linkPreviews ?? null
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await switchPreview(page, pills(page).first(), 'Show preview')
    await expect(page.locator('.web-embed-card')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect.poll(kept).toEqual([[MOSS, PAGE]])
    const copy = readFileSync(join(ws.dir, PICTURE))
    expect(copy.subarray(1, 4).toString('latin1')).toBe('PNG')
    // Its header's width and height: the 1×1 stand-in, never made larger.
    expect([copy.readUInt32BE(16), copy.readUInt32BE(20)]).toEqual([1, 1])
    // A save, and the snapshot written after it carries the page and names its picture.
    await page.locator('.block-editor-input', { hasText: 'A row to type in' }).click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.type(' now')
    await page.locator('.section-title').first().click()
    await expect.poll(() => workspaceText(ws.dir)).toContain('*** A row to type in now\n')
    await expect.poll(carried, { timeout: 30_000 }).toEqual({ [MOSS]: PAGE })
    // Taken off by its ×, its page is forgotten.
    await page.locator('.web-embed-card').hover()
    await page.locator('.web-embed-remove').click()
    await expect(page.locator('.web-embed-card')).toHaveCount(0)
    await expect.poll(kept).toEqual([])
    await expect.poll(() => existsSync(join(ws.dir, PICTURE))).toBe(false)
  } finally {
    await ws.close()
  }
})

// The answer of 2026-11-17 (01a1e980-b): a link just pasted or typed, the
// row's whole text, takes its page's title as its label once the card has
// it, one undo step that stays undone; a link you labelled keeps yours, and
// an address written before keeps its text.
test("a bare address just typed takes its page's title as its label, one undo step; older and labelled ones stay", async () => {
  const OLD = 'md300000-0000-4000-a000-000000000021'
  const OWN = 'md300000-0000-4000-a000-000000000022'
  const source = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** ${origin}/moss
${drawer(OLD)}*** [[${origin}/moss][the moss guide]]
${drawer(OWN)}`
  const ws = await launchWith(source)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await addAutomatically(page)
    // The older two, shown by hand: their cards read the title, and their text stays.
    await switchPreview(page, pills(page).nth(0), 'Show preview')
    await switchPreview(page, pills(page).nth(1), 'Show preview')
    await expect(page.locator('.web-embed-card')).toHaveCount(2)
    // A new row, the address typed.
    await page.locator('.block-editor-input', { hasText: 'the moss guide' }).click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.press('Enter')
    await page.keyboard.type(`${origin}/moss`)
    await page.keyboard.press('Escape')
    await expect.poll(() => workspaceText(ws.dir)).toMatch(new RegExp(`\\*\\*\\* \\[\\[${origin.replace(/[.:/]/g, (c) => `\\${c}`)}/moss\\]\\[A Field Guide to Moss\\]\\]\\n`))
    await expect(page.locator('.web-embed-card')).toHaveCount(3)
    // The address written before, and the label of yours, as they were.
    const text = workspaceText(ws.dir)
    expect(text).toContain(`*** ${origin}/moss\n:PROPERTIES:\n:ID: ${OLD}`)
    expect(text).toContain(`[[${origin}/moss][the moss guide]]\n:PROPERTIES:\n:ID: ${OWN}`)
    // One undo puts the address back, and it stays.
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => (workspaceText(ws.dir).match(/\]\[A Field Guide to Moss\]\]/g) ?? []).length).toBe(0)
    await page.waitForTimeout(1500)
    expect(workspaceText(ws.dir)).not.toContain('][A Field Guide to Moss]]')
  } finally {
    await ws.close()
  }
})

// The Inbox of 2026-11-17: a link's row offers its own group in the menu,
// Keep page…, the preview's switch and Edit link…, together; Keep page…
// opens its panel under the row, and Cancel closes it.
test("a link's row groups Keep page, its preview and Edit link label in its menu; Keep page opens its panel", async () => {
  const ROW = 'md300000-0000-4000-a000-000000000031'
  const source = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** ${origin}/moss
${drawer(ROW)}`
  const ws = await launchWith(source)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    const row = page.locator(`.outline-item-row[data-row-block-id="${ROW}"]`)
    const items = page.locator('.block-context-menu-item')
    await expect(pills(page)).toHaveCount(1)
    await row.locator('.block-editor-input').click({ button: 'right' })
    await expect(items.filter({ hasText: 'Keep page…' })).toBeVisible()
    // The link's group, first in the menu.
    expect((await items.allTextContents()).slice(0, 5)).toEqual(['Open link', 'Copy address', 'Keep page…', 'Show preview', 'Edit link…'])
    await items.filter({ hasText: 'Keep page…' }).click()
    const panel = page.locator('.web-embed-keep-panel')
    await expect(panel).toBeVisible()
    await expect(panel.locator('.web-embed-keep-size')).toContainText(/words/)
    await panel.getByRole('button', { name: 'Cancel' }).click()
    await expect(panel).toHaveCount(0)

    // Its card shown, the menu offers to take it off.
    await row.locator('.block-editor-input').click({ button: 'right' })
    await items.filter({ hasText: 'Show preview' }).click()
    await expect(page.locator('.web-embed-card')).toHaveCount(1)
    await row.locator('.block-editor-input').click({ button: 'right' })
    await expect(items.filter({ hasText: 'Remove preview' })).toBeVisible()
    expect((await items.allTextContents()).slice(0, 5)).toEqual(['Open link', 'Copy address', 'Keep page…', 'Remove preview', 'Edit link…'])
    await items.filter({ hasText: 'Remove preview' }).click()
    await expect(page.locator('.web-embed-card')).toHaveCount(0)

    // Edit link…: a label of yours, then empty, back to the address.
    await row.locator('.block-editor-input').click({ button: 'right' })
    await items.filter({ hasText: 'Edit link…' }).click()
    const field = page.getByLabel('Link label')
    // A bare address has no label yet: the label starts empty, the address under it.
    await expect(field).toHaveValue('')
    await expect(page.getByLabel('Link address')).toHaveValue(`${origin}/moss`)
    await field.fill('The moss guide')
    await field.press('Enter')
    await expect.poll(() => workspaceText(ws.dir)).toContain(`*** [[${origin}/moss][The moss guide]]\n`)
    // The label and the address together, in one panel (the Inbox of 2026-11-17).
    await row.locator('.block-editor-input').click({ button: 'right' })
    await items.filter({ hasText: 'Edit link…' }).click()
    await page.getByLabel('Link label').fill('Lichens')
    await page.getByLabel('Link address').fill(`${origin}/lichens`)
    await page.getByLabel('Link address').press('Enter')
    await expect.poll(() => workspaceText(ws.dir)).toContain(`*** [[${origin}/lichens][Lichens]]\n`)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => workspaceText(ws.dir)).toContain(`*** [[${origin}/moss][The moss guide]]\n`)
    await row.locator('.block-editor-input').click({ button: 'right' })
    await items.filter({ hasText: 'Edit link…' }).click()
    await page.getByLabel('Link label').fill('')
    await page.getByLabel('Link label').press('Enter')
    // Empty goes back to the address, as a link pill's label goes back to its target's name.
    await expect.poll(() => workspaceText(ws.dir)).toContain(`*** [[${origin}/moss]]\n`)
  } finally {
    await ws.close()
  }
})

// The answer of 2026-11-17 (01a1e996-a): a page behind a sign-in (a 401, or
// a redirect to another host's sign-in page) shows a plain card: the site and
// the address, read without your account.
test('a page behind a sign-in shows a plain card, the site and the address', async () => {
  const source = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** ${origin}/private
${drawer('md300000-0000-4000-a000-000000000041')}*** ${origin}/folder
${drawer('md300000-0000-4000-a000-000000000042')}`
  const ws = await launchWith(source)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await switchPreview(page, pills(page).nth(0), 'Show preview')
    await switchPreview(page, pills(page).nth(1), 'Show preview')
    const cards = page.locator('.web-embed-card')
    await expect(cards).toHaveCount(2)
    for (const path of ['/private', '/folder']) {
      const card = cards.filter({ hasText: `${origin}${path}` })
      await expect(card.locator('.web-embed-card-site')).toHaveText('127.0.0.1')
      await expect(card.locator('.web-embed-card-title')).toHaveCount(0)
    }
    // The sign-in page's own title never stands for the page.
    await expect(cards.filter({ hasText: 'Sign in to continue' })).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

// docs/plans/web-link-pill.md: a web link's pill shows its site's icon once
// a preview has shown from the site, read from the site itself, and nothing
// before; its centre on the capitals', in both themes.
test("a web link's pill shows its site's icon once a preview has shown from its site, and none is read before", async () => {
  requests = []
  const source = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** ${origin}/moss
${drawer('md300000-0000-4000-a000-000000000051')}*** READ ${origin}/moss NOW
${drawer('md300000-0000-4000-a000-000000000052')}`
  const ws = await launchWith(source, { env: { ALEPH_SITE_ICON_URL: origin } })
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await expect(pills(page)).toHaveCount(2)
    const icon = (i: number) => pills(page).nth(i).evaluate((p) => getComputedStyle(p, '::before').backgroundImage)
    // No preview yet: the globe, and nothing asked of the site.
    await page.waitForTimeout(500)
    expect(await icon(0)).toBe('none')
    expect(requests.filter((r) => r.startsWith('/site'))).toEqual([])
    await switchPreview(page, pills(page).first(), 'Show preview')
    await expect.poll(() => icon(0)).toContain('data:image/svg+xml')
    expect(await icon(1)).toContain('data:image/svg+xml')
    expect(requests.filter((r) => r.startsWith('/site'))).toEqual(['/site/127.0.0.1/', '/site-icon.svg'])

    const row = page.locator('.block-editor-input', { hasText: /^READ/ })
    const pill = row.locator('.auto-link')
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t) }, theme)
      const clip = await pill.evaluate((p) => {
        const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
        const box = inPage(p.getClientRects()[0])
        const label = inPage(p.querySelector('.web-link-label')).getBoundingClientRect()
        return { x: box.left, y: box.top - 2, width: label.left - box.left - 1, height: box.height + 4 }
      })
      const mark = await inkIn(page, clip)
      expect(mark, theme).not.toBeNull()
      expect(Math.abs(centreBelow(present(mark), await textInk(page, row, 'READ'))), theme).toBeLessThanOrEqual(0.75)
    }
  } finally {
    await ws.close()
  }
})

// The answers of 2026-11-17 (docs/plans/web-link-pill.md): a link amid text
// has its card among the row's figures, in the order the row names them,
// closed until its toolbar shows it, as an image's figure is; a pasted one
// opens by itself while previews are added automatically, and only then.
test('a link amid text has its card among the figures, in the row’s order, shown from its toolbar; a pasted one opens while previews are added automatically', async () => {
  const ROW = 'md300000-0000-4000-a000-000000000061'
  const OTHER = 'md300000-0000-4000-a000-000000000062'
  const source = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** see [[file:assets/pic.png][pic.png]] then ${origin}/moss and [[${origin}/lichens][lichens]]
${drawer(ROW)}*** paste here
${drawer(OTHER)}`
  const ws = await launchWith(source)
  try {
    const { page, app } = ws
    mkdirSync(join(ws.dir, 'assets'), { recursive: true })
    writeFileSync(join(ws.dir, 'assets', 'pic.png'), PNG)
    await page.reload()
    await page.waitForSelector('.sidebar-item-label', { timeout: 30_000 })
    await gotoSection(page, 'Notebook')
    const row = page.locator(`.outline-item-row[data-row-block-id="${ROW}"]`)
    const pill = (text: string) => pills(row).filter({ hasText: text })

    // Closed until asked.
    await page.waitForTimeout(500)
    await expect(row.locator('.web-embed-card')).toHaveCount(0)
    await switchPreview(page, pill('lichens'), 'Show preview')
    await expect(row.locator('.web-embed-card')).toHaveCount(1)
    await row.locator('.file-chip').click()
    await expect(row.locator('.attachment-image')).toHaveCount(1)
    await switchPreview(page, pill('/moss'), 'Show preview')
    await expect(row.locator('.web-embed-card')).toHaveCount(2)
    // In the row's order: the picture, the address, the labelled link.
    const order = await row.locator('.attachment-previews > *').evaluateAll((els) =>
      els.map((el) => (el.querySelector('.attachment-image') !== null ? 'pic' : el.querySelector<HTMLElement>('[data-href]')?.dataset['href'] ?? '?')),
    )
    expect(order).toEqual(['pic', `${origin}/moss`, `${origin}/lichens`])

    // Remove preview closes it, and so does its ×.
    await switchPreview(page, pill('lichens'), 'Remove preview')
    await expect(row.locator('.web-embed-card')).toHaveCount(1)
    await row.locator('.web-embed-card').hover()
    await row.locator('.web-embed-remove').click()
    await expect(row.locator('.web-embed-card')).toHaveCount(0)
    // Nothing of it in the file.
    expect(workspaceText(ws.dir)).not.toContain('LINK_PREVIEW')

    // A link pasted amid text: no card by itself…
    const other = page.locator(`.outline-item-row[data-row-block-id="${OTHER}"]`)
    const paste = async (url: string) => {
      await other.locator('.block-editor-input').click()
      await page.keyboard.press(lineEndKey)
      await page.keyboard.type(' ')
      await app.evaluate(({ clipboard }, url) => clipboard.writeText(url), url)
      await page.keyboard.press('ControlOrMeta+v')
      await page.keyboard.type(' now')
      await page.locator('.section-title').first().click()
    }
    await paste(`${origin}/fern`)
    await expect(other.locator('.block-editor-input')).toHaveText(/\/fern now$/)
    await page.waitForTimeout(600)
    await expect(other.locator('.web-embed-card')).toHaveCount(0)
    // …and one, once previews are added automatically.
    await addAutomatically(page)
    await paste(`${origin}/reed`)
    await expect(other.locator('.web-embed-card')).toHaveCount(1)
    await expect(other.locator('.web-embed[data-href$="/reed"]')).toHaveCount(1)
  } finally {
    await ws.close()
  }
})
