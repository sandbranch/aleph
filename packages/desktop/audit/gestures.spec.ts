// The efficiency audit's gestures (docs/plans/efficiency-audit.md, section B),
// measured in order on one workspace: `AUDIT_WORKSPACE` (evalspace by default),
// its results under `AUDIT_LABEL`.
//
//   pnpm package && AUDIT_LABEL=6k pnpm efficiency
//
// Each gesture is a step: one that fails is logged and the run goes on, so
// a run always ends with every gesture it could measure. The workspace is a
// copy, and the gestures write to it.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { test } from '@playwright/test'
import type { Locator, Page } from 'playwright'
import { generateNKeysBetween, present } from '@aleph/shared'
import { gotoSection } from '../e2e/workspace.js'
import { keyAfterLast } from '../test-support/in-app.js'
import { invokeIn, openSession, saveRun, type Session } from './harness.js'
import { pageSteps, type StepFilter } from './page-steps.js'
import { endEdit, takeAwayMade, undoOne } from './take-back.js'
import { findTargets } from './targets.js'

const label = process.env['AUDIT_LABEL'] ?? 'run'

/**
 * Whether a second computer joins the folder: `AUDIT_PEER=0` leaves it out,
 * as the budgets do until part 7 and E80's fix land (EA15c,
 * docs/plans/ea15-the-budgets.md). Without it the tag is deleted and brought
 * back all the same.
 */
const PEER = process.env['AUDIT_PEER'] !== '0'

/**
 * `AUDIT_ONLY=<step names, comma apart>` runs those steps alone, for a probe of
 * one gesture; set-up that is no step of its own still runs. A name that holds
 * a comma itself ("Move to…, typing") is picked when it stands whole between
 * two of the list's commas, or at one of its ends (backlog #1505).
 */
const ONLY_LIST = process.env['AUDIT_ONLY']
const ONLY: StepFilter | null = ONLY_LIST === undefined ? null : { has: (name) => `,${ONLY_LIST},`.includes(`,${name},`) }

/**
 * The caret at the end of a row in the main outline: the `index`th of the
 * plain rows on screen (-1 the last), plain so the click lands on text, never
 * on a link or a chip that would open something.
 */
async function clickRow(page: Page, index: number): Promise<void> {
  // A page opened after a heavy one can take seconds to show its rows at the larger sizes.
  const deadline = Date.now() + 20_000
  let box = await plainRow(page, index)
  while (box === null && Date.now() < deadline) {
    await page.waitForTimeout(250)
    box = await plainRow(page, index)
  }
  if (box === null) throw new Error('no plain row on screen')
  await page.mouse.click(box.x, box.y)
  await page.evaluate(() => {
    const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
    const el = document.activeElement as HTMLElement
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
    const sel = inPage(window.getSelection())
    sel.removeAllRanges()
    sel.addRange(range)
  })
}

/** Where to click the `index`th plain row on screen, or null while there is none. */
function plainRow(page: Page, index: number): Promise<{ x: number; y: number } | null> {
  return page.evaluate((i) => {
    const editors = [...document.querySelectorAll<HTMLElement>('.outline-item-row[data-placement-id] .block-editor-input[contenteditable="true"]')].filter(e => {
      const r = e.getBoundingClientRect()
      const onScreen = r.width > 0 && r.height > 0 && r.left > 260 && r.top > 60 && r.bottom < window.innerHeight - 20
      // The page's own rows: a reference below them edits its block, but Enter and Tab don't apply there.
      const own = e.closest('.references-section, .property-table') === null
      return onScreen && own && e.children.length === 0 && e.textContent.trim().length > 3
    })
    const e = i < 0 ? editors.at(i) : editors[i]
    if (e === undefined) return null
    const r = e.getBoundingClientRect()
    return { x: r.left + 3, y: r.top + r.height / 2 }
  }, index)
}

async function openUrl(s: Session, url: string): Promise<void> {
  await s.app.evaluate(({ app }, u) => app.emit('open-url', { preventDefault() { /* a stand-in event: there is no default to prevent */ } }, u), url)
}

const pause = (page: Page, ms: number) => page.waitForTimeout(ms)

test('the gestures', async () => {
  const s = await openSession(label)
  const t = findTargets(s.text())
  console.log(`${s.run.blocks} blocks; page "${t.page.title}" (${t.page.rows} rows), day ${t.day.title} (${t.day.rows}), tag #${t.tag.name} (${t.tag.rows}), word "${t.word}", "${t.named.title}" named by ${t.named.values} values`)
  const failed: string[] = []

  /** A gesture measured; set-up before it, `prepare`, is not. */
  const step = async (name: string, act: () => Promise<void>, opts: { prepare?: () => Promise<void>; quiet?: number; max?: number; settle?: boolean; profile?: boolean } = {}) => {
    if (ONLY !== null && !ONLY.has(name)) return
    try {
      if (opts.prepare !== undefined) {
        await opts.prepare()
        await pause(s.page, 500)
      }
      await s.measure(name, act, opts)
    } catch (err) {
      failed.push(name)
      console.log(`${name}: FAILED ${String(err instanceof Error ? err.message.split('\n')[0] : String(err))}`)
      await s.page.keyboard.press('Escape').catch(() => {})
    }
  }

  try {
    // Views.
    await step('Notebook', () => gotoSection(s.page, 'Notebook'))
    await step('the continuous calendar', () => gotoSection(s.page, 'Calendar'))
    await step('a page', () => openUrl(s, `aleph://id/${t.page.id}`))
    await step('a day', () => openUrl(s, `aleph://id/${t.day.id}`))
    await step('Tags', () => gotoSection(s.page, 'Tags'))
    await step('a tag', () => openUrl(s, `aleph://id/${t.tag.id}`))
    await step('Properties', () => gotoSection(s.page, 'Properties'))
    await step('the Library', () => gotoSection(s.page, 'Library'))
    await step('the Trash', () => gotoSection(s.page, 'Trash'))
    // EA15: the views built since the probe last ran whole (2026-10-29).
    await step('Settings', async () => {
      await s.page.keyboard.press('Meta+,')
      await s.page.locator('.settings-pane').waitFor({ timeout: 60_000 })
    })
    await s.page.keyboard.press('Escape')
    await step('the calendar picker', async () => {
      const box = await s.page.locator('.calendar-nav-pick').first().boundingBox()
      if (box === null) throw new Error('no calendar picker on screen')
      await s.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      await s.page.locator('.calendar-date-picker').waitFor({ timeout: 60_000 })
    }, { prepare: () => gotoSection(s.page, 'Calendar') })
    await s.page.keyboard.press('Escape')

    // Moving through a page.
    const onPage = async () => {
      await openUrl(s, `aleph://id/${t.page.id}`)
      await pause(s.page, 1500)
      await clickRow(s.page, 0)
    }
    await step('arrows down, 20 fast', async () => {
      for (let i = 0; i < 20; i++) await s.page.keyboard.press('ArrowDown')
    }, { prepare: onPage })
    await step('arrows up, 20 fast', async () => {
      for (let i = 0; i < 20; i++) await s.page.keyboard.press('ArrowUp')
    })
    await step('open a row', () => s.page.keyboard.press('Meta+ArrowDown'))
    await step('close a row', () => s.page.keyboard.press('Meta+ArrowUp'))
    await step('Cmd+Opt+→', () => s.page.keyboard.press('Meta+Alt+ArrowRight'))
    await step('Cmd+Opt+←', () => s.page.keyboard.press('Meta+Alt+ArrowLeft'))
    // The page's last row and back to its first (backlog #151): on a long page the window brings it in.
    await step('Cmd+End', () => s.page.keyboard.press('Meta+End'), { prepare: onPage })
    await step('Cmd+Home', () => s.page.keyboard.press('Meta+Home'))
    await step('Collapse all', async () => {
      await s.page.keyboard.press('Meta+k')
      await s.page.keyboard.type('Collapse all')
      await pause(s.page, 300)
      await s.page.keyboard.press('Enter')
    })
    // The page's levels opened, then every row but the caret's branch folded (backlog #149).
    await step('Collapse all but this branch', async () => {
      await s.page.keyboard.press('Meta+k')
      await s.page.keyboard.type('Collapse all but this branch')
      await pause(s.page, 300)
      await s.page.keyboard.press('Enter')
    }, {
      prepare: async () => {
        await onPage()
        await s.page.keyboard.press('Meta+Alt+ArrowRight')
        await s.page.keyboard.press('Meta+Alt+ArrowRight')
      },
    })

    // Writing, on the day.
    const onDay = async () => {
      await openUrl(s, `aleph://id/${t.day.id}`)
      await pause(s.page, 1500)
      await clickRow(s.page, -1)
    }
    await step('Enter, a new row', () => s.page.keyboard.press('Enter'), { prepare: onDay })
    await step('type a word', () => s.page.keyboard.type('audit', { delay: 60 }))
    await step('Tab', () => s.page.keyboard.press('Tab'))
    await step('Shift+Tab', () => s.page.keyboard.press('Shift+Tab'))
    // A row's gestures at the key (P4): three keys pressed with no pause
    // between, each landing on what the one before left; the tick.
    await step('three Tabs, fast', async () => {
      for (let i = 0; i < 3; i++) await s.page.keyboard.press('Tab')
    })
    await step('three Shift+Tabs, fast', async () => {
      for (let i = 0; i < 3; i++) await s.page.keyboard.press('Shift+Tab')
    })
    await step('the tick', () => s.page.keyboard.press('Meta+Enter'))
    await step('a picker, typing', async () => {
      await s.page.keyboard.type(` @${t.word}`, { delay: 60 })
      await pause(s.page, 300)
      await s.page.keyboard.press('Escape')
    })
    await step('tag a row', async () => {
      await s.page.keyboard.type(` #${t.tag.name.slice(0, 3)}`, { delay: 60 })
      await pause(s.page, 300)
      await s.page.keyboard.press('Enter')
    })
    await step('undo', () => s.page.keyboard.press('Meta+z'))
    await step('redo', () => s.page.keyboard.press('Meta+Shift+z'))
    // Repeat (backlog #144): the tag a row just took, on the next row. The
    // set-up tags a row by typing, so the step stands alone.
    await step('Repeat the last tag', () => s.page.keyboard.press('Meta+Shift+y'), {
      prepare: async () => {
        await onDay()
        await s.page.keyboard.press('Enter')
        await s.page.keyboard.type(`audit repeat one #${t.tag.name.slice(0, 3)}`, { delay: 60 })
        await pause(s.page, 300)
        await s.page.keyboard.press('Enter')
        await pause(s.page, 600)
        await s.page.keyboard.press('Enter')
        await pause(s.page, 300)
        await s.page.keyboard.type('audit repeat two', { delay: 60 })
      },
    })
    if (ONLY === null || ONLY.has('Repeat the last tag')) {
      await s.quiet()
      const heading = (words: string) => new RegExp(`^\\*+ (?:TODO |DONE )?${words}\\s+:[^:\\s]+:`, 'm').test(s.text())
      console.log(`Repeat's tag: ${heading('audit repeat one') ? 'on the first row' : 'not on the first row'}, ${heading('audit repeat two') ? 'on the second' : 'not on the second'}`)
    }
    await step('paste three rows', async () => {
      await s.app.evaluate(({ clipboard }) => clipboard.writeText('pasted one\npasted two\npasted three'))
      await s.page.keyboard.press('Enter')
      await s.page.keyboard.press('Meta+v')
    })
    // The last row pasted joins the one above it (P4).
    await step('a merge', () => s.page.keyboard.press('Backspace'), { prepare: () => s.page.keyboard.press('Meta+ArrowLeft') })
    // The last row on screen by its bullet, dragged to the fourth from last: above it, or,
    // `nest` px to the right, under the row above that one.
    const dragLastRow = async (nest: number) => {
      const box = await s.page.evaluate(() => {
        const bullets = [...document.querySelectorAll<HTMLElement>('.outline-item-row[data-placement-id] .outline-item-bullet')].filter(e => {
          const r = e.getBoundingClientRect()
          return r.width > 0 && r.left > 260 && r.top > 60 && r.bottom < window.innerHeight - 20
        })
        const from = bullets.at(-1)?.getBoundingClientRect()
        const to = bullets.at(-4)?.getBoundingClientRect()
        return from === undefined || to === undefined ? null : { x: from.left + from.width / 2, y: from.top + from.height / 2, toY: to.top + 2 }
      })
      if (box === null) throw new Error('not enough rows to drag')
      await s.page.mouse.move(box.x, box.y)
      await s.page.mouse.down()
      await s.page.mouse.move(box.x + nest, box.toY, { steps: 10 })
      await pause(s.page, 150)
      await s.page.mouse.up()
    }
    await step('drag a row', () => dragLastRow(0))
    // Option held at the drop (backlog #142): the node placed again under the row above, its row left.
    // Undone after, unmeasured: the day's last row would be that second place, and the paste below
    // would land under it, in the Library file of the node above (backlog #1911).
    const beforeClone = ONLY === null || ONLY.has('Option-drag a row') ? s.text() : null
    await step('Option-drag a row', async () => {
      await s.page.keyboard.down('Alt')
      await dragLastRow(40)
      await s.page.keyboard.up('Alt')
    })
    if (beforeClone !== null) await undoOne(s, beforeClone, "Option-drag's second place")
    await step('delete a row', () => s.page.keyboard.press('Meta+Shift+Backspace'), { prepare: () => clickRow(s.page, -1) })
    await step('restore it', async () => {
      await s.page.locator('.trash-entry').first().getByRole('button', { name: 'Restore' }).click()
    }, { prepare: () => gotoSection(s.page, 'Trash') })
    // The node the most values name (E22, E39, EA15b part 9), three
    // gestures: its page, which lists its holders in References; End, which
    // on the Mac scrolls the page to its end, through every row of its
    // References, even with the caret in the title (the night of 2026-11-27
    // measured that scroll as the word's); and a word typed at the title's
    // end, each value's label being its title, in the index and in the files.
    await step('a node many values name', () => openUrl(s, `aleph://id/${t.named.id}`), {
      prepare: async () => {
        if (t.named.values === 0) throw new Error('no node is named by a field value')
      },
    })
    await step('the end of a node many values name', () => s.page.keyboard.press('End'), {
      prepare: () => s.page.locator('.hoist-title').first().click(),
    })
    await step('type a word in a node many values name', () => s.page.keyboard.type(' audit', { delay: 60 }), {
      prepare: async () => {
        await s.page.locator('.hoist-title').first().click()
        // The line's end on the Mac: End would scroll the page.
        await s.page.keyboard.press('Meta+ArrowRight')
      },
    })
    // The rename's edit ended, unmeasured: its catch-up landed in the paste below (backlog #1911).
    if (ONLY === null || ONLY.has('type a word in a node many values name')) await endEdit(s)
    // A large write of your own: its saves and the document's log after it (E25). Its rows and
    // FX2's stay on the day for FX2's steps, then go (`takeAwayMade`, backlog #1911).
    const fx2 = ['paste a thousand rows', 'type = on an empty line', 'type a formula', 'leave a formula', 'a number a formula reads, typed', 'a formula over a thousand rows', 'a number a formula over a thousand rows reads, typed', 'type a name and = on an empty line']
    const beforePaste = ONLY === null || fx2.some(name => ONLY.has(name)) ? s.text() : null
    await step('paste a thousand rows', async () => {
      const rows = Array.from({ length: 1000 }, (_, i) => `pasted row ${i + 1}`).join('\n')
      await s.app.evaluate(({ clipboard }, text) => clipboard.writeText(text), rows)
      await s.page.keyboard.press('Enter')
      await s.page.keyboard.press('Meta+v')
    }, { prepare: onDay, max: 300_000 })

    // Formula rows (FX2, docs/plans/fx2-formula-rows.md, 2.12), on the day:
    // three numbers and a SUM over the rows above them, then one over a
    // thousand. Esc leaves a row with no caret anywhere, so the number a
    // formula reads is reached by a click in the set-up.
    const paste = async (text: string) => {
      await s.app.evaluate(({ clipboard }, t) => clipboard.writeText(t), text)
      await s.page.keyboard.press('Meta+v')
    }
    /** The caret at the end of the last row on the day reading exactly `text`. */
    const endOfRow = async (text: string) => {
      await s.page
        .locator('.app-main .outline-item-row[data-placement-id] .block-editor-input', { hasText: new RegExp(`^${text}$`) })
        .last()
        .click()
      await s.page.keyboard.press('Meta+ArrowRight')
    }
    /**
     * The open page scrolled to its end until `row` shows. The list draws
     * only the rows near the screen, so a row at the end of a long day is
     * in the page only once the day is scrolled to it, and leaves it when
     * the list scrolls back.
     */
    const atEnd = async (row: Locator, what: string) => {
      const deadline = Date.now() + 60_000
      while ((await row.count()) === 0) {
        if (Date.now() > deadline) throw new Error(`${what} never showed`)
        await s.page.evaluate(() => {
          let el = document.querySelector<HTMLElement>('.app-main .outline-item-row')
          while (el !== null && !(el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement
          if (el !== null) el.scrollTop = el.scrollHeight
        })
        await pause(s.page, 250)
      }
    }
    /** Until the caret's row reads exactly `text`: a paste lands after its key, and a key pressed before then lands first. */
    const caretIn = (text: string) =>
      s.page.waitForFunction(t => document.activeElement?.classList.contains('block-editor-input') === true && document.activeElement.textContent === t, text, { timeout: 60_000 })
    await step('type = on an empty line', () => s.page.keyboard.type('='), {
      prepare: async () => {
        await onDay()
        await s.page.keyboard.press('Enter')
        await paste('12\n8\n23')
        await caretIn('23')
        await s.page.keyboard.press('Enter')
        await caretIn('')
        await s.quiet()
      },
    })
    await step('type a formula', () => s.page.keyboard.type('SUM(ABOVE)', { delay: 60 }))
    await step('leave a formula', () => s.page.keyboard.press('Escape'))
    await step('a number a formula reads, typed', () => s.page.keyboard.type('5'), { prepare: () => endOfRow('23') })
    await step('a formula over a thousand rows', async () => {
      await s.page.keyboard.type('=SUM(ABOVE)', { delay: 60 })
      await s.page.keyboard.press('Escape')
    }, {
      prepare: async () => {
        // Enter in a formula makes a plain row below it (2.5).
        await s.page.locator('.app-main .formula-rest').last().click()
        await s.page.keyboard.press('Meta+ArrowRight')
        await s.page.keyboard.press('Enter')
        await paste(Array.from({ length: 1000 }, (_, i) => String(i + 1)).join('\n'))
        await s.quiet()
        // A paste this long leaves no caret, and its last row off screen: the day scrolled to its end shows it.
        await atEnd(s.page.locator('.app-main .outline-item-row[data-placement-id] .block-editor-input', { hasText: /^1000$/ }), 'the row 1000')
        await endOfRow('1000')
        await s.page.keyboard.press('Enter')
        await caretIn('')
        await s.quiet()
      },
      max: 300_000,
    })
    await step('a number a formula over a thousand rows reads, typed', () => s.page.keyboard.type('5'), { prepare: () => endOfRow('1000') })
    // A name and = typed on an empty line (backlog #1511), on the day below FX2's last
    // formula; undone after, so the steps below write the day's file as they did before.
    const named = 'Audit rent'
    await step('type a name and = on an empty line', () => s.page.keyboard.type('='), {
      prepare: async () => {
        await s.page.locator('.app-main .formula-rest').last().click()
        await s.page.keyboard.press('Meta+ArrowRight')
        await s.page.keyboard.press('Enter')
        await caretIn('')
        await s.page.keyboard.type(named)
        await caretIn(named)
        await s.quiet()
      },
    })
    if (ONLY === null || ONLY.has('type a name and = on an empty line')) {
      await s.page.keyboard.press('Escape')
      const left = s.page.locator('.app-main .outline-item-row[data-placement-id]', { hasText: named })
      for (let i = 0; i < 10 && (await left.count()) > 0; i++) {
        await s.page.keyboard.press('Meta+z')
        await pause(s.page, 200)
      }
      await s.quiet()
    }
    if (beforePaste !== null) await takeAwayMade(s, beforePaste, "The thousand rows pasted and FX2's rows")

    // Picking and pointing (FX3, docs/plans/fx3-picking-and-pointing.md,
    // step 9), on the day, which FX2's rows have left (a formula still on
    // screen is clicked first, so its ABOVE would read none of these rows):
    // a list of three numbers, then a formula that picks it
    // and points at one of them. The pointer rests on the row until its frame
    // shows, as a hand passes over a row before pressing it; the one
    // `formula_fits` its arrival asks is pointing's own work, so it is
    // measured with the press. Undo takes the rows out again after, so the
    // steps below write the day's file as they did before these.
    const fx3 = ['type a word in a formula', 'pick in the formula picker', 'point at a row in a formula']
    const groceries = 'Audit groceries'
    const listed = s.page.locator('.app-main .outline-item-row[data-placement-id] .block-editor-input', { hasText: new RegExp(`^${groceries}$`) })
    await step('type a word in a formula', async () => {
      await s.page.keyboard.type('=SUM(Audit', { delay: 60 })
      await s.page.locator('.formula-picker', { hasText: groceries }).waitFor({ timeout: 60_000 })
    }, {
      prepare: async () => {
        const formulas = s.page.locator('.app-main .formula-rest')
        if ((await formulas.count()) > 0) {
          await formulas.last().click()
          await s.page.keyboard.press('Meta+ArrowRight')
        } else {
          await onDay()
        }
        await s.page.keyboard.press('Enter')
        await caretIn('')
        await s.page.keyboard.type(groceries)
        await s.page.keyboard.press('Enter')
        await s.page.keyboard.press('Tab')
        await paste('12.40\n8.15\n23.00')
        await caretIn('23.00')
        await s.page.keyboard.press('Enter')
        await caretIn('')
        await s.page.keyboard.press('Shift+Tab')
        await caretIn('')
        await s.quiet()
      },
    })
    await step('pick in the formula picker', () => s.page.keyboard.press('Enter'))
    await step('point at a row in a formula', async () => {
      const number = s.page.locator('.app-main .outline-item-row[data-placement-id] .block-editor-input', { hasText: /^23\.00$/ }).last()
      await number.hover()
      await s.page.locator('.app-main .is-pointing-target').first().waitFor({ timeout: 60_000 })
      await number.click()
      await s.page.locator('.app-main .block-editor-input:focus .inline-link', { hasText: /^23\.00$/ }).waitFor({ timeout: 60_000 })
    }, {
      prepare: async () => {
        await s.page.keyboard.type(')+')
        await s.quiet()
      },
    })
    if (ONLY === null || fx3.some(name => ONLY.has(name))) {
      await s.page.keyboard.press('Escape')
      for (let i = 0; i < 30 && (await listed.count()) > 0; i++) {
        await s.page.keyboard.press('Meta+z')
        await pause(s.page, 200)
      }
      await s.quiet()
      console.log(`FX3's rows ${(await listed.count()) === 0 ? 'taken out by undo' : 'still on the day'}`)
    }

    // Formulas in properties (FX4, docs/plans/fx4-formulas-in-fields.md, step
    // 11). The set-up, through the channels, gives the tag on the most rows
    // four properties, one of them set by a formula over two others, so every
    // row of the tag has a value worked out; it makes a row of the tag on the
    // day with a price and a quantity, and a formula on the day that sums the
    // property over the tag. Each step opens what it acts on, except the
    // formula typed in a value, which follows the `=` typed before it. After
    // the steps the tag loses the four properties and the rows go to the
    // trash, so the steps below find the tag as it was.
    const fx4 = [
      'open a node with a property set by a formula',
      "type a digit in a value a property's formula reads",
      'type = in an empty value',
      'type a formula in a value',
      "edit a property's formula",
      "a number a SUM over a tag's property reads typed",
    ]
    const call = <R,>(channel: string, args: Record<string, unknown>): Promise<R> => invokeIn<R>(s.page, channel, args)
    interface Fx4 { invoice: string; sum: string; price: string; qty: string; note: string; total: string }
    const setUpFx4 = async (): Promise<Fx4> => {
      const definition = async (name: string, propType: 'number' | 'free') =>
        (await call<{ id: string }>('create_property_definition', { name, propType, multi: false })).id
      const price = await definition('Audit price', 'number')
      const qty = await definition('Audit qty', 'number')
      const note = await definition('Audit note', 'free')
      const total = await definition('Audit total', 'number')
      await call('update_property_definition', { id: total, patch: { setBy: 'formula' } })
      const formula = await call<{ block: { id: string } } | null>('create_field_formula', { defId: total })
      if (formula === null) throw new Error('Audit total has a formula already')
      const typed = `=[@[[id:${price}][Audit price]]]*[@[[id:${qty}][Audit qty]]]`
      await call('apply_outline_edit', { edit: { ops: [{ kind: 'text', blockId: formula.block.id, content: typed, before: '=', at: Date.now() }] } })
      for (const propertyId of [price, qty, note, total]) await call('add_tag_property', { tag: t.tag.name, propertyId })
      const row = async (content: string) =>
        (await call<{ block: { id: string } }>('create_block', { content, blockType: null, parentId: t.day.id, position: await keyAfterLast(s.page, t.day.id) })).block.id
      const invoice = await row('Audit invoice')
      await call('add_tag', { blockId: invoice, tag: t.tag.name })
      const fields = await call<Array<{ id: string; propertyId: string | null }>>('get_block_properties', { blockId: invoice })
      for (const [propertyId, value] of [[price, '12'], [qty, '3']] as const) {
        const field = fields.find(f => f.propertyId === propertyId)
        if (field === undefined) throw new Error('the row has no such property')
        await call('add_property_value', { field: { id: field.id, blockId: invoice, propertyId }, value, refBlockId: null })
      }
      const sum = await row('')
      const over = `=SUM([[id:${t.tag.id}][${t.tag.name}]][[[id:${total}][Audit total]]])`
      await call('apply_outline_edit', { edit: { ops: [{ kind: 'text', blockId: sum, content: over, before: '', at: Date.now(), rowKind: { before: null, after: 'formula' } }] } })
      return { invoice, sum, price, qty, note, total }
    }
    let made: Fx4 | null = null
    if (ONLY === null || fx4.some(name => ONLY.has(name))) {
      try {
        made = await setUpFx4()
        await s.quiet()
      } catch (err) {
        console.log(`FX4's set-up: FAILED ${String(err instanceof Error ? err.message.split('\n')[0] : String(err))}`)
      }
    }
    const fx = (): Fx4 => {
      if (made === null) throw new Error("FX4's set-up made nothing")
      return made
    }
    const valuesOf = (defId: string) => s.page.locator(`.app-main .property-field-values[data-field-property-id="${defId}"]`).first()
    const worked = (defId: string) => s.page.locator(`.app-main .property-field-computed[data-field-property-id="${defId}"] .property-field-computed-value`).first()
    /** The row of the tag open as a page, its total worked out on screen. */
    const onInvoice = async () => {
      await s.page.keyboard.press('Escape')
      await openUrl(s, `aleph://id/${fx().invoice}`)
      await worked(fx().total).waitFor({ timeout: 60_000 })
    }
    /** The caret at the end of the open row's value of a property. */
    const endOfValue = async (defId: string) => {
      await valuesOf(defId).locator('.block-editor-input').first().click()
      await s.page.keyboard.press('Meta+ArrowRight')
    }
    await step('open a node with a property set by a formula', async () => {
      await openUrl(s, `aleph://id/${fx().invoice}`)
      await worked(fx().total).waitFor({ timeout: 60_000 })
    }, { prepare: onDay })
    await step("type a digit in a value a property's formula reads", () => s.page.keyboard.type('4'), {
      prepare: async () => {
        await onInvoice()
        await endOfValue(fx().qty)
      },
    })
    await step('type = in an empty value', () => s.page.keyboard.type('='), {
      prepare: async () => {
        await onInvoice()
        // The tray shows a name with each word's capital.
        await s.page.locator('.app-main .property-tray .dashed-add-button', { hasText: /^\+ Audit Note$/ }).first().click()
        await pause(s.page, 300)
      },
    })
    await step('type a formula in a value', async () => {
      await s.page.keyboard.type('[@Audit qty]*2', { delay: 60 })
      await s.page.waitForFunction(() => document.activeElement?.textContent.replace(/\u200B/gu, '') === '=[@Audit qty]*2', undefined, { timeout: 60_000 })
    }, {
      prepare: async () => {
        if ((await valuesOf(fx().note).locator('.block-editor-input:focus').count()) === 0) throw new Error('no formula value holds the caret')
      },
    })
    if (made !== null && (ONLY === null || ONLY.has('type a formula in a value'))) {
      // The `]` picks the property the name before it matches: the file then holds its link.
      console.log(`Audit qty in the value's formula: ${s.text().includes(`=[@[[id:${made.qty}][Audit qty]]]*2`) ? 'picked, a link in the file' : 'no link in the file'}`)
    }
    await step("edit a property's formula", () => s.page.keyboard.type('+1', { delay: 60 }), {
      prepare: async () => {
        await s.page.keyboard.press('Escape')
        await openUrl(s, `aleph://id/${fx().total}`)
        const formula = s.page.locator('.app-main .settings-row-children .block-editor-input', { hasText: /^=/ }).first()
        await formula.click({ timeout: 60_000 })
        await s.page.keyboard.press('Meta+ArrowRight')
      },
    })
    await step("a number a SUM over a tag's property reads typed", () => s.page.keyboard.type('5'), {
      prepare: async () => {
        // The day first, so the sum is worked out and kept before the number it reads changes.
        await s.page.keyboard.press('Escape')
        await openUrl(s, `aleph://id/${t.day.id}`)
        // The sum is the day's last row, scrolled to on a long day.
        const sum = s.page.locator(`.app-main .outline-item-row[data-row-block-id="${fx().sum}"] .formula-rest`).first()
        await pause(s.page, 1500)
        await atEnd(sum, 'the sum over the tag')
        await s.quiet()
        // The list may scroll back while it settles: scrolled to the end again, the sum is read where it is drawn.
        await atEnd(sum, 'the sum over the tag')
        console.log(`the sum over the tag's property: ${(await sum.innerText({ timeout: 10_000 })).trim()}`)
        await onInvoice()
        await endOfValue(fx().price)
      },
    })
    if (made !== null) {
      await s.page.keyboard.press('Escape')
      const { invoice, sum, price, qty, note, total } = made
      for (const propertyId of [price, qty, note, total]) await call('remove_tag_property', { tag: t.tag.name, propertyId })
      await call('trash_blocks', { blockIds: [invoice, sum] })
      await call('delete_for_good', { ids: [invoice, sum] })
      for (const id of [price, qty, note, total]) await call('delete_property_definition', { id })
      await s.quiet()
      console.log("FX4's properties taken off the tag, its rows in the trash")
    }

    // Formulas in a sentence (FX5, docs/plans/fx5-formulas-in-a-sentence.md,
    // step 13). The set-up, through the channels, makes a row on the day,
    // "Audit sentences", holding 200 number rows, each followed by a sentence
    // reading it: "Audit line N {=[[…]]*2}". The page is that row, so a number
    // and the sentence reading it stand on one screen. The steps open it,
    // make a formula at the end of the first sentence, type it and leave it,
    // then type a digit in the first number. After them the row goes to the
    // trash with its rows, so the steps below find the day as it was.
    const fx5 = [
      'open a page of sentences with formulas',
      'type {= in a sentence',
      'type a formula in a sentence',
      'leave a formula in a sentence',
      "a number a sentence's formula reads typed",
    ]
    interface Fx5 { page: string; first: string; number: string }
    const setUpFx5 = async (): Promise<Fx5> => {
      const make = async (content: string, parentId: string, position: string) =>
        (await call<{ block: { id: string } }>('create_block', { content, blockType: null, parentId, position })).block.id
      const page = await make('Audit sentences', t.day.id, await keyAfterLast(s.page, t.day.id))
      const lines: string[] = []
      const numbers: string[] = []
      const keys = generateNKeysBetween(null, null, 400)
      for (let i = 0; i < 200; i++) {
        const value = String(10 + i)
        const number = await make(value, page, present(keys[2 * i]))
        numbers.push(number)
        lines.push(await make(`Audit line ${String(i + 1)} {=[[id:${number}][${value}]]*2}`, page, present(keys[2 * i + 1])))
      }
      return { page, first: present(lines[0]), number: present(numbers[0]) }
    }
    let sentences: Fx5 | null = null
    if (ONLY === null || fx5.some(name => ONLY.has(name))) {
      try {
        sentences = await setUpFx5()
        await s.quiet()
      } catch (err) {
        console.log(`FX5's set-up: FAILED ${String(err instanceof Error ? err.message.split('\n')[0] : String(err))}`)
      }
    }
    const fx5Made = (): Fx5 => {
      if (sentences === null) throw new Error("FX5's set-up made nothing")
      return sentences
    }
    const editorOf = (block: string) => s.page.locator(`.app-main .outline-item-row[data-row-block-id="${block}"] .block-editor-input`).first()
    const openChip = s.page.locator('.app-main .block-editor-input:focus .inline-formula.is-open')
    await step('open a page of sentences with formulas', async () => {
      await openUrl(s, `aleph://id/${fx5Made().page}`)
      await editorOf(fx5Made().first).locator('.inline-formula[data-formula-state="value"]').first().waitFor({ timeout: 60_000 })
    }, { prepare: onDay })
    await step('type {= in a sentence', async () => {
      await s.page.keyboard.type('{=')
      await openChip.waitFor({ timeout: 60_000 })
    }, {
      prepare: async () => {
        await s.page.keyboard.press('Escape')
        await openUrl(s, `aleph://id/${fx5Made().page}`)
        // On the sentence's first word, clear of its formula, which a press would open; then its end, past the formula.
        const first = editorOf(fx5Made().first)
        await first.locator('.inline-formula[data-formula-state="value"]').first().waitFor({ timeout: 60_000 })
        await first.click({ position: { x: 3, y: 8 } })
        await s.page.keyboard.press('Meta+ArrowRight')
        await s.page.keyboard.type(' and ')
        await s.quiet()
      },
    })
    await step('type a formula in a sentence', async () => {
      await s.page.keyboard.type('12+30', { delay: 60 })
      // The live result, 300 ms after the last key.
      await s.page.locator('.app-main .block-editor-input:focus .inline-formula.is-open[data-formula-value="42"]').waitFor({ timeout: 60_000 })
    }, {
      prepare: async () => {
        if ((await openChip.count()) === 0) throw new Error('no open formula holds the caret')
      },
    })
    await step('leave a formula in a sentence', async () => {
      await s.page.keyboard.press('ArrowRight')
      await openChip.waitFor({ state: 'detached', timeout: 60_000 })
    }, {
      prepare: async () => {
        if ((await openChip.count()) === 0) throw new Error('no open formula holds the caret')
      },
    })
    if (sentences !== null && (ONLY === null || ONLY.has('leave a formula in a sentence'))) {
      console.log(`the sentence left: ${s.text().includes(`Audit line 1 {=[[id:${sentences.number}][10]]*2} and {=12+30}`) ? 'both formulas in the file' : 'not in the file as typed'}`)
    }
    await step("a number a sentence's formula reads typed", () => s.page.keyboard.type('5'), {
      prepare: async () => {
        await s.page.keyboard.press('Escape')
        await openUrl(s, `aleph://id/${fx5Made().page}`)
        await editorOf(fx5Made().first).locator('.inline-formula[data-formula-state="value"]').first().waitFor({ timeout: 60_000 })
        await editorOf(fx5Made().number).click()
        await s.page.keyboard.press('Meta+ArrowRight')
      },
    })
    if (sentences !== null) {
      await s.page.keyboard.press('Escape')
      // Out of the trash too, with the 400 rows under it: a trash left large makes the
      // next launch's first save render it whole, a later step's cost (backlog #1973).
      await call('trash_blocks', { blockIds: [sentences.page] })
      await call('delete_for_good', { ids: [sentences.page] })
      await s.quiet()
      console.log(`FX5's sentences ${s.text().includes('Audit line 1 ') ? 'still in the files' : 'in the trash'}`)
    }

    // Finding.
    // From the page: the Trash, left on screen, lists again at every refresh of everything.
    await step('Cmd+F, typing', async () => {
      await s.page.keyboard.press('Meta+f')
      await s.page.locator('.global-search-input').pressSequentially(t.word, { delay: 80 })
    }, { prepare: onPage })
    await s.page.keyboard.press('Escape')
    // The menu of the page's row that holds the caret.
    const openRowMenu = async () => {
      await onPage()
      const row = s.page.locator('.outline-item-row[data-placement-id]', { has: s.page.locator(':focus') }).first()
      await row.click({ button: 'right' })
    }
    await step('Move to…, typing', async () => {
      await s.page.locator('.block-context-menu-item', { hasText: 'Move to…' }).click()
      // Typed into the picker's field, focused first: it shows a frame before
      // it takes the focus, and a key sent in between reached the page's row,
      // which saved (2026-11-28, two runs in three).
      await s.page.locator('.picker-search').pressSequentially(t.word, { delay: 80, timeout: 60_000 })
    }, { prepare: openRowMenu })
    await s.page.keyboard.press('Escape')
    await s.page.keyboard.press('Escape')
    // The page's row placed on a day, made if it has none (backlog #128): the
    // month's last day, which is today or after it.
    await step('Bring back on…, a day picked', async () => {
      await s.page.locator('.block-context-menu-item', { hasText: 'Bring back on…' }).click()
      await s.page.locator('.calendar-date-picker-cell:not(.is-empty)').last().click()
    }, { prepare: openRowMenu })
    // The page's row under a new row, then that row, which takes the caret,
    // unwrapped: the page as it was (backlog #143 and #150).
    await step('Put under a new row', () => s.page.locator('.block-context-menu-item', { hasText: 'Put under a new row' }).click(), { prepare: openRowMenu })
    await step('Unwrap', () => s.page.locator('.block-context-menu-item', { hasText: 'Unwrap' }).click(), {
      prepare: async () => {
        const row = s.page.locator('.outline-item-row[data-placement-id]', { has: s.page.locator(':focus') }).first()
        await row.click({ button: 'right' })
      },
    })
    // A word of the page's row made a link by an address pasted over it,
    // then the link taken off from the row's menu (backlog #113).
    await step('Remove link', () => s.page.locator('.block-context-menu-item', { hasText: 'Remove link' }).click(), {
      prepare: async () => {
        await onPage()
        await s.page.keyboard.press('End')
        await s.page.keyboard.type(' ferry')
        await s.page.keyboard.press('Shift+Alt+ArrowLeft')
        await s.app.evaluate(({ clipboard }) => clipboard.writeText('https://example.com/ferry'))
        await s.page.keyboard.press('Meta+v')
        await s.page.locator('.outline-item-row .web-link', { hasText: 'ferry' }).first().click({ button: 'right' })
      },
    })

    // Two new rows of the day, each an open task, selected by Shift+↑ and
    // ticked from the rows' toolbar (backlog #112).
    const openTask = async (words: string) => {
      await s.page.keyboard.press('Enter')
      await s.page.keyboard.type(words)
      const row = s.page.locator('.outline-item-row[data-placement-id]', { has: s.page.locator(':focus') }).first()
      for (let i = 0; i < 3 && (await row.locator(':scope > .task-checkbox[aria-checked="false"]').count()) === 0; i++) await s.page.keyboard.press('Meta+Enter')
    }
    await step('Tick done on a selection', async () => {
      await s.page.locator('[data-action="selection.tick-done"]').click()
      // Both rows ticked: the two tasks the set-up made read done.
      await s.page.waitForFunction(() => document.querySelectorAll('.app-main .task-checkbox[aria-checked="true"]').length >= 2, null, { timeout: 60_000 })
    }, {
      prepare: async () => {
        await onDay()
        await openTask('audit task one')
        await openTask('audit task two')
        await s.page.keyboard.press('Meta+ArrowLeft')
        await s.page.keyboard.press('Shift+ArrowUp')
        await s.page.keyboard.press('Shift+ArrowUp')
      },
    })

    // Two new rows of the day selected by Shift+↑, then the rows' toolbar's
    // tags and a property (backlog #112, parts 2 and 3): a tag put on both,
    // a property its tag gives set on both, and the tag taken off both, each
    // a pick in the toolbar's picker. The picker opens in the set-up.
    const twoNewRows = async () => {
      await onDay()
      for (const words of ['audit row one', 'audit row two']) {
        await s.page.keyboard.press('Enter')
        await s.page.keyboard.type(words)
      }
      await s.page.keyboard.press('Meta+ArrowLeft')
      await s.page.keyboard.press('Shift+ArrowUp')
      await s.page.keyboard.press('Shift+ArrowUp')
    }
    const pickerOpen = async (action: string, typed: string) => {
      await s.page.locator(`[data-action="${action}"]`).click()
      if (typed !== '') await s.page.locator('.picker-search').pressSequentially(typed, { delay: 40 })
      await s.page.locator('.picker-item').first().waitFor()
      await pause(s.page, 300)
    }
    await step('Add tag to a selection', () => s.page.keyboard.press('Enter'), {
      prepare: async () => {
        await twoNewRows()
        const def = await invokeIn<{ id: string }>(s.page, 'create_property_definition', { name: 'Audit hold', propType: 'free', multi: false })
        await invokeIn(s.page, 'add_tag_property', { tag: 'audit_cargo', propertyId: def.id })
        await pickerOpen('row.add-tag', 'audit_cargo')
      },
    })
    await step('Set property on a selection', () => s.page.keyboard.press('Enter'), {
      prepare: async () => {
        await pickerOpen('selection.set-property', '')
        await s.page.keyboard.press('Enter')
        await s.page.locator('.picker-search').pressSequentially('grain', { delay: 40 })
        await s.page.locator('.picker-item').first().waitFor()
        await pause(s.page, 300)
      },
    })
    await step('Remove tag from a selection', () => s.page.keyboard.press('Enter'), { prepare: () => pickerOpen('selection.remove-tag', '') })

    // Page layouts, a calendar level's tag and an export (backlog #1590).
    await pageSteps({ s, t, step, call, only: ONLY, openUrl, pause })

    // A gesture that saved is followed by its save's later work, `<gesture>, after` (harness.ts).
    // What comes from outside, and what runs with nothing pressed.
    await step('a live reload', async () => {
      // The page's heading, a word longer: the line before its drawer, in its file.
      const file = s.fileOf(t.page.id)
      const org = readFileSync(file, 'utf8')
      const at = org.indexOf(`\n:PROPERTIES:\n:ID: ${t.page.id}`)
      if (at === -1) throw new Error('the page has no drawer to find it by')
      writeFileSync(file, `${org.slice(0, at)} edited${org.slice(at)}`)
    }, { quiet: 6000, settle: true })
    await step('a phone capture filed', async () => {
      const folder = join(s.dir, 'captures')
      mkdirSync(folder, { recursive: true })
      const id = randomUUID()
      // Filed on the busiest day, so what it writes is the same whatever day the run is (EA15c).
      const day = t.day.title.slice(0, 10)
      const capture = { version: 1, day, draft: { id, content: 'Captured on the phone', note: '', tags: [], task: null, createdAt: Date.now() } }
      writeFileSync(join(folder, `.${id}.json.tmp`), JSON.stringify(capture))
      renameSync(join(folder, `.${id}.json.tmp`), join(folder, `${id}.json`))
    }, { quiet: 6000 })
    await step('a minute idle', () => pause(s.page, 60_000), { quiet: 500 })
    // What runs in the window with nothing pressed, by function, and the
    // animations that keep the GPU drawing. Apart from the minute: the
    // profiler's own sampling costs the window CPU.
    await step('ten seconds idle, profiled', () => pause(s.page, 10_000), { quiet: 500, profile: true })

    // A second computer on the same folder (EA13; EA15): its first open joins
    // the document, then it takes what this one writes, a large change among
    // them (E21), whose log step here is E25's.
    try {
      const peer = PEER ? await s.joinPeer() : null
      if (peer !== null) {
        await step('type a word, a second computer open', () => s.page.keyboard.type(' shared', { delay: 60 }), {
          prepare: async () => {
            await onDay()
            await peer.watch()
          },
        })
        await peer.took('taken: a word')
      }
      const tagRow = s.page
        .locator('.outline-item-row', { has: s.page.locator('.block-editor-input', { hasText: new RegExp(`^${t.tag.name}$`) }) })
        .first()
      // The tag's name is the workspace's, so the gesture's name, a key of
      // `budgets.json`, names no tag; the run's first line names it (EA15c).
      await step('delete the tag on the most rows', async () => {
        await s.page.locator('.confirm-dialog').getByRole('button', { name: 'Delete tag' }).click()
      }, {
        prepare: async () => {
          await gotoSection(s.page, 'Tags')
          await pause(s.page, 1000)
          await tagRow.click({ button: 'right' })
          await pause(s.page, 400)
          await s.page.locator('.block-context-menu').getByText('Delete', { exact: false }).first().click()
          await s.page.locator('.confirm-dialog').waitFor({ timeout: 60_000 })
          await peer?.watch()
        },
        max: 600_000,
      })
      await peer?.took('taken: a tag deleted')
      await peer?.watch()
      await step('undo the tag deleted', () => s.page.keyboard.press('Meta+z'), { max: 600_000 })
      await peer?.took('taken: its undo')
      await peer?.close()
      // Cancel (EA15d part 4, #1228): the same delete again, cancelled as its
      // line shows. A delete is over before its line can be cancelled when it
      // is short (a tag on fewer than 2,500 rows ends in under 0.6 s), so the
      // gesture runs in an app of its own: a row a slice with a second
      // between two, which makes the cancel land at the same place on every
      // workspace, after the first slice or two, and the count of what it
      // undoes the same at every size. The rollback is the gesture, so there
      // is no set-up inside the step. The app is started again as it was after
      // it, so no other gesture meets the slowed slices.
      if (ONLY === null || ONLY.has('cancel the tag deleted')) {
        await s.restart({ ALEPH_SLICE_MS: '0', ALEPH_SLICE_PAUSE_MS: '1000' })
        const slowTag = s.page
          .locator('.outline-item-row', { has: s.page.locator('.block-editor-input', { hasText: new RegExp(`^${t.tag.name}$`) }) })
          .first()
        const cancel = s.page.locator('.toast').getByRole('button', { name: 'Cancel' })
        await gotoSection(s.page, 'Tags')
        await pause(s.page, 1000)
        await slowTag.click({ button: 'right' })
        await pause(s.page, 400)
        await s.page.locator('.block-context-menu').getByText('Delete', { exact: false }).first().click()
        await s.page.locator('.confirm-dialog').waitFor({ timeout: 60_000 })
        await s.page.locator('.confirm-dialog').getByRole('button', { name: 'Delete tag' }).click()
        await cancel.waitFor({ timeout: 60_000 })
        await step('cancel the tag deleted', () => s.page.keyboard.press('Escape'), { max: 600_000 })
        await pause(s.page, 2000)
        await s.restart()
        // The window keeps what it learned of the Notebook's rows for its
        // session, and the run's first steps had shown it. A started window
        // has not, and leaving the Graph for the Notebook asked again for
        // each of its rows (15 calls at both sizes, backlog #1629): the
        // Notebook is shown once here, so the steps below meet the window as
        // the run left it.
        await gotoSection(s.page, 'Notebook')
        await s.quiet()
      }
    } catch (err) {
      failed.push('a second computer')
      console.log(`a second computer: FAILED ${String(err instanceof Error ? err.message.split('\n')[0] : String(err))}`)
    }
    // The Graph last: its layout held the window for minutes after it at the
    // larger sizes, inside the gestures that followed (E3). Leaving it is a
    // gesture of its own, the ten seconds after it included. Home is pressed
    // where it sits, as a person's click arrives: a locator's click first
    // waits for frames, and a tick of the layout holds one a second and a
    // half at 25,000 blocks.
    const home = await s.page.locator('.sidebar-item-label', { hasText: 'Notebook' }).first().boundingBox()
    // The Map (docs/plans/map-section.md, part 2): every place with its kept
    // counts, and a note written beside it, which moves a pin's count.
    await step('the Map', () => gotoSection(s.page, 'Map'))
    await step('a note beside the Map', async () => {
      const position = await keyAfterLast(s.page, '00000000-0000-0000-0000-000000000008')
      await s.page.evaluate(async (at) => {
        const aleph = (window as unknown as { aleph: { invoke: (c: string, a: unknown) => Promise<unknown> } }).aleph
        const pins = (await aleph.invoke('map_pins', {})) as Array<{ id: string; name: string }>
        const place = pins[0]
        if (place === undefined) throw new Error('no places in this workspace')
        await aleph.invoke('create_block', { content: `Written beside the map, at [[id:${place.id}][${place.name}]]`, blockType: null, parentId: '00000000-0000-0000-0000-000000000008', position: at })
      }, position)
    })
    await step('the Graph', () => gotoSection(s.page, 'Graph'), { max: 600_000 })
    // A node near the middle of the screen, read from the scene as drawn (`__graphNow`).
    const nodeOnScreen = () =>
      s.page.evaluate(() => {
        const view = document.querySelector<HTMLElement & { __graphNow?: () => { nodes: Array<{ sx: number; sy: number; sr: number; hidden: boolean }> } }>('.graph-view')
        const r = view?.getBoundingClientRect()
        if (view?.__graphNow === undefined || r === undefined) return null
        const cx = r.left + r.width / 2
        const cy = r.top + r.height / 2
        let best: { x: number; y: number } | null = null
        let bestD = Infinity
        for (const n of view.__graphNow().nodes) {
          if (n.hidden || n.sr < 2 || n.sx < r.left + 40 || n.sx > r.right - 40 || n.sy < r.top + 40 || n.sy > r.bottom - 40) continue
          const d = Math.hypot(n.sx - cx, n.sy - cy)
          if (d < bestD) {
            bestD = d
            best = { x: n.sx, y: n.sy }
          }
        }
        return best
      })
    let node: { x: number; y: number } | null = null
    await step('drag a node in the Graph', async () => {
      if (node === null) throw new Error('no node on screen')
      await s.page.mouse.move(node.x, node.y)
      await s.page.mouse.down()
      for (let i = 1; i <= 12; i++) await s.page.mouse.move(node.x + i * 15, node.y + i * 6)
      await s.page.mouse.up()
    }, { prepare: async () => { node = await nodeOnScreen() } })
    await step('the local graph, depth 2', async () => {
      if (node === null) throw new Error('no node on screen')
      await s.page.mouse.click(node.x, node.y)
    }, {
      prepare: async () => {
        await s.page.locator('.graph-control-row', { hasText: 'Local graph' }).click()
        await pause(s.page, 1000)
        node = await nodeOnScreen()
      },
      max: 300_000,
    })
    await s.page.locator('.graph-control-row', { hasText: 'Local graph' }).click().catch(() => {})
    await pause(s.page, 2000)
    await step('leaving the Graph', async () => {
      if (home === null) throw new Error('no Home in the sidebar')
      await s.page.mouse.click(home.x + home.width / 2, home.y + home.height / 2)
      await pause(s.page, 10_000)
    })
    await s.relaunch()
  } finally {
    console.log(`saved ${saveRun(s.run)}${failed.length > 0 ? `; failed: ${failed.join(', ')}` : ''}`)
    await s.close()
  }
})
