// What a line of the Graph says (docs/plans/graph-line-names.md): under the
// pointer, a node's field lines end in an arrowhead at the value and carry
// the field's name, the one its value's end gives them when that end is the
// one hovered; a line a link in the text draws says nothing.

import { expect, test, type Page } from '@playwright/test'
import { graphNode, graphScene, waitForGraph, waitForSettled, worldPositions, zoomTo, type GraphEdgeSnapshot } from './graph.js'
import { textInk } from './ink.js'
import { gotoSection, launchWith } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

const id = (n: number) => `ed000000-0000-4000-a000-${String(n).padStart(12, '0')}`
const [ACME, MOVE, PAINT, VERA] = [1, 2, 3, 4].map(id) as [string, string, string, string]
const link = (to: string, label: string) => `[[id:${to}][${label}]]`

// The move's company and client are both Acme, and its lead is Vera; the
// painting's company is Acme too, and its text alone links to Vera.
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Acme  :firm:
${drawer(ACME)}*** Move offices  :job:
${drawer(MOVE, `:company: ${link(ACME, 'Acme')}\n:client: ${link(ACME, 'Acme')}\n:lead: ${link(VERA, 'Vera')}\n`)}*** Paint the hall with ${link(VERA, 'Vera')}  :job:
${drawer(PAINT, `:company: ${link(ACME, 'Acme')}\n`)}*** Vera  :person:
${drawer(VERA)}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** company
${drawer(id(11), ':TYPE: free\n:INVERSE: Jobs\n')}*** client
${drawer(id(12), ':TYPE: free\n')}*** lead
${drawer(id(13), ':TYPE: free\n')}`

async function line(page: Page, source: string, target: string): Promise<GraphEdgeSnapshot> {
  const edge = (await graphScene(page)).edges.find((e) => e.source === source && e.target === target)
  if (!edge) throw new Error(`no line from ${source} to ${target}`)
  return edge
}
/** A line's name on screen once its fade is over, null for a line without one. */
const named = (page: Page, source: string, target: string) =>
  expect.poll(async () => {
    const { says } = await line(page, source, target)
    return says === null || says.opacity < 1 ? null : says.name
  })

/** Every node's place once the first layout is over: six reads in a row the same, where `waitForSettled` takes a slow drift for rest. */
async function atRest(page: Page): Promise<Awaited<ReturnType<typeof worldPositions>>> {
  let last = ''
  let same = 0
  await expect
    .poll(
      async () => {
        const now = JSON.stringify(await worldPositions(page))
        same = now === last ? same + 1 : 0
        last = now
        return same
      },
      { timeout: 40_000, intervals: [500] },
    )
    .toBeGreaterThanOrEqual(5)
  return worldPositions(page)
}

async function pointAt(page: Page, node: string): Promise<void> {
  const box = await page.locator('canvas.graph-canvas').boundingBox()
  if (!box) throw new Error('the graph has no canvas')
  const { sx, sy } = await graphNode(page, node)
  await page.mouse.move(box.x + sx, box.y + sy)
}

test('a hovered node’s field lines carry their names, read from the end hovered', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await waitForSettled(page)
    await pointAt(page, MOVE)
    await zoomTo(page, 2)
    await pointAt(page, MOVE)
    await named(page, MOVE, ACME).toBe('company, client')
    await named(page, MOVE, VERA).toBe('lead')
    expect((await line(page, MOVE, ACME)).says?.head).toBe(1)

    // From the value: the field's name at its other end, and its own where it has none.
    await pointAt(page, ACME)
    await named(page, MOVE, ACME).toBe('Jobs, client')
    await named(page, PAINT, ACME).toBe('Jobs')

    // A link in the text says nothing.
    await pointAt(page, VERA)
    await named(page, MOVE, VERA).toBe('lead')
    await expect.poll(async () => (await line(page, PAINT, VERA)).lit).toBe(true)
    expect((await line(page, PAINT, VERA)).says).toBeNull()
  } finally {
    await ws.close()
  }
})

test('zoomed in, the lines on screen say their field with nothing hovered; zoomed out they are plain', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await waitForSettled(page)
    await pointAt(page, ACME)
    await zoomTo(page, 2)
    await page.mouse.move(2, 2)
    // Read by the field's own name, whichever end the camera came in at.
    await named(page, PAINT, ACME).toBe('company')
    await named(page, MOVE, ACME).toBe('company, client')
    expect((await line(page, PAINT, ACME)).lit).toBe(false)
    // A link in the text stays a plain line.
    expect((await line(page, PAINT, VERA)).says).toBeNull()

    const box = await page.locator('canvas.graph-canvas').boundingBox()
    if (!box) throw new Error('the graph has no canvas')
    await page.mouse.move(box.x + box.width / 3, box.y + box.height * 0.8)
    await page.keyboard.down('Control')
    for (let i = 0; i < 60 && (await graphScene(page)).camera.k > 0.4; i++) await page.mouse.wheel(0, 50)
    await page.keyboard.up('Control')
    await page.mouse.move(2, 2)
    await expect.poll(async () => (await graphScene(page)).edges.filter((e) => e.says !== null).length).toBe(0)
  } finally {
    await ws.close()
  }
})

/** The card's row by its whole label. */
const cardRow = (page: Page, label: string) =>
  page.locator('.graph-control-row').filter({ has: page.locator('.graph-control-label', { hasText: new RegExp(`^${label}$`) }) })

test('a property unticked takes its lines, moves no node, and stays so after a relaunch', async () => {
  const ws = await launchWith(ORG)
  try {
    let { page } = ws
    const hidden = (source: string, target: string) => expect.poll(async () => (await line(page, source, target)).hidden)
    const properties = () => cardRow(page, 'Properties').locator('.settings-row-value')
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    const before = await atRest(page)

    await expect(properties()).toContainText('All')
    await properties().click()
    const items = page.locator('.picker-popover .picker-item')
    await expect(items).toHaveText([/client\s*1/, /company\s*2/, /lead\s*1/])
    await expect(page.locator('.picker-popover .picker-item.is-selected')).toHaveCount(3)
    await items.filter({ hasText: 'company' }).click()
    // The painting's one property is unticked; the move's line is its client still.
    await hidden(PAINT, ACME).toBe(true)
    await hidden(MOVE, ACME).toBe(false)
    await expect(properties()).toContainText('2 of 3')
    await page.keyboard.press('Escape')
    await expect(items).toHaveCount(0)
    expect(await worldPositions(page)).toEqual(before)
    // A highlight goes by the lines that show: Acme lights the move, not the painting.
    await pointAt(page, ACME)
    await expect.poll(async () => (await graphNode(page, MOVE)).lit).toBe(true)
    expect((await graphNode(page, PAINT)).lit).toBe(false)

    page = await ws.relaunch()
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await hidden(PAINT, ACME).toBe(true)
    await hidden(MOVE, ACME).toBe(false)
    await expect(properties()).toContainText('2 of 3')
  } finally {
    await ws.close()
  }
})

test('Show properties takes every property’s lines and the Properties row, keeps the links and the ticks, and stays off after a relaunch', async () => {
  // The painting's text links to Acme too: that line is a link's as well as a property's.
  const ws = await launchWith(ORG.replace('*** Paint the hall with', `*** Paint the hall of ${link(ACME, 'Acme')} with`))
  try {
    let { page } = ws
    const hidden = (source: string, target: string) => expect.poll(async () => (await line(page, source, target)).hidden)
    const value = () => cardRow(page, 'Properties').locator('.settings-row-value')
    const toggle = () => cardRow(page, 'Show properties').locator('.switch')
    await gotoSection(page, 'Graph')
    // Show links kept off by an earlier version: links draw all the same.
    await page.evaluate(() => {
      localStorage.setItem('graph-switches', JSON.stringify({ showLinks: false }))
    })
    page = await ws.relaunch()
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await expect(cardRow(page, 'Show links')).toHaveCount(0)
    await expect(toggle()).toHaveAttribute('aria-checked', 'true')
    await hidden(PAINT, VERA).toBe(false)
    await value().click()
    await page.locator('.picker-popover .picker-item', { hasText: 'lead' }).click()
    await hidden(MOVE, VERA).toBe(true)
    await page.keyboard.press('Escape')
    const before = await atRest(page)
    await pointAt(page, ACME)
    await zoomTo(page, 2)
    await pointAt(page, ACME)
    await named(page, PAINT, ACME).toBe('Jobs')

    await toggle().click()
    await expect(value()).toHaveCount(0)
    await hidden(MOVE, ACME).toBe(true)
    await hidden(MOVE, VERA).toBe(true)
    await hidden(PAINT, VERA).toBe(false)
    // The line that is a link's too stays, and says no property.
    await hidden(PAINT, ACME).toBe(false)
    await pointAt(page, ACME)
    await expect.poll(async () => (await line(page, PAINT, ACME)).lit).toBe(true)
    await expect.poll(async () => (await line(page, PAINT, ACME)).says).toBeNull()
    expect(await worldPositions(page)).toEqual(before)

    page = await ws.relaunch()
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await expect(toggle()).toHaveAttribute('aria-checked', 'false')
    await expect(value()).toHaveCount(0)
    await hidden(MOVE, ACME).toBe(true)

    await toggle().click()
    await expect(value()).toContainText('2 of 3')
    await hidden(MOVE, ACME).toBe(false)
    await hidden(MOVE, VERA).toBe(true)
    await pointAt(page, ACME)
    await zoomTo(page, 2)
    await pointAt(page, ACME)
    await named(page, PAINT, ACME).toBe('Jobs')
  } finally {
    await ws.close()
  }
})

test('the card’s Properties value reads on its label’s line, at its size, in both themes', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    const row = cardRow(page, 'Properties')
    const label = row.locator('.graph-control-label')
    const value = row.locator('.settings-row-value')
    await expect(value).toHaveCSS('font-size', await label.evaluate((el) => getComputedStyle(el).fontSize))
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => {
        document.documentElement.setAttribute('data-theme', t)
      }, theme)
      // Two capitals, so both stand on their baseline.
      const [a, b] = [await textInk(page, label, 'P'), await textInk(page, value, 'A')]
      expect(Math.abs(b.bottom - a.bottom), theme).toBeLessThanOrEqual(0.75)
    }
  } finally {
    await ws.close()
  }
})
