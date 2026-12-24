// What a property value cell does, pinned before it was refactored — and
// green after.
//
// These are CHARACTERISATION tests, written on 2026-09-24 against the
// 1,269-line parallel renderer that `PropertyValueOutlineItem` used to be
// (stage 4, docs/plans/property-value-fold.md). They describe behaviour, not
// implementation, which is what let them verify the fold: every case below
// passed unchanged from the first commit of the refactor to the last.
//
// They stay because the fold made a value cell depend on `OutlineItem`, so a
// change to the row primitive can now break a property field — which is the
// price of having one renderer, and the reason to keep the receipts.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { settingsRowLabels } from './field-settings.js'
import { gotoSection, launchWith, openFieldFromTray, VALUE_EDITING, workspaceText } from './workspace.js'
import { lineEndKey } from './line-keys.js'
import type { Page } from 'playwright'
import { propertyTexts } from '../test-support/org-text.js'
import { fieldOf, openDraftPane } from './value-cells.js'

/**
 * Open `Draft`'s properties pane, where both bound properties are empty, and
 * open both fields from the tray into the table.
 */
async function openDraft(page: Page) {
  await openDraftPane(page)
  await openFieldFromTray(page, 'Status')
  await openFieldFromTray(page, 'Stage')
}

/** The value rows of the property whose key cell reads `key`. */
function valuesOf(page: Page, key: string) {
  return fieldOf(page, key).locator('.property-field-values .outline-item-row')
}

/** Click the `+` of that property and land in the new editable cell. */
async function addValueTo(page: Page, key: string) {
  await fieldOf(page, key)
    .locator('.outline-item-add-row')
    .first()
    .click()
  await page.waitForTimeout(500)
}

/** Types `text` into a new value of `status`, then clicks the pane's title, which leaves the value and lets it save. */
async function typeAValue(page: Page, text: string) {
  await addValueTo(page, 'status')
  await page.keyboard.type(text)
  await page.locator('.hoist-title, .section-title').first().click()
  await page.waitForTimeout(700)
}

async function withDraft(fn: (page: Page) => Promise<void>) {
  const ws = await launchWith(VALUE_EDITING)
  try {
    await openDraft(ws.page)
    await fn(ws.page)
  } finally {
    await ws.close()
  }
}

test.describe('typing in a value cell', () => {
  test('text lands, and the caret stays after it', async () => {
    await withDraft(async (page) => {
      await addValueTo(page, 'status')
      await page.keyboard.type('shipped')
      await page.waitForTimeout(300)
      const cell = valuesOf(page, 'status').first().locator('.block-editor-input')
      await expect(cell).toHaveText('shipped')
      // Caret at the end: typing more appends instead of prepending.
      await page.keyboard.type('!')
      await page.waitForTimeout(300)
      await expect(cell).toHaveText('shipped!')
    })
  })

  test('the value survives a blur and a reload of the pane', async () => {
    await withDraft(async (page) => {
      await typeAValue(page, 'shipped')
      await expect(valuesOf(page, 'status').first()).toContainText('shipped')
    })
  })
})

test.describe('Enter and Backspace', () => {
  test('Enter on a filled value adds a second one', async () => {
    await withDraft(async (page) => {
      await addValueTo(page, 'status')
      await page.keyboard.type('first')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(600)
      await page.keyboard.type('second')
      await page.waitForTimeout(400)
      const rows = valuesOf(page, 'status')
      await expect(rows).toHaveCount(2)
      await expect(rows.nth(0)).toContainText('first')
      await expect(rows.nth(1)).toContainText('second')
    })
  })

  // Enter on a selection takes the selected text out and splits the value
  // there, as in a plain row (backlog 01a21a27-f986).
  async function selectInValue(page: Page, from: number, to: number) {
    await page.evaluate(([from, to]) => {
      const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
      const el = document.activeElement as HTMLElement
      const range = document.createRange()
      range.setStart(inPage(el.firstChild), inPage(from))
      range.setEnd(inPage(el.firstChild), inPage(to))
      const sel = inPage(window.getSelection())
      sel.removeAllRanges()
      sel.addRange(range)
    }, [from, to])
  }
  async function textsOf(page: Page, key: string) {
    return valuesOf(page, key).locator('.block-editor-input').allInnerTexts()
  }

  test('Enter on a selection from the start of a value leaves an empty value above and keeps what followed', async () => {
    await withDraft(async (page) => {
      await addValueTo(page, 'status')
      await page.keyboard.type('one two three')
      await selectInValue(page, 0, 4)
      await page.keyboard.press('Enter')
      await expect.poll(() => textsOf(page, 'status')).toEqual(['', 'two three'])
      await page.waitForTimeout(600)
      await expect.poll(() => textsOf(page, 'status')).toEqual(['', 'two three'])
      // One undo brings back the text with its selection and takes the empty value away.
      await page.keyboard.press('ControlOrMeta+z')
      await expect.poll(() => textsOf(page, 'status')).toEqual(['one two three'])
      // Redo makes the same values in the same order: the empty value stays above the row.
      await page.keyboard.press('ControlOrMeta+Shift+z')
      await expect.poll(() => textsOf(page, 'status')).toEqual(['', 'two three'])
      await page.waitForTimeout(600)
      await expect.poll(() => textsOf(page, 'status')).toEqual(['', 'two three'])
    })
  })

  test('Enter on a selection in the middle of a value removes it and splits the value there', async () => {
    await withDraft(async (page) => {
      await addValueTo(page, 'status')
      await page.keyboard.type('one two three')
      await selectInValue(page, 3, 7)
      await page.keyboard.press('Enter')
      await expect.poll(() => textsOf(page, 'status')).toEqual(['one', ' three'.trimStart()])
    })
  })

  test('Enter on a selection that reaches the end of a value leaves an empty value after', async () => {
    await withDraft(async (page) => {
      await addValueTo(page, 'status')
      await page.keyboard.type('one two three')
      await selectInValue(page, 3, 13)
      await page.keyboard.press('Enter')
      await expect.poll(() => textsOf(page, 'status')).toEqual(['one', ''])
    })
  })

  test('Backspace on an empty value removes it, and the block survives', async () => {
    await withDraft(async (page) => {
      await addValueTo(page, 'status')
      await page.keyboard.type('keep me')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(600)
      // A second, empty value. Backspace in it should take it away.
      await page.keyboard.press('Backspace')
      await page.waitForTimeout(700)
      await expect(valuesOf(page, 'status')).toHaveCount(1)
      await expect(valuesOf(page, 'status').first()).toContainText('keep me')
      // The block holding the property is untouched.
      await expect(page.locator('.hoist-title, .block-editor-input').first()).toBeVisible()
    })
  })
})

// A value typed in its field is a node that lives there alone: deleted, it
// goes to the Trash with its text, and Cmd+Z brings both back (2026-11-14).
test('a value deleted from its field goes to the Trash, and undo brings it back', async () => {
  const ws = await launchWith(VALUE_EDITING)
  const { page } = ws
  try {
    await openDraft(page)
    await typeAValue(page, 'Joaquim')
    await valuesOf(page, 'status').first().locator('.block-editor-input').click()
    await page.keyboard.press('ControlOrMeta+Shift+Backspace')
    await expect(valuesOf(page, 'status').filter({ hasText: 'Joaquim' })).toHaveCount(0)
    await gotoSection(page, 'Trash')
    await expect(page.locator('.trash-entry .block-editor-input', { hasText: /^Joaquim$/ })).toHaveCount(1)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(page.locator('.trash-entry .block-editor-input', { hasText: /^Joaquim$/ })).toHaveCount(0)
    // The value is back in Draft's field, in the file.
    await expect.poll(() => propertyTexts(workspaceText(ws.dir), 'status').join('\n')).toMatch(/^(Joaquim|\[\[id:[^\]]+\]\[Joaquim\]\])$/mu)
  } finally {
    await ws.close()
  }
})

// The Trash names the row and the field a deleted value came from
// (docs/plans/restore-puts-links-back.md, backlog #68): the row's path,
// then the field's name, kept in the trash file for a rebuild.
test('a value deleted from its field is listed under the row and the property it came from, after Restore’s undo and with the app’s data gone too', async () => {
  const ws = await launchWith(VALUE_EDITING)
  let page = ws.page
  try {
    await openDraft(page)
    await typeAValue(page, 'Second thoughts')
    await valuesOf(page, 'status').first().locator('.block-editor-input').click()
    await page.keyboard.press('ControlOrMeta+Shift+Backspace')
    await expect(valuesOf(page, 'status').filter({ hasText: 'Second thoughts' })).toHaveCount(0)
    await gotoSection(page, 'Trash')
    const entryIn = (p: Page) => p.locator('.trash-entry').filter({ has: p.locator('.block-editor-input', { hasText: /^Second thoughts$/ }) })
    const crumbs = (p: Page) => entryIn(p).locator('.trash-entry-line .crumb')
    await expect(crumbs(page)).toHaveText([/Library/, 'Draft', 'status'])
    await expect
      .poll(() => {
        try {
          return readFileSync(join(ws.dir, '.aleph', 'trash.org'), 'utf8')
        } catch {
          return ''
        }
      })
      .toMatch(/:TRASHED_FIELD: \[\[id:[^\]]+\]\] \[\[id:[^\]]+\]\]/)
    await entryIn(page).locator('.trash-entry-line').hover()
    await entryIn(page).getByRole('button', { name: 'Restore' }).click()
    await expect(entryIn(page)).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(crumbs(page)).toHaveText([/Library/, 'Draft', 'status'])
    page = await ws.reopen()
    await gotoSection(page, 'Trash')
    await expect(crumbs(page)).toHaveText([/Library/, 'Draft', 'status'])
  } finally {
    await ws.close()
  }
})

// A field added from its chip mounts with the caret after its + (the
// Inbox, 2026-10-27, and an answer, 2026-11-14): a paste there is taken at
// once, an image as the field's value, a line of text as its start.
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

test('a field opened from its chip takes an image pasted at once, as its value', async () => {
  const ws = await launchWith(VALUE_EDITING)
  const { page } = ws
  try {
    await openDraftPane(page)
    await openFieldFromTray(page, 'Status')
    // The caret blinks on the field's + row: that row holds the focus.
    await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains('outline-item-add-row'))).toBe(true)
    await page.evaluate(async (b64) => {
      const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      const dt = new DataTransfer()
      dt.items.add(new File([bytes], 'face.png', { type: 'image/png' }))
      inPage(document.activeElement).dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    }, PNG_BASE64)
    await expect.poll(() => propertyTexts(workspaceText(ws.dir), 'status').join('\n')).toMatch(/^\[\[file:assets\/[^\]]*face[^\]]*\.png\]/mu)
  } finally {
    await ws.close()
  }
})

test('a field opened from its chip takes Cmd+V of a line of text at once, as its start', async () => {
  const ws = await launchWith(VALUE_EDITING)
  const { page, app } = ws
  try {
    await openDraftPane(page)
    await openFieldFromTray(page, 'Status')
    await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains('outline-item-add-row'))).toBe(true)
    await app.evaluate(({ clipboard }) => clipboard.writeText('shipped'))
    await page.keyboard.press('ControlOrMeta+v')
    await expect(valuesOf(page, 'status').first().locator('.block-editor-input')).toHaveText('shipped')
  } finally {
    await ws.close()
  }
})

test.describe('the candidate list', () => {
  test('a fixed property offers its Options', async () => {
    await withDraft(async (page) => {
      await addValueTo(page, 'stage')
      await page.waitForTimeout(600)
      const popup = page.locator('.mention-autocomplete').first()
      await expect(popup).toBeVisible()
      const text = await popup.innerText()
      expect(text).toContain('Backlog')
      expect(text).toContain('Todo')
      expect(text).toContain('Doing')
    })
  })

  test('a freeform property with suggestions on offers prior values', async () => {
    await withDraft(async (page) => {
      // Give `status` a value, then start a second one: the first should be
      // offered back as a prior value for the same property.
      await addValueTo(page, 'status')
      await page.keyboard.type('shipped')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(700)
      await page.keyboard.type('shi')
      await page.waitForTimeout(1200)
      // It opens, and it reuses `.mention-autocomplete` as its surface —
      // there is no separate suggestion class. Pinned because the fold
      // touches which popup a value cell owns.
      const popup = page.locator('.mention-autocomplete').first()
      await expect(popup).toBeVisible()
      await expect(popup).toContainText('shipped')
    })
  })
})

// A saved value picked from the list (a band's page, 2026-11-18):
// the pick replaced the cell's own value and Cmd+Z did nothing, and a long
// web address picked ran past the table's right edge.
test.describe('a saved value picked', () => {
  const ADDRESS = 'https://arquivo.pt/wayback/20261118173000/https://www.tidewaterquartet.com/discography/the-night-1999-rykodisc-remastered-edition'
  const WITH_ADDRESS = VALUE_EDITING.replace(
    '*** Anchor target',
    `*** Older draft  :task:\n:PROPERTIES:\n:ID: aa000000-0000-4000-a000-000100000019\n:CREATED: [2026-09-23 Wed 09:00]\n:status: ${ADDRESS}\n:END:\n*** Anchor target`,
  )

  async function pickAddress(page: Page) {
    await openDraftPane(page)
    await openFieldFromTray(page, 'Status')
    await page.keyboard.type('arquivo')
    const popup = page.locator('.mention-autocomplete').first()
    await expect(popup).toContainText('tidewaterquartet')
    await popup.locator('.mention-autocomplete-item').first().dispatchEvent('mousedown')
    await expect(valuesOf(page, 'status').first().locator('.pill-widget')).toBeVisible()
  }

  test('stays inside the table, its box around all of its text', async () => {
    const ws = await launchWith(WITH_ADDRESS)
    try {
      await pickAddress(ws.page)
      const geo = await ws.page.evaluate(() => {
        const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
        const table = inPage(document.querySelector('.property-table')).getBoundingClientRect()
        const widget = inPage(document.querySelector('.property-field-values .pill-widget'))
        const range = document.createRange()
        range.selectNodeContents(inPage(widget.querySelector('.clone-pill')))
        const lines = [...range.getClientRects()]
        return { table: table.right, widget: widget.getBoundingClientRect().right, text: Math.max(...lines.map(r => r.right)), lines: lines.length }
      })
      expect(geo.lines).toBeGreaterThan(1)
      expect(geo.text).toBeLessThanOrEqual(geo.widget + 0.5)
      expect(geo.widget).toBeLessThanOrEqual(geo.table)
    } finally {
      await ws.close()
    }
  })

  test('Cmd+Z puts back the value it replaced', async () => {
    const ws = await launchWith(WITH_ADDRESS)
    const { page } = ws
    try {
      await pickAddress(page)
      await page.keyboard.press('ControlOrMeta+z')
      await expect(valuesOf(page, 'status').first()).toHaveText('arquivo')
      await expect.poll(() => propertyTexts(workspaceText(ws.dir), 'status').join('\n')).toMatch(/^(arquivo|\[\[id:[^\]]+\]\[arquivo\]\])$/mu)
    } finally {
      await ws.close()
    }
  })

  // A value typed in the cell before (the answer of 2026-11-20): the pick
  // lists it in the Trash as it stood when the cell was entered, and the
  // letters typed to find the pick make no entry.
  test('lists the value it replaced in the Trash, as it stood when the cell was entered', async () => {
    const ws = await launchWith(WITH_ADDRESS)
    const { page } = ws
    try {
      await openDraftPane(page)
      await openFieldFromTray(page, 'Status')
      await page.keyboard.type('Joaquim')
      await page.locator('.hoist-title, .section-title').first().click()
      await expect.poll(() => propertyTexts(workspaceText(ws.dir), 'status').join('\n')).toMatch(/^(Joaquim|\[\[id:[^\]]+\]\[Joaquim\]\])$/mu)
      const cell = valuesOf(page, 'status').first().locator('.block-editor-input')
      await cell.click()
      await page.keyboard.press(lineEndKey)
      for (const key of Array.from('Joaquim', () => 'Backspace')) await page.keyboard.press(key)
      await page.keyboard.type('arquivo')
      await expect(cell).toHaveText('arquivo')
      // The typed letters saved to the value's node before the pick (the
      // editor saves 300 ms after the last key; the field's label waits for
      // the edit to end).
      await page.waitForTimeout(1000)
      const popup = page.locator('.mention-autocomplete').first()
      await expect(popup).toContainText('tidewaterquartet')
      await popup.locator('.mention-autocomplete-item', { hasText: 'tidewaterquartet' }).first().dispatchEvent('mousedown')
      await expect(valuesOf(page, 'status').first().locator('.pill-widget')).toBeVisible()
      await gotoSection(page, 'Trash')
      await expect(page.locator('.trash-entry .block-editor-input', { hasText: /^Joaquim$/ })).toHaveCount(1)
      await expect(page.locator('.trash-entry .block-editor-input', { hasText: /arquivo/ })).toHaveCount(0)
      // Cmd+Z takes the entry away again.
      await page.keyboard.press('ControlOrMeta+z')
      await expect(page.locator('.trash-entry .block-editor-input', { hasText: /^Joaquim$/ })).toHaveCount(0)
    } finally {
      await ws.close()
    }
  })
})

test.describe('mentions and pills', () => {
  test('@ opens the mention popup and Enter inserts a pill', async () => {
    await withDraft(async (page) => {
      await addValueTo(page, 'status')
      await page.keyboard.type('@Anchor')
      await page.waitForTimeout(900)
      const popup = page.locator('.mention-autocomplete').first()
      await expect(popup).toBeVisible()
      await expect(popup).toContainText('Anchor target')
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(700)
      await expect(valuesOf(page, 'status').first()).toContainText('Anchor target')
    })
  })

  // A link typed into a new value, then the cell left (backlog #1928): the
  // cell was entered empty, so it hands over no text, and one Cmd+Z takes the
  // link back with its typing, the value on its own node again, empty. Before,
  // the undo bound the value to the link's node again, and nothing held its own.
  test('Cmd+Z takes back a link typed into a new value in one step', async () => {
    const ws = await launchWith(VALUE_EDITING)
    const { page } = ws
    try {
      await openDraft(page)
      await addValueTo(page, 'status')
      await page.keyboard.type('@Anchor')
      await page.waitForTimeout(900)
      await expect(page.locator('.mention-autocomplete').first()).toContainText('Anchor target')
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
      await page.locator('.hoist-title, .section-title').first().click()
      await expect.poll(() => propertyTexts(workspaceText(ws.dir), 'status').join('\n')).toContain('Anchor target')
      await page.keyboard.press('ControlOrMeta+z')
      await expect(valuesOf(page, 'status')).toHaveCount(1)
      await expect(valuesOf(page, 'status').first()).toHaveText('')
      await expect.poll(() => propertyTexts(workspaceText(ws.dir), 'status').join('\n')).not.toContain('Anchor target')
    } finally {
      await ws.close()
    }
  })

  test('the row carries a bullet and a context menu like any block row', async () => {
    await withDraft(async (page) => {
      await typeAValue(page, 'shipped')
      const row = valuesOf(page, 'status').first()
      await expect(row.locator('.outline-item-bullet')).toHaveCount(1)
      await row.click({ button: 'right' })
      await page.waitForTimeout(400)
      const menu = page.locator('.block-context-menu')
      await expect(menu).toBeVisible()
      // §10a case B, closed 2026-09-23 — the menu comes from the block.
      await expect(menu).toContainText('Turn into search node')
      // Offered only for a block the graph draws (the word, 2026-10-16),
      // and a value that lives only in its field draws none: its links are
      // drawn from the rows holding it (docs/plans/graph-values.md).
      await expect(menu).not.toContainText('Show in graph')
    })
  })
})

test.describe('a value cell is a row', () => {
  test('it identifies itself by its value, having no placement', async () => {
    // Written before the fold to record what a value row could not do, and
    // flipped after: the first two assertions held throughout — a value has
    // no placement and never will — while the third is what the fold bought.
    await withDraft(async (page) => {
      await typeAValue(page, 'shipped')
      const row = valuesOf(page, 'status').first()
      await expect(row).not.toHaveAttribute('data-placement-id', /./)
      await expect(row).toHaveAttribute('data-property-value-id', /./)
      // Both identities resolve to one row key, which is what the marquee,
      // the selection set and the collapse state are all keyed on.
      await expect(row).toHaveAttribute('data-row-key', /^value:/)
    })
  })

  test('a definition used as a value keeps its settings rows', async () => {
    // The gap the fold closed, from the user's side: the same block shows
    // the same affordances wherever it is rendered. Before the fold a value
    // cell never asked what role its block had, so a property definition
    // dropped into a field came out as plain text.
    await withDraft(async (page) => {
      await addValueTo(page, 'status')
      // @-mention the `stage` DEFINITION into the value. Note the mention
      // popup opens at all while this property has saved-value suggestions
      // turned on — the two popups coordinate instead of fighting.
      await page.keyboard.type('@stage')
      await page.waitForTimeout(900)
      await expect(page.locator('.mention-autocomplete').first()).toBeVisible()
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(600)
      // Blur: a sole link rebinds the value at the block it names, so the
      // value now IS the definition rather than text that mentions it.
      await page.locator('.hoist-title, .section-title').first().click()
      await page.waitForTimeout(900)
      const row = valuesOf(page, 'status').first()
      await expect(row).toContainText('stage')
      await row.locator('.outline-item-bullet').first().click()
      await page.waitForTimeout(600)
      // Their words: in a value's narrow cell the part-of line wraps.
      // The rows the value's own fold shows: the definition's type, multi flag and values.
      expect(await settingsRowLabels(page)).toEqual(expect.arrayContaining(['Type', 'Multi', 'Values']))
    })
  })
})
