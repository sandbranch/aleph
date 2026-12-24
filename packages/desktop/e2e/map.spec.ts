// The Map section, part 1: the ground (docs/plans/map-section.md). The map
// opens from the sidebar and Cmd+4, draws the world built into the app, and
// asks once whether to draw detail from the web; until a yes nothing reaches
// the web, held by a stand-in for OpenFreeMap that records every request.
// The credit unfolds and folds, its words centred on its glass, read from
// the pixels in both themes.

import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test, type Page } from '@playwright/test'
import { colourDistance, mainColour, pixelsDiffer, textInk, type Rgb } from './ink.js'
import { gotoSection, launchWith, ONE_PROPERTY_ONE_TAG } from './workspace.js'
import { present } from '@aleph/shared'
import { madeAt } from '../test-support/org-headings.js'
import { keyAfterLast } from '../test-support/in-app.js'

/** A stand-in for OpenFreeMap: the tiles' index, and an empty answer for every piece. */
async function standIn(): Promise<{ url: string; asked: IncomingMessage[]; close: () => Promise<void> }> {
  const asked: IncomingMessage[] = []
  let base = ''
  const server: Server = createServer((req, res) => {
    asked.push(req)
    if (req.url === '/planet') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ tiles: [`${base}/planet/test/{z}/{x}/{y}.pbf`] }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { url: base, asked, close: () => new Promise((resolve) => server.close(() => { resolve() })) }
}

/** Waits until the map has drawn every piece it asked for. */
async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const map = document.querySelector<HTMLElement & { __map?: { loaded(): boolean; areTilesLoaded(): boolean } }>('.map-canvas')?.__map
    return map !== undefined && map.loaded() && map.areTilesLoaded()
  }, undefined, { timeout: 20_000 })
  await page.waitForTimeout(300)
}

async function jumpTo(page: Page, lng: number, lat: number, zoom: number): Promise<void> {
  await page.evaluate(([lng, lat, zoom]) => {
    const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
    const map = (inPage(document.querySelector('.map-canvas')) as HTMLElement & { __map: { jumpTo(o: object): void } }).__map
    map.jumpTo({ center: [lng, lat], zoom })
  }, [lng, lat, zoom] as const)
  await settled(page)
}

/** The Map opened, its built-in world drawn, and its question answered: offline. */
async function openMapOffline(page: Page): Promise<void> {
  await gotoSection(page, 'Map')
  await settled(page)
  await page.locator('.map-ask').getByRole('button', { name: 'Keep it offline' }).click()
}

/** How many shapes the map draws for the selected place's reach. */
const reachShapes = (page: Page) =>
  page.evaluate(() => {
    const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
    const map = (inPage(document.querySelector('.map-canvas')) as HTMLElement & { __map: { queryRenderedFeatures(o: object): unknown[] } }).__map
    return map.queryRenderedFeatures({ layers: ['aleph-reach-fill'] }).length
  })

/** The main colour of a patch right of the map's middle: the open sea, once the map shows the Atlantic off Portugal. */
async function seaColour(page: Page): Promise<Rgb> {
  const box = present(await page.locator('.map-view').boundingBox())
  return mainColour(page, { x: box.x + box.width * 0.55, y: box.y + box.height / 2 - 20, width: 40, height: 40 })
}

const hex = (h: string): Rgb => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)] as const
const WATER = { light: hex('#a9cdf0'), dark: hex('#0e1a2b') }

test('the Map draws the built-in world, asks once, and reaches the web only after a yes', async () => {
  const web = await standIn()
  const ws = await launchWith(ONE_PROPERTY_ONE_TAG, { env: { ALEPH_MAP_URL: web.url } })
  try {
    const { page } = ws
    await gotoSection(page, 'Map')
    await expect(page.locator('.sidebar-item--active .sidebar-item-label')).toHaveText('Map')
    await expect(page.locator('.map-view')).toBeVisible()
    await settled(page)

    // The world, from the app alone: the open Atlantic off Portugal is water.
    await jumpTo(page, -20, 38, 4)
    const sea = await seaColour(page)
    expect(colourDistance(sea, WATER.light)).toBeLessThan(0.03)

    // The question, and nothing sent while it waits.
    const ask = page.locator('.map-ask:not(.map-empty)')
    await expect(ask).toBeVisible()
    await expect(ask).toContainText('Draw streets and detail from the web?')
    expect(web.asked).toHaveLength(0)

    // No: the card goes, and past the built-in world's zooms the map draws it larger, still asking nothing.
    await ask.getByRole('button', { name: 'Keep it offline' }).click()
    await expect(ask).toHaveCount(0)
    // With no places, the world and a card that says how they come.
    await expect(page.locator('.map-empty')).toContainText('No places yet')
    await jumpTo(page, -8.61, 41.15, 9)
    expect(web.asked).toHaveLength(0)

    // The answer is kept: Settings › Places shows it, and a yes there reaches the web at once.
    await page.keyboard.press('ControlOrMeta+,')
    await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Places' }).click()
    const detailSwitch = page.getByRole('switch', { name: 'Draw streets and detail from the web' })
    await expect(detailSwitch).toHaveAttribute('aria-checked', 'false')
    await detailSwitch.click()
    await expect(detailSwitch).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('Escape')
    await settled(page)
    await expect.poll(() => web.asked.some((r) => /\/planet\/test\/9\/\d+\/\d+\.pbf$/.test(r.url ?? ''))).toBe(true)
    // Each request names the app, and nothing else of the person's.
    for (const req of web.asked) expect(req.headers['user-agent']).toMatch(/^Aleph\/\d/)

    // And off again: nothing more goes.
    await page.keyboard.press('ControlOrMeta+,')
    await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Places' }).click()
    await page.getByRole('switch', { name: 'Draw streets and detail from the web' }).click()
    await page.keyboard.press('Escape')
    const sent = web.asked.length
    await jumpTo(page, 2.35, 48.85, 10)
    expect(web.asked.length).toBe(sent)
  } finally {
    await ws.close()
    await web.close()
  }
})

test('Cmd+4 opens the Map, the sidebar’s fourth, and the folded four follow it', async () => {
  const ws = await launchWith(ONE_PROPERTY_ONE_TAG, { env: { ALEPH_MAP_URL: 'http://127.0.0.1:9' } })
  try {
    const { page } = ws
    const active = page.locator('.sidebar-item--active .sidebar-item-label')
    await page.keyboard.press('ControlOrMeta+4')
    await expect(active).toHaveText('Map')
    await page.keyboard.press('ControlOrMeta+3')
    await expect(active).toHaveText('Graph')
    await page.keyboard.press('ControlOrMeta+5')
    await expect(page.locator('.sidebar-item--active .sidebar-item-label, .sidebar-folded .sidebar-item--active .sidebar-item-label').first()).toHaveText('Library')
  } finally {
    await ws.close()
  }
})

test('the credit unfolds and folds, its words centred on its glass, in both themes', async () => {
  const ws = await launchWith(ONE_PROPERTY_ONE_TAG, { env: { ALEPH_MAP_URL: 'http://127.0.0.1:9' } })
  try {
    const { page } = ws
    await openMapOffline(page)
    const credit = page.locator('.map-credit')
    for (const scheme of ['light', 'dark'] as const) {
      await page.evaluate((s) => { document.documentElement.setAttribute('data-theme', s) }, scheme)
      await jumpTo(page, -20, 38, 4)
      // The map takes the theme's colours.
      const sea = await seaColour(page)
      expect(colourDistance(sea, WATER[scheme])).toBeLessThan(0.03)

      // A capital's ink, centred on the glass it sits on.
      const pill = present(await credit.boundingBox())
      const letter = await textInk(page, credit, 'O')
      const middle = pill.y + pill.height / 2
      expect(Math.abs((letter.top + letter.bottom) / 2 - middle), `${scheme}: the credit's words off its middle`).toBeLessThanOrEqual(0.75)
    }

    // A click unfolds the sources; a click on the map folds them.
    await credit.getByRole('button').click()
    await expect(credit.getByRole('link')).toHaveText(['OpenFreeMap', '© OpenMapTiles', '© OpenStreetMap'])
    const box = present(await page.locator('.map-view').boundingBox())
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect(credit.getByRole('link')).toHaveCount(0)
    await expect(credit).toHaveText('© OpenStreetMap')
  } finally {
    await ws.close()
  }
})

test('hidden a while, the map lets go of what it holds, and comes back where it was left', async () => {
  const ws = await launchWith(ONE_PROPERTY_ONE_TAG, { env: { ALEPH_MAP_URL: 'http://127.0.0.1:9' } })
  try {
    const { page } = ws
    await openMapOffline(page)
    await jumpTo(page, -9.14, 38.72, 6)
    const held = () => page.evaluate(() => { const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; return (inPage(document.querySelector('.map-canvas')) as HTMLElement & { __map?: unknown }).__map !== undefined })

    // A short look elsewhere finds it whole.
    await gotoSection(page, 'Notebook')
    await page.waitForTimeout(1_000)
    expect(await held()).toBe(true)
    await gotoSection(page, 'Map')

    // Past the release, it's gone while hidden, and made again on return, where it was.
    await gotoSection(page, 'Notebook')
    await expect.poll(held, { timeout: 25_000, intervals: [1_000] }).toBe(false)
    await gotoSection(page, 'Map')
    await settled(page)
    const centre = await page.evaluate(() => {
      const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
      const map = (inPage(document.querySelector('.map-canvas')) as HTMLElement & { __map: { getCenter(): { lng: number; lat: number }; getZoom(): number } }).__map
      return { ...map.getCenter(), zoom: map.getZoom() }
    })
    expect(centre.lng).toBeCloseTo(-9.14, 1)
    expect(centre.lat).toBeCloseTo(38.72, 1)
    expect(centre.zoom).toBeCloseTo(6, 1)
  } finally {
    await ws.close()
  }
})

// The sidebar's glass frosts the map behind it. While a view fades, the main
// column is a picture cut at the sidebar's edge, so the map's backdrop stands
// in for the map there, and the fade's ends must show what the map shows:
// a recording of 2026-11-18 went navy for the fade, then grey at its end.
test('behind the sidebar, a fade out of the map starts on it and a fade into it ends on it', async () => {
  const ws = await launchWith(ONE_PROPERTY_ONE_TAG, { env: { ALEPH_MAP_URL: 'http://127.0.0.1:9' } })
  try {
    const { page } = ws
    await openMapOffline(page)
    // Central Europe: land behind the sidebar, far from the sea's colour.
    await jumpTo(page, 10, 50, 5)
    const [edge, height] = await page.evaluate(() => { const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; return [inPage(document.querySelector('aside.sidebar')).getBoundingClientRect().right, innerHeight] })
    // The sidebar's lower part, clear of the rows whose hover and active
    // states change with the click.
    const clip = { x: 0, y: Math.round(height * 0.6), width: Math.floor(edge) - 2, height: Math.round(height * 0.3) }
    const shot = () => page.screenshot({ clip })
    const item = (label: string) => page.locator('.sidebar-item-label', { hasText: label }).first()
    const fadeStarts = () => page.waitForFunction(() => document.getAnimations().some((a) => (a.effect as KeyframeEffect | null)?.pseudoElement === '::view-transition-group(main-view)'), null, { polling: 'raf', timeout: 5_000 })
    const fadeEnds = () => page.waitForFunction(() => !document.documentElement.classList.contains('view-fading'), null, { timeout: 5_000 })
    // Every animation held at the fade's first or last moment.
    const holdAt = (at: 'start' | 'end') => page.evaluate((at) => {
      for (const a of document.getAnimations()) {
        // A scroll's own (a progress, not a time) stays as it is.
        if (!(a.timeline instanceof DocumentTimeline)) continue
        a.pause()
        const end = Number(a.effect?.getComputedTiming().endTime ?? 0)
        a.currentTime = at === 'start' ? 0 : Math.max(0, end - 1)
      }
    }, at)
    const resume = () => page.evaluate(() => { for (const a of document.getAnimations()) a.play() })

    // Out of it: the fade's first frame shows the map as it stood.
    const before = await shot()
    await item('Notebook').click()
    await fadeStarts()
    await holdAt('start')
    const leaving = await shot()
    await resume()
    await fadeEnds()
    expect(await pixelsDiffer(page, before, leaving), 'out of the map').toBeLessThanOrEqual(4)

    // Into it: the fade's last frame shows what the map shows once it ends.
    await page.waitForTimeout(300)
    await item('Map').click()
    await fadeStarts()
    await holdAt('end')
    const arriving = await shot()
    await resume()
    await fadeEnds()
    await page.waitForTimeout(300)
    const after = await shot()
    expect(await pixelsDiffer(page, arriving, after), 'into the map').toBeLessThanOrEqual(4)
  } finally {
    await ws.close()
  }
})

// Part 2, the pins: every place a pin with its notes' count, a dot with none;
// a click selects it, shows its reach and opens its page in the side pane,
// with Made here; a double click opens it in the main view; a note written
// beside the open map moves its count.
const { drawer } = madeAt('[2026-11-01 Sun 09:00]')
const PORTUGAL = 'ab000000-0000-4000-a000-000900000001'
const PORTO = 'ab000000-0000-4000-a000-000900000002'
const CASA = 'ab000000-0000-4000-a000-000900000003'
const KITCHEN = 'ab000000-0000-4000-a000-000900000004'
const WITHIN = 'a1000000-0000-4000-a000-000900000077'
const HOME = '00000000-0000-0000-0000-000000000008'
const PLACES = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer(HOME)}*** Coffee at Casa
${drawer('ab000000-0000-4000-a000-000900000011', `:MADE_AT: [[id:${CASA}]]\n`)}*** Lunch at Casa
${drawer('ab000000-0000-4000-a000-000900000012', `:MADE_AT: [[id:${CASA}]]\n`)}*** A weekend in [[id:${PORTO}][Porto]]
${drawer('ab000000-0000-4000-a000-000900000013')}** Library
${drawer('00000000-0000-0000-0000-000000000002')}*** Portugal  :place:
${drawer(PORTUGAL, ':GEO: 39.66,-8.13\n:RADIUS: 500000\n')}*** Porto  :place:
${drawer(PORTO, `:GEO: 41.15,-8.61\n:RADIUS: 10000\n:within: [[id:${PORTUGAL}][Portugal]]\n`)}*** Casa  :place:
${drawer(CASA, `:GEO: 41.1652,-8.6106\n:RADIUS: 150\n:within: [[id:${PORTO}][Porto]]\n`)}*** Kitchen  :place:
${drawer(KITCHEN, `:GEO: 41.1652,-8.6106\n:RADIUS: 150\n:within: [[id:${PORTO}][Porto]]\n`)}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** within
${drawer(WITHIN, ':TYPE: node\n:MULTI: false\n:PART_OF: t\n:ALEPH_ROLE: place-within\n')}`

const pin = (page: Page, id: string) => page.locator(`.map-view [data-place="${id}"]`)

test('every place is a pin with its notes, opened by a click beside the map and by a double click in its place', async () => {
  const ws = await launchWith(PLACES, { env: { ALEPH_MAP_URL: 'http://127.0.0.1:9' } })
  try {
    const { page } = ws
    await openMapOffline(page)

    // The first open fits every place: Casa, Kitchen and Porto, 1.7 km apart,
    // touch at this zoom and group, their counts summed; Portugal is a dot.
    const group = (lead: string) => page.locator(`.map-view [data-group="${lead}"]`)
    await expect(group(CASA)).toHaveText('3')
    await expect(group(CASA)).toHaveAttribute('title', 'Casa, Porto, Kitchen')
    await expect(pin(page, PORTUGAL)).toHaveClass('map-dot')
    for (const marker of [group(CASA), pin(page, PORTUGAL)]) await expect(marker).toBeInViewport()

    // A click on the group moves in to where it splits: Porto stands apart,
    // and Casa with Kitchen, which share one point, stay a group for ever.
    await group(CASA).click()
    await settled(page)
    await expect(pin(page, PORTO)).toHaveText('1')
    // Its glide out of the group over, at \`base\`.
    await page.waitForFunction(() => document.querySelector('.map-view .map-marker')?.getAnimations().length === 0)
    await page.waitForTimeout(100)
    await expect(group(CASA)).toHaveText('2')

    // A pin's number sits on its middle, read from the pixels.
    const box = present(await pin(page, PORTO).boundingBox())
    const digit = await textInk(page, pin(page, PORTO), '1')
    expect(Math.abs((digit.top + digit.bottom) / 2 - (box.y + box.height / 2))).toBeLessThanOrEqual(0.75)
    expect(Math.abs((digit.left + digit.right) / 2 - (box.x + box.width / 2))).toBeLessThanOrEqual(0.75)

    // A click on that group lists its two places; picking Casa selects it,
    // which draws its reach and opens its page beside the map, with Made here.
    await group(CASA).click()
    const here = page.getByRole('menu', { name: 'Places here' })
    await expect(here.getByRole('menuitem')).toHaveText(['Casa2', 'Kitchen'])
    await here.getByRole('menuitem', { name: /Casa/ }).click()
    await expect(here).toHaveCount(0)
    await expect(pin(page, CASA)).toHaveText('2')
    await expect(pin(page, KITCHEN)).toHaveClass('map-dot')
    await expect(pin(page, CASA)).toHaveAttribute('data-selected', 'true')
    const pane = page.locator('.side-pane')
    await expect(pane.locator('.hoist-title')).toContainText('Casa')
    const madeHere = pane.locator('.inverse-relations-section')
    await expect(madeHere).toContainText('Made here')
    await expect(madeHere).toContainText('Coffee at Casa')
    await expect(madeHere).toContainText('Lunch at Casa')
    await expect
      .poll(() => reachShapes(page))
      .toBeGreaterThan(0)

    // A note written beside the open map moves Casa's count.
    const after = await keyAfterLast(page, HOME)
    await page.evaluate(
      ([home, casa, at]) =>
        (window as unknown as { aleph: { invoke: (c: string, a: unknown) => Promise<unknown> } }).aleph.invoke('create_block', {
          content: `Dinner back at [[id:${String(casa)}][Casa]]`,
          blockType: null,
          parentId: home,
          position: at,
        }),
      [HOME, CASA, after],
    )
    await expect(pin(page, CASA)).toHaveText('3')

    // A click on the map, off every pin, lets Casa go and its reach with it,
    // its page still open beside the map (the note, 2026-11-18: the outline's
    // sweep took the release, and Portugal stayed selected).
    const side = present(await page.locator('aside.sidebar').boundingBox())
    await page.mouse.click(side.x + side.width + 80, 560)
    await expect(page.locator('.map-view [data-selected="true"]')).toHaveCount(0)
    // Let go, Casa joins Kitchen again, which shares its point.
    await expect(group(CASA)).toHaveText('3')
    await expect
      .poll(() => reachShapes(page))
      .toBe(0)
    await expect(page.locator('.outliner-marquee-shield')).toHaveCount(0)

    // A double click opens Portugal in the main view; Back finds the map as it was.
    // (The side pane covers the map's right: closed first.)
    await page.getByRole('button', { name: 'Close the side pane' }).click()
    await expect(pane).toHaveCount(0)
    await page.evaluate(() => { const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; (inPage(document.querySelector('.map-canvas')) as HTMLElement & { __map: { jumpTo(o: object): void } }).__map.jumpTo({ zoom: 6 }) })
    await settled(page)
    await pin(page, PORTUGAL).dblclick()
    await expect(page.locator('.app-main .hoist-title', { hasText: 'Portugal' }).first()).toBeVisible()
    await page.keyboard.press('ControlOrMeta+[')
    await expect(page.locator('.sidebar-item--active .sidebar-item-label')).toHaveText('Map')
    // At zoom 6 Casa, Kitchen and Porto are one group: 3 notes and Porto's 1.
    await expect(group(CASA)).toHaveText('4')
  } finally {
    await ws.close()
  }
})

// The question's card keeps clear of the side pane (01a1fbe6-f9ae): with a page
// open beside the map it sits inside the map's free part, left of the pane,
// and a click on it answers.
test('the first-open question stays in reach with a page open to the side', async () => {
  const ws = await launchWith(PLACES, { env: { ALEPH_MAP_URL: 'http://127.0.0.1:9' } })
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await page.locator('.app-main .block-editor-input', { hasText: /^Coffee at Casa$/ }).first().click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Open to the side' }).click()
    await expect(page.locator('.side-pane .hoist-title').last()).toHaveText('Coffee at Casa')
    await gotoSection(page, 'Map')
    await settled(page)
    const ask = page.locator('.map-ask')
    await expect(ask).toBeVisible()
    // The card's transition over, then its box against the pane's left edge.
    await page.waitForFunction(() => document.querySelector('.map-ask')?.getAnimations().length === 0)
    await page.waitForTimeout(600)
    const card = present(await ask.boundingBox())
    const pane = present(await page.locator('.side-pane').boundingBox())
    expect(card.x + card.width).toBeLessThanOrEqual(pane.x + 0.5)
    await ask.getByRole('button', { name: 'Keep it offline' }).click()
    await expect(ask).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

// The side pane's tabs (side-pane-tabs, docs/plans/side-pane-tabs.md): a pin
// with a page already open to the side takes the Map tab, in front; the next
// pin replaces the location and leaves no way back to it; Connect… on it adds
// a third, fading in; closing it shows the tab shown before it.
test('a pin with a page open to the side takes a tab of its own; the next pin replaces it; a third tab fades in; closing returns to the tab shown before', async () => {
  const ws = await launchWith(PLACES, { env: { ALEPH_MAP_URL: 'http://127.0.0.1:9' } })
  try {
    const { page } = ws
    const side = page.locator('.side-pane')
    const strip = side.locator('.titlebar-tab .titlebar-tab-title')
    const front = side.locator('.titlebar-tab.is-active .titlebar-tab-title')
    await gotoSection(page, 'Notebook')
    await page.locator('.app-main .block-editor-input', { hasText: /^Coffee at Casa$/ }).first().click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Open to the side' }).click()
    await expect(side.locator('.hoist-title').last()).toHaveText('Coffee at Casa')
    await openMapOffline(page)

    // The first fit was made with no pane: the map is moved to where the open pane leaves Portugal in view.
    await jumpTo(page, -8.13, 39.66, 6)
    await pin(page, PORTUGAL).click()
    await expect(strip).toHaveText(['Coffee at Casa', 'Portugal'])
    await expect(front).toHaveText('Portugal')

    // The next pin replaces the location, with no Back to the one before.
    await jumpTo(page, -8.61, 41.15, 12)
    await pin(page, PORTO).click()
    await expect(strip).toHaveText(['Coffee at Casa', 'Porto'])
    await expect(front).toHaveText('Porto')
    await expect(side.getByLabel('Back in the side pane')).toBeDisabled()

    // Connect… on the location adds a third tab, which fades in over `base`.
    const frames = (ms: number) => page.evaluate((ms) => new Promise<number[][]>((resolve) => {
      const out: number[][] = []
      const end = performance.now() + ms
      const tick = () => {
        out.push([...document.querySelectorAll<HTMLElement>('.side-pane .titlebar-tab')].map((e) => +getComputedStyle(e).opacity))
        if (performance.now() < end) requestAnimationFrame(tick)
        else resolve(out)
      }
      requestAnimationFrame(tick)
    }), ms)
    const sampled = frames(1800)
    sampled.catch(() => undefined)
    // Two titles stand for a moment while a page changes: the one left is Porto's.
    await expect(side.locator('.side-pane-tab.is-active .hoist-title')).toHaveText(['Porto'])
    await side.locator('.side-pane-tab.is-active .hoist-title').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Connect…' }).click()
    await expect(page.locator('.picker-popover')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(strip).toHaveText(['Coffee at Casa', 'Porto', 'Connect'])
    expect((await sampled).some((f) => f.length === 3 && present(f[2]) > 0.05 && present(f[2]) < 0.95)).toBe(true)

    // Closing Connect shows the tab shown before it, not its neighbour.
    await side.locator('.titlebar-tab', { hasText: 'Coffee at Casa' }).locator('.titlebar-tab-title').click()
    await side.locator('.titlebar-tab', { hasText: 'Connect' }).locator('.titlebar-tab-title').click()
    await side.locator('.titlebar-tab', { hasText: 'Connect' }).hover()
    await side.getByRole('button', { name: 'Close Connect' }).click()
    // The leaving tab still stands for a frame or two, fading: the array waits for it to go.
    await expect(front).toHaveText(['Coffee at Casa'])
    await expect(strip).toHaveText(['Coffee at Casa', 'Porto'])
  } finally {
    await ws.close()
  }
})

// Part 4, the search: your places first, at once; the world's only after
// the yes, each request to a stand-in recorded; a place of the world added to
// yours with the places above it, in one undo step.
// A name the map writes where a pin stands hides while the pin covers it, and
// shows again once a zoom gives it room (the backlog, 01a1ec4c-d1e8): Porto's
// pin stands on the word Porto at every zoom, and a place north-east of Vigo
// covers the word Vigo only zoomed out.
const NEAR_VIGO = 'ab000000-0000-4000-a000-000900000021'
const ROOM = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer(HOME)}*** A weekend in [[id:${PORTO}][Porto]]
${drawer('ab000000-0000-4000-a000-000900000022')}*** A walk past [[id:${NEAR_VIGO}][Redondela]]
${drawer('ab000000-0000-4000-a000-000900000023')}** Library
${drawer('00000000-0000-0000-0000-000000000002')}*** Porto  :place:
${drawer(PORTO, ':GEO: 41.15,-8.61\n:RADIUS: 10000\n')}*** Redondela  :place:
${drawer(NEAR_VIGO, ':GEO: 42.33,-8.55\n:RADIUS: 1000\n')}`

/** Whether the map placed a name of its own, as drawn now. */
async function named(page: Page, name: string): Promise<boolean> {
  return page.evaluate((name) => {
    const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
    const map = (inPage(document.querySelector('.map-canvas')) as HTMLElement & {
      __map: { getStyle(): { layers: Array<{ id: string; type: string }> }; queryRenderedFeatures(o: object): Array<{ properties: Record<string, unknown> }> }
    }).__map
    const layers = map.getStyle().layers.filter((l) => l.type === 'symbol' && !l.id.startsWith('aleph-')).map((l) => l.id)
    return map.queryRenderedFeatures({ layers }).some((f) => f.properties.name === name)
  }, name)
}

test('a name the map writes under a pin hides while the pin covers it, and shows once it has room', async () => {
  const ws = await launchWith(ROOM, { env: { ALEPH_MAP_URL: 'http://127.0.0.1:9' } })
  try {
    const { page } = ws
    await openMapOffline(page)
    await jumpTo(page, -8.6, 41.75, 5)
    await expect(pin(page, PORTO)).toHaveText('1')
    await expect(pin(page, NEAR_VIGO)).toHaveText('1')
    expect(await named(page, 'Porto')).toBe(false)
    expect(await named(page, 'Vigo')).toBe(false)
    // Zoomed in, Porto's pin still stands on Porto; further in, the place
    // stands clear of Vigo, and its name is back.
    await jumpTo(page, -8.6, 41.75, 7.5)
    expect(await named(page, 'Porto')).toBe(false)
    await jumpTo(page, -8.65, 42.28, 8.5)
    expect(await named(page, 'Vigo')).toBe(true)
    // The check reads the map's own placement: without the pins' room, the
    // map writes Porto under its pin.
    await page.evaluate(() =>
      { const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; (inPage(document.querySelector('.map-canvas')) as HTMLElement & { __map: { setLayoutProperty(l: string, k: string, v: string): void } }).__map.setLayoutProperty(
        'aleph-pin-room',
        'visibility',
        'none',
      ) },
    )
    await jumpTo(page, -8.6, 41.75, 7.5)
    expect(await named(page, 'Porto')).toBe(true)
  } finally {
    await ws.close()
  }
})

async function server(answer: (url: URL) => unknown): Promise<{ url: string; asked: URL[]; close: () => Promise<void> }> {
  const asked: URL[] = []
  const s: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://stand-in')
    asked.push(url)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(answer(url)))
  })
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, asked, close: () => new Promise((resolve) => s.close(() => { resolve() })) }
}

test('the search finds your places at once, and the world’s after a yes, one of which is added to yours in one undo step', async () => {
  const photon = await server(() => ({
    features: [{ geometry: { coordinates: [-8.6146, 41.1457] }, properties: { name: 'Torre dos Clérigos', type: 'house', osm_key: 'tourism', osm_value: 'attraction', city: 'Porto', country: 'Portugal' } }],
  }))
  const nominatim = await server((url) => ({
    lat: url.searchParams.get('zoom') === '16' ? '41.1462' : url.searchParams.get('lat'),
    lon: url.searchParams.get('zoom') === '16' ? '-8.6141' : url.searchParams.get('lon'),
    address: { neighbourhood: 'Vitória', city: 'Porto', country: 'Portugal' },
  }))
  const ws = await launchWith(PLACES, { env: { ALEPH_MAP_URL: 'http://127.0.0.1:9', ALEPH_PHOTON_URL: photon.url, ALEPH_PLACES_URL: nominatim.url } })
  try {
    const { page } = ws
    await openMapOffline(page)
    const search = page.getByRole('searchbox', { name: 'Search places' })
    const results = page.getByRole('listbox', { name: 'Places' })

    // Yours at once, with the places above; the world waits for a yes, nothing sent.
    await search.fill('Ca')
    await expect(results.getByRole('option')).toHaveText([/^CasaPorto, Portugal$/])
    await expect(results).toContainText('What you type goes to Photon')
    await page.waitForTimeout(500)
    expect(photon.asked).toHaveLength(0)
    await page.keyboard.press('Enter')
    await expect(pin(page, CASA)).toHaveAttribute('data-selected', 'true')

    // The yes, then the world under yours, what was typed and no more sent.
    await search.fill('Torre')
    await results.getByRole('button', { name: 'Search the world' }).click()
    await expect(results.getByRole('option')).toHaveText([/^Torre dos ClérigosAttraction · Porto$/])
    expect(present(photon.asked.at(-1)).searchParams.get('q')).toBe('Torre')
    await results.getByRole('option').click()
    const card = page.getByRole('group', { name: 'Torre dos Clérigos' })
    await expect(card).toBeVisible()
    await card.getByRole('button', { name: 'Add to my places' }).click()

    // Added: the tower and Vitória above it, Porto and Portugal taken as you have them.
    const tower = page.locator('.map-view [aria-label="Torre dos Clérigos, no notes"]')
    await expect(tower).toHaveAttribute('data-selected', 'true')
    await expect(page.locator('.side-pane .hoist-title', { hasText: 'Torre dos Clérigos' }).first()).toBeVisible()
    expect(nominatim.asked.map((u) => u.searchParams.get('zoom'))).toEqual(['16', '16'])

    // One undo step takes both away; redo brings them back.
    await page.locator('.map-canvas').click({ position: { x: 600, y: 600 } })
    await page.keyboard.press('ControlOrMeta+z')
    await expect(tower).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(page.locator('.map-view [aria-label="Torre dos Clérigos, no notes"]')).toHaveCount(1)
  } finally {
    await ws.close()
    await photon.close()
    await nominatim.close()
  }
})

// Part 5: with the web's detail on and no network, an area never seen past
// zoom 5 draws from the built-in piece above it, cut on the main process's
// thread, and the credit says Offline.
test('with no network, an area never seen draws its coast cut from the built-in world, and the credit says Offline', async () => {
  // Port 9 refuses every connection: the web out of reach.
  const ws = await launchWith(ONE_PROPERTY_ONE_TAG, { env: { ALEPH_MAP_URL: 'http://127.0.0.1:9' } })
  try {
    const { page } = ws
    await gotoSection(page, 'Map')
    await settled(page)
    await page.locator('.map-ask').getByRole('button', { name: 'Draw from the web' }).click()
    await page.waitForTimeout(300)
    // A piece that fails to load fires the map's error; a cut one loads.
    await page.evaluate(() => {
      const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
      const host = inPage(document.querySelector('.map-canvas')) as HTMLElement & { __map: { on(e: string, f: (ev: { error?: Error }) => void): void } }
      const w = window as unknown as { __mapErrors: string[] }
      w.__mapErrors = []
      host.__map.on('error', (ev) => w.__mapErrors.push(String(ev.error?.message ?? ev.error)))
    })
    await jumpTo(page, -8.61, 41.15, 9)
    await expect(page.locator('.map-credit')).toContainText('Offline')
    expect(await page.evaluate(() => (window as unknown as { __mapErrors: string[] }).__mapErrors)).toEqual([])
    // The Atlantic west of Porto is water, cut from zoom 5; with no cut it would be bare land.
    const box = present(await page.locator('.map-view').boundingBox())
    const sea = await mainColour(page, { x: box.x + box.width / 2 - 260, y: box.y + box.height / 2 - 20, width: 40, height: 40 })
    expect(colourDistance(sea, WATER.light)).toBeLessThan(0.03)
  } finally {
    await ws.close()
  }
})
