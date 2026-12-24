// A picker opened under a pointer that rests keeps its highlight on the top
// match, and a pointer that really moves highlights the row it reaches (#1846).
// Chromium sends `mouseenter` to a row drawn under a still pointer, and a
// synthetic `mousemove` with the coordinates the pointer already had. The Mac's
// e2e window is hidden, so the pointer there is never over the rows: the spec
// dispatches the events Chromium would send on the second row instead (`mouseover`,
// from which React derives a row's `onMouseEnter`, and the synthetic `mousemove`).

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, launchWith } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

const id = (n: number) => `ps000000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`
const MEET = id(1)
const BEA = id(2)
const GIL = id(3)

const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Kickoff Safira
${drawer(MEET, `:participantes: [[id:${BEA}][Beatriz Lemos]]\n:participantes+: [[id:${GIL}][Gil Moreira]]\n`)}*** Beatriz Lemos
${drawer(BEA)}*** Gil Moreira
${drawer(GIL)}*** a lonely row
${drawer(id(4))}*** another lonely row
${drawer(id(5))}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** participantes
${drawer(id(10), ':TYPE: free\n:VALUES: nodes\n:INVERSE: Reuniões\n')}`

function rowOf(page: Page, title: string) {
  return page.locator('.outline-item-row', { has: page.locator('.block-editor-input, .pill-widget', { hasText: new RegExp(`^${title}$`) }) }).first()
}

test('a picker opened under a resting pointer keeps the top match; a moving pointer highlights a row', async () => {
  const ws = await launchWith(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await rowOf(page, 'Kickoff Safira').click({ button: 'right' })
    const menuItem = page.locator('.block-context-menu-item', { hasText: 'Connect…' })
    // Where the pointer rests: the page's last real move.
    await page.evaluate(() => {
      window.addEventListener(
        'mousemove',
        (e) => {
          Reflect.set(window, '__rest', { x: e.clientX, y: e.clientY })
        },
        true,
      )
    })
    await menuItem.click()
    const rest = JSON.parse(await page.evaluate(() => JSON.stringify(Reflect.get(window, '__rest')))) as { x: number; y: number }
    const rows = page.locator('.picker-item')
    await expect(page.locator('.picker-search')).toBeFocused()
    await expect(rows.nth(1)).toBeVisible()
    await expect(rows.nth(0)).toHaveClass(/is-active/)
    const top = (await rows.nth(0).innerText()).split('\n')[0] ?? ''

    // Chromium's events for a row drawn under a pointer that has not moved.
    const second = rows.nth(1)
    const box = await second.boundingBox()
    if (box === null) throw new Error('second row has no box')
    await second.dispatchEvent('mouseover')
    await second.dispatchEvent('mousemove', { clientX: rest.x, clientY: rest.y })
    await page.waitForTimeout(150)
    await expect(rows.nth(0)).toHaveClass(/is-active/)
    await expect(second).not.toHaveClass(/is-active/)

    // The pointer really moves over the second row: it highlights at once.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.move(box.x + box.width / 2 + 3, box.y + box.height / 2 + 1)
    await expect(second).toHaveClass(/is-active/)
    await expect(rows.nth(0)).not.toHaveClass(/is-active/)

    // And back off the picker, Enter takes the highlighted row.
    await page.mouse.move(0, 0)
    await page.keyboard.press('ArrowUp')
    await expect(rows.nth(0)).toHaveClass(/is-active/)
    await page.keyboard.press('Enter')
    await expect(page.locator('.helper-pane .connect-question')).toContainText(top.trim())
  } finally {
    await ws.close()
  }
})
