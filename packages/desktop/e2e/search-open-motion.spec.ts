// A search node opens whole (design-system motion rules 2 and 3, D125;
// backlog #1943, #2077): from the first frame its page shows, its setup panel
// and every result stand at their final places and stay, and the panel already
// holds its clauses at their height. Until 2026-12-26 the panel was drawn
// empty and read its query a frame later, so it grew (12 px with one Text
// clause) and the results stepped down with it. A page could also lose its
// results for a frame after showing them, its block taken for the page
// before's (`useBlock`). Read in light, dark and reduced motion. The node's
// bullet, a pin in the sidebar and a new tab read a page before it opens; a
// tab switch, Back and Forward read nothing ahead, and hold their picture of
// the old view until the new page has read (`useHoldReveal`), as a new tab
// does whose panel was read too late. Each frame is
// read after layout, just before paint.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { present } from '@aleph/shared'
import { gotoSection, launchWith, tapInvokes } from './workspace.js'
import { madeAt } from '../test-support/org-headings.js'

const { drawer } = madeAt('[2026-11-01 Sun 09:00]')
const id = (n: number) => `so000000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`
const STRIPES = id(1)
const KINDS = id(2)
const ZEBRAS = [id(11), id(12), id(13)]
const ZOO = id(20)
const ANIMALS = [id(21), id(22)]

const query = (...children: object[]) => `:KIND: search\n:QUERY: ${JSON.stringify({ filter: { kind: 'all', children } })}\n`

/** One clause, as the item was filed; and clauses that name a tag, a field and a node. */
const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Stripes
${drawer(STRIPES, query({ kind: 'text', text: 'zebra' }))}*** Kinds
${drawer(
  KINDS,
  query(
    { kind: 'tag', op: 'has-any', tags: ['animal'] },
    { kind: 'property', key: 'status', op: 'eq', values: [{ type: 'free', raw: 'awake' }] },
    { kind: 'relation', relation: 'child-of', target: ZOO },
  ),
)}*** zebra one
${drawer(present(ZEBRAS[0]))}*** zebra two
${drawer(present(ZEBRAS[1]))}*** zebra three
${drawer(present(ZEBRAS[2]))}*** Zoo
${drawer(ZOO)}**** otter  :animal:
${drawer(present(ANIMALS[0]), ':status: awake\n')}**** lynx  :animal:
${drawer(present(ANIMALS[1]), ':status: awake\n')}** Favorites
${drawer('00000000-0000-0000-0000-000000000006')}*** [[id:${STRIPES}][Stripes]]
*** [[id:${KINDS}][Kinds]]
** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** animal
${drawer(id(30))}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** status
${drawer(id(31), ':TYPE: free\n:MULTI: false\n')}`

interface Search {
  title: string
  blockId: string
  results: string[]
}
const stripes: Search = { title: 'Stripes', blockId: STRIPES, results: ZEBRAS }
const kinds: Search = { title: 'Kinds', blockId: KINDS, results: ANIMALS }
const SEARCHES = [stripes, kinds]

/** Where an element is laid out, and how far a transform draws it from there. */
interface Box {
  top: number
  height: number
  shift: number
}
/** One frame of the search's page: absent while the page shown is another's. */
interface Frame {
  t: number
  panel: Box | null
  results: Record<string, Box>
}

declare global {
  interface Window {
    /** The frames the sampler is reading; set by `startFrames`. */
    searchFrames: Promise<Frame[]>
  }
}

/**
 * Starts reading every painted frame of the search's page for `ms`: the setup
 * panel's box and each result's. A 1 px probe changes width on every
 * animation frame, and a ResizeObserver made last reads the page when it
 * sees the change.
 */
async function startFrames(page: Page, search: Search, ms: number): Promise<void> {
  await page.evaluate(
    ({ pageId, ids, ms }) => {
      window.searchFrames = new Promise<Frame[]>((resolve) => {
        const frames: Frame[] = []
        const start = performance.now()
        const box = (el: Element): Box => {
          let shift = 0
          for (let at: Element | null = el; at !== null; at = at.parentElement) shift += new DOMMatrixReadOnly(getComputedStyle(at).transform).m42
          const rect = el.getBoundingClientRect()
          return { top: rect.top - shift, height: rect.height, shift }
        }
        const probe = document.createElement('div')
        probe.style.cssText = 'position:fixed;left:-50px;top:0;width:1px;height:1px;pointer-events:none'
        document.body.appendChild(probe)
        const ro = new ResizeObserver(() => {
          const now = performance.now()
          const shown = document.querySelector(`.app-main:not(.app-main--side) [data-page-id="${pageId}"]`)
          // A frame of the page with neither is one too: it isn't whole.
          if (shown !== null) {
            const panel = shown.querySelector('.search-setup-panel')
            const results: Frame['results'] = {}
            for (const row of shown.querySelectorAll<HTMLElement>('.outline-item-row[data-row-block-id]')) {
              const rowId = row.dataset['rowBlockId'] ?? ''
              if (ids.includes(rowId) && row.closest('.search-setup-panel') === null) results[rowId] = box(row)
            }
            frames.push({ t: now - start, panel: panel === null ? null : box(panel), results })
          }
          if (now - start > ms) {
            ro.disconnect()
            probe.remove()
            resolve(frames)
          }
        })
        ro.observe(probe)
        const flip = () => {
          probe.style.width = probe.style.width === '1px' ? '2px' : '1px'
          if (performance.now() - start < ms + 50) requestAnimationFrame(flip)
        }
        requestAnimationFrame(flip)
      })
    },
    { pageId: search.blockId, ids: search.results, ms },
  )
}

/** A frame as one line, for a failure's message. */
const line = (f: Frame) =>
  `${f.t.toFixed(0)} ms: panel ${f.panel === null ? 'absent' : `${f.panel.top.toFixed(1)}+${f.panel.height.toFixed(1)} (${f.panel.shift.toFixed(1)})`}, results ${Object.values(
    f.results,
  )
    .map((r) => r.top.toFixed(1))
    .join(' ')}`

/**
 * Runs `open` and holds every frame of the page it opens to the last one:
 * the panel there at its place and height, and every result there at its
 * place. The disclosure's fade draws the panel 2 px high as it starts
 * (`aleph-expand`), which `shift` holds apart from where it is laid out.
 */
async function opensWhole(page: Page, search: Search, way: string, open: () => Promise<void>) {
  await startFrames(page, search, 1500)
  await open()
  const frames = await page.evaluate(() => window.searchFrames)
  const seen = `${search.title}, ${way}\n${frames.slice(0, 12).map(line).join('\n')}\nlast ${frames.length === 0 ? '' : line(present(frames[frames.length - 1]))}`
  expect(frames.length, seen).toBeGreaterThan(10)
  const last = present(frames[frames.length - 1])
  const panel = present(last.panel)
  expect(Object.keys(last.results).sort(), seen).toEqual([...search.results].sort())
  for (const f of frames) {
    expect(f.panel, seen).not.toBeNull()
    expect(Math.abs(present(f.panel).height - panel.height), `the panel's height\n${seen}`).toBeLessThan(0.5)
    expect(Math.abs(present(f.panel).top - panel.top), `the panel's place\n${seen}`).toBeLessThan(0.5)
    expect(Math.abs(present(f.panel).shift), `the panel's transform\n${seen}`).toBeLessThanOrEqual(2)
    expect(Object.keys(f.results).sort(), seen).toEqual([...search.results].sort())
    for (const [rowId, row] of Object.entries(f.results)) {
      expect(Math.abs(row.top - present(last.results[rowId]).top), `a result's place\n${seen}`).toBeLessThan(0.5)
      expect(Math.abs(row.shift), `a result's transform\n${seen}`).toBeLessThan(0.5)
    }
  }
}

/** A row of the page itself: the sidebar's pins hold rows of the same nodes. */
const pageRow = (page: Page, blockId: string) => page.locator(`.app-main:not(.app-main--side) .outline-item-row[data-row-block-id="${blockId}"]`).first()
const bullet = (page: Page, blockId: string) => pageRow(page, blockId).locator('.outline-item-bullet').first()
const pin = (page: Page, title: string) => page.locator('.sidebar-pin .outline-item-row .sidebar-row-name', { hasText: new RegExp(`^${title}$`) }).first()

/** The Notebook's own page: the section remembers the page last opened in it, whose crumb leads back. */
async function notebook(page: Page) {
  await gotoSection(page, 'Notebook')
  const title = page.locator('.app-main:not(.app-main--side) .hoist-title')
  if ((await title.count()) > 0) await page.locator('.app-main:not(.app-main--side) .breadcrumb-bar .crumb').first().click()
  await expect(title).toHaveCount(0)
  await expect(bullet(page, STRIPES)).toBeVisible()
  await page.waitForTimeout(400)
}

const MODES = [
  { name: 'light', media: { colorScheme: 'light', reducedMotion: 'no-preference' } },
  { name: 'dark', media: { colorScheme: 'dark', reducedMotion: 'no-preference' } },
  { name: 'reduced motion', media: { colorScheme: 'light', reducedMotion: 'reduce' } },
] as const

for (const mode of MODES) {
  test(`a search node's page lands whole from its bullet, its pin and a new tab, ${mode.name}`, async () => {
    const ws = await launchWith(SOURCE)
    const { page } = ws
    try {
      await page.emulateMedia(mode.media)
      for (const search of SEARCHES) {
        await notebook(page)
        await opensWhole(page, search, 'its bullet', () => bullet(page, search.blockId).dblclick())
      }
      for (const search of SEARCHES) {
        await notebook(page)
        await opensWhole(page, search, 'its pin', () => pin(page, search.title).click())
      }
      // From one search node's page straight to another's.
      for (const search of SEARCHES) {
        await opensWhole(page, search, "its pin, from another search's page", () => pin(page, search.title).click())
      }
      for (const search of SEARCHES) {
        await notebook(page)
        await pageRow(page, search.blockId).locator('.block-editor-input').click({ button: 'right' })
        const inNewTab = page.locator('.block-context-menu-item', { hasText: 'Open in new tab' })
        await opensWhole(page, search, 'a new tab', () => inNewTab.click())
        const tab = page.locator('.titlebar-tab.is-active')
        await tab.hover()
        await tab.locator('.titlebar-tab-close').click()
        await expect(page.locator('.titlebar-tabs')).toHaveCount(0)
      }
    } finally {
      await ws.close()
    }
  })
}

/**
 * A return reads its page anew only once what the last visit read ahead or
 * ran has been let go (2 s), so each return below waits past it.
 */
const LET_GO_MS = 2500

const tab = (page: Page, title: string) => page.locator('.titlebar-tab', { has: page.locator('.titlebar-tab-title', { hasText: new RegExp(`^${title}$`) }) })

/** Shows the tab titled `title`, and waits until a return to another reads anew. */
async function leaveFor(page: Page, title: string) {
  await tab(page, title).click()
  await expect(tab(page, title)).toHaveClass(/is-active/)
  await page.waitForTimeout(LET_GO_MS)
}

async function openTab(page: Page, search: Search) {
  await pageRow(page, search.blockId).locator('.block-editor-input').click({ button: 'right' })
  await page.locator('.block-context-menu-item', { hasText: 'Open in new tab' }).click()
  await expect(tab(page, search.title)).toHaveClass(/is-active/)
}

for (const mode of MODES) {
  test(`a search node's page is whole from its first frame on a tab switch, ${mode.name}`, async () => {
    const ws = await launchWith(SOURCE)
    const { page } = ws
    try {
      await page.emulateMedia(mode.media)
      await notebook(page)
      for (const search of SEARCHES) {
        await openTab(page, search)
        await leaveFor(page, 'Notebook')
      }
      for (const search of SEARCHES) {
        await opensWhole(page, search, 'its tab', () => tab(page, search.title).click())
        await leaveFor(page, 'Notebook')
      }
      // From one search node's tab straight to another's, by the keys: each
      // new tab opened beside the Notebook, so they stand Kinds then Stripes.
      await leaveFor(page, stripes.title)
      await opensWhole(page, kinds, "the tab before, from another search's", () => page.keyboard.press('Control+Shift+Tab'))
      await page.waitForTimeout(LET_GO_MS)
      await opensWhole(page, stripes, "the next tab, from another search's", () => page.keyboard.press('Control+Tab'))
    } finally {
      await ws.close()
    }
  })

  test(`a search node's page is whole from its first frame on Back and Forward, ${mode.name}`, async () => {
    const ws = await launchWith(SOURCE)
    const { page } = ws
    try {
      await page.emulateMedia(mode.media)
      for (const search of SEARCHES) {
        await notebook(page)
        await bullet(page, search.blockId).dblclick()
        await page.waitForTimeout(400)
        await page.locator('.app-main:not(.app-main--side) .breadcrumb-bar .crumb').first().click()
        await page.waitForTimeout(LET_GO_MS)
        await opensWhole(page, search, 'Back', () => page.keyboard.press('ControlOrMeta+['))
        await page.keyboard.press('ControlOrMeta+[')
        await page.waitForTimeout(LET_GO_MS)
        await opensWhole(page, search, 'Forward', () => page.keyboard.press('ControlOrMeta+]'))
      }
      // From one search node's page to another's and back.
      await pin(page, stripes.title).click()
      await page.waitForTimeout(400)
      await pin(page, kinds.title).click()
      await page.waitForTimeout(LET_GO_MS)
      await opensWhole(page, stripes, "Back, from another search's page", () => page.keyboard.press('ControlOrMeta+['))
      await page.waitForTimeout(LET_GO_MS)
      await opensWhole(page, kinds, "Forward, from another search's page", () => page.keyboard.press('ControlOrMeta+]'))
    } finally {
      await ws.close()
    }
  })
}

/**
 * A panel read later than the page waits for it (100 ms). The new tab's title
 * reads the page's node too, and its answer lets go of the copy read ahead, so
 * the page was switched to before it had its node: no panel, or an empty one
 * that grew, for 1 run in 48 of the case above on a loaded Mac (backlog
 * #2077). The switch now waits for the node and the panel.
 */
test("a new tab's page is whole when its panel is read past the page's wait", async () => {
  const ws = await launchWith(SOURCE)
  const { page } = ws
  try {
    await notebook(page)
    await tapInvokes(ws.app, 'late', { delay: { channels: ['get_property_definitions', 'get_bare_keys'], ms: 200 } })
    await pageRow(page, kinds.blockId).locator('.block-editor-input').click({ button: 'right' })
    const inNewTab = page.locator('.block-context-menu-item', { hasText: 'Open in new tab' })
    await opensWhole(page, kinds, 'a new tab, its panel read late', () => inNewTab.click())
  } finally {
    await ws.close()
  }
})
