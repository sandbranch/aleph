// The Map's search list and a world place's card leave over `quick`, in place
// (design-system D29, motion rule 4; U4 drift 8).
//
// A leaving overlay plays its fade in a copy inside a closed shadow root under
// <body> (lib/overlay-motion.ts). The search's list is `position: absolute`
// under its field, the world card rides a MapLibre marker moved by a
// transform, and Places here is absolute with a `translate`: a copy of any of
// them is pinned at the box the overlay was drawn in. Every painted frame is
// read just before paint, from a little before the gesture to after the
// copy's fade, and each copy's box (its leave's transform taken out) must
// match the live overlay's last box within 0.5 px. A fixed overlay, the row
// menu, keeps its copy where it sat.

import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test, type Page } from '@playwright/test'
import { gotoSection, launchWith } from './workspace.js'
import { present } from '@aleph/shared'
import { drawer as bareDrawer, madeAt } from '../test-support/org-headings.js'

const { drawer } = madeAt('[2026-11-01 Sun 09:00]')
const PORTUGAL = 'ab000000-0000-4000-a000-000900000001'
const PORTO = 'ab000000-0000-4000-a000-000900000002'
const CASA = 'ab000000-0000-4000-a000-000900000003'
const KITCHEN = 'ab000000-0000-4000-a000-000900000004'
const WITHIN = 'a1000000-0000-4000-a000-000900000077'
const PLACES = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Coffee at Casa
${drawer('ab000000-0000-4000-a000-000900000011', `:MADE_AT: [[id:${CASA}]]\n`)}*** Lunch at Casa
${drawer('ab000000-0000-4000-a000-000900000012', `:MADE_AT: [[id:${CASA}]]\n`)}** Library
${drawer('00000000-0000-0000-0000-000000000002')}*** Portugal  :place:
${drawer(PORTUGAL, ':GEO: 39.66,-8.13\n:RADIUS: 500000\n')}*** Porto  :place:
${drawer(PORTO, `:GEO: 41.15,-8.61\n:RADIUS: 10000\n:within: [[id:${PORTUGAL}][Portugal]]\n`)}*** Casa  :place:
${drawer(CASA, `:GEO: 41.1652,-8.6106\n:RADIUS: 150\n:within: [[id:${PORTO}][Porto]]\n`)}*** Kitchen  :place:
${drawer(KITCHEN, `:GEO: 41.1652,-8.6106\n:RADIUS: 150\n:within: [[id:${PORTO}][Porto]]\n`)}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** within
${drawer(WITHIN, ':TYPE: node\n:MULTI: false\n:PART_OF: t\n:ALEPH_ROLE: place-within\n')}`

const ROWS = `* Root
${bareDrawer('00000000-0000-0000-0000-000000000001')}** Home
${bareDrawer('00000000-0000-0000-0000-000000000008')}*** Alpha one
*** Bravo two
`

/** The length of `--motion-quick`, which every leave takes. */
const QUICK_MS = 120
/** How far a copy's box may sit from the overlay's last box. */
const BOX_PX = 0.5

interface Box {
  left: number
  top: number
  width: number
  height: number
}

interface Copy {
  /** The copy's box with its leave's transform taken out. */
  box: Box
  opacity: number
  transform: string
  anims: Array<{ name: string; duration: number }>
}

interface Frame {
  /** Milliseconds from the gesture; negative before it. */
  t: number
  live: Box | null
  copies: Copy[]
}

declare global {
  interface Window {
    /** Every shadow root made since `keepRoots`: the leaving copies play in one of them. */
    mapLeaveRoots?: ShadowRoot[]
    /** The frames `startFrames` is reading. */
    mapLeaveFrames?: Promise<{ pressAt: number; frames: Array<Omit<Frame, 't'> & { at: number }> }>
  }
}

/** Keeps every shadow root made from now on. Runs before any overlay leaves, so the copies' layer is among them. */
async function keepRoots(page: Page): Promise<void> {
  await page.evaluate(() => {
    if (window.mapLeaveRoots !== undefined) return
    const roots: ShadowRoot[] = []
    window.mapLeaveRoots = roots
    const attach = Element.prototype.attachShadow
    Element.prototype.attachShadow = function (init) {
      const root = attach.call(this, init)
      roots.push(root)
      return root
    }
  })
}

/**
 * Reads every painted frame for `ms`, just before paint: the live overlay's
 * box, and each leaving copy of it. A 1 px probe changes width on every
 * animation frame, and a ResizeObserver made last reads the page when it sees
 * the change. Times count from the next `gesture` event, noted by a capture
 * listener.
 */
async function startFrames(page: Page, selector: string, gesture: 'click' | 'keydown', ms = 600): Promise<void> {
  await page.evaluate(
    ([selector, gesture, ms]) => {
      window.mapLeaveFrames = new Promise((resolve) => {
        const frames: Array<Omit<Frame, 't'> & { at: number }> = []
        let pressAt = Infinity
        document.addEventListener(
          gesture,
          () => {
            pressAt = performance.now()
          },
          { capture: true, once: true },
        )
        // The box `el` is laid out in, its own transform (the leave's scale
        // and drop, about its transform-origin) taken out.
        const untransformed = (el: HTMLElement): Box => {
          const r = el.getBoundingClientRect()
          const cs = getComputedStyle(el)
          const m = new DOMMatrixReadOnly(cs.transform === 'none' ? undefined : cs.transform)
          const [ox = 0, oy = 0] = cs.transformOrigin.split(' ').map(parseFloat)
          return {
            left: r.left - m.e - ox * (1 - m.a),
            top: r.top - m.f - oy * (1 - m.d),
            width: r.width / m.a,
            height: r.height / m.d,
          }
        }
        const start = performance.now()
        const probe = document.createElement('div')
        probe.style.cssText = 'position:fixed;left:-50px;top:0;width:1px;height:1px;pointer-events:none'
        document.body.appendChild(probe)
        const ro = new ResizeObserver(() => {
          const now = performance.now()
          const live = document.querySelector<HTMLElement>(selector)
          const copies: Copy[] = []
          for (const root of window.mapLeaveRoots ?? []) {
            if (!(root.host as HTMLElement).inert) continue
            for (const child of root.children) {
              if (!(child instanceof HTMLElement) || !child.matches(selector)) continue
              const cs = getComputedStyle(child)
              copies.push({
                box: untransformed(child),
                opacity: Number(cs.opacity),
                transform: cs.transform,
                anims: child.getAnimations().map((a) => ({
                  name: a instanceof CSSAnimation ? a.animationName : '',
                  duration: Number(a.effect?.getTiming().duration ?? 0),
                })),
              })
            }
          }
          frames.push({ at: now, live: live === null ? null : untransformed(live), copies })
          if (now - start > ms) {
            ro.disconnect()
            probe.remove()
            resolve({ pressAt, frames })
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
    [selector, gesture, ms] as const,
  )
  // A few frames of the overlay in place before the gesture.
  await page.waitForTimeout(80)
}

async function readFrames(page: Page): Promise<Frame[]> {
  const read = await page.evaluate(() => window.mapLeaveFrames)
  if (read === undefined) throw new Error('no frames were read')
  return read.frames.map(({ at, ...rest }) => ({ t: at - read.pressAt, ...rest }))
}

/**
 * The overlay left by a copy that plays `aleph-leave` over `quick`, at the box
 * the live overlay was last drawn in, and gone once its fade has ended.
 * Under reduced motion the leave is the fade alone.
 */
function expectLeftInPlace(frames: Frame[], reduced = false): void {
  const brief = (b: Box | undefined) => (b === undefined ? null : [b.left, b.top, b.width, b.height].map((n) => Math.round(n * 100) / 100))
  const detail = JSON.stringify(frames.map((f) => [Math.round(f.t), brief(f.live ?? undefined), f.copies.map((c) => [brief(c.box), c.opacity, c.anims])]))
  const lastLive = [...frames].reverse().find((f) => f.live !== null)?.live ?? null
  expect(lastLive, `the live overlay was never seen: ${detail}`).not.toBeNull()
  const withCopy = frames.filter((f) => f.copies.length > 0)
  expect(withCopy.length, `no leaving copy: ${detail}`).toBeGreaterThan(0)
  const first = present(withCopy[0])
  // The copy takes the live overlay's place in the frame it goes.
  expect(frames.find((f) => f.t >= 0 && f.live === null)?.copies.length, detail).toBe(1)
  for (const f of withCopy) {
    const copy = present(f.copies[0])
    expect(
      copy.anims.map((a) => [a.name, a.duration]),
      detail,
    ).toEqual([['aleph-leave', QUICK_MS]])
    if (reduced) expect(copy.transform, detail).toBe('none')
    if (lastLive === null) continue
    for (const side of ['left', 'top', 'width', 'height'] as const) {
      expect(Math.abs(copy.box[side] - lastLive[side]), `${side} at ${Math.round(f.t)} ms: ${detail}`).toBeLessThanOrEqual(BOX_PX)
    }
  }
  // It fades, and is gone once the fade has ended.
  expect(
    withCopy.some((f) => present(f.copies[0]).opacity < 0.9),
    detail,
  ).toBe(true)
  for (const f of frames.filter((f) => f.t > first.t + QUICK_MS + 150)) expect(f.copies, detail).toHaveLength(0)
}

/** Waits until the map has drawn every piece it asked for. */
async function settled(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const map = document.querySelector<HTMLElement & { __map?: { loaded(): boolean; areTilesLoaded(): boolean } }>('.map-canvas')?.__map
      return map !== undefined && map.loaded() && map.areTilesLoaded()
    },
    undefined,
    { timeout: 20_000 },
  )
  await page.waitForTimeout(300)
}

async function server(answer: () => unknown): Promise<{ url: string; close: () => Promise<void> }> {
  const s: Server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(answer()))
  })
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`,
    close: () =>
      new Promise((resolve) =>
        s.close(() => {
          resolve()
        }),
      ),
  }
}

/** The app on the Map with its question answered (offline), the copies' roots kept, and the stand-ins for Photon and Nominatim. */
async function openMap(reduced: boolean) {
  const photon = await server(() => ({
    features: [
      {
        geometry: { coordinates: [-8.6146, 41.1457] },
        properties: { name: 'Clock tower', type: 'house', osm_key: 'tourism', osm_value: 'attraction', city: 'Porto', country: 'Portugal' },
      },
    ],
  }))
  const places = await server(() => ({ lat: '41.1462', lon: '-8.6141', address: { neighbourhood: 'Riverside', city: 'Porto', country: 'Portugal' } }))
  const ws = await launchWith(PLACES, { env: { ALEPH_MAP_URL: 'http://127.0.0.1:9', ALEPH_PHOTON_URL: photon.url, ALEPH_PLACES_URL: places.url } })
  const { page } = ws
  if (reduced) await page.emulateMedia({ reducedMotion: 'reduce' })
  await keepRoots(page)
  await gotoSection(page, 'Map')
  await settled(page)
  await page.locator('.map-ask').getByRole('button', { name: 'Keep it offline' }).click()
  await page.waitForTimeout(400)
  return {
    page,
    close: async () => {
      await ws.close()
      await photon.close()
      await places.close()
    },
  }
}

const LIST = '.map-search-results'
const CARD = '.map-world-card'

for (const reduced of [false, true]) {
  const motion = reduced ? ' (reduced motion)' : ''

  test(`the search's list leaves in place over quick on Escape and on Enter${motion}`, async () => {
    const app = await openMap(reduced)
    try {
      const { page } = app
      const search = page.getByRole('searchbox', { name: 'Search places' })
      const results = page.getByRole('listbox', { name: 'Places' })

      // Escape closes the list; the field keeps its words.
      await search.click()
      await search.pressSequentially('Po', { delay: 60 })
      await expect(results.getByRole('option').first()).toBeVisible()
      await page.waitForTimeout(400)
      await startFrames(page, LIST, 'keydown')
      await page.keyboard.press('Escape')
      await expect(results).toHaveCount(0)
      expectLeftInPlace(await readFrames(page), reduced)

      // Enter on a place picks it.
      await search.fill('')
      await search.pressSequentially('Ca', { delay: 60 })
      await expect(results.getByRole('option')).toHaveText([/^Casa/])
      await page.waitForTimeout(400)
      await startFrames(page, LIST, 'keydown')
      await page.keyboard.press('Enter')
      await expect(page.locator(`.map-view [data-place="${CASA}"]`)).toHaveAttribute('data-selected', 'true')
      expectLeftInPlace(await readFrames(page), reduced)
    } finally {
      await app.close()
    }
  })

  test(`a world place: the list leaves in place as its card comes, and the card leaves in place on Add to my places${motion}`, async () => {
    const app = await openMap(reduced)
    try {
      const { page } = app
      const search = page.getByRole('searchbox', { name: 'Search places' })
      const results = page.getByRole('listbox', { name: 'Places' })
      await search.fill('Clock')
      await results.getByRole('button', { name: 'Search the world' }).click()
      await expect(results.getByRole('option')).toHaveText([/^Clock tower/])
      await page.waitForTimeout(400)

      // A world result opens: the list leaves as the card arrives.
      await startFrames(page, LIST, 'click')
      await results.getByRole('option').click()
      const card = page.getByRole('group', { name: 'Clock tower' })
      await expect(card).toBeVisible()
      expectLeftInPlace(await readFrames(page), reduced)

      // Add to my places: the card leaves where it stood over its mark.
      await page.waitForTimeout(600)
      // The card goes once the place is added, about a second after the press.
      await startFrames(page, CARD, 'click', 2500)
      await card.getByRole('button', { name: 'Add to my places' }).click()
      await expect(card).toHaveCount(0)
      expectLeftInPlace(await readFrames(page), reduced)
    } finally {
      await app.close()
    }
  })
}

test("Places here's copy holds the box the list was drawn in", async () => {
  const app = await openMap(false)
  try {
    const { page } = app
    const group = page.locator(`.map-view [data-group="${CASA}"]`)
    // The first click moves in to where the group splits; Casa and Kitchen share one point and stay a group.
    await group.click()
    await settled(page)
    await page.waitForFunction(() => document.querySelector('.map-view .map-marker')?.getAnimations().length === 0)
    await page.waitForTimeout(200)
    await group.click()
    const here = page.getByRole('menu', { name: 'Places here' })
    await expect(here.getByRole('menuitem')).toHaveCount(2)
    await page.waitForTimeout(400)
    await startFrames(page, '.map-places-here', 'keydown')
    await page.keyboard.press('Escape')
    await expect(here).toHaveCount(0)
    expectLeftInPlace(await readFrames(page))
  } finally {
    await app.close()
  }
})

test("a fixed overlay's copy, the row menu's, stays where the menu sat", async () => {
  const ws = await launchWith(ROWS)
  try {
    const { page } = ws
    await keepRoots(page)
    await gotoSection(page, 'Notebook')
    await page.locator('.block-editor-input', { hasText: 'Bravo two' }).first().click({ button: 'right' })
    const menu = page.locator('.block-context-menu')
    await expect(menu).toBeVisible()
    await page.waitForTimeout(400)
    await startFrames(page, '.block-context-menu', 'keydown')
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    expectLeftInPlace(await readFrames(page))
  } finally {
    await ws.close()
  }
})
