// A row's gesture paints at its key (P4, docs/plans/p4-instant-row-move.md):
// the first frame after the key shows its whole result, before the main
// process answers, and nothing moves after it. Each case reads the outline
// in the first animation frame after the key, from a capture listener, and
// again once the answer has landed.

import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, invokedCalls, launchWith, tapInvokes, workspaceFiles, type Workspace } from './workspace.js'
import { exactly } from './rows.js'
import {
  STAMP,
  backspaceEmptied,
  caretAtEnd,
  drawer,
  editorOf,
  firstFrameAndAfter,
  focusMark,
  pillOf,
  readCaret,
  readOutline,
  withHome,
  withPills,
} from './at-key-frames.js'

test.describe('a row gesture at its key', () => {
  test('Tab and Shift+Tab: the first frame shows the move, and nothing moves after', async () => {
    await withHome(async (page) => {
      await caretAtEnd(page, 'Charlie')
      const tab = await firstFrameAndAfter(page, 'Tab')
      expect(tab.first).toContain('  Charlie')
      expect(tab.after).toEqual(tab.first)
      const out = await firstFrameAndAfter(page, 'Shift+Tab')
      expect(out.first).toContain('Charlie')
      expect(out.first).not.toContain('  Charlie')
      expect(out.after).toEqual(out.first)
    })
  })

  test('Tab under a closed row with rows opens it, its rows in the first frame', async () => {
    await withHome(async (page) => {
      await editorOf(page, 'Bravo').click()
      await page.keyboard.press('ControlOrMeta+ArrowUp')
      await page.waitForTimeout(300)
      await caretAtEnd(page, 'Charlie')
      const { first, after } = await firstFrameAndAfter(page, 'Tab')
      expect(first.slice(1, 5)).toEqual(['Bravo', '  b1', '  b2', '  Charlie'])
      expect(after).toEqual(first)
    })
  })

  test('Enter makes its row in the first frame, the tail in it', async () => {
    await withHome(async (page) => {
      await editorOf(page, 'Delta').click()
      await page.evaluate(() => {
        const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
        const el = document.activeElement as HTMLElement
        const range = document.createRange()
        range.setStart(inPage(el.firstChild), 3)
        range.collapse(true)
        inPage(window.getSelection()).removeAllRanges()
        inPage(window.getSelection()).addRange(range)
      })
      await page.waitForTimeout(250)
      const { first, after } = await firstFrameAndAfter(page, 'Enter')
      const at = first.indexOf('Del')
      expect(first.slice(at, at + 2)).toEqual(['Del', 'ta'])
      expect(after).toEqual(first)
    })
  })

  test('three Tabs pressed at once land three levels in', async () => {
    await withHome(async (page) => {
      await caretAtEnd(page, 'Delta')
      await page.keyboard.press('Tab')
      await caretAtEnd(page, 'Echo')
      // Echo under Charlie, then under Delta, then nowhere further: one key
      // after another, no pause between.
      await page.keyboard.press('Tab')
      await page.keyboard.press('Tab')
      await page.waitForTimeout(600)
      const lines = await page.evaluate(readOutline)
      expect(lines).toContain('    Echo')
    })
  })

  test('an open row moves with its rows, in the first frame', async () => {
    await withHome(async (page) => {
      await caretAtEnd(page, 'Bravo')
      const { first, after } = await firstFrameAndAfter(page, 'Tab')
      const at = first.indexOf('  Bravo')
      expect(first.slice(at, at + 3)).toEqual(['  Bravo', '    b1', '    b2'])
      expect(after).toEqual(first)
    })
  })

  test('the tick, Cmd+Shift+↑ and Backspace on an empty row paint at the key', async () => {
    await withHome(async (page) => {
      await caretAtEnd(page, 'Foxtrot')
      const tick = await firstFrameAndAfter(page, 'ControlOrMeta+Enter')
      expect(tick.first.find((l) => l.endsWith('Foxtrot'))).toMatch(/\[done\]/)
      expect(tick.after).toEqual(tick.first)

      await caretAtEnd(page, 'Echo')
      const up = await firstFrameAndAfter(page, 'ControlOrMeta+Shift+ArrowUp')
      expect(up.first.indexOf('Echo')).toBeLessThan(up.first.indexOf('Delta'))
      expect(up.after).toEqual(up.first)

      await caretAtEnd(page, 'Charlie')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(400)
      const gone = await firstFrameAndAfter(page, 'Backspace', readCaret)
      expect(gone.first.filter((l) => l.replace(/ \[caret \d+ of \d+\]$/, '').trim() === '')).toEqual([])
      // The caret at the end of the row above, in the same frame (#1927).
      expect(gone.first.filter((l) => l.includes('[caret'))).toEqual(['Charlie [caret 7 of 7]'])
      expect(gone.after).toEqual(gone.first)
    })
  })

  test('Backspace on the first row under the title, or on an empty row it keeps, lands the caret above in the same frame', async () => {
    await withHome(async (page) => {
      // Under a hoisted node, the title takes the caret at its end (#1941).
      await caretAtEnd(page, 'Bravo')
      await page.keyboard.press('ControlOrMeta+.')
      await expect(page.locator('.hoist-title')).toHaveText(['Bravo'])
      const gone = await backspaceEmptied(page, 'b1')
      expect(gone.first.filter((l) => l.trim() === '')).toEqual([])
      expect(gone.first.filter(focusMark)).toEqual(['title Bravo [caret 5 of 5]'])
      expect(gone.after).toEqual(gone.first)
      // Back on Home, a row with rows stays, and the caret leaves it at the key.
      await page.keyboard.press('ControlOrMeta+Shift+.')
      const kept = await backspaceEmptied(page, 'Bravo')
      expect(kept.first.filter((l) => l.trim() === '')).toEqual([''])
      expect(kept.first.filter(focusMark)).toEqual(['Alpha [caret 5 of 5]'])
      expect(kept.after).toEqual(kept.first)
    })
  })

  test('Tab into a closed row a view sorts lands the row in its sorted place, in the first frame', async () => {
    const ws = await launchWith(`* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Sorted
:PROPERTIES:
:ID: 00000000-0000-0000-0000-0000000000a1
:CREATED: ${STAMP}
:SORT: text
:END:
**** Zulu
**** Mike
*** Kilo
`)
    try {
      await gotoSection(ws.page, 'Notebook')
      // The caret settles: the sorted row's rows, and Kilo's place among
      // them, are read ahead.
      await caretAtEnd(ws.page, 'Kilo')
      await ws.page.waitForTimeout(300)
      const { first, after } = await firstFrameAndAfter(ws.page, 'Tab')
      const at = first.indexOf('Sorted')
      expect(first.slice(at, at + 4)).toEqual(['Sorted', '  Kilo', '  Mike', '  Zulu'])
      expect(after).toEqual(first)
    } finally {
      await ws.close()
    }
  })

  test('Shift+Tab out into a page a view sorts lands the row in its sorted place, in the first frame', async () => {
    const ws = await launchWith(`* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000008
:CREATED: ${STAMP}
:SORT: text
:END:
*** Bravo
**** alpha
*** Delta
`)
    try {
      await gotoSection(ws.page, 'Notebook')
      await editorOf(ws.page, 'Bravo').click()
      await ws.page.keyboard.press('ControlOrMeta+ArrowDown')
      await ws.page.waitForTimeout(300)
      await caretAtEnd(ws.page, 'alpha')
      await ws.page.waitForTimeout(300)
      const { first, after } = await firstFrameAndAfter(ws.page, 'Shift+Tab')
      expect(first.filter((l) => l.trim() !== '')).toEqual(['alpha', 'Bravo', 'Delta'])
      expect(after).toEqual(first)
    } finally {
      await ws.close()
    }
  })

  test('Cmd+D copies the row with its rows after it, in the first frame', async () => {
    await withHome(async (page) => {
      await caretAtEnd(page, 'Bravo')
      const { first, after } = await firstFrameAndAfter(page, 'ControlOrMeta+d')
      const at = first.indexOf('Bravo')
      expect(first.slice(at, at + 7)).toEqual(['Bravo', '  b1', '  b2', 'Bravo', '  b1', '  b2', 'Charlie'])
      expect(after).toEqual(first)
    })
  })

  test('a paste of an indented outline makes its rows in the first frame', async () => {
    await withHome(async (page, ws) => {
      await caretAtEnd(page, 'Delta')
      await ws.app.evaluate(({ clipboard }, t) => clipboard.writeText(t), '- one\n  - two\n- three')
      const { first, after } = await firstFrameAndAfter(page, 'ControlOrMeta+v')
      const at = first.indexOf('Delta')
      expect(first.slice(at, at + 5)).toEqual(['Delta', 'one', '  two', 'three', 'Echo'])
      expect(after).toEqual(first)
    })
  })

  test('Enter right after a row takes a tag paints at the key', async () => {
    await withHome(async (page) => {
      await caretAtEnd(page, 'Bravo')
      // A tag made and put on the row: what a row made under a block takes
      // is read again with the change.
      await page.keyboard.type(' #ide', { delay: 40 })
      await page.waitForTimeout(300)
      await page.keyboard.press('Enter')
      await page.waitForTimeout(800)
      // Enter in the same row, the caret never having settled anew: the new
      // row goes first under Bravo, which is open.
      const { first, after } = await firstFrameAndAfter(page, 'Enter')
      const at = first.indexOf('Bravo')
      expect(first.slice(at, at + 4)).toEqual(['Bravo', '  ', '  b1', '  b2'])
      expect(after).toEqual(first)
    })
  })

  test('undo and redo of a Tab paint at their keys', async () => {
    await withHome(async (page) => {
      await caretAtEnd(page, 'Charlie')
      await page.keyboard.press('Tab')
      await page.waitForTimeout(400)
      const undo = await firstFrameAndAfter(page, 'ControlOrMeta+z')
      expect(undo.first).toContain('Charlie')
      expect(undo.first).not.toContain('  Charlie')
      expect(undo.after).toEqual(undo.first)
      const redo = await firstFrameAndAfter(page, 'ControlOrMeta+Shift+z')
      expect(redo.first).toContain('  Charlie')
      expect(redo.after).toEqual(redo.first)
    })
  })
})

// A link alone on a row (docs/plans/exact-clones.md, decision 9): Enter, a
// merge and a Duplicate that make one or take one away paint at the key too
// (backlog, Outliner, 2026-11-19). Each node here is in the Library and in
// no other place, so a link alone to it stays a link, and nothing about the
// row waits on a read.
const GASPAR = 'lk000000-0000-4000-a000-000000000001'
const YOL = 'lk000000-0000-4000-a000-000000000002'
const XAV = 'lk000000-0000-4000-a000-000000000003'
const LINKS = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Met [[id:${GASPAR}][Gaspar]]
*** Alpha
*** [[id:${YOL}][Yolanda]]
${drawer('lk000000-0000-4000-a000-000000000012')}*** Bravo
*** [[id:${XAV}][Xavier]]
${drawer('lk000000-0000-4000-a000-000000000013')}*** Charlie
** Library
${drawer('00000000-0000-0000-0000-000000000002')}*** Gaspar
${drawer(GASPAR)}*** Yolanda
${drawer(YOL)}*** Xavier
${drawer(XAV)}`

async function withLinks(fn: (page: Page) => Promise<void>) {
  const ws = await launchWith(LINKS)
  try {
    await gotoSection(ws.page, 'Notebook')
    await expect(editorOf(ws.page, 'Charlie')).toBeVisible()
    await fn(ws.page)
  } finally {
    await ws.close()
  }
}

/**
 * The caret in the row reading `text`, its editor focused with no click (a
 * click on a link opens its node): before character `at` of its first
 * text node, at its start, or at its end.
 */
async function caretIn(page: Page, text: string, at: number | 'start' | 'end') {
  await editorOf(page, text).focus()
  await page.evaluate((at) => {
    const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
    const el = document.activeElement as HTMLElement
    const range = document.createRange()
    if (at === 'end') range.selectNodeContents(el)
    else if (at === 'start') range.setStart(el, 0)
    else range.setStart(inPage(el.firstChild), at)
    range.collapse(at !== 'end')
    inPage(window.getSelection()).removeAllRanges()
    inPage(window.getSelection()).addRange(range)
  }, at)
  // The caret settles: what the row's next gesture needs is read ahead.
  await page.waitForTimeout(250)
}

const trimmed = (lines: string[]) => lines.map((l) => l.trim())

test.describe('a link alone on a row, at its key', () => {
  test('Enter before a link makes the link alone on its row, in the first frame', async () => {
    await withLinks(async (page) => {
      await caretIn(page, 'Met Gaspar', 4)
      const { first, after } = await firstFrameAndAfter(page, 'Enter')
      const at = trimmed(first).indexOf('Met')
      expect(trimmed(first).slice(at, at + 2)).toEqual(['Met', 'Gaspar'])
      expect(trimmed(after)).toEqual(trimmed(first))
      // A link, and stays one: Gaspar is in no other place.
      const made = page.locator('.app-main .outline-item-row[data-placement-id]', { has: page.locator('.block-editor-input', { hasText: exactly('Gaspar') }) })
      await expect(made).toHaveCount(1)
      await expect(made.locator('.inline-link')).toHaveCount(1)
      await expect(made).not.toHaveClass(/is-virtual-pill/)
    })
  })

  test('Backspace at the start of a link alone merges it into the row above, in the first frame', async () => {
    await withLinks(async (page) => {
      await caretIn(page, 'Yolanda', 'start')
      const { first, after } = await firstFrameAndAfter(page, 'Backspace')
      expect(trimmed(first)).not.toContain('Yolanda')
      expect(trimmed(first)).toContain('AlphaYolanda')
      expect(trimmed(after)).toEqual(trimmed(first))
    })
  })

  test('Cmd+D copies a link alone after it, in the first frame', async () => {
    await withLinks(async (page) => {
      await caretIn(page, 'Xavier', 'end')
      const { first, after } = await firstFrameAndAfter(page, 'ControlOrMeta+d')
      const at = trimmed(first).indexOf('Bravo')
      expect(trimmed(first).slice(at, at + 4)).toEqual(['Bravo', 'Xavier', 'Xavier', 'Charlie'])
      expect(trimmed(after)).toEqual(trimmed(first))
      // Two links alone to Xavier: each is a place of his, so both draw as
      // his pills once their reads answer (decision 9).
      await expect(page.locator('.app-main .outline-item-row.is-pill-mode')).toHaveCount(2)
    })
  })
})

// A block whose tags give its rows a tag (P4, child tags): Enter, a paste and
// a Duplicate under it make their rows at the key, each with the tag, the
// box it gives and the rows its Template seeds, as the main process read a
// row made there ahead when the caret settled (`made_under`). A #meeting's
// rows take #action, which makes them tasks; a #review's rows take #retro,
// whose Template seeds a row, which shows once the new row is opened.
const tagged = (id: string, extra: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`
const CHILD_TAGS = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Standup :meeting:
${drawer('ct000000-0000-4000-a000-000000000001')}**** Budget
${drawer('ct000000-0000-4000-a000-000000000002')}*** Retro :review:
${drawer('ct000000-0000-4000-a000-000000000003')}**** Wins
${drawer('ct000000-0000-4000-a000-000000000004')}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** meeting
${tagged('ct000000-0000-4000-a000-0000000000a1', ':CHILDREN: action\n')}*** action
${tagged('ct000000-0000-4000-a000-0000000000a2', ':TASK: on\n')}*** review
${tagged('ct000000-0000-4000-a000-0000000000a3', ':CHILDREN: retro\n')}*** retro
${drawer('ct000000-0000-4000-a000-0000000000a4')}**** Template
${tagged('ct000000-0000-4000-a000-0000000000a5', ':KIND: template\n')}***** What went well
${drawer('ct000000-0000-4000-a000-0000000000a6')}`

/** Runs in the page: the open outline as indented lines, a task with its box, each row with its tags. */
function readTagged(): string[] {
  const lines: string[] = []
  for (const row of document.querySelectorAll<HTMLElement>('.app-main .outline-item-row[data-placement-id]')) {
    if (getComputedStyle(row).visibility === 'hidden') continue
    let depth = 0
    for (let el = row.parentElement; el; el = el.parentElement) if (el.classList.contains('outline-item-children')) depth++
    const editor = row.querySelector('.block-editor-input, .pill-widget')
    const box = row.querySelector('.task-checkbox')
    const mark = box === null ? '' : box.classList.contains('is-done') ? '[done]' : '[todo]'
    const tags = [...row.querySelectorAll('.block-tag-name')].map((t) => `#${t.textContent}`)
    const text = (editor?.textContent ?? '').replace(/\u200B/g, '').trim()
    lines.push('  '.repeat(depth) + [mark, text, ...tags].filter((part) => part !== '').join(' '))
  }
  return lines
}

async function withChildTags(fn: (page: Page, ws: Workspace) => Promise<void>) {
  const ws = await launchWith(CHILD_TAGS)
  try {
    await gotoSection(ws.page, 'Notebook')
    for (const name of ['Standup', 'Retro']) {
      await editorOf(ws.page, name).click()
      await ws.page.keyboard.press('ControlOrMeta+ArrowDown')
    }
    await ws.page.waitForTimeout(300)
    await fn(ws.page, ws)
  } finally {
    await ws.close()
  }
}

test.describe('a row made under a block whose tags give its rows a tag, at its key', () => {
  test('Enter makes the row with its tag and its box, in the first frame', async () => {
    await withChildTags(async (page) => {
      await caretAtEnd(page, 'Budget')
      const { first, after } = await firstFrameAndAfter(page, 'Enter', readTagged)
      const at = first.indexOf('  Budget')
      expect(first.slice(at - 1, at + 3)).toEqual(['Standup #meeting', '  Budget', '  [todo] #action', 'Retro #review'])
      expect(after).toEqual(first)
    })
  })

  test('Enter under a tag whose Template gives rows makes the row closed, its rows not shown, in the first frame', async () => {
    await withChildTags(async (page) => {
      await caretAtEnd(page, 'Wins')
      const { first, after } = await firstFrameAndAfter(page, 'Enter', readTagged)
      const at = first.indexOf('  Wins')
      expect(first.slice(at - 1, at + 2)).toEqual(['Retro #review', '  Wins', '  #retro'])
      expect(first.some((line) => line.includes('What went well'))).toBe(false)
      expect(after).toEqual(first)
    })
  })

  test('a paste of lines makes each row with its tag and its box, in the first frame', async () => {
    await withChildTags(async (page, ws) => {
      await caretAtEnd(page, 'Budget')
      await ws.app.evaluate(({ clipboard }, t) => clipboard.writeText(t), 'one\ntwo\nthree')
      const { first, after } = await firstFrameAndAfter(page, 'ControlOrMeta+v', readTagged)
      const at = first.indexOf('  Budgetone')
      expect(first.slice(at, at + 3)).toEqual(['  Budgetone', '  [todo] two #action', '  [todo] three #action'])
      expect(after).toEqual(first)
    })
  })

  test('undo and redo of Enter there paint at their keys, the row with its tag', async () => {
    await withChildTags(async (page) => {
      await caretAtEnd(page, 'Budget')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(400)
      const undo = await firstFrameAndAfter(page, 'ControlOrMeta+z', readTagged)
      expect(undo.first).not.toContain('  [todo] #action')
      expect(undo.after).toEqual(undo.first)
      const redo = await firstFrameAndAfter(page, 'ControlOrMeta+Shift+z', readTagged)
      const at = redo.first.indexOf('  Budget')
      expect(redo.first.slice(at, at + 2)).toEqual(['  Budget', '  [todo] #action'])
      expect(redo.after).toEqual(redo.first)
    })
  })

  test('Cmd+D copies the row with the tag it takes, in the first frame', async () => {
    await withChildTags(async (page) => {
      await caretAtEnd(page, 'Budget')
      const { first, after } = await firstFrameAndAfter(page, 'ControlOrMeta+d', readTagged)
      const at = first.indexOf('  Budget')
      expect(first.slice(at, at + 2)).toEqual(['  Budget', '  [todo] Budget #action'])
      expect(after).toEqual(first)
    })
  })
})

// A Duplicate of rows a plain copy leaves (docs/plans/every-paste-at-the-key.md):
// a tagged row with its rows, a dated task and a row whose field holds a value
// are copied whole at the key, as the main process's copy reads back, with
// one call made and no Duplicate the main process's way.
const COPIES = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Plan the trip  :trip:
${drawer('cp000000-0000-4000-a000-000000000001')}**** Pack
${drawer('cp000000-0000-4000-a000-000000000002')}**** Book the flight
${drawer('cp000000-0000-4000-a000-000000000003')}*** TODO Call the bank
SCHEDULED: <2026-11-23 Mon>
${drawer('cp000000-0000-4000-a000-000000000004')}*** Ana's visit  :visit:
${tagged('cp000000-0000-4000-a000-000000000005', ':when: May\n')}*** Echo
${drawer('cp000000-0000-4000-a000-000000000006')}*** Water the plants  :chore:
${drawer('cp000000-0000-4000-a000-00000000000a')}*** Errands
${drawer('cp000000-0000-4000-a000-000000000007')}**** Milk
${drawer('cp000000-0000-4000-a000-000000000008')}**** Bread
${drawer('cp000000-0000-4000-a000-000000000009')}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** trip
${drawer('cp000000-0000-4000-a000-0000000000a1')}*** chore
${tagged('cp000000-0000-4000-a000-0000000000a4', ':TASK: on\n')}*** visit
${drawer('cp000000-0000-4000-a000-0000000000a2')}**** Fields
${tagged('cp000000-0000-4000-a000-0000000000a3', ':KIND: fields\n')}***** [[ref:cp000000-0000-4000-a000-0000000000b1][when]]
** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** when
${tagged('cp000000-0000-4000-a000-0000000000b1', ':TYPE: free\n:MULTI: false\n')}`

/** Count the calls `channels` the main process takes from now on; read them with `callsMade`. */
async function countCalls(ws: Workspace, channels: string[]): Promise<void> {
  await tapInvokes(ws.app, 'calls', { record: channels })
}

const callsMade = async (ws: Workspace) => (await invokedCalls(ws.app, 'calls')).map((c) => c.channel)

async function withCopies(fn: (page: Page, ws: Workspace) => Promise<void>) {
  const ws = await launchWith(COPIES)
  try {
    await gotoSection(ws.page, 'Notebook')
    await editorOf(ws.page, 'Plan the trip').click()
    await ws.page.keyboard.press('ControlOrMeta+ArrowDown')
    await ws.page.waitForTimeout(300)
    await fn(ws.page, ws)
  } finally {
    await ws.close()
  }
}

test.describe('a Duplicate of rows a plain copy leaves, at its key', () => {
  test('Cmd+D copies a tagged row with its rows after it, in the first frame, in one call', async () => {
    await withCopies(async (page, ws) => {
      await caretAtEnd(page, 'Plan the trip')
      await countCalls(ws, ['apply_outline_edit', 'duplicate_rows'])
      const { first, after } = await firstFrameAndAfter(page, 'ControlOrMeta+d', readTagged)
      const at = first.indexOf('Plan the trip #trip')
      expect(first.slice(at, at + 6)).toEqual(['Plan the trip #trip', '  Pack', '  Book the flight', 'Plan the trip #trip', '  Pack', '  Book the flight'])
      expect(after).toEqual(first)
      expect(await callsMade(ws)).toEqual(['apply_outline_edit'])
    })
  })

  // A row its tag makes a task, with its box taken off (a load gives none
  // to a heading with no keyword), copies with none: the answer of
  // 2026-11-23. In the first frame, and so it stays.
  test('Cmd+D copies a row its tag makes a task, its box taken off, with none, in the first frame, in one call', async () => {
    await withCopies(async (page, ws) => {
      await caretAtEnd(page, 'Water the plants')
      await countCalls(ws, ['apply_outline_edit', 'duplicate_rows'])
      const { first, after } = await firstFrameAndAfter(page, 'ControlOrMeta+d', readTagged)
      const at = first.indexOf('Water the plants #chore')
      expect(first.slice(at, at + 2)).toEqual(['Water the plants #chore', 'Water the plants #chore'])
      expect(after).toEqual(first)
      expect(await callsMade(ws)).toEqual(['apply_outline_edit'])
    })
  })

  test('Cmd+D copies a dated task, and a row whose field holds a value, in the first frame', async () => {
    await withCopies(async (page) => {
      await caretAtEnd(page, 'Call the bank')
      const dated = await firstFrameAndAfter(page, 'ControlOrMeta+d', readTagged)
      const at = dated.first.indexOf('[todo] Call the bank')
      expect(dated.first.slice(at, at + 2)).toEqual(['[todo] Call the bank', '[todo] Call the bank'])
      expect(dated.after).toEqual(dated.first)
      await caretAtEnd(page, "Ana's visit")
      const held = await firstFrameAndAfter(page, 'ControlOrMeta+d', readTagged)
      const there = held.first.indexOf("Ana's visit #visit")
      expect(held.first.slice(there, there + 2)).toEqual(["Ana's visit #visit", "Ana's visit #visit"])
      expect(held.after).toEqual(held.first)
    })
  })

  test('undo and redo of Cmd+D on a tagged row paint at their keys', async () => {
    await withCopies(async (page) => {
      await caretAtEnd(page, 'Plan the trip')
      await page.keyboard.press('ControlOrMeta+d')
      await page.waitForTimeout(400)
      await page.keyboard.press('Escape')
      const undo = await firstFrameAndAfter(page, 'ControlOrMeta+z', readTagged)
      expect(undo.first.filter((line) => line === 'Plan the trip #trip')).toHaveLength(1)
      expect(undo.after).toEqual(undo.first)
      const redo = await firstFrameAndAfter(page, 'ControlOrMeta+Shift+z', readTagged)
      expect(redo.first.filter((line) => line === 'Plan the trip #trip')).toHaveLength(2)
      expect(redo.after).toEqual(redo.first)
    })
  })

  // A plain Duplicate (rowsEdit) replays the same way: the redo brings the
  // copy back with its rows under it in the first frame.
  test('undo and redo of Cmd+D on a plain row with rows paint at their keys', async () => {
    await withCopies(async (page) => {
      await caretAtEnd(page, 'Errands')
      await page.keyboard.press('ControlOrMeta+ArrowDown')
      await page.waitForTimeout(300)
      const made = await firstFrameAndAfter(page, 'ControlOrMeta+d', readTagged)
      const at = made.first.indexOf('Errands')
      expect(made.first.slice(at, at + 6)).toEqual(['Errands', '  Milk', '  Bread', 'Errands', '  Milk', '  Bread'])
      expect(made.after).toEqual(made.first)
      await page.keyboard.press('Escape')
      const undo = await firstFrameAndAfter(page, 'ControlOrMeta+z', readTagged)
      expect(undo.first.filter((line) => line === 'Errands')).toHaveLength(1)
      expect(undo.after).toEqual(undo.first)
      const redo = await firstFrameAndAfter(page, 'ControlOrMeta+Shift+z', readTagged)
      const back = redo.first.indexOf('Errands')
      expect(redo.first.slice(back, back + 6)).toEqual(['Errands', '  Milk', '  Bread', 'Errands', '  Milk', '  Bread'])
      expect(redo.after).toEqual(redo.first)
    })
  })
})

// The rows that configure tags and fields (backlog, Performance, filed
// 2026-10-26): Enter makes an empty row at the key on a field, on Fields and
// on a tag in a Tags list in your order, and the Tab and Shift+Tab the main
// process refuses ring in the key's frame, with no call made. A field's row
// draws as its definition's pill: its caret is the slot after the pill.
const BOOK = 'cf000000-0000-4000-a000-000000000001'
const FILM = 'cf000000-0000-4000-a000-000000000002'
const AUTHOR = 'cf000000-0000-4000-a000-000000000003'
const PESSOA = 'cf000000-0000-4000-a000-000000000005'
const ANA = 'cf000000-0000-4000-a000-000000000006'
const RUI = 'cf000000-0000-4000-a000-000000000007'
const TITLE = 'cf000000-0000-4000-a000-000000000004'
const CONFIG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Alpha
** Library
${drawer('00000000-0000-0000-0000-000000000002')}*** Ana Soares  :pessoa:
${drawer(ANA)}*** Rui Pinho  :pessoa:
${drawer(RUI)}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** book
${drawer(BOOK)}**** Fields
:PROPERTIES:
:ID: cf000000-0000-4000-a000-000000000011
:CREATED: ${STAMP}
:KIND: fields
:END:
***** [[ref:${AUTHOR}][author]]
***** [[ref:${TITLE}][title]]
*** film
${drawer(FILM)}*** pessoa
${drawer(PESSOA)}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}*** author
:PROPERTIES:
:ID: ${AUTHOR}
:CREATED: ${STAMP}
:TYPE: free
:MULTI: false
:END:
*** title
:PROPERTIES:
:ID: ${TITLE}
:CREATED: ${STAMP}
:TYPE: free
:MULTI: false
:END:
`

const configRow = (page: Page, text: string) =>
  page.locator('.app-main .outline-item-row[data-placement-id]').filter({ has: page.locator('.block-editor-input', { hasText: exactly(text) }) }).first()

async function withConfig(section: 'Tags' | 'Properties', fn: (page: Page, ws: Workspace) => Promise<void>) {
  const ws = await launchWith(CONFIG)
  try {
    await gotoSection(ws.page, section)
    await expect(editorOf(ws.page, section === 'Tags' ? 'film' : 'title')).toBeVisible()
    await fn(ws.page, ws)
  } finally {
    await ws.close()
  }
}

/** The caret `offset` characters into the row reading `text`, its next gesture read ahead. */
async function caretInside(page: Page, text: string, offset: number) {
  await editorOf(page, text).click()
  await page.evaluate((offset) => {
    const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }
    const el = document.activeElement as HTMLElement
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const node = inPage(walker.nextNode())
    const range = document.createRange()
    range.setStart(node, offset)
    range.collapse(true)
    const sel = inPage(window.getSelection())
    sel.removeAllRanges()
    sel.addRange(range)
  }, offset)
  await page.waitForTimeout(250)
}

/** The caret after a field's pill, focused with no click (a click opens its node). */
async function caretAfterPill(page: Page, text: string) {
  await pillOf(page, text).focus()
  await page.keyboard.press('ControlOrMeta+ArrowRight')
  await expect(pillOf(page, text)).toHaveAttribute('data-slot', 'caretRight')
  // The caret settles: what the row's next gesture needs is read ahead.
  await page.waitForTimeout(250)
}

/** book open, its Fields open with its two fields. */
async function openBook(page: Page) {
  await configRow(page, 'book').locator('.outline-item-bullet').first().click()
  await expect(configRow(page, 'Fields')).toBeVisible()
  if (!(await pillOf(page, 'author').isVisible())) await configRow(page, 'Fields').locator('.outline-item-bullet').first().click()
  await expect(pillOf(page, 'author')).toBeVisible()
}

/**
 * Whether the row rang in the first frame after `key`, and how many calls
 * that move a row or read its neighbours the main process took meanwhile.
 */
async function bellAtKey(page: Page, ws: Workspace, key: string): Promise<{ bell: boolean; calls: string[] }> {
  await tapInvokes(ws.app, 'moves', {
    record: ['is_clone_placement', 'get_children', 'move_placement', 'apply_outline_edit', 'update_block', 'create_block', 'rename_tag'],
  })
  await page.evaluate((key) => {
    const w = window as unknown as { __bell: boolean | null }
    w.__bell = null
    const name = key.split('+').at(-1)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== name) return
      document.removeEventListener('keydown', onKey, true)
      requestAnimationFrame(() => { w.__bell = document.querySelector('.app-main .outline-item-row[data-bell]') !== null })
    }
    document.addEventListener('keydown', onKey, true)
  }, key)
  await page.keyboard.press(key)
  await expect.poll(() => page.evaluate(() => (window as unknown as { __bell: boolean | null }).__bell)).not.toBeNull()
  const bell = await page.evaluate(() => (window as unknown as { __bell: boolean }).__bell)
  await page.waitForTimeout(400)
  return { bell, calls: (await invokedCalls(ws.app, 'moves')).map((c) => c.channel) }
}

test.describe('a configuration row at its key', () => {
  test('Enter at the end of a field makes an empty row after it, in the first frame', async () => {
    await withConfig('Tags', async (page) => {
      await openBook(page)
      await caretAfterPill(page, 'author')
      const { first, after } = await firstFrameAndAfter(page, 'Enter')
      const at = trimmed(first).indexOf('author')
      expect(trimmed(first).slice(at, at + 3)).toEqual(['author', '', 'title'])
      expect(after).toEqual(first)
    })
  })

  test('Enter on Fields makes its first row inside, in the first frame', async () => {
    await withConfig('Tags', async (page) => {
      await openBook(page)
      await caretAtEnd(page, 'Fields')
      const { first, after } = await firstFrameAndAfter(page, 'Enter')
      const at = trimmed(first).indexOf('Fields')
      expect(trimmed(first).slice(at, at + 4)).toEqual(['Fields', '', 'author', 'title'])
      expect(after).toEqual(first)
    })
  })

  test('Enter at the end of a closed tag makes an empty row after it, in the first frame', async () => {
    await withConfig('Tags', async (page) => {
      await caretAtEnd(page, 'book')
      const { first, after } = await firstFrameAndAfter(page, 'Enter')
      const at = trimmed(first).indexOf('book')
      expect(trimmed(first).slice(at, at + 3)).toEqual(['book', '', 'film'])
      expect(after).toEqual(first)
    })
  })

  // Enter inside a tag's or a field's name (the answer of 2026-11-20): it
  // used to rename the row alone, its carriers keeping the old name, and make
  // a second tag of the tail with no Fields.
  test("Enter inside a tag's name rings in the key frame: the name, the rows and the files unchanged", async () => {
    await withConfig('Tags', async (page, ws) => {
      await caretInside(page, 'pessoa', 3)
      const before = await page.evaluate(readOutline)
      const files = workspaceFiles(ws.dir)
      const { bell, calls } = await bellAtKey(page, ws, 'Enter')
      expect(bell).toBe(true)
      expect(calls).toEqual([])
      expect(await page.evaluate(readOutline)).toEqual(before)
      await expect(editorOf(page, 'pessoa')).toBeFocused()
      // Past the writer's second.
      await page.waitForTimeout(1200)
      expect(workspaceFiles(ws.dir)).toEqual(files)
    })
  })

  test("Enter inside a field's name in Properties rings in the key frame, with no call made", async () => {
    await withConfig('Properties', async (page, ws) => {
      await caretInside(page, 'title', 2)
      const before = await page.evaluate(readOutline)
      const files = workspaceFiles(ws.dir)
      const { bell, calls } = await bellAtKey(page, ws, 'Enter')
      expect(bell).toBe(true)
      expect(calls).toEqual([])
      expect(await page.evaluate(readOutline)).toEqual(before)
      await page.waitForTimeout(1200)
      expect(workspaceFiles(ws.dir)).toEqual(files)
    })
  })

  test("Enter at the start of a tag's name still makes an empty tag above it, in the first frame", async () => {
    await withConfig('Tags', async (page) => {
      await caretInside(page, 'pessoa', 0)
      const { first, after } = await firstFrameAndAfter(page, 'Enter')
      const at = trimmed(first).indexOf('film')
      expect(trimmed(first).slice(at, at + 3)).toEqual(['film', '', 'pessoa'])
      expect(after).toEqual(first)
    })
  })

  test('Tab on a definition rings in the key frame, with no call made', async () => {
    await withConfig('Properties', async (page, ws) => {
      await caretAtEnd(page, 'title')
      const before = await page.evaluate(readOutline)
      const { bell, calls } = await bellAtKey(page, ws, 'Tab')
      expect(bell).toBe(true)
      expect(calls).toEqual([])
      expect(await page.evaluate(readOutline)).toEqual(before)
    })
  })

  test('Shift+Tab on a field rings in the key frame, with no call made', async () => {
    await withConfig('Tags', async (page, ws) => {
      await openBook(page)
      await caretAfterPill(page, 'title')
      const before = await page.evaluate(readOutline)
      const { bell, calls } = await bellAtKey(page, ws, 'Shift+Tab')
      expect(bell).toBe(true)
      expect(calls).toEqual([])
      expect(await page.evaluate(readOutline)).toEqual(before)
    })
  })
})

// A row drawn as a pill rings too (backlog, Performance, 2026-11-20): its
// bell rang from the row's editor, which a pill row doesn't draw, so every
// refusal on one was silent. Tab on the first of Pinned's two pills has no
// row to go under (`withPills`).
test.describe('a pill row at its key', () => {
  test('Tab on a pill first in its list rings in the key frame, with no call made', async () => {
    await withPills('Alpha', async (page, ws) => {
      await pillOf(page, 'Pinned').focus()
      await page.waitForTimeout(250)
      const before = await page.evaluate(readOutline)
      const { bell, calls } = await bellAtKey(page, ws, 'Tab')
      expect(bell).toBe(true)
      expect(calls).toEqual([])
      expect(await page.evaluate(readOutline)).toEqual(before)
    })
  })

  // Backspace on an emptied row under a pill gives the pill its focus at its right slot in the
  // key's frame, the row gone or kept: it waited for the focus keeper, or a kept row kept it (#1941).
  test('Backspace on an emptied row under a pill takes the row, the pill at its right slot in the same frame', async () => {
    await withPills('Alpha', async (page) => {
      const gone = await backspaceEmptied(page, 'Alpha')
      expect(gone.first.filter(focusMark)).toEqual(['Pinned [pill caretRight]'])
      expect(gone.after).toEqual(gone.first)
    })
  })

  test('Backspace on an emptied row with a note under a pill keeps it, the pill at its right slot in the same frame', async () => {
    await withPills('Alpha\na note under it', async (page) => {
      const kept = await backspaceEmptied(page, 'Alpha')
      expect(kept.first.filter((l) => l.trim() === '')).toEqual([''])
      expect(kept.first.filter(focusMark)).toEqual(['Pinned [pill caretRight]'])
      expect(kept.after).toEqual(kept.first)
    })
  })
})
