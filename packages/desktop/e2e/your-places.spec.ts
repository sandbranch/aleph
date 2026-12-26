// The places you named, each listed once and removable
// (docs/plans/your-places-once.md), with the window's reading emulated and a
// stand-in for OpenStreetMap: naming where one of them already is takes it,
// asks about another name, or makes a separate place; a row's trash button
// removes a place to the Trash, in one undo step, asking first when something
// mentions it, and what was made there shows the place above.

import { createServer, type Server } from 'node:http'
import { expect, test, type CDPSession, type Page } from '@playwright/test'
import { gotoSection, launchWith, workspaceText } from './workspace.js'
import { lineEndKey } from './line-keys.js'
import { elementInk, textInk } from './ink.js'
import { drawer } from '../test-support/org-headings.js'

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** A first row
${drawer('yp000000-0000-4000-a000-000000000001')}`

const SPOT = { latitude: 38.7486, longitude: -9.1452, accuracy: 15 }
/** About 100 metres north, inside a named place's reach of 150. */
const NEARBY = { ...SPOT, latitude: SPOT.latitude + 0.0009 }

let server: Server
let base = ''

test.beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ address: { road: 'Avenida de Roma', neighbourhood: 'Alvalade', city: 'Lisboa', country: 'Portugal' } }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  base = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`
})

test.afterAll(() => server.close())

/** Settings › Places, turned on the first time. */
async function openPlaces(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+,')
  await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Places' }).click()
  await expect(page.locator('.settings-pane-title')).toHaveText('Places')
}

/** Name where the window says it is. */
async function nameHere(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Name where you are…' }).click()
  await page.getByLabel("The place's name").fill(name)
  await page.getByRole('button', { name: 'Name it' }).click()
}

const placeRows = (page: Page) => page.getByRole('region', { name: 'Your locations' }).locator('.settings-item-label')

async function setUp(cdp: CDPSession, page: Page): Promise<void> {
  await cdp.send('Emulation.setGeolocationOverride', SPOT)
  await openPlaces(page)
  await page.getByLabel('Record where notes are made').click()
  await expect(page.getByText(/Aleph knows where you are/)).toBeVisible()
  await nameHere(page, 'Studio')
  await expect(placeRows(page)).toHaveText(['Studio'])
}

test('naming a spot you have takes the place, adds another name to it, or makes a separate one', async () => {
  const ws = await launchWith(SOURCE, { env: { ALEPH_PLACES_URL: base } })
  const { page } = ws
  try {
    const cdp = await page.context().newCDPSession(page)
    await setUp(cdp, page)

    await nameHere(page, 'studio')
    await expect(page.locator('.toast', { hasText: 'Studio is already here' })).toBeVisible()
    await expect(placeRows(page)).toHaveText(['Studio'])
    await expect(page.getByLabel("The place's name")).toHaveCount(0)

    // A new name at the spot: the question, under the field, the name kept in it.
    await cdp.send('Emulation.setGeolocationOverride', NEARBY)
    await nameHere(page, 'Atelier')
    const ask = page.locator('.place-naming-ask')
    await expect(ask.locator('p')).toHaveText('Studio is already here. Is “Atelier” another name for it, or a separate location?')
    await expect(page.getByLabel("The place's name")).toHaveValue('Atelier')
    // Escape is Cancel, and leaves Settings open.
    await page.keyboard.press('Escape')
    await expect(page.getByLabel("The place's name")).toHaveCount(0)
    await expect(page.locator('.settings-pane-title')).toHaveText('Places')

    await nameHere(page, 'Atelier')
    await page.getByRole('button', { name: 'Another name for Studio' }).click()
    await expect(page.locator('.toast', { hasText: '“Atelier” is now another name for Studio' })).toBeVisible()
    await expect(placeRows(page)).toHaveText(['Studio'])
    await expect.poll(() => workspaceText(ws.dir)).toMatch(/\* Studio {2}:place:\n:PROPERTIES:\n(?:.*\n)*?:ALIASES: Atelier\n/)

    await nameHere(page, 'Corner café')
    await page.getByRole('button', { name: 'Separate location' }).click()
    await expect(placeRows(page)).toHaveText(['Studio', 'Corner café'])
    // Part of what the studio is part of, not of the studio.
    await expect
      .poll(() => workspaceText(ws.dir))
      .toMatch(/\* Corner café {2}:place:\n(?:(?!\* ).*\n)*?\*+ Properties\n(?:.*\n)*?\*+ \[\[id:[^\]]+\]\[within\]\]\n\*+ \[\[id:[^\]]+\]\[Alvalade\]\]/)
  } finally {
    await ws.close()
  }
})

test('a row’s trash button removes a place, one undo step, asking first when something mentions it', async () => {
  const ws = await launchWith(SOURCE, { env: { ALEPH_PLACES_URL: base } })
  const { page } = ws
  try {
    const cdp = await page.context().newCDPSession(page)
    await setUp(cdp, page)

    // The trash button sits on the row's line: the middle of its ink and of the switch, both themes.
    const row = page.locator('.settings-item', { has: page.locator('.settings-item-label', { hasText: /^Studio$/ }) })
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => {
        document.documentElement.setAttribute('data-theme', t)
      }, theme)
      await page.waitForTimeout(250)
      const icon = await elementInk(page, row.getByRole('button', { name: 'Delete Studio' }).locator('svg'), 0)
      const toggle = await elementInk(page, row.getByRole('switch'), 0)
      expect(Math.abs((icon.top + icon.bottom) / 2 - (toggle.top + toggle.bottom) / 2), theme).toBeLessThanOrEqual(0.75)
      // Against the label and its description, the block the row centres on.
      const label = await textInk(page, row.locator('.settings-item-label'), 'S')
      const described = await elementInk(page, row.locator('.settings-item-description'), 0)
      expect(Math.abs((icon.top + icon.bottom) / 2 - (label.top + described.bottom) / 2), theme).toBeLessThanOrEqual(3)
    }
    await page.evaluate(() => {
      document.documentElement.removeAttribute('data-theme')
    })
    await page.keyboard.press('Escape')

    await gotoSection(page, 'Notebook')
    await page.waitForTimeout(800)
    await page.locator('.block-editor-input', { hasText: 'A first row' }).click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.press('Enter')
    await page.keyboard.type('Sketched today')
    await page.keyboard.press('Escape')
    const note = page.locator('.outline-item-row', { has: page.locator('.block-editor-input', { hasText: 'Sketched today' }) })
    const madeIn = note.locator('[title*="Made in"]').first()
    await expect(madeIn).toHaveAttribute('title', /\nMade in Studio$/)

    // Nothing mentions it: removed at once, the toast saying what went.
    await openPlaces(page)
    await page.getByRole('button', { name: 'Delete Studio' }).click()
    const gone = page.locator('.toast', { hasText: 'Studio moved to the Trash. 1 node made there now shows Alvalade.' })
    await expect(gone).toBeVisible()
    await expect(page.locator('.confirm-dialog')).toHaveCount(0)
    await expect(placeRows(page)).toHaveCount(0)
    await expect(page.locator('.settings-pane .settings-empty')).toHaveText('No locations yet. Name where you are to add one.')

    // Undo, from the toast, is the whole removal back.
    await gone.getByRole('button', { name: 'Undo' }).click()
    await expect(placeRows(page)).toHaveText(['Studio'])
    await page.keyboard.press('Escape')
    await expect(madeIn).toHaveAttribute('title', /\nMade in Studio$/)

    // A mention asks first, and Cancel writes nothing.
    await page.locator('.block-editor-input', { hasText: 'Sketched today' }).click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.press('Enter')
    await page.keyboard.type('Back to @Studio', { delay: 40 })
    // The place itself is what Enter takes, once the search has found it.
    await expect(page.locator('.mention-autocomplete-item.mention-autocomplete-item--selected')).toContainText('Studio')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    await expect.poll(() => workspaceText(ws.dir)).toMatch(/Back to \[\[id:[^\]]+\]\[Studio\]\]/)

    await openPlaces(page)
    await page.getByRole('button', { name: 'Delete Studio' }).click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toContainText('1 node mentions it.')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(placeRows(page)).toHaveText(['Studio'])
    await page.getByRole('button', { name: 'Delete Studio' }).click()
    await dialog.getByRole('button', { name: 'Delete everywhere' }).click()
    await expect(placeRows(page)).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(madeIn).toHaveAttribute('title', /\nMade in Alvalade$/)
    await expect.poll(() => workspaceText(ws.dir)).toMatch(/Back to Studio\n/)
  } finally {
    await ws.close()
  }
})
