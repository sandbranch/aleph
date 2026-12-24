// Tag colours, end to end (docs/plans/tag-colours.md).
//
// A tag with no `:COLOR:` gets one at load, in placement order under Tags:
// the first takes the neutral, the second purple, and the initial sync writes both
// to the file. The colour shows on the tag's chip and on the tagged row's
// bullet at first paint, a row with two tags blends them, the Colour row on
// the tag's page changes it and a reopen keeps it, and the graph fills the
// tagged block's disc with it and runs a gradient along an edge whose ends
// differ.
//
// Every colour is compared against a probe element carrying the same CSS
// expression, so the assertions hold whatever the tokens' values are.

import { expect, test } from '@playwright/test'
import { elementInk, inkIn } from './ink.js'
import { graphNode, graphScene, waitForGraph } from './graph.js'
import { gotoSection, launchWith, type Workspace, workspaceText } from './workspace.js'
import type { Page } from 'playwright'
import { present } from '@aleph/shared'
import { madeAt } from '../test-support/org-headings.js'

const STAMP = '[2026-09-30 Wed 09:00]'
const { drawer } = madeAt(STAMP)

const ALPHA_ROW = 'ab000000-0000-4000-a000-000000000001'
const BETA_ROW = 'ab000000-0000-4000-a000-000000000002'
const BOTH_ROW = 'ab000000-0000-4000-a000-000000000003'
const PLAIN_ROW = 'ab000000-0000-4000-a000-000000000004'
const ALPHA_TAG = 'ab000000-0000-4000-a000-0000000000a1'
const BETA_TAG = 'ab000000-0000-4000-a000-0000000000b1'

/** Home holds three tagged rows and a plain one the alpha row links to. Neither tag has a colour. */
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Alpha row [[id:${PLAIN_ROW}][Plain row]]  :alpha:
${drawer(ALPHA_ROW)}*** Beta row  :beta:
${drawer(BETA_ROW)}*** Both row  :alpha:beta:
${drawer(BOTH_ROW)}*** Plain row
${drawer(PLAIN_ROW)}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** alpha
${drawer(ALPHA_TAG)}*** beta
${drawer(BETA_TAG)}`

const org = (ws: Workspace) => workspaceText(ws.dir)

function row(page: Page, blockId: string) {
  return page
    .locator('.outline-item-row')
    .filter({ has: page.locator(`.block-editor-input[data-block-id="${blockId}"]`) })
    .first()
}

/**
 * A CSS colour expression, as the browser resolves it on an element under
 * `root` (the document body unless a scoped token is needed). Both sides of
 * every comparison go through `getComputedStyle`, so the strings match
 * whatever colour space Chromium serialises to.
 */
async function resolve(page: Page, expr: string, root = 'body'): Promise<string> {
  return page.evaluate(([expr, root]) => {
    const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
    const host = inPage(document.querySelector(root))
    const probe = document.createElement('span')
    probe.style.color = expr
    host.appendChild(probe)
    const out = getComputedStyle(probe).color
    probe.remove()
    return out
  }, [expr, root] as const)
}

// A solid bullet's steps (D30, revised 2026-10-11): a plain dot's lightness,
// the tint's hue and chroma.
const rest = (tint: string) => `oklch(from ${tint} var(--ink-ghost-l) c h)`
const active = (tint: string) => `oklch(from ${tint} var(--ink-faint-l) c h)`

async function colorOf(page: Page, blockId: string) {
  const r = row(page, blockId)
  return {
    chip: await r.locator('.block-tag-name').first().evaluate(el => getComputedStyle(el).color),
    bullet: await r.locator('.outline-item-bullet').first().evaluate(el => getComputedStyle(el).color),
  }
}

test('the first two tags take neutral and purple, on the chip, the bullet and in the file', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await expect(row(page, ALPHA_ROW).locator('.block-tag-name')).toHaveText(['alpha'])

    const neutral = await resolve(page, 'var(--tag-neutral-ink)')
    const purple = await resolve(page, 'var(--tag-purple-ink)')
    expect(neutral).not.toBe(purple)

    // The chip's name is the tag's own ink (backlog #1807, 4.5:1 on its wash); a solid bullet rests at a plain
    // dot's lightness, in the tint, and lifts a step under the pointer.
    const alpha = await colorOf(page, ALPHA_ROW)
    expect(alpha.chip).toBe(neutral)
    expect(alpha.bullet).toBe(await resolve(page, rest('var(--tag-neutral)')))
    const beta = await colorOf(page, BETA_ROW)
    expect(beta.chip).toBe(purple)
    expect(beta.bullet).toBe(await resolve(page, rest('var(--tag-purple)')))

    const bullet = row(page, ALPHA_ROW).locator('.outline-item-bullet').first()
    await bullet.hover()
    // The bullet fades to its active step over `quick` (outliner.css): a read
    // taken mid-fade is an interpolated oklab colour, so read it settled.
    await expect.poll(() => bullet.evaluate(el => el.getAnimations().length)).toBe(0)
    expect(await bullet.evaluate(el => getComputedStyle(el).color)).toBe(await resolve(page, active('var(--tag-neutral)')))
    await page.mouse.move(0, 0)

    // Two tags mix into a colour that is neither, in oklch (the answer of
    // 2026-11-13: a mix of all of them that reads as a colour).
    const both = await colorOf(page, BOTH_ROW)
    expect(both.bullet).not.toBe(alpha.bullet)
    expect(both.bullet).not.toBe(beta.bullet)
    expect(both.bullet).toBe(await resolve(page, rest('color-mix(in oklch, var(--tag-neutral), var(--tag-purple))')))

    // Yellow and blue make a green, at the strength they have: in oklab
    // they cancelled to a dim grey-blue (Zephyr's, #iniciativa and #reunião).
    const mix = await page.evaluate(() => {
      const probe = document.createElement('span')
      probe.style.color = 'oklch(from color-mix(in oklch, var(--tag-yellow), var(--tag-blue)) l c h)'
      document.body.appendChild(probe)
      const out = getComputedStyle(probe).color
      probe.remove()
      return out
    })
    const [, , chroma, hue] = /oklch\(([\d.]+) ([\d.]+) ([\d.]+)/.exec(mix) ?? []
    expect(Number(chroma), mix).toBeGreaterThan(0.08)
    expect(Number(hue), mix).toBeGreaterThan(120)
    expect(Number(hue), mix).toBeLessThan(200)

    // The initial sync wrote the assignment to the file.
    await expect.poll(() => org(ws)).toMatch(/\*\*\* alpha\n:PROPERTIES:\n:ID: [^\n]+\n(?::CREATED: [^\n]+\n)?(?::UPDATED: [^\n]+\n)?:COLOR: neutral\n/)
    await expect.poll(() => org(ws)).toMatch(/\*\*\* beta\n:PROPERTIES:\n:ID: [^\n]+\n(?::CREATED: [^\n]+\n)?(?::UPDATED: [^\n]+\n)?:COLOR: purple\n/)
  } finally {
    await ws.close()
  }
})

test('the Colour row changes the tag, and a reopen keeps it', async () => {
  const ws = await launchWith(ORG)
  try {
    let page = ws.page
    await gotoSection(page, 'Notebook')
    const teal = await resolve(page, 'var(--tag-teal-ink)')

    // The chip opens the tag's page, where the Colour row sits under the title.
    await row(page, ALPHA_ROW).locator('.block-tag', { hasText: 'alpha' }).click()
    await expect(page.locator('.hoist-title')).toHaveText(['alpha'])
    const colourRow = page.locator('.settings-row').filter({ hasText: 'Colour' }).first()
    const value = colourRow.locator('.settings-row-value')
    await expect(value).toHaveAttribute('aria-label', 'Colour: Neutral')

    // The twelve are swatches with no names (the Inbox, 2026-11-13): each
    // an A in the chip's text colour over the chip's wash.
    await value.click()
    // The twelve, then your own colour and Random.
    const swatches = page.locator('.tag-swatches .tag-swatches-item')
    await expect(swatches).toHaveCount(14)
    await expect(page.locator('.tag-swatches')).not.toContainText('Teal')
    await expect(swatches.first()).toHaveText('A')
    await page.locator('.tag-swatches-item[aria-label="Teal"]').click()
    await expect(value).toHaveAttribute('aria-label', 'Colour: Teal')
    // The value's swatch previews the chip: its text colour, and its wash.
    const swatch = value.locator('.tag-swatch')
    expect(await swatch.evaluate(el => getComputedStyle(el).color)).toBe(teal)
    const wash = await swatch.evaluate(el => getComputedStyle(el).backgroundColor)
    // It sits on its row's line: its centre on the bullet's, from the pixels, in both themes.
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t) }, theme)
      await page.waitForTimeout(150)
      const a = await elementInk(page, swatch, 0)
      const b = await elementInk(page, colourRow.locator('.settings-row-bullet'))
      expect(Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2), theme).toBeLessThanOrEqual(0.75)
    }
    await page.evaluate(() => { document.documentElement.removeAttribute('data-theme') })

    await gotoSection(page, 'Notebook')
    expect((await colorOf(page, ALPHA_ROW)).chip).toBe(teal)
    // The wash is the chip's fill layer, which animates on hover (primitives.css).
    expect(await row(page, ALPHA_ROW).locator('.block-tag').first().evaluate(el => getComputedStyle(el, '::before').backgroundColor)).toBe(wash)
    await expect.poll(() => org(ws)).toContain(':COLOR: teal\n')
    expect(org(ws)).not.toContain(':COLOR: neutral\n')

    page = await ws.reopen()
    await gotoSection(page, 'Notebook')
    expect((await colorOf(page, ALPHA_ROW)).chip).toBe(teal)
    expect(org(ws)).toContain(':COLOR: teal\n')
  } finally {
    await ws.close()
  }
})

test('a colour of your own and a random one, each kept as the drawer keeps it, drawn readable in both themes', async () => {
  const ws = await launchWith(ORG)
  try {
    const page = ws.page
    await gotoSection(page, 'Notebook')
    await row(page, ALPHA_ROW).locator('.block-tag', { hasText: 'alpha' }).click()
    await expect(page.locator('.hoist-title')).toHaveText(['alpha'])
    const colourRow = page.locator('.settings-row').filter({ hasText: 'Colour' }).first()
    const value = colourRow.locator('.settings-row-value')

    // Two rows of seven, each ring with room inside the popover (notes of 2026-11-16).
    await value.click()
    const cells = page.locator('.tag-swatches .overlay-scroll > .tag-swatches-item')
    await expect(cells).toHaveCount(14)
    const boxes = await cells.evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ x: r.x, y: r.y, w: r.width, h: r.height })))
    expect(new Set(boxes.slice(0, 7).map((b) => Math.round(b.y))).size).toBe(1)
    expect(new Set(boxes.slice(7).map((b) => Math.round(b.y))).size).toBe(1)
    expect(present(boxes[7]).y).toBeGreaterThan(present(boxes[0]).y)
    const pop = present(await page.locator('.tag-swatches .overlay-scroll').boundingBox())
    for (const b of boxes) {
      expect(b.x - 3).toBeGreaterThanOrEqual(pop.x)
      expect(b.x + b.w + 3).toBeLessThanOrEqual(pop.x + pop.width)
    }
    for (let i = 1; i < 7; i++) expect(present(boxes[i]).x - (present(boxes[i - 1]).x + present(boxes[i - 1]).w)).toBeGreaterThanOrEqual(6)

    // Your own colour: a hue strip and a strength strip under the grid (the answers of 2026-11-17).
    await page.locator('.tag-swatches-item[aria-label="Your own colour"]').click()
    const strips = page.locator('.tag-swatches-picker .color-strip')
    await expect(strips).toHaveCount(2)
    const hue = present(await strips.first().boundingBox())
    await page.mouse.move(hue.x + hue.width * 0.4, hue.y + hue.height / 2)
    await page.mouse.down()
    await page.mouse.move(hue.x + hue.width * 0.42, hue.y + hue.height / 2)
    // The tag's chip follows the pointer, in the colour under it.
    await expect(page.locator('.tag-colour-tooltip .block-tag')).toHaveText('alpha')
    await page.mouse.move(hue.x + hue.width * 0.45, hue.y + hue.height / 2)
    await page.mouse.up()
    await expect(page.locator('.tag-colour-tooltip')).toHaveCount(0)
    await expect(value).toHaveAttribute('aria-label', /^Colour: #[0-9a-f]{6}$/)
    await expect.poll(() => org(ws)).toMatch(/:COLOR: #[0-9a-f]{6}\n/)
    // The drag is one undo step.
    await page.keyboard.press('Escape')
    await page.keyboard.press('ControlOrMeta+z')
    await expect(value).toHaveAttribute('aria-label', 'Colour: Neutral')
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(value).toHaveAttribute('aria-label', /^Colour: #[0-9a-f]{6}$/)

    // Your own colour's cell carries a pencil on its corner (the Inbox of
    // 2026-11-17): the disc centred on the swatch's corner, the pencil's ink
    // centred in the disc, from the pixels, in both themes.
    await value.click()
    const ownCell = page.locator('.tag-swatches-item[aria-label="Your own colour"]')
    const badge = ownCell.locator('.tag-swatches-edit')
    await expect(badge).toBeVisible()
    await expect(page.locator('.tag-swatches-item[aria-label="Teal"] .tag-swatches-edit')).toHaveCount(0)
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t) }, theme)
      await page.waitForTimeout(200)
      const disc = present(await badge.boundingBox())
      const sw = present(await ownCell.locator('.tag-swatch').boundingBox())
      expect(Math.abs(disc.x + disc.width / 2 - (sw.x + sw.width)), `${theme}: disc on the corner, x`).toBeLessThanOrEqual(0.75)
      expect(Math.abs(disc.y + disc.height / 2 - (sw.y + sw.height)), `${theme}: disc on the corner, y`).toBeLessThanOrEqual(0.75)
      const glyph = present(await inkIn(page, { x: disc.x + 2, y: disc.y + 2, width: disc.width - 4, height: disc.height - 4 }, 40))
      expect(glyph, theme).not.toBeNull()
      expect(Math.abs((glyph.left + glyph.right) / 2 - (disc.x + disc.width / 2)), `${theme}: pencil centred, x`).toBeLessThanOrEqual(0.75)
      expect(Math.abs((glyph.top + glyph.bottom) / 2 - (disc.y + disc.height / 2)), `${theme}: pencil centred, y`).toBeLessThanOrEqual(0.75)
    }
    await page.evaluate(() => { document.documentElement.removeAttribute('data-theme') })
    await page.keyboard.press('Escape')
    // Each theme takes its hue at a lightness that reads as a name on the wash: 0.39 light, 0.81 dark
    // (the tint itself, for the bullet and the wash, sits at 0.5 and 0.74).
    const swatch = value.locator('.tag-swatch')
    for (const [theme, lightness] of [['light', 0.39], ['dark', 0.81]] as const) {
      await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t) }, theme)
      const ink = await swatch.evaluate(el => getComputedStyle(el).color)
      const l = Number(/oklch\(([\d.]+)/.exec(ink)?.[1])
      expect(Math.abs(l - lightness), `${theme}: ${ink}`).toBeLessThan(0.01)
    }
    await page.evaluate(() => { document.documentElement.removeAttribute('data-theme') })

    // Random: a hue of its own, kept the same way.
    await value.click()
    await page.locator('.tag-swatches-item[aria-label="Random colour"]').click()
    await expect(value).toHaveAttribute('aria-label', /^Colour: #[0-9a-f]{6}$/)
    await expect.poll(() => org(ws)).toMatch(/:COLOR: #[0-9a-f]{6}\n/)
  } finally {
    await ws.close()
  }
})

test('a colour chosen is one undo step, and redo chooses it again', async () => {
  const ws = await launchWith(ORG)
  try {
    const page = ws.page
    await gotoSection(page, 'Notebook')
    await row(page, ALPHA_ROW).locator('.block-tag', { hasText: 'alpha' }).click()
    await expect(page.locator('.hoist-title')).toHaveText(['alpha'])
    const colourRow = page.locator('.settings-row').filter({ hasText: 'Colour' }).first()
    const value = colourRow.locator('.settings-row-value')
    await expect(value).toHaveAttribute('aria-label', 'Colour: Neutral')
    await value.click()
    await page.locator('.tag-swatches-item[aria-label="Teal"]').click()
    await expect(value).toHaveAttribute('aria-label', 'Colour: Teal')

    await page.keyboard.press('ControlOrMeta+z')
    await expect(value).toHaveAttribute('aria-label', 'Colour: Neutral')
    await expect.poll(() => org(ws)).toContain(':COLOR: neutral\n')
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(value).toHaveAttribute('aria-label', 'Colour: Teal')
    await expect.poll(() => org(ws)).toContain(':COLOR: teal\n')
  } finally {
    await ws.close()
  }
})

test('pinning and unpinning are undo steps', async () => {
  const ws = await launchWith(ORG)
  try {
    const page = ws.page
    await gotoSection(page, 'Notebook')
    const pinned = page.locator('.sidebar-row-name')
    await expect(pinned).toHaveCount(0)
    await row(page, PLAIN_ROW).click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Pin to sidebar' }).click()
    await expect(pinned).toHaveCount(1)

    await page.keyboard.press('ControlOrMeta+z')
    await expect(pinned).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(pinned).toHaveCount(1)

    await row(page, PLAIN_ROW).click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'Unpin' }).click()
    await expect(pinned).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(pinned).toHaveCount(1)
  } finally {
    await ws.close()
  }
})

test('the graph fills a tagged disc with the tint, and a mixed edge runs a gradient', async () => {
  const ws = await launchWith(ORG)
  try {
    const { page } = ws
    await gotoSection(page, 'Graph')
    await waitForGraph(page)
    await page.waitForTimeout(2500) // the layout settles

    // The canvas draws the tokens resolved the same way (lib/graph-paints.ts).
    // `--graph-disc-mix` lives on `.graph-view`, so the probe sits inside it.
    const disc = await resolve(page, 'color-mix(in oklab, var(--tag-neutral) var(--graph-disc-mix), var(--surface))', '.graph-view')
    expect((await graphNode(page, ALPHA_ROW)).fill).toBe(disc)
    expect((await graphNode(page, 'tag:alpha')).fill).toBe(await resolve(page, 'var(--tag-neutral)'))

    // The edge between the alpha row and the plain row runs a gradient
    // whose two stops differ.
    const edge = (await graphScene(page)).edges.find(
      e => (e.source === ALPHA_ROW && e.target === PLAIN_ROW) || (e.source === PLAIN_ROW && e.target === ALPHA_ROW),
    )
    expect(edge).toBeDefined()
    expect(present(edge).stroke).toBeNull()
    expect(present(edge).stops).toHaveLength(2)
    expect(present(present(edge).stops)[0]).not.toBe(present(present(edge).stops)[1])

    // The tooltip draws each tag as its chip draws in the outline, its
    // colour and its wash, the page's own theme's, in both themes (the
    // Inbox, 2026-11-13: the light theme's deep blue on a dark card; then
    // the names ran together, with no container). The tooltip flips its
    // scheme, so the other theme's differs: the tint resolved inside the card.
    const alpha = await graphNode(page, ALPHA_ROW)
    const chips = page.locator('.graph-tooltip-tags .block-tag')
    const before = await page.evaluate(() => document.documentElement.getAttribute('data-theme'))
    try {
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t) }, theme)
        await page.mouse.move(alpha.sx, alpha.sy)
        await expect(chips).toHaveCount(1)
        const chip = await resolve(page, 'var(--tag-neutral-ink)', '.app-main')
        expect(await resolve(page, 'var(--tag-neutral-ink)', '.graph-tooltip')).not.toBe(chip)
        expect(await chips.first().evaluate(el => getComputedStyle(el).color), theme).toBe(chip)
        // The outline chip's wash (primitives.css, `.block-tag`), in the page's scheme.
        const wash = await resolve(page, 'color-mix(in oklab, var(--tag-neutral) var(--tag-wash-mix), var(--surface))', '.app-main')
        expect(await chips.first().evaluate(el => getComputedStyle(el).backgroundColor), theme).toBe(wash)
        await page.mouse.move(5, 300)
        await expect(chips).toHaveCount(0)
      }
    } finally {
      await page.evaluate((t) => {
        if (t === null) document.documentElement.removeAttribute('data-theme')
        else document.documentElement.setAttribute('data-theme', t)
      }, before)
    }

    // A row with two tags lists both, each its chip, 4px apart as a row's
    // chips are in the outline (the Inbox, 2026-11-13: a node showed
    // one tag of its two). The node keeps its first tag alone, for
    // its colour; the tooltip reads them all.
    const both = await graphNode(page, BOTH_ROW)
    await page.mouse.move(both.sx, both.sy)
    await expect(chips).toHaveText(['alpha', 'beta'])
    const [a, b] = [present(await chips.nth(0).boundingBox()), present(await chips.nth(1).boundingBox())]
    const sameLine = Math.abs(a.y - b.y) < 1
    if (sameLine) expect(b.x - (a.x + a.width)).toBeCloseTo(4, 0)
    else expect(b.y - (a.y + a.height)).toBeCloseTo(4, 0)
    await page.mouse.move(5, 300)
    await expect(chips).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

// A field's name in a block's Properties table: its bullet takes the colour
// of the tag that brings the field, and the name keeps its look (TASKS.md,
// the answers of 2026-10-13). A field two tags bring is the first tag's,
// in the order the block got them.
const SIZE = 'ab000000-0000-4000-a000-0000000000c1'
const WEIGHT = 'ab000000-0000-4000-a000-0000000000c2'
const SHARED = 'ab000000-0000-4000-a000-0000000000c3'
const fieldsOf = (id: string, refs: string[]) =>
  `**** Fields\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n:KIND: fields\n:END:\n` +
  refs.map((r) => `***** [[ref:${r}][${r === SIZE ? 'size' : r === WEIGHT ? 'weight' : 'shared'}]]\n`).join('')
const def = (id: string, name: string) =>
  `*** ${name}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n:TYPE: free\n:MULTI: false\n:END:\n`
const FIELDS_ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Both row  :alpha:beta:
:PROPERTIES:
:ID: ${BOTH_ROW}
:CREATED: ${STAMP}
:size: S
:weight: 2 kg
:shared: yes
:END:
** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** alpha
:PROPERTIES:
:ID: ${ALPHA_TAG}
:CREATED: ${STAMP}
:COLOR: teal
:END:
${fieldsOf('ab000000-0000-4000-a000-0000000000a2', [SIZE, SHARED])}*** beta
:PROPERTIES:
:ID: ${BETA_TAG}
:CREATED: ${STAMP}
:COLOR: purple
:END:
${fieldsOf('ab000000-0000-4000-a000-0000000000b2', [WEIGHT, SHARED])}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}${def(SIZE, 'size')}${def(WEIGHT, 'weight')}${def(SHARED, 'shared')}`

test("a field's bullet in the Properties table takes the colour of the tag that brings it", async () => {
  const ws = await launchWith(FIELDS_ORG)
  try {
    const { page } = ws
    await gotoSection(page, 'Notebook')
    await row(page, BOTH_ROW).locator('.outline-item-bullet').first().click()
    const name = (id: string) => page.locator(`.property-table-key .outline-item-row[data-row-block-id="${id}"]`).first()
    await expect(name(SHARED)).toBeVisible()
    // The glyph keeps its own step's lightness (a clone's diamond), so the
    // tag's colour is its hue and chroma: `oklch(L C H)` without the L.
    const hue = (color: string) => color.replace(/^oklch\(\S+ /, '')
    const bulletOf = async (id: string) =>
      hue(await name(id).locator('.outline-item-bullet').first().evaluate((el) => getComputedStyle(el).color))
    const pillOf = (id: string) => name(id).locator('.clone-pill').first().evaluate((el) => getComputedStyle(el).color)
    const teal = hue(await resolve(page, rest('var(--tag-teal)')))
    const purple = hue(await resolve(page, rest('var(--tag-purple)')))
    expect(teal).not.toBe(purple)
    expect(await bulletOf(SIZE)).toBe(teal)
    expect(await bulletOf(WEIGHT)).toBe(purple)
    // Both tags bring it; #alpha came first.
    expect(await bulletOf(SHARED)).toBe(teal)
    // The names keep their look.
    expect(await pillOf(SIZE)).toBe(await pillOf(WEIGHT))
  } finally {
    await ws.close()
  }
})

test("a tagged node's pill, its row active and the pill not selected, breathes to its tag's colour", async () => {
  const ANDRE = 'ab000000-0000-4000-a000-0000000000c1'
  const PLAIN = 'ab000000-0000-4000-a000-0000000000c2'
  const ws = await launchWith(`* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** People
${drawer('ab000000-0000-4000-a000-0000000000c3')}**** Bruno  :pessoa:
${drawer(ANDRE)}**** Plain
${drawer(PLAIN)}*** [[id:${ANDRE}][Bruno]]
*** [[id:${PLAIN}][Plain]]
** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** pessoa
:PROPERTIES:
:ID: ab000000-0000-4000-a000-0000000000c4
:COLOR: teal
:END:
`)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const widgets = page.locator('.pill-widget')
    await expect(widgets).toHaveCount(2)
    // A press past the pill's end, in its row, puts the caret after it, the
    // pill not selected. Since a row's tags follow its text (D115) the widget
    // is as wide as its pill and the row's tag chip comes after it, so the
    // press lands at the text cell's empty end.
    // With the caret there its text breathes (D133): at the breath's peak it
    // is its tag's colour, as sRGB bytes, whatever space each is written in.
    const bytes = (page: Page, colour: string) =>
      page.evaluate((css) => {
        const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
        const g = inPage(new OffscreenCanvas(1, 1).getContext('2d'))
        g.fillStyle = css
        g.fillRect(0, 0, 1, 1)
        return [...g.getImageData(0, 0, 1, 1).data.slice(0, 3)]
      }, colour)
    const peak = async (i: number) => {
      const box = present(await widgets.nth(i).boundingBox())
      const cell = present(await widgets.nth(i).locator('xpath=ancestor::*[contains(@class, "block-title-cell")][1]').boundingBox())
      await page.mouse.click(cell.x + cell.width - 8, box.y + box.height / 2)
      await expect(widgets.nth(i)).toHaveAttribute('data-slot', 'caretRight')
      const pill = widgets.nth(i).locator('.clone-pill')
      await expect.poll(() => pill.evaluate((el) => el.getAnimations().length)).toBeGreaterThan(0)
      const colour = await pill.evaluate((el) => {
        const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
        const breath = inPage(el.getAnimations().find((a) => (a as CSSAnimation).animationName === 'row-pill-breathe'))
        breath.pause()
        breath.currentTime = Number(inPage(breath.effect).getTiming().duration)
        return getComputedStyle(el).color
      })
      return bytes(page, colour)
    }
    const apart = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - present(b[i]))))
    expect(apart(await peak(0), await bytes(page, await resolve(page, 'var(--tag-teal)')))).toBeLessThanOrEqual(2)
    // An untagged node's breathes to the accent.
    expect(apart(await peak(1), await bytes(page, await resolve(page, 'var(--accent)')))).toBeLessThanOrEqual(2)
  } finally {
    await ws.close()
  }
})
