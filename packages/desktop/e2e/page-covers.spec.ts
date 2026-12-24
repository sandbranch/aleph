// A page's cover (docs/plans/page-icons-and-covers.md, part 3; backlog #94):
// a picture chosen with Add cover's file chooser, or an image dropped on the
// title or the band, copied into `assets/` and kept in the file as
// `:COVER:`. It draws as a band above the title, across the main column
// from the sidebar's edge to the window's; Change cover and Remove under the
// pointer, and the palette's entries, change it or take it away, each one
// undo step. A file that is not a picture is refused with a toast.
// Reposition (part 3b) drags the picture up or down in its band, or moves it
// with the arrow keys; Save position keeps its place, out of the file, in
// the index and `.aleph/cover-positions.json`, and Cancel, Esc or a press
// outside put it back at once.

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from 'playwright'
import { gotoSection, launchWith, type Workspace, workspaceText } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

// Hex ids: the folder's `.aleph/` copies keep a block's only when it is a UUID.
const TRIP = 'cb000000-0000-4000-a000-000000000001'
const TENT = 'cb000000-0000-4000-a000-000000000002'

const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Trip plans
${drawer(TRIP)}**** Pack the tent
${drawer(TENT)}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}`

const main = (page: Page): Locator => page.locator('.app-main:not(.app-main--side)')
const mainRow = (page: Page, id: string): Locator => main(page).locator(`.outline-item-row[data-row-block-id="${id}"]`).first()
const band = (page: Page): Locator => main(page).locator('.page-cover')
const picture = (page: Page): Locator => band(page).locator('.page-cover-picture').last()

/** The opacity of the title bar's frosted band (`.main-titlebar::before`): the bar is clear while nothing is under it. */
const barBand = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const bar = document.querySelector('.main-titlebar')
    return bar === null ? '' : getComputedStyle(bar, '::before').opacity
  })

const drawerOf = (ws: Workspace, blockId: string): string => {
  const text = workspaceText(ws.dir)
  const at = text.indexOf(`:ID: ${blockId}`)
  return at === -1 ? '' : text.slice(at, text.indexOf(':END:', at))
}

/** A picture's bytes, base64: a gradient from `from` to `to`, drawn in the page. */
const gradient = (page: Page, from: string, to: string): Promise<string> =>
  page.evaluate(
    ({ a, b }) => {
      const canvas = document.createElement('canvas')
      canvas.width = 640
      canvas.height = 360
      const g = canvas.getContext('2d')
      if (g === null) throw new Error('no 2d context')
      const fill = g.createLinearGradient(0, 0, 640, 360)
      fill.addColorStop(0, a)
      fill.addColorStop(1, b)
      g.fillStyle = fill
      g.fillRect(0, 0, 640, 360)
      return canvas.toDataURL('image/png').slice('data:image/png;base64,'.length)
    },
    { a: from, b: to },
  )

/** The file chooser answers with `files` from now on. */
const chooserAnswers = (ws: Workspace, files: string[]) =>
  ws.app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = async () => ({ canceled: picked.length === 0, filePaths: picked })
  }, files)

/** Drops one file, `name` with `b64`'s bytes as `type`, on `target`'s middle: dragover, then drop. */
async function dropOn(page: Page, target: Locator, name: string, type: string, b64: string): Promise<void> {
  const box = await target.boundingBox()
  if (box === null) throw new Error('no box to drop on')
  await page.evaluate(
    async ({ b64, name, type, x, y }) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      const dt = new DataTransfer()
      dt.items.add(new File([bytes], name, { type }))
      const at = document.elementFromPoint(x, y)
      if (at === null) throw new Error('nothing under the drop')
      const fire = (kind: string) => at.dispatchEvent(new DragEvent(kind, { dataTransfer: dt, bubbles: true, cancelable: true, clientX: x, clientY: y }))
      fire('dragover')
      await new Promise((r) => {
        requestAnimationFrame(() => {
          r(null)
        })
      })
      fire('drop')
    },
    { b64, name, type, x: box.x + box.width / 2, y: box.y + box.height / 2 },
  )
}

/** The folders of pictures the tests made, removed after each test. */
const madePictures: string[] = []

/** A folder for a test's pictures in the system's temp folder. */
function picturesFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), 'aleph-covers-'))
  madePictures.push(folder)
  return folder
}

test.afterEach(() => {
  for (const folder of madePictures.splice(0)) rmSync(folder, { recursive: true, force: true })
})

async function openPage(page: Page, id: string, title: string): Promise<void> {
  await mainRow(page, id).locator('.outline-item-bullet').first().dblclick()
  await expect(main(page).locator('.hoist-title')).toHaveText([title])
}

test('a cover from the file chooser opens above the title across the main column, changes, and leaves with Remove, each one undo step', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    const pictures = picturesFolder()
    const dawn = join(pictures, 'dawn.png')
    const ridge = join(pictures, 'ridge.png')
    writeFileSync(dawn, Buffer.from(await gradient(page, '#f4a259', '#5b8e7d'), 'base64'))
    writeFileSync(ridge, Buffer.from(await gradient(page, '#3d5a80', '#e0fbfc'), 'base64'))

    await gotoSection(page, 'Notebook')
    await openPage(page, TRIP, 'Trip plans')
    await expect(band(page)).toHaveCount(0)
    // With none, the page's path starts where a page's first line always does: the pane's inset and the column's.
    const crumbsAt = () =>
      page.evaluate(() => {
        const scroller = document.querySelector<HTMLElement>('.app-main:not(.app-main--side)')
        const crumbs = scroller?.querySelector('.breadcrumb-bar')
        if (!scroller || !crumbs) throw new Error('no path')
        return crumbs.getBoundingClientRect().top - scroller.getBoundingClientRect().top - parseFloat(getComputedStyle(scroller).paddingTop)
      })
    const bare = await crumbsAt()
    // Its empty place pulls up to the title bar's edge and takes the same room again: what follows sits where it always did.
    const place = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('.app-main:not(.app-main--side)')
      const at = scroller?.querySelector('.page-cover-place')
      const bar = document.querySelector('.main-titlebar')
      if (!scroller || !at || !bar) throw new Error('no place')
      const top = scroller.getBoundingClientRect().top + scroller.clientTop
      const barBottom = parseFloat(getComputedStyle(bar, '::before').height)
      const box = at.getBoundingClientRect()
      return { top: box.top - top, barBottom, height: box.height, room: parseFloat(getComputedStyle(scroller).paddingTop) + 16 - barBottom }
    })
    expect(place.barBottom).toBeGreaterThan(20)
    expect(Math.abs(place.top - place.barBottom)).toBeLessThan(1)
    expect(place.height).toBeCloseTo(place.room, 0)
    await chooserAnswers(ws, [dawn])
    await main(page).locator('.hoist-title-wrapper').hover()
    await main(page).locator('.page-add-cover').click()

    // The band, its picture decoded and shown, the file's drawer holding it.
    await expect(picture(page)).toHaveAttribute('src', /assets\/dawn\.png$/)
    await expect.poll(() => picture(page).evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(640)
    await expect(picture(page)).toHaveCSS('opacity', '1')
    await expect.poll(() => drawerOf(ws, TRIP)).toContain(':COVER: [[file:assets/dawn.png]]')
    await expect(main(page).locator('.page-add-cover')).toHaveCount(0)

    // Flush against the title bar's bottom edge, never under it, 30% of the
    // window's height within 120 and 280 px, from the sidebar's edge to the
    // main column's right edge; the page's path under it, directly above the
    // title.
    const geometry = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('.app-main:not(.app-main--side)')
      const cover = scroller?.querySelector('.page-cover')
      const crumbs = scroller?.querySelector('.breadcrumb-bar')
      const title = scroller?.querySelector('.hoist-title-wrapper')
      const sidebar = document.querySelector('.sidebar')
      const bar = document.querySelector('.main-titlebar')
      if (!scroller || !cover || !crumbs || !title || !bar) throw new Error('no band, path, title or bar')
      const b = cover.getBoundingClientRect()
      const s = scroller.getBoundingClientRect()
      const c = crumbs.getBoundingClientRect()
      return {
        top: b.top - (s.top + scroller.clientTop),
        barBottom: parseFloat(getComputedStyle(bar, '::before').height),
        scrolled: scroller.scrollTop,
        left: b.left,
        right: b.right,
        height: b.height,
        bottom: b.bottom,
        crumbsTop: c.top,
        crumbsBottom: c.bottom,
        titleTop: title.getBoundingClientRect().top,
        sidebarRight: sidebar?.getBoundingClientRect().right ?? s.left,
        mainRight: s.left + scroller.clientLeft + scroller.clientWidth,
        windowHeight: window.innerHeight,
      }
    })
    expect(geometry.scrolled).toBe(0)
    expect(Math.abs(geometry.top - geometry.barBottom)).toBeLessThan(1)
    expect(geometry.height).toBeCloseTo(Math.min(280, Math.max(120, geometry.windowHeight * 0.3)), 0)
    expect(geometry.bottom).toBeLessThanOrEqual(geometry.crumbsTop)
    expect(geometry.crumbsBottom).toBeLessThanOrEqual(geometry.titleTop)
    expect(geometry.titleTop - geometry.crumbsBottom).toBeLessThan(24)
    expect(Math.abs(geometry.left - geometry.sidebarRight)).toBeLessThan(2)
    expect(Math.abs(geometry.right - geometry.mainRight)).toBeLessThan(1)
    // Nothing is under the title bar at rest: it stays clear.
    expect(await barBand(page)).toBe('0')
    await page.mouse.move(10, 880)
    await expect(band(page).locator('.page-cover-tools')).toHaveCSS('opacity', '0')
    await page.screenshot({ path: 'test-results/page-covers-band.png' })

    // Change cover, under the pointer: the chooser again.
    await chooserAnswers(ws, [ridge])
    await band(page).hover()
    await expect(band(page).locator('.page-cover-tools')).toHaveCSS('opacity', '1')
    await band(page).getByRole('button', { name: 'Change cover' }).click()
    await expect(picture(page)).toHaveAttribute('src', /assets\/ridge\.png$/)
    await expect.poll(() => drawerOf(ws, TRIP)).toContain(':COVER: [[file:assets/ridge.png]]')

    // Remove: the band closes and the drawer forgets it.
    await band(page).hover()
    await band(page).getByRole('button', { name: 'Remove' }).click()
    await expect(band(page)).toHaveCount(0)
    await expect.poll(crumbsAt).toBeCloseTo(bare, 0)
    await expect.poll(() => drawerOf(ws, TRIP)).not.toContain(':COVER:')

    // Undo brings each back in turn; redo takes them forward again.
    await page.mouse.click(1200, 880)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(picture(page)).toHaveAttribute('src', /assets\/ridge\.png$/)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(picture(page)).toHaveAttribute('src', /assets\/dawn\.png$/)
    await expect.poll(() => drawerOf(ws, TRIP)).toContain(':COVER: [[file:assets/dawn.png]]')
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(band(page)).toHaveCount(0)
    await expect.poll(() => drawerOf(ws, TRIP)).not.toContain(':COVER:')

    // A page under it has none of its own.
    await page.keyboard.press('ControlOrMeta+z')
    await expect(band(page)).toHaveCount(1)
    await openPage(page, TENT, 'Pack the tent')
    await expect(band(page)).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

test('an image dropped on the title sets the cover and one on the band replaces it; a file that is not a picture is refused; the palette offers Add cover…', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await openPage(page, TRIP, 'Trip plans')

    // On the title: the title takes the drop's box, and the picture becomes the cover.
    await dropOn(page, main(page).locator('.hoist-title'), 'lake.png', 'image/png', await gradient(page, '#264653', '#2a9d8f'))
    await expect(picture(page)).toHaveAttribute('src', /assets\/lake\.png$/)
    await expect.poll(() => drawerOf(ws, TRIP)).toContain(':COVER: [[file:assets/lake.png]]')
    // No row was made of it.
    await expect(main(page).locator('.outline-item-row .file-chip, .outline-item-row img')).toHaveCount(0)

    // On the band: it replaces the cover.
    await dropOn(page, band(page), 'dunes.png', 'image/png', await gradient(page, '#e9c46a', '#e76f51'))
    await expect(picture(page)).toHaveAttribute('src', /assets\/dunes\.png$/)
    await expect.poll(() => drawerOf(ws, TRIP)).toContain(':COVER: [[file:assets/dunes.png]]')

    // A text file: refused, with the reason, and the cover kept.
    await dropOn(page, main(page).locator('.hoist-title'), 'notes.txt', 'text/plain', btoa('a list'))
    await expect(page.locator('.toast').first()).toHaveText('That file isn’t a picture, so it can’t be a cover.')
    await expect.poll(() => drawerOf(ws, TRIP)).toContain(':COVER: [[file:assets/dunes.png]]')

    // The palette: Remove cover, then Add cover… with the chooser.
    await page.mouse.click(1200, 880)
    await page.keyboard.press('ControlOrMeta+k')
    await page.keyboard.type('Remove cover')
    await page.getByRole('dialog', { name: 'Actions' }).locator('.palette-item', { hasText: 'Remove cover' }).first().click()
    await expect(band(page)).toHaveCount(0)
    const pictures = picturesFolder()
    const dawn = join(pictures, 'dawn.png')
    writeFileSync(dawn, Buffer.from(await gradient(page, '#f4a259', '#5b8e7d'), 'base64'))
    await chooserAnswers(ws, [dawn])
    await page.keyboard.press('ControlOrMeta+k')
    await page.keyboard.type('Add cover')
    await page.getByRole('dialog', { name: 'Actions' }).locator('.palette-item', { hasText: 'Add cover…' }).first().click()
    await expect(picture(page)).toHaveAttribute('src', /assets\/dawn\.png$/)
  } finally {
    await ws.close()
  }
})

/** The picture's place in its band, as its `object-position` draws it: percent down. */
const shownAt = (page: Page): Promise<number> => picture(page).evaluate((img) => parseFloat(getComputedStyle(img).objectPosition.split(' ')[1] ?? ''))

/** The place a drag of `dy` pixels from `from` leaves, as the band crops the picture now: it follows the pointer. */
const afterDrag = (page: Page, from: number, dy: number): Promise<number> =>
  picture(page).evaluate(
    (img, { from, dy }) => {
      const pic = img as HTMLImageElement
      const box = pic.getBoundingClientRect()
      const scale = Math.max(box.width / pic.naturalWidth, box.height / pic.naturalHeight)
      const overflow = pic.naturalHeight * scale - box.height
      return Math.round(Math.min(100, Math.max(0, from - (dy / overflow) * 100)) * 10) / 10
    },
    { from, dy },
  )

/** A drag of `dy` pixels on the band's middle, the pointer held throughout. */
async function dragBand(page: Page, dy: number): Promise<void> {
  const box = await band(page).boundingBox()
  if (box === null) throw new Error('no band to drag')
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y + dy, { steps: 6 })
  await page.mouse.up()
}

test('Reposition drags the picture and Save position keeps its place across a relaunch; Cancel, Esc and a press outside put it back', async () => {
  const ws = await launchWith(ORG)
  let page = ws.page
  try {
    const pictures = picturesFolder()
    const dawn = join(pictures, 'dawn.png')
    writeFileSync(dawn, Buffer.from(await gradient(page, '#f4a259', '#5b8e7d'), 'base64'))
    await gotoSection(page, 'Notebook')
    await openPage(page, TRIP, 'Trip plans')
    await chooserAnswers(ws, [dawn])
    await main(page).locator('.hoist-title-wrapper').hover()
    await main(page).locator('.page-add-cover').click()
    await expect(picture(page)).toHaveCSS('opacity', '1')
    // A new cover shows its centre.
    expect(await shownAt(page)).toBe(50)

    // Reposition: the band takes the drag, its hint at the centre, Save position and Cancel where the tools were.
    const slider = band(page).getByRole('slider', { name: 'Cover position' })
    const reposition = async () => {
      await band(page).hover()
      await band(page).getByRole('button', { name: 'Reposition' }).click()
      await expect(slider).toBeFocused()
    }
    await reposition()
    await expect(band(page).locator('.page-cover-hint')).toHaveText('Drag the picture to reposition it')
    await expect(band(page).getByRole('button', { name: 'Change cover' })).toHaveCount(0)
    await expect(band(page).getByRole('button', { name: 'Save position' })).toBeVisible()

    // Dragged up, the picture follows: more of its bottom shows.
    const up = await afterDrag(page, 50, -60)
    expect(up).toBeGreaterThan(55)
    await dragBand(page, -60)
    expect(await shownAt(page)).toBeCloseTo(up, 0)
    await expect(slider).toHaveAttribute('aria-valuenow', String(up))
    // Esc puts it back at once.
    await page.keyboard.press('Escape')
    expect(await shownAt(page)).toBe(50)
    await expect(slider).toHaveCount(0)
    await expect(band(page).getByRole('button', { name: 'Reposition' })).toHaveCount(1)

    // Cancel does too.
    await reposition()
    await dragBand(page, 40)
    expect(await shownAt(page)).toBeLessThan(50)
    await band(page).getByRole('button', { name: 'Cancel' }).click()
    expect(await shownAt(page)).toBe(50)

    // The arrow keys move it, Shift by ten; Enter saves.
    await reposition()
    await page.keyboard.press('Shift+ArrowUp')
    await page.keyboard.press('Shift+ArrowUp')
    await page.keyboard.press('ArrowDown')
    expect(await shownAt(page)).toBe(69)
    await page.keyboard.press('Enter')
    await expect(slider).toHaveCount(0)
    expect(await shownAt(page)).toBe(69)

    // A drag saved with Save position: kept in the folder's .aleph, out of the file.
    await reposition()
    const down = await afterDrag(page, 69, 50)
    await dragBand(page, 50)
    await band(page).getByRole('button', { name: 'Save position' }).click()
    expect(await shownAt(page)).toBeCloseTo(down, 0)
    const copy = join(ws.dir, '.aleph', 'cover-positions.json')
    await expect
      .poll(() => (existsSync(copy) ? (JSON.parse(readFileSync(copy, 'utf8')) as Record<string, Record<string, number>>)[TRIP]?.['assets/dawn.png'] : null))
      .toBe(down)
    expect(drawerOf(ws, TRIP)).not.toContain(String(down))

    // A press outside the band while it works cancels.
    await reposition()
    await dragBand(page, -80)
    await page.mouse.click(1200, 880)
    await expect(slider).toHaveCount(0)
    expect(await shownAt(page)).toBeCloseTo(down, 0)

    // Kept across a relaunch.
    page = await ws.relaunch()
    await gotoSection(page, 'Notebook')
    if ((await main(page).locator('.hoist-title').count()) === 0) await openPage(page, TRIP, 'Trip plans')
    await expect(picture(page)).toHaveCSS('opacity', '1')
    expect(await shownAt(page)).toBeCloseTo(down, 0)
  } finally {
    await ws.close()
  }
})

test('a past version shows its cover with no tools, and today’s page has them again', async () => {
  const ws = await launchWith(ORG)
  let { page } = ws
  try {
    const dawn = join(picturesFolder(), 'dawn.png')
    writeFileSync(dawn, Buffer.from(await gradient(page, '#f4a259', '#5b8e7d'), 'base64'))
    await gotoSection(page, 'Notebook')
    await openPage(page, TRIP, 'Trip plans')
    await chooserAnswers(ws, [dawn])
    await main(page).locator('.hoist-title-wrapper').hover()
    await main(page).locator('.page-add-cover').click()
    await expect.poll(() => drawerOf(ws, TRIP)).toContain(':COVER: [[file:assets/dawn.png]]')
    await page.waitForTimeout(1_500)
    // The quit commits the version.
    page = await ws.relaunch()
    await expect(main(page).locator('.hoist-title')).toHaveText(['Trip plans'])
    await expect(band(page).locator('.page-cover-tools')).toHaveCount(1)
    await expect(main(page).locator('.page-add-icon')).toHaveCount(1)

    await main(page).locator('.hoist-title').click({ button: 'right' })
    await page.locator('.block-context-menu-item', { hasText: 'History' }).click()
    await expect(page.locator('.history-bar')).toBeVisible()
    // The page is drawn again from the version: once it stands, its cover is there and offers nothing.
    await page.waitForTimeout(500)
    await expect(picture(page)).toBeVisible()
    await expect(band(page).locator('.page-cover-tools')).toHaveCount(0)
    await expect(main(page).locator('[data-cover-drop]')).toHaveCount(0)
    await expect(main(page).locator('.page-add-icon')).toHaveCount(0)

    await page.locator('.history-bar .btn', { hasText: 'Close' }).click()
    await expect(page.locator('.history-bar')).toHaveCount(0)
    await expect(band(page).locator('.page-cover-tools')).toHaveCount(1)
    await expect(main(page).locator('.page-add-icon')).toHaveCount(1)
  } finally {
    await ws.close()
  }
})
