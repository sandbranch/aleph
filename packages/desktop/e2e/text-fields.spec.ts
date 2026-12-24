// One text field (docs/plans/frontend-pass.md, part 1; design-system D136).
// Every field draws one fill, one corner per size and one focus look: a
// lighter fill and a 1px accent edge, with no ring and no glow. The fill
// change reads under 0.07 OKLab (the least that reads as a change), so the
// edge carries the visibility, and this spec holds it from screenshots in
// both themes, on each ground a field sits on: the Map (over content), the
// Graph's card, the pickers, the emoji panel, the PDF's find, the link menu,
// Settings, the date picker, and Cmd+F and Cmd+K (a bar with no focus state).
//
// Colours are read from pixels (a box's colour doesn't say what a blur and a
// translucent fill draw), distances are OKLab, and a mark beside text stands
// within 0.75px of the text's capitals (the note of 2026-10-28).
//
// `FIELD_SHOTS=<folder>` also writes each field's screenshots, at rest and
// focused, both themes, for a look.

import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from 'playwright'
import { colourDistance, elementInk, inkIn, mainColour, oklabLightness, type Rgb } from './ink.js'
import { gotoSection, launchWith, ONE_PROPERTY_ONE_TAG, type Workspace } from './workspace.js'
import { waitForGraph } from './graph.js'
import { pdfOf } from './pdf-fixture.js'
import { present } from '@aleph/shared'
import { madeAt } from '../test-support/org-headings.js'

const THEMES = ['light', 'dark'] as const
type Theme = (typeof THEMES)[number]

const SHOTS = process.env['FIELD_SHOTS']
if (SHOTS) mkdirSync(SHOTS, { recursive: true })

/** A stand-in for OpenFreeMap: the tiles' index, and nothing else (as map.spec.ts). */
async function standIn(): Promise<{ url: string; close: () => Promise<void> }> {
  let base = ''
  const server: Server = createServer((req, res) => {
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
  return { url: base, close: () => new Promise((resolve) => server.close(() => { resolve() })) }
}

const d = (a: Rgb, b: Rgb) => colourDistance(a, b)

/** The pixel of `area` farthest from `from` in colour: the edge, in a strip across it. */
async function farthest(page: Page, area: { x: number; y: number; width: number; height: number }, from: Rgb): Promise<Rgb> {
  const x = Math.floor(area.x)
  const y = Math.floor(area.y)
  const clip = { x, y, width: Math.ceil(area.x + area.width) - x, height: Math.ceil(area.y + area.height) - y }
  const png = await page.screenshot({ clip, scale: 'device', caret: 'initial', animations: 'disabled' })
  const pixels: Rgb[] = await page.evaluate(async (b64) => {
    const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
    const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const g = inPage(canvas.getContext('2d'))
    g.drawImage(bitmap, 0, 0)
    const data = g.getImageData(0, 0, bitmap.width, bitmap.height).data
    const out: Array<[number, number, number]> = []
    for (let i = 0; i < data.length; i += 4) out.push([inPage(data[i]), inPage(data[i + 1]), inPage(data[i + 2])])
    return out
  }, png.toString('base64'))
  let best = present(pixels[0])
  let far = -1
  for (const p of pixels) {
    const k = d(p, from)
    if (k > far) {
      far = k
      best = p
    }
  }
  return best
}

/**
 * Where the top-left corner's edge stands along the diagonal, in CSS px from
 * the box's corner point, to a fraction of a pixel. Read on a focused field,
 * whose edge is the accent, the farthest colour from everything near it (a
 * field sits 4px inside a popover, whose own corner and edge cross the same
 * diagonal): the centre of the edge's pixels, weighted by how far each is
 * from the fill 6px inside.
 */
async function diagonalEdge(page: Page, box: { x: number; y: number }): Promise<number> {
  const x0 = Math.floor(box.x) - 2
  const y0 = Math.floor(box.y) - 2
  const clip = { x: x0, y: y0, width: 22, height: 22 }
  const png = await page.screenshot({ clip, scale: 'device', caret: 'initial', animations: 'disabled' })
  const along: number[] = await page.evaluate(async ({ b64, inside }) => {
    const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
    const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const g = inPage(canvas.getContext('2d'))
    g.drawImage(bitmap, 0, 0)
    const data = g.getImageData(0, 0, bitmap.width, bitmap.height).data
    const scale = bitmap.width / 22
    const at = (x: number, y: number) => {
      const i = (y * bitmap.width + x) * 4
      return [inPage(data[i]), inPage(data[i + 1]), inPage(data[i + 2])] as const
    }
    const ref = at(Math.round(inside * scale), Math.round(inside * scale))
    const out: number[] = []
    for (let k = 0; k < Math.round(12 * scale); k++) {
      const p = at(k, k)
      out.push(Math.abs(p[0] - ref[0]) + Math.abs(p[1] - ref[1]) + Math.abs(p[2] - ref[2]))
    }
    return [scale, ...out]
  }, { b64: png.toString('base64'), inside: 2 + (box.x - Math.floor(box.x)) + 6 })
  const scale = present(along[0])
  const samples = along.slice(1)
  let top = 0
  samples.forEach((v, k) => {
    if (v > present(samples[top])) top = k
  })
  const near = [top - 1, top, top + 1].filter((k) => k >= 0 && k < samples.length)
  const weight = near.reduce((sum, k) => sum + present(samples[k]), 0)
  const centre = near.reduce((sum, k) => sum + (k + 0.5) * present(samples[k]), 0) / weight
  // On the diagonal a pixel step is one in x as in y.
  return centre / scale - (box.x - x0)
}

/** A colour's alpha, from a computed `color(srgb … / a)`, `rgba()` or `transparent`. */
function alphaOf(css: string): number {
  if (css === 'transparent') return 0
  const slash = /\/\s*([\d.]+)(%?)\s*\)/.exec(css)
  if (slash) return Number(slash[1]) / (slash[2] === '%' ? 100 : 1)
  const rgba = /^rgba\(\s*[\d.]+[,\s]+[\d.]+[,\s]+[\d.]+[,\s]+([\d.]+)\s*\)/.exec(css)
  return rgba ? Number(rgba[1]) : 1
}

/** A radius token, resolved the way the page resolves it. */
function radiusOf(page: Page, token: 'sm' | 'md' | 'lg'): Promise<string> {
  return page.evaluate((token) => {
    const probe = document.createElement('div')
    probe.style.cssText = `position:fixed;width:40px;height:100px;border-radius:var(--radius-${token})`
    document.body.appendChild(probe)
    const r = getComputedStyle(probe).borderTopLeftRadius
    probe.remove()
    return r
  }, token)
}

async function setTheme(page: Page, theme: Theme): Promise<void> {
  await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t) }, theme)
  await page.waitForTimeout(450)
}

interface Field {
  name: string
  /** What draws the field: the box a search field wraps, or the input itself. */
  box: Locator
  input: Locator
  /** regular 28, large 32, bar: Cmd+F and Cmd+K's modal, its input row 56. */
  size: 'regular' | 'large' | 'bar'
  /** Draws the magnifier inside its start. */
  search: boolean
  /** Over content with no surface under it: a pane of glass with a backdrop filter. */
  floating?: boolean
  /** Takes focus off the field without closing what holds it. */
  away?: () => Promise<void>
}

interface Look {
  fill: Rgb
  edge: Rgb
  ring: Rgb
  ground: Rgb
}

async function look(page: Page, box: Locator): Promise<Look> {
  const b = present(await box.boundingBox())
  const fill = await mainColour(page, { x: b.x + b.width * 0.8, y: b.y + b.height * 0.3, width: b.width * 0.15, height: b.height * 0.4 })
  const edge = await farthest(page, { x: b.x - 1, y: b.y + b.height * 0.35, width: 3, height: b.height * 0.3 }, fill)
  const ring = await mainColour(page, { x: b.x + b.width * 0.6, y: b.y - 3, width: b.width * 0.2, height: 2 })
  const ground = await mainColour(page, { x: b.x + b.width * 0.6, y: b.y - 10, width: b.width * 0.2, height: 4 })
  return { fill, edge, ring, ground }
}

/** A field's corner as the pixels draw it: where the diagonal edge stands, with the radius its box computes. */
interface Corner {
  key: string
  name: string
  at: number
  radius: number
}

/** The corner of a focused field in both themes, by theme and size. */
async function cornersOf(page: Page, field: Field): Promise<Corner[]> {
  const out: Corner[] = []
  for (const theme of THEMES) {
    await setTheme(page, theme)
    await page.mouse.move(1, 1)
    await field.input.focus()
    await page.waitForTimeout(300)
    const radius = await field.box.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)
    out.push({ key: `${theme}-${field.size}`, name: field.name, at: await diagonalEdge(page, present(await field.box.boundingBox())), radius: parseFloat(radius) })
  }
  return out
}

async function shot(page: Page, field: Field, theme: Theme, state: string): Promise<void> {
  if (SHOTS === undefined) return
  const b = present(await field.box.boundingBox())
  const png = await page.screenshot({
    clip: { x: Math.max(0, b.x - 12), y: Math.max(0, b.y - 12), width: b.width + 24, height: b.height + 24 },
    scale: 'device',
    caret: 'initial',
    animations: 'disabled',
  })
  writeFileSync(join(SHOTS, `${field.name}-${theme}-${state}.png`), png)
}

async function checkField(page: Page, field: Field): Promise<void> {
  const { box, input } = field
  for (const theme of THEMES) {
    await setTheme(page, theme)
    const label = `${field.name}, ${theme}`
    await page.mouse.move(1, 1)
    await (field.away ?? (() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())))()
    await page.waitForTimeout(300)

    // 1. Size and corner.
    const b = present(await box.boundingBox())
    // The bar's own height is its row's, 56 under the modal's edge; the modal also holds its results.
    const height = { regular: 28, large: 32, bar: 56 }[field.size]
    const tall = field.size === 'bar' ? present(await page.locator('.global-search-input-row').boundingBox()).height : b.height
    expect(Math.abs(tall - height), `${label}: height ${tall}`).toBeLessThanOrEqual(0.5)
    const token = { regular: 'sm', large: 'md', bar: 'lg' }[field.size] as 'sm' | 'md' | 'lg'
    const radius = await box.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)
    expect(radius, `${label}: corner`).toBe(await radiusOf(page, token))
    if (field.size === 'bar') continue

    // 2. Material.
    const style = await box.evaluate((el) => {
      const s = getComputedStyle(el)
      return { bg: s.backgroundColor, backdrop: s.backdropFilter }
    })
    expect(alphaOf(style.bg), `${label}: a field on a surface lets it show through (${style.bg})`).toBeLessThan(1)
    if (field.floating === true) expect(style.backdrop, `${label}: the floating field is glass`).not.toBe('none')

    // 3. The focus look, from pixels.
    const rest = await look(page, box)
    await shot(page, field, theme, 'rest')
    await input.focus()
    await page.waitForTimeout(300)
    const focus = await look(page, box)
    await shot(page, field, theme, 'focus')
    const edgeVsGround = d(focus.edge, rest.ground)
    const edgeVsRestEdge = d(focus.edge, rest.edge)
    const edgeVsFill = d(focus.edge, focus.fill)
    const glow = d(focus.ring, rest.ring)
    const line = `${label}: edge/ground ${edgeVsGround.toFixed(3)}, edge/rest edge ${edgeVsRestEdge.toFixed(3)}, edge/fill ${edgeVsFill.toFixed(3)}, glow ${glow.toFixed(3)}, fill lightness ${oklabLightness(rest.fill).toFixed(3)} -> ${oklabLightness(focus.fill).toFixed(3)}`
    test.info().annotations.push({ type: 'measure', description: line })
    console.log(line)
    expect(edgeVsGround, `${label}: the focus edge against its ground`).toBeGreaterThanOrEqual(0.07)
    expect(edgeVsRestEdge, `${label}: the focus edge against the edge at rest`).toBeGreaterThanOrEqual(0.07)
    expect(edgeVsFill, `${label}: the focus edge against the focused fill`).toBeGreaterThanOrEqual(0.07)
    expect(glow, `${label}: nothing glows just outside a focused field (its 1-3px, focused against at rest)`).toBeLessThan(0.03)
    expect(oklabLightness(focus.fill) + 0.002, `${label}: focus lifts the fill`).toBeGreaterThanOrEqual(oklabLightness(rest.fill))

    // 4. The magnifier stands on the middle of the text's capitals.
    if (field.search) {
      await page.addStyleTag({ content: '.drawn-caret { visibility: hidden !important } input { caret-color: transparent !important }' })
      await input.fill('HELLO 28')
      await page.waitForTimeout(200)
      const ib = present(await input.boundingBox())
      const text = await inkIn(page, { x: ib.x + 1, y: ib.y + 3, width: Math.min(ib.width - 2, 70), height: ib.height - 6 })
      expect(text, `${label}: the typed text draws`).not.toBeNull()
      const icon = await elementInk(page, box.locator('.input-box-icon'), 0)
      const gap = Math.abs((icon.top + icon.bottom) / 2 - (present(text).top + present(text).bottom) / 2)
      console.log(`${label}: magnifier centre ${((icon.top + icon.bottom) / 2).toFixed(2)}, capitals ${((present(text).top + present(text).bottom) / 2).toFixed(2)}`)
      expect(gap, `${label}: the magnifier's ink centre against the capitals' centre`).toBeLessThanOrEqual(0.75)
      await input.fill('')
    }
  }
}

const row = (page: Page, text: string) => page.locator('.block-editor-input', { hasText: text }).first()

/** Open ocean under the Map's search field, so its ground is one colour (map.spec.ts's recipe). */
async function overOcean(page: Page): Promise<void> {
  await page.evaluate(() => {
    const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
    const map = (inPage(document.querySelector('.map-canvas')) as HTMLElement & { __map: { jumpTo(o: object): void } }).__map
    map.jumpTo({ center: [-35, 30], zoom: 3 })
  })
  await page.waitForTimeout(1500)
}

async function withWorkspace(
  org: string,
  body: (ws: Workspace) => Promise<void>,
  env: Record<string, string> = {},
): Promise<void> {
  const ws = await launchWith(org, { env })
  try {
    await body(ws)
  } finally {
    await ws.close()
  }
}

test('the Map\'s search is a pane of glass: large, floating, a lighter fill and an accent edge on focus', async () => {
  const web = await standIn()
  try {
    await withWorkspace(
      ONE_PROPERTY_ONE_TAG,
      async ({ page }) => {
        await gotoSection(page, 'Map')
        await page.locator('.map-search-field').waitFor()
        await overOcean(page)
        await checkField(page, {
          name: 'map',
          box: page.locator('.map-search-field'),
          input: page.locator('.map-search-input'),
          size: 'large',
          search: true,
          floating: true,
        })
        // At the deepest chrome the glass stands further above the surface, and
        // focus lifts the fill there too (2026-12-23).
        await page.evaluate(() => { document.documentElement.style.setProperty('--chrome-depth', '1') })
        await checkField(page, {
          name: 'map-deep',
          box: page.locator('.map-search-field'),
          input: page.locator('.map-search-input'),
          size: 'large',
          search: true,
          floating: true,
        })
      },
      { ALEPH_MAP_URL: web.url },
    )
  } finally {
    await web.close()
  }
})

test('the Graph\'s search is a regular search field', async () => {
  await withWorkspace(ONE_PROPERTY_ONE_TAG, async ({ page }) => {
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await page.waitForTimeout(800)
    await checkField(page, {
      name: 'graph',
      box: page.locator('.graph-search-box'),
      input: page.locator('.graph-search-input'),
      size: 'regular',
      search: true,
    })
  })
})

// The picker's field is large since 2026-12-15 (backlog #1619: the popover opens roomy, its field 32 px).
test('the Move to… picker\'s search is a large search field', async () => {
  await withWorkspace(ONE_PROPERTY_ONE_TAG, async ({ page }) => {
    await gotoSection(page, 'Library')
    await row(page, 'Write the thing').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Move to…' }).click()
    await expect(page.locator('.picker-search')).toBeFocused()
    await checkField(page, {
      name: 'picker',
      box: page.locator('.picker-search-box'),
      input: page.locator('.picker-search'),
      size: 'large',
      search: true,
    })
  })
})

test('Settings: the workspace name, and the emoji panel\'s search', async () => {
  await withWorkspace(ONE_PROPERTY_ONE_TAG, async ({ page }) => {
    await page.keyboard.press('ControlOrMeta+,')
    await expect(page.locator('.settings-pane')).toBeVisible()
    await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Workspace' }).click()
    const name = page.locator('.settings-workspace-name')
    await name.waitFor()
    await checkField(page, { name: 'settings-name', box: name, input: name, size: 'regular', search: false })

    await page.locator('.settings-workspace-emoji').click()
    await expect(page.locator('.emoji-panel.is-drawn')).toBeVisible()
    await expect(page.locator('.emoji-panel-search')).toBeFocused()
    await checkField(page, {
      name: 'emoji',
      box: page.locator('.emoji-panel-search-box'),
      input: page.locator('.emoji-panel-search'),
      size: 'regular',
      search: true,
    })
  })
})

test('the PDF\'s find is a regular search field', async () => {
  const SOURCE = `* Root
:PROPERTIES:\n:ID: 00000000-0000-0000-0000-000000000001\n:CREATED: [2026-11-21 Sat 09:00]\n:END:
** Home
:PROPERTIES:\n:ID: 00000000-0000-0000-0000-000000000008\n:CREATED: [2026-11-21 Sat 09:00]\n:END:
*** [[file:assets/paper.pdf][paper.pdf]]
:PROPERTIES:\n:ID: tf000000-0000-4000-a000-000000000001\n:CREATED: [2026-11-21 Sat 09:00]\n:END:
`
  const ws = await launchWith(SOURCE)
  try {
    const { page } = ws
    const assets = join(ws.dir, 'assets')
    mkdirSync(assets, { recursive: true })
    writeFileSync(join(assets, 'paper.pdf'), pdfOf([['Hello from the first page'], ['Second page']]))
    await gotoSection(page, 'Notebook')
    await page.locator('.file-chip[data-file-path="assets/paper.pdf"]').first().click()
    const figure = page.locator('.attachment-figure--pdf canvas').first()
    await expect(figure).toBeVisible()
    await figure.click()
    await expect(page.locator('.pdf-viewer')).toBeVisible()
    await expect(page.locator('.pdf-viewer-page-count')).toHaveText('/ 2')
    await checkField(page, {
      name: 'pdf-find',
      box: page.locator('.pdf-viewer-find-box'),
      input: page.locator('.pdf-viewer-find-input'),
      size: 'regular',
      search: true,
    })
  } finally {
    await ws.close()
  }
})

test('the link menu\'s search is a regular search field', async () => {
  const stamp = '[2026-11-21 Sat 09:00]'
  const { drawer } = madeAt(stamp)
  const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** read the docs now
*** another row
`
  await withWorkspace(SOURCE, async ({ page }) => {
    await gotoSection(page, 'Notebook')
    const read = row(page, 'read the docs')
    await read.click()
    await read.evaluate((root) => {
      const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = (node.textContent ?? '').indexOf('docs')
        if (at < 0) continue
        const range = document.createRange()
        range.setStart(node, at)
        range.setEnd(node, at + 4)
        inPage(getSelection()).removeAllRanges()
        inPage(getSelection()).addRange(range)
        return
      }
      throw new Error('no docs')
    })
    await page.keyboard.type('@')
    const search = page.locator('.mention-autocomplete-search')
    await expect(search).toBeFocused()
    const popup = page.locator('.mention-autocomplete--with-search')
    await checkField(page, {
      name: 'link-menu',
      box: page.locator('.mention-autocomplete-search-box'),
      input: search,
      size: 'regular',
      search: true,
      // The menu closes when focus leaves it: move focus to a button inside.
      away: async () => {
        await popup.locator('button').first().focus()
      },
    })
  })
})

test('the date picker\'s "Type a date" is a regular field', async () => {
  const stamp = '[2026-10-06 Tue 09:00]'
  const { drawer } = madeAt(stamp)
  const MEETING = 'dv000000-0000-4000-a000-000000000001'
  const WHEN = 'dv000000-0000-4000-a000-000000000002'
  const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Meeting
${drawer(MEETING, ':when: <2026-09-24 Thu>\n')}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** when
${drawer(WHEN, ':TYPE: date\n:MULTI: false\n')}`
  await withWorkspace(SOURCE, async ({ page }) => {
    await gotoSection(page, 'Notebook')
    const meeting = page.locator('.outline-item', { has: page.locator('.block-editor-input', { hasText: /^Meeting$/ }) }).first()
    await meeting.locator('.outline-item-bullet').first().click()
    const value = meeting.locator('.outline-item-row[data-property-value-id]').first()
    await value.locator('.pill-widget .clone-pill').click()
    await page.keyboard.press('Enter')
    await expect(page.locator('.calendar-date-picker')).toBeVisible()
    const field = page.getByLabel('Type a date')
    await expect(field).toBeVisible()
    await checkField(page, { name: 'date', box: field, input: field, size: 'regular', search: false })
  })
})

test('Cmd+F and Cmd+K are a bar on the glass: the modal\'s corner and height, no focus state of their own', async () => {
  await withWorkspace(ONE_PROPERTY_ONE_TAG, async ({ page }) => {
    await gotoSection(page, 'Library')
    await row(page, 'Write the thing').click()
    await page.keyboard.press('Escape')
    for (const [name, key] of [['cmdF', 'ControlOrMeta+f'], ['cmdK', 'ControlOrMeta+k']] as const) {
      await page.keyboard.press(key)
      await page.locator('.global-search-input').waitFor()
      await checkField(page, {
        name,
        box: page.locator('.global-search-modal'),
        input: page.locator('.global-search-input'),
        size: 'bar',
        search: false,
        away: async () => {},
      })
      // The input draws nothing of its own: no edge, no fill.
      const own = await page.locator('.global-search-input').evaluate((el) => {
        const s = getComputedStyle(el)
        return { border: s.borderTopWidth, bg: s.backgroundColor, ring: s.boxShadow, radius: s.borderTopLeftRadius }
      })
      expect(own.border).toBe('0px')
      expect(own.bg).toBe('rgba(0, 0, 0, 0)')
      expect(own.ring).toBe('none')
      await page.keyboard.press('Escape')
      await page.waitForTimeout(300)
    }
  })
})

test('the corner holds when the keyboard focuses a control: the Graph\'s field and a title bar button', async () => {
  await withWorkspace(ONE_PROPERTY_ONE_TAG, async ({ page }) => {
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await page.waitForTimeout(500)
    const radii = (loc: Locator) => loc.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)

    // Tab from the panel's header onto the search field.
    const box = page.locator('.graph-search-box')
    const input = page.locator('.graph-search-input')
    const [boxBefore, inputBefore] = [await radii(box), await radii(input)]
    await page.locator('.graph-controls-header').focus()
    await page.keyboard.press('Tab')
    await expect(input).toBeFocused()
    expect(await input.evaluate((el) => el.matches(':focus-visible'))).toBe(true)
    expect(await radii(box), 'the Graph field box on keyboard focus').toBe(boxBefore)
    expect(await radii(input), 'the Graph field input on keyboard focus').toBe(inputBefore)

    // A title bar button, reached by Tab.
    const buttons = page.locator('.titlebar-btn')
    expect(await buttons.count()).toBeGreaterThan(1)
    const before = await buttons.evaluateAll((els) => els.map((el) => getComputedStyle(el).borderTopLeftRadius))
    await buttons.first().focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Shift+Tab')
    await expect(buttons.first()).toBeFocused()
    expect(await buttons.first().evaluate((el) => el.matches(':focus-visible'))).toBe(true)
    expect(await radii(buttons.first()), 'a title bar button on keyboard focus').toBe(before[0])
  })
})

test('fields of one size cut the same corner, read from the pixels', async () => {
  // The case measures the corners it compares, in its own apps, so it runs
  // alone, or after a failure, as it does in the file: the fields of one app
  // (the Graph's search, Settings' name and the emoji panel's) and the large
  // ones, the Move to… picker's (since 2026-12-15) and the Map's.
  const corners: Corner[] = []
  await withWorkspace(ONE_PROPERTY_ONE_TAG, async ({ page }) => {
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await page.waitForTimeout(800)
    corners.push(...(await cornersOf(page, { name: 'graph', box: page.locator('.graph-search-box'), input: page.locator('.graph-search-input'), size: 'regular', search: true })))

    await gotoSection(page, 'Library')
    await row(page, 'Write the thing').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Move to…' }).click()
    await expect(page.locator('.picker-search')).toBeFocused()
    corners.push(...(await cornersOf(page, { name: 'picker', box: page.locator('.picker-search-box'), input: page.locator('.picker-search'), size: 'large', search: true })))
    await page.keyboard.press('Escape')

    await page.keyboard.press('ControlOrMeta+,')
    await expect(page.locator('.settings-pane')).toBeVisible()
    await page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Workspace' }).click()
    const name = page.locator('.settings-workspace-name')
    await name.waitFor()
    corners.push(...(await cornersOf(page, { name: 'settings-name', box: name, input: name, size: 'regular', search: false })))
    await page.locator('.settings-workspace-emoji').click()
    await expect(page.locator('.emoji-panel.is-drawn')).toBeVisible()
    await expect(page.locator('.emoji-panel-search')).toBeFocused()
    corners.push(...(await cornersOf(page, { name: 'emoji', box: page.locator('.emoji-panel-search-box'), input: page.locator('.emoji-panel-search'), size: 'regular', search: true })))
  })
  const web = await standIn()
  try {
    await withWorkspace(
      ONE_PROPERTY_ONE_TAG,
      async ({ page }) => {
        await gotoSection(page, 'Map')
        await page.locator('.map-search-field').waitFor()
        await overOcean(page)
        corners.push(...(await cornersOf(page, { name: 'map', box: page.locator('.map-search-field'), input: page.locator('.map-search-input'), size: 'large', search: true })))
      },
      { ALEPH_MAP_URL: web.url },
    )
  } finally {
    await web.close()
  }

  const groups = new Map<string, Corner[]>()
  for (const g of corners) groups.set(g.key, [...(groups.get(g.key) ?? []), g])
  expect([...groups.keys()].sort(), 'both themes, both sizes').toEqual(['dark-large', 'dark-regular', 'light-large', 'light-regular'])
  for (const [key, fields] of groups) {
    const least = Math.min(...fields.map((f) => f.at))
    const most = Math.max(...fields.map((f) => f.at))
    console.log(`${key}: ${fields.map((f) => `${f.name} ${f.at.toFixed(2)}`).join(', ')}`)
    expect(most - least, `${key}: ${fields.map((f) => `${f.name} ${f.at.toFixed(2)}`).join(', ')}`).toBeLessThanOrEqual(0.75)
    // And at the squircle's cut: the edge's centre stands half the 1px edge's thickness (0.5 / √2 along an axis)
    // inside the outer curve, which cuts the diagonal at r × (1 − 2^−¼) (design-system D137).
    for (const f of fields) {
      const expected = f.radius * (1 - 2 ** -0.25) + 0.5 / Math.SQRT2
      expect(Math.abs(f.at - expected), `${key}: ${f.name} edge ${f.at.toFixed(2)}px against the squircle's ${expected.toFixed(2)}px`).toBeLessThanOrEqual(0.75)
    }
  }
})
