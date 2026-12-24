// A field's default and the system variables (FD4, docs/plans/fields.md;
// docs/plans/system-variables.md): a tag typed on a row writes its fields'
// defaults; a Date set by Block created shows the block's own time and
// writes nothing.

import { expect, test } from '@playwright/test'
import { gotoSection, launchOn, type Workspace, workspaceText } from './workspace.js'
import { lineEndKey } from './line-keys.js'
import { elementInk, textInk } from './ink.js'
import { propertyTexts, valueLines } from '../test-support/org-text.js'
import { madeAt } from '../test-support/org-headings.js'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const STAMP = '[2026-10-09 Fri 09:00]'
const { heading } = madeAt(STAMP)
const id = (n: number) => `df000000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`
const ROW = id(1)
const OTHER = id(2)
const STAGE = id(10)
const TODO = id(11)
const DOING = id(12)
const WHEN = id(13)
const NOTE = id(14)
const MADE = id(15)
const AGE = id(17)

const SOURCE =
  heading(1, 'Root', '00000000-0000-0000-0000-000000000001') +
  heading(2, 'Home', '00000000-0000-0000-0000-000000000008') +
  heading(3, 'Write the report', ROW) +
  heading(3, 'Already doing', OTHER, `:estado: [[id:${DOING}][doing]]\n`) +
  heading(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
  heading(3, 'tarefa', id(20)) +
  heading(4, 'Fields', id(21), ':KIND: fields\n') +
  `***** [[ref:${STAGE}][estado]]\n` +
  `***** [[ref:${WHEN}][quando]]\n` +
  `***** [[ref:${NOTE}][nota]]\n` +
  `***** [[ref:${MADE}][criado]]\n` +
  `***** [[ref:${AGE}][idade]]\n` +
  heading(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  heading(3, 'estado', STAGE, `:TYPE: free\n:MULTI: false\n:VALUES: fixed\n:DEFAULT: [[id:${TODO}][to do]]\n`) +
  heading(4, 'Options', id(16), ':KIND: options\n') +
  heading(5, 'to do', TODO) +
  heading(5, 'doing', DOING) +
  heading(3, 'quando', WHEN, ':TYPE: date\n:MULTI: false\n:DEFAULT: today\n') +
  heading(3, 'nota', NOTE, ':TYPE: free\n:MULTI: false\n:DEFAULT: por ver\n') +
  heading(3, 'criado', MADE, ':TYPE: date\n:MULTI: false\n:SET_BY: created\n') +
  heading(3, 'idade', AGE, ':TYPE: number\n:MULTI: false\n')

/** A block's drawer, as the file holds it: a definition's settings, a block's own keys. */
const drawerOf = (ws: Workspace, blockId: string) => {
  const text = workspaceText(ws.dir)
  const at = text.indexOf(`:ID: ${blockId}`)
  return text.slice(at, text.indexOf(':END:', at))
}

/** A block's values as its Properties outline writes them, `property: title` (docs/plans/fields-as-rows.md). */
const valuesOf = (ws: Workspace, blockId: string) => valueLines(workspaceText(ws.dir), blockId)

test("a tag typed on a row writes its fields' defaults, and a Created field shows the block's time", async () => {
  const ws = await launch(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await page.locator('.block-editor-input', { hasText: /^Write the report$/ }).first().click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.type(' #tare', { delay: 40 })
    await expect(page.locator('.mention-autocomplete-item--selected')).toContainText('tarefa')
    await page.keyboard.press('Enter')
    await expect.poll(() => valuesOf(ws, ROW)).toContain(`estado: [[id:${TODO}][to do]]`)
    const values = valuesOf(ws, ROW)
    expect(values).toMatch(/^quando: <\d{4}-\d{2}-\d{2} \w{3}>$/mu)
    // A value is a node, written as its heading.
    expect(values).toContain('nota: por ver\n')
    expect(values).not.toContain('criado:')

    // The row's fields, which the tag opened it onto (#1521): Created reads
    // the block's own time.
    const made = page.locator(`.property-field-system[data-field-property-id="${MADE}"]`)
    await expect(made).toContainText('9 October')
    // Read only, it stands on its name's baseline (the Inbox of 2026-10-27,
    // "the date is too high": 2.33px above it). Read from the pixels.
    const line = page.locator('.property-table-row', { has: made })
    await page.waitForTimeout(300)
    const name = await textInk(page, line.locator('.property-table-key'), 'criad')
    const date = await textInk(page, made, '9')
    expect(Math.abs(name.bottom - date.bottom), `the date ${(name.bottom - date.bottom).toFixed(2)}px above its name's baseline`).toBeLessThanOrEqual(0.75)

    // Undo takes the tag and the values its defaults wrote.
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => valuesOf(ws, ROW)).not.toContain('estado:')
  } finally {
    await ws.close()
  }
})

// TASKS.md, Properties & tags (filed 2026-11-20): a field Aleph sets draws
// its value with a bullet aligned with the other values', and keeps its
// locked look.
test("a system field's value has a bullet where the other values' bullets are, and it does nothing", async () => {
  const TAGGED = id(40)
  const doing = heading(3, 'Already doing', OTHER, `:estado: [[id:${DOING}][doing]]\n`)
  const source = SOURCE.replace(
    doing,
    doing + heading(3, 'Tagged row  :tarefa:', TAGGED, ':nota: por ver\n'),
  )
  const ws = await launch(source)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const row = page.locator(`.outline-item-row[data-row-block-id="${TAGGED}"]`).first()
    await row.locator('.outline-item-bullet').first().click()
    const made = page.locator(`.property-field-system[data-field-property-id="${MADE}"]`)
    const sibling = page.locator(`.property-field-values[data-field-property-id="${NOTE}"]`)
    await expect(made).toContainText('9 October')
    await expect(sibling).toContainText('por ver')
    await page.waitForTimeout(400)
    const mark = made.locator('.outline-item-bullet')
    await expect(mark).toHaveCount(1)
    const other = sibling.locator('.outline-item-bullet').first()
    // Where the text starts: its layout x, since a glyph's side bearing is
    // not the row's.
    const textX = (el: ReturnType<typeof page.locator>) =>
      el.evaluate((root) => {
        const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
          if (inPage(n.textContent).trim() === '') continue
          const range = document.createRange()
          range.selectNodeContents(n)
          return range.getBoundingClientRect().left
        }
        throw new Error('no text')
      })
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t) }, theme)
      await page.waitForTimeout(300)
      const a = await elementInk(page, mark, 0)
      const b = await elementInk(page, other, 0)
      const dx = (a.left + a.right) / 2 - (b.left + b.right) / 2
      const dt = (await textX(made.locator('.property-field-system-time'))) - (await textX(sibling.locator('.block-editor-input').first()))
      // Vertically each bullet reads against its own line's text.
      const bulletY = (await elementInk(page, mark, 0))
      const timeInk = await textInk(page, made, '9')
      const dy = (bulletY.top + bulletY.bottom) / 2 - (timeInk.top + timeInk.bottom) / 2
      console.log(`system field, ${theme}: bullet dx ${dx.toFixed(2)} dy-to-text ${dy.toFixed(2)} text dx ${dt.toFixed(2)}`)
      if (process.env['SHOT_DIR']) await page.screenshot({ path: `${process.env['SHOT_DIR']}/system-field-${theme}.png` })
      expect(Math.abs(dx), `${theme}: bullet x off by ${dx}`).toBeLessThanOrEqual(0.75)
      expect(Math.abs(dt), `${theme}: text x off by ${dt}`).toBeLessThanOrEqual(0.75)
      expect(Math.abs(dy), `${theme}: bullet y off its text by ${dy}`).toBeLessThanOrEqual(0.75)
    }
    await page.evaluate(() => { document.documentElement.removeAttribute('data-theme') })

    // Locked: muted ink, no editing, and the bullet does nothing.
    const time = made.locator('.property-field-system-time')
    expect(await time.evaluate((el) => getComputedStyle(el).color)).not.toBe(
      await sibling.locator('.block-editor-input').first().evaluate((el) => getComputedStyle(el).color),
    )
    await expect(made.locator('[contenteditable="true"]')).toHaveCount(0)
    const before = await page.locator('.hoist-title').allTextContents()
    const html = await made.innerHTML()
    await mark.click()
    await mark.dblclick()
    await page.waitForTimeout(400)
    expect(await page.locator('.hoist-title').allTextContents()).toEqual(before)
    expect(await made.innerHTML()).toBe(html)
    await expect(page.locator('.block-context-menu, .settings-popover')).toHaveCount(0)
    expect(await mark.evaluate((el) => getComputedStyle(el).cursor)).toBe('default')
    expect(propertyTexts(workspaceText(ws.dir), 'criado')).toEqual([])
  } finally {
    await ws.close()
  }
})

test("a number field's Default is typed in place, drawn as the other settings' values, and reaches a block tagged after", async () => {
  const ws = await launch(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Properties')
    const idade = page
      .locator('.outline-item-row')
      .filter({ has: page.locator('.block-editor-input', { hasText: /^idade$/ }) })
      .first()
    await idade.locator('.outline-item-bullet').first().click()
    const input = page.locator('.settings-row-input[aria-label="Default"]')
    await expect(input).toBeVisible()

    // Drawn as the Type row's word: no border or ground, the row's face and
    // the value's ink, as wide as what it holds.
    const look = await input.evaluate((el) => {
      const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
      const value = inPage(inPage(el.closest('.settings-rows')).querySelector('.settings-row-value'))
      const a = getComputedStyle(el)
      const b = getComputedStyle(value)
      return {
        border: a.borderTopWidth,
        ground: a.backgroundColor,
        same: ['fontFamily', 'fontSize', 'color', 'lineHeight'].filter(
          (k) => a[k as 'color'] !== b[k as 'color'],
        ),
        width: el.getBoundingClientRect().width,
      }
    })
    expect(look.border).toBe('0px')
    expect(look.ground).toBe('rgba(0, 0, 0, 0)')
    expect(look.same).toEqual([])
    expect(look.width).toBeLessThan(80)

    await input.click()
    await page.keyboard.type('13')
    await page.keyboard.press('Enter')
    await expect.poll(() => drawerOf(ws, AGE)).toContain(':DEFAULT: 13')

    await gotoSection(page, 'Notebook')
    await page.locator('.block-editor-input', { hasText: /^Write the report$/ }).first().click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.type(' #tare', { delay: 40 })
    await expect(page.locator('.mention-autocomplete-item--selected')).toContainText('tarefa')
    await page.keyboard.press('Enter')
    await expect.poll(() => valuesOf(ws, ROW)).toMatch(/^idade: (13|\[\[id:[^\]]+\]\[13\]\])\n/mu)
  } finally {
    await ws.close()
  }
})

const settingRow = (page: import('@playwright/test').Page, label: string) =>
  page.locator('.settings-row').filter({ has: page.locator('.settings-row-label', { hasText: new RegExp(`^${label}$`) }) }).first()

test('a Date set by a system variable shows it live and writes nothing; a Date default copies one (docs/plans/system-variables.md)', async () => {
  const ws = await launch(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Properties')
    const open = async (name: string) => {
      await gotoSection(page, 'Properties')
      await page
        .locator('.outline-item-row')
        .filter({ has: page.locator('.block-editor-input', { hasText: new RegExp(`^${name}$`) }) })
        .first()
        .locator('.outline-item-bullet')
        .first()
        .click()
      await expect(settingRow(page, 'Type')).toBeVisible()
    }

    // A Date set by Block created, read only: Show, and no Multi, no Default. The
    // Type list has no system types.
    await open('criado')
    await expect(page.locator('.settings-row-label')).toHaveText(['Type', 'Set by', 'Show'])
    await expect(settingRow(page, 'Type').locator('.settings-row-value')).toHaveText('Date')
    await expect(settingRow(page, 'Set by').locator('.settings-row-value')).toHaveText('Block created')
    await settingRow(page, 'Type').locator('.settings-row-value').click()
    await expect(page.locator('.settings-popover .settings-popover-item')).toHaveText(['Free', 'Number', 'Date', 'Boolean'])
    await page.keyboard.press('Escape')

    // A Date the user sets: Set by · You, with Multi and a Default that
    // copies a variable. The list opens rows in place: criado folds first.
    await open('criado')
    await open('quando')
    await expect(page.locator('.settings-row-label')).toHaveText(['Type', 'Set by', 'Show', 'Multi', 'Fill from the parent', 'Default'])
    await settingRow(page, 'Default').locator('.settings-row-value').click()
    await expect(page.locator('.settings-popover .settings-popover-item')).toHaveText(['None', 'Block created', 'Today', 'Now'])
    await page.locator('.settings-popover .settings-popover-item', { hasText: /^Now$/ }).click()
    await expect.poll(() => drawerOf(ws, WHEN)).toContain(':DEFAULT: now')

    await gotoSection(page, 'Notebook')
    await page.locator('.block-editor-input', { hasText: /^Write the report$/ }).first().click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.type(' #tare', { delay: 40 })
    await expect(page.locator('.mention-autocomplete-item--selected')).toContainText('tarefa')
    await page.keyboard.press('Enter')
    // Now copies the moment: a stamp with its time.
    await expect.poll(() => valuesOf(ws, ROW)).toMatch(/^quando: <\d{4}-\d{2}-\d{2} \w{3} \d{2}:\d{2}>$/mu)
    expect(valuesOf(ws, ROW)).not.toContain('criado:')
  } finally {
    await ws.close()
  }
})

// The answer, 2026-10-13: a default set on a field in use offers to fill
// the empty fields of the blocks already tagged, in one undo step.
test('a default set on a field in use offers to fill its empty fields, and one undo takes them back', async () => {
  const tagged = SOURCE
    .replace('*** Write the report\n', '*** Write the report  :tarefa:\n')
    .replace('*** Already doing\n', '*** Already doing  :tarefa:\n')
  const ws = await launch(tagged)
  const { page } = ws
  try {
    await gotoSection(page, 'Properties')
    const idade = page
      .locator('.outline-item-row')
      .filter({ has: page.locator('.block-editor-input', { hasText: /^idade$/ }) })
      .first()
    await idade.locator('.outline-item-bullet').first().click()
    const input = page.locator('.settings-row-input[aria-label="Default"]')
    await input.click()
    await page.keyboard.type('13')
    await page.keyboard.press('Enter')
    const dialog = page.locator('.confirm-dialog')
    await expect(dialog.locator('.confirm-title')).toHaveText('Fill the empty idade values?')
    await expect(dialog.locator('.confirm-body')).toHaveText('In 2 nodes, idade is empty. Each takes 13, the new default. Undo empties them again.')
    // Asked after the default is set: the file holds it either way.
    await expect.poll(() => drawerOf(ws, AGE)).toContain(':DEFAULT: 13')
    expect(valuesOf(ws, ROW)).not.toContain('idade:')
    await dialog.getByRole('button', { name: 'Fill' }).click()
    await expect(dialog).toHaveCount(0)
    for (const row of [ROW, OTHER]) await expect.poll(() => valuesOf(ws, row)).toContain('idade: 13\n')

    // One undo takes both values; the default stays.
    await page.keyboard.press('ControlOrMeta+z')
    for (const row of [ROW, OTHER]) await expect.poll(() => valuesOf(ws, row)).not.toContain('idade:')
    expect(drawerOf(ws, AGE)).toContain(':DEFAULT: 13')

    // Not now: Cancel fills nothing.
    await input.fill('')
    await input.click()
    await page.keyboard.type('14')
    await page.keyboard.press('Enter')
    await expect(dialog.locator('.confirm-body')).toHaveText('In 2 nodes, idade is empty. Each takes 14, the new default. Undo empties them again.')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(() => drawerOf(ws, AGE)).toContain(':DEFAULT: 14')
    expect(valuesOf(ws, ROW)).not.toContain('idade:')
  } finally {
    await ws.close()
  }
})

// TASKS.md, Properties & tags (filed 2026-10-19): undoing "Set by" put
// nothing back.
test('an undo takes a field’s Set by back', async () => {
  const ws = await launch(SOURCE)
  const { page } = ws
  try {
    await gotoSection(page, 'Properties')
    await page
      .locator('.outline-item-row')
      .filter({ has: page.locator('.block-editor-input', { hasText: /^quando$/ }) })
      .first()
      .locator('.outline-item-bullet')
      .first()
      .click()
    await settingRow(page, 'Set by').locator('.settings-row-value').click()
    await page.locator('.settings-popover .settings-popover-item', { hasText: /^Block created$/ }).click()
    await expect.poll(() => drawerOf(ws, WHEN)).toContain(':SET_BY: created')
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => drawerOf(ws, WHEN)).not.toContain(':SET_BY:')
  } finally {
    await ws.close()
  }
})

// Task done (2026-10-19, the backlog in the workspace): a Date set by it
// shows when the block's task was ticked. While the task is open it has no
// value, and an optional field with none stays out of the table; once it
// shows, it keeps its row while the section is mounted (backlog #1558).
test('a Date set by Task done shows the tick, and goes empty on an untick', async () => {
  const SHIP = id(30)
  const DONE_AT = id(31)
  const source =
    heading(1, 'Root', '00000000-0000-0000-0000-000000000001') +
    heading(2, 'Home', '00000000-0000-0000-0000-000000000008') +
    heading(3, 'TODO Ship it  :tarefa:', SHIP) +
    heading(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
    heading(3, 'tarefa', id(32), ':TASK: on\n') +
    heading(4, 'Fields', id(33), ':KIND: fields\n') +
    `***** [[ref:${DONE_AT}][feito]]\n` +
    heading(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
    heading(3, 'feito', DONE_AT, ':TYPE: date\n:MULTI: false\n:SET_BY: done\n')
  const ws = await launch(source)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const row = page.locator(`.outline-item-row[data-row-block-id="${SHIP}"]`).first()
    await row.locator('.outline-item-bullet').first().click()
    const cell = page.locator(`.property-field-system[data-field-property-id="${DONE_AT}"]`)
    await row.locator('.task-checkbox').first().click()
    const d = new Date(NOW)
    const month = d.toLocaleString('en-GB', { month: 'long' })
    await expect(cell).toContainText(`${d.getDate()} ${month}`)
    await expect.poll(() => valuesOf(ws, SHIP)).not.toContain('feito:')
    await row.locator('.task-checkbox').first().click()
    await expect(cell).toHaveText('')
  } finally {
    await ws.close()
  }
})

// Backlog #1558: a tag put on a fresh row brings its required field into
// the row's Properties table, and its optional ones wait as chips in the
// tray above it, a Boolean among them. An optional Date set by Task done
// has no value while the task is open and nothing to type into, so it
// shows nowhere until the tick sets it.
test('a tag typed on a fresh row puts its required field in the table and leaves its optional ones out', async () => {
  const ORDER = id(40)
  const CLIENT = id(41)
  const DETAIL = id(42)
  const URGENT = id(43)
  const DONE_AT = id(44)
  const source =
    heading(1, 'Root', '00000000-0000-0000-0000-000000000001') +
    heading(2, 'Home', '00000000-0000-0000-0000-000000000008') +
    heading(3, 'Order the paper', ORDER) +
    heading(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
    heading(3, 'pedido', id(45), ':TASK: on\n') +
    heading(4, 'Fields', id(46), ':KIND: fields\n:REQUIRED: cliente\n') +
    `***** [[ref:${CLIENT}][cliente]]\n` +
    `***** [[ref:${DETAIL}][detalhe]]\n` +
    `***** [[ref:${URGENT}][urgente]]\n` +
    `***** [[ref:${DONE_AT}][feito]]\n` +
    heading(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
    heading(3, 'cliente', CLIENT, ':TYPE: free\n:MULTI: false\n') +
    heading(3, 'detalhe', DETAIL, ':TYPE: free\n:MULTI: false\n') +
    heading(3, 'urgente', URGENT, ':TYPE: boolean\n:MULTI: false\n') +
    heading(3, 'feito', DONE_AT, ':TYPE: date\n:MULTI: false\n:SET_BY: done\n')
  const ws = await launch(source)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await page.locator('.block-editor-input', { hasText: /^Order the paper$/ }).first().click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.type(' #pedi', { delay: 40 })
    await expect(page.locator('.mention-autocomplete-item--selected')).toContainText('pedido')
    await page.keyboard.press('Enter')

    // The table holds the required field alone; the tray, the optional
    // fields the user can fill.
    const table = page.locator('.property-table-row .property-table-key')
    await expect(table).toHaveText([/^cliente$/i])
    const tray = page.locator('.property-tray')
    await expect(tray).toContainText('Detalhe')
    await expect(tray).toContainText('Urgente')
    await expect(tray).not.toContainText('Feito')
    const cell = page.locator(`.property-field-system[data-field-property-id="${DONE_AT}"]`)
    await expect(cell).toHaveCount(0)

    // The tick gives Task done its value, and its row joins the table.
    const row = page.locator(`.outline-item-row[data-row-block-id="${ORDER}"]`).first()
    await row.locator('.task-checkbox').first().click()
    const d = new Date(NOW)
    await expect(cell).toContainText(`${d.getDate()} ${d.toLocaleString('en-GB', { month: 'long' })}`)
    await expect(table).toHaveText([/^cliente$/i, /^feito$/i])
  } finally {
    await ws.close()
  }
})

// A field filled from the row above (docs/plans/field-from-parent.md): a
// #tarefa written under a meeting whose projecto is Brightpath starts with
// projecto Brightpath, one undo step with the tag.
const MEETING = id(30)
const CARD = id(31)
const PROJECTO = id(32)
const BOOK = id(38)
const HOME_ID = '00000000-0000-0000-0000-000000000008'
const FROM_PARENT =
  heading(1, 'Root', '00000000-0000-0000-0000-000000000001') +
  heading(2, 'Home', '00000000-0000-0000-0000-000000000008') +
  heading(3, 'Harbor weekly alignment  :reuniao:', MEETING, `:projecto: [[id:${CARD}][Brightpath]]\n`) +
  heading(4, 'Send the brief', id(33)) +
  heading(3, 'Book the room  :tarefa:', BOOK) +
  heading(3, 'Brightpath', CARD) +
  heading(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
  heading(3, 'tarefa', id(34)) +
  heading(4, 'Fields', id(35), ':KIND: fields\n') +
  `***** [[ref:${PROJECTO}][projecto]]\n` +
  heading(3, 'reuniao', id(36)) +
  heading(4, 'Fields', id(37), ':KIND: fields\n') +
  `***** [[ref:${PROJECTO}][projecto]]\n` +
  heading(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  heading(3, 'projecto', PROJECTO, ':TYPE: free\n:MULTI: false\n:FROM_PARENT: t\n')

test('a task tagged under a meeting takes its projecto, and undo takes it away with the tag', async () => {
  const ws = await launch(FROM_PARENT)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    await page.locator(`.outline-item-row[data-row-block-id="${MEETING}"] .outline-item-toggle`).first().click()
    await page.locator('.block-editor-input', { hasText: /^Send the brief$/ }).first().click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.type(' #tare', { delay: 40 })
    await expect(page.locator('.mention-autocomplete-item--selected')).toContainText('tarefa')
    await page.keyboard.press('Enter')
    await expect.poll(() => valuesOf(ws, id(33))).toContain(`projecto: [[id:${CARD}][Brightpath]]`)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => valuesOf(ws, id(33))).not.toContain('projecto:')
  } finally {
    await ws.close()
  }
})

// A task Tabbed under the meeting takes its projecto as it moves (the answer
// of 2026-11-15); undo moves it back without it, and redo brings both again.
// Its bullet keeps the disc throughout: its tag's field shows, empty or
// filled (#1521, 2026-12-10; from 2026-11-16 the disc landed with the fill).
test('a task Tabbed under a meeting takes its projecto; undo takes it away, redo brings it back', async () => {
  const ws = await launch(FROM_PARENT)
  const { page } = ws
  try {
    await gotoSection(page, 'Notebook')
    const book = page.locator('.block-editor-input', { hasText: /^Book the room/ }).first()
    // Its bullet's disc, which says the row holds something: its empty field.
    const disc = page.locator(`.outline-item-row[data-row-block-id="${BOOK}"] .outline-item-bullet`).first()
    await expect(disc).toHaveAttribute('data-collapsed', '')
    await book.click()
    await page.keyboard.press(lineEndKey)
    await page.keyboard.press('Tab')
    // It stands under the meeting, its projecto Brightpath.
    const parent = () => page.locator(`.outline-item-row[data-row-block-id="${BOOK}"]`).first().getAttribute('data-parent-block-id')
    await expect.poll(parent).toBe(MEETING)
    await expect.poll(() => valuesOf(ws, BOOK)).toContain(`projecto: [[id:${CARD}][Brightpath]]`)
    await expect(disc).toHaveAttribute('data-collapsed', '')
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(parent).toBe(HOME_ID)
    await expect.poll(() => valuesOf(ws, BOOK)).not.toContain('projecto:')
    await expect(disc).toHaveAttribute('data-collapsed', '')
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect.poll(parent).toBe(MEETING)
    await expect.poll(() => valuesOf(ws, BOOK)).toContain(`projecto: [[id:${CARD}][Brightpath]]`)
  } finally {
    await ws.close()
  }
})

test('a field’s settings offer Fill from the parent, written in its drawer only when on', async () => {
  const ws = await launch(FROM_PARENT)
  const { page } = ws
  try {
    await gotoSection(page, 'Properties')
    const row = page.locator(`.outline-item-row[data-row-block-id="${PROJECTO}"]`).first()
    await row.locator('.outline-item-toggle').first().click()
    const setting = page.locator('.settings-row', { hasText: 'Fill from the parent' })
    await expect(setting).toBeVisible()
    await expect(setting).toContainText('On')
  } finally {
    await ws.close()
  }
})
