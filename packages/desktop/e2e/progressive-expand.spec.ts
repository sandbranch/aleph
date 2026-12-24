// Cmd+Opt+→ opens the outline a level at a time, past a properties table.
// Plain Cmd+←/→ is the Mac caret gesture and leaves the outline alone.
//
// Filed 2026-09-26: Cmd+→ (as the gesture then was) didn't expand all the way when a properties table
// was open. The table's key cells are rows with placements (the definitions),
// so they counted as the deepest level, and every press "expanded" them.
//
// Filed 2026-10-16: Cmd+Opt+← closed one level in the continuous calendar,
// then did nothing. A clone collapsed while its source was open kept its
// body mounted at zero height, so the outline still counted it open and
// every press stopped there.
//
// Filed 2026-10-19, with a recording on 2026-10-20: on the Tags page
// Cmd+Opt+← closed nothing. A field under a tag's Fields folds under its
// `propdef:` key, and the keys folded it by its placement, so an open field
// stayed open and every press stopped at it.
//
// Filed 2026-10-21, the same day: a Fields showing only inherited fields was
// open whatever its state, and every press stopped at it. Each row now says
// whether a fold reaches it, and a press never stalls at a level it couldn't
// close (docs/plans/levels-never-stall.md). The last test walks every kind of
// row the Tags page shows.

import { expect, test } from '@playwright/test'
import { gotoSection, IDS, launchOn, ONE_PROPERTY_ONE_TAG } from './workspace.js'
import { lineEndKey } from './line-keys.js'
import { present } from '@aleph/shared'
import { madeAt } from '../test-support/org-headings.js'

// The app's clock starts on a day of this spec's own, so the dates it reads are fixed (docs/plans/app-clock.md).
const NOW = '2026-03-18T10:00:00'
const launch = launchOn(NOW)

const ORG = ONE_PROPERTY_ONE_TAG.replace(
  '*** in progress',
  '**** step one\n***** a detail under it\n*** in progress',
)

test('Cmd+Opt+→ reaches a grandchild beside an open properties table', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Library')
    const detail = page.locator('.block-editor-input', { hasText: /^a detail under it$/ })
    await expect(detail).toHaveCount(0)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    // The first press opens "Write the thing": its properties and "step one".
    await page.keyboard.press('ControlOrMeta+Alt+ArrowRight')
    await expect(page.locator('.block-properties-item')).toHaveCount(1)
    await expect(page.locator('.block-editor-input', { hasText: /^step one$/ })).toBeVisible()
    // The second opens "step one", whatever the table holds.
    await page.keyboard.press('ControlOrMeta+Alt+ArrowRight')
    await expect(detail).toBeVisible()
  } finally {
    await ws.close()
  }
})

test('Cmd+←/→ move the caret to the ends of the line and expand nothing', async () => {
  const ws = await launch(ORG)
  const { page } = ws
  try {
    await gotoSection(page, 'Library')
    const title = page.locator('.block-editor-input', { hasText: 'Write the thing' }).first()
    await title.click()
    await page.keyboard.press('ControlOrMeta+ArrowLeft')
    await page.keyboard.type('A')
    await page.keyboard.press('ControlOrMeta+ArrowRight')
    await page.keyboard.type('Z')
    await expect(title).toHaveText('AWrite the thingZ')
    await expect(page.locator('.block-editor-input', { hasText: /^step one$/ })).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

const STAMP = '[2026-10-17 Sat 09:00]'
const { drawer } = madeAt(STAMP)
const ALPHA = 'c1000000-0000-4000-a000-00000000000a'

/** A node with a child, and a clone of it under a sibling: the child shows twice once both are open. */
const CLONE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** alpha
${drawer(ALPHA)}**** alpha's child
${drawer('c1000000-0000-4000-a000-00000000000c')}*** beta
${drawer('c1000000-0000-4000-a000-00000000000b')}**** [[id:${ALPHA}][alpha]]
`

test('Cmd+Opt+← closes a clone while its source stays open, and the next press closes the next level', async () => {
  const ws = await launch(CLONE)
  const { page } = ws
  try {
    await page.locator('.sidebar-item-label', { hasText: 'Notebook' }).first().click()
    const child = page.locator('.block-editor-input', { hasText: /^alpha's child$/ })
    await page.locator('.block-editor-input', { hasText: /^beta$/ }).click()
    await page.keyboard.press('ControlOrMeta+Alt+ArrowRight')
    await page.keyboard.press('ControlOrMeta+Alt+ArrowRight')
    await expect(child).toHaveCount(2)
    // The clone closes: its child leaves, body and all, the source's stays.
    await page.keyboard.press('ControlOrMeta+Alt+ArrowLeft')
    await expect(child).toHaveCount(1)
    await expect.poll(() => page.locator('.outline-item-children').count()).toBe(2)
    // Then alpha and beta.
    await page.keyboard.press('ControlOrMeta+Alt+ArrowLeft')
    await expect(child).toHaveCount(0)
    await expect(page.locator('.block-editor-input', { hasText: /^alpha$/ })).toHaveCount(0)
  } finally {
    await ws.close()
  }
})

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const pad = (n: number) => String(n).padStart(2, '0')
const now = new Date(NOW)
const CALENDAR = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}*** ${now.getFullYear()}
**** ${now.getFullYear()}-${pad(now.getMonth() + 1)} ${String(MONTHS[now.getMonth()])}
***** ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${String(DAYS[now.getDay()])}
****** a row today
******* under it
`
const CALENDAR_STATE = 'aleph:outliner-expanded:00000000-0000-0000-0000-000000000003'

test('in the continuous calendar Cmd+Opt+← stops at the days, and leaves a day open on its month page', async () => {
  const ws = await launch(CALENDAR)
  const { page } = ws
  try {
    await page.evaluate(() => window.aleph.setWorkspaceSettings({ calendar: { continuous: true } }))
    await page.reload()
    // Today's heading is its date, with its marker beside it (D109).
    const today = page.locator('.outline-item.is-day-heading', { has: page.locator('.today-marker') })
    await expect(today).toBeVisible()
    // Today's row open on its month's page: the stream shares that page's state.
    const dayKey = present(await today.locator(':scope > .outline-item-row').getAttribute('data-row-key'))
    await page.evaluate(([store, key]) => { const inPage = <T,>(v: T | null | undefined): T => { if (v === null || v === undefined) throw new Error('expected a value'); return v }; localStorage.setItem(inPage(store), JSON.stringify([key])) }, [CALENDAR_STATE, dayKey])
    await page.reload()
    await expect(today).toBeVisible()
    await page.locator('.block-editor-input', { hasText: /^a row today$/ }).click()
    await page.keyboard.press('ControlOrMeta+Alt+ArrowRight')
    await expect(page.locator('.block-editor-input', { hasText: /^under it$/ })).toBeVisible()
    await page.keyboard.press('ControlOrMeta+Alt+ArrowLeft')
    await expect(page.locator('.block-editor-input', { hasText: /^under it$/ })).toHaveCount(0)
    // Nothing left to close but the days, which stay open, here and on their page.
    await page.keyboard.press('ControlOrMeta+Alt+ArrowLeft')
    await page.keyboard.press('ControlOrMeta+Alt+ArrowLeft')
    await expect(page.locator('.block-editor-input', { hasText: /^a row today$/ })).toBeVisible()
    const stored = await page.evaluate((store) => JSON.parse(localStorage.getItem(store) ?? '[]') as string[], CALENDAR_STATE)
    expect(stored).toContain(dayKey)
  } finally {
    await ws.close()
  }
})

// The field `status` with its Options under it: a row of its own, as a
// field holding its values' source has one.
const WITH_OPTION = ONE_PROPERTY_ONE_TAG.replace(
  `:ID: ${IDS.STATUS}\n:CREATED: [2026-09-23 Wed 09:00]\n:TYPE: free\n:MULTI: false\n:END:\n`,
  `:ID: ${IDS.STATUS}\n:CREATED: [2026-09-23 Wed 09:00]\n:TYPE: free\n:MULTI: false\n:END:\n**** Options\n:PROPERTIES:\n:ID: cc000000-0000-4000-a000-000000000009\n:CREATED: [2026-09-23 Wed 09:00]\n:KIND: options\n:END:\n***** an option of status\n`,
)

test('on the Tags page Cmd+Opt+← closes an open field, then each level above it, and Cmd+Opt+→ opens the field', async () => {
  const ws = await launch(WITH_OPTION)
  const { page } = ws
  try {
    await gotoSection(page, 'Tags')
    const fields = page.locator('.block-editor-input', { hasText: /^Fields$/ })
    const status = page.locator(`.outline-item-row[data-row-block-id="${IDS.STATUS}"]`)
    // Open, a field shows its settings and its Options.
    const option = page.getByRole('button', { name: 'Type: Free' })
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('ControlOrMeta+Alt+ArrowRight')
    await page.keyboard.press('ControlOrMeta+Alt+ArrowRight')
    await expect(status).toBeVisible()
    await expect(option).toHaveCount(0)
    // Opened by its bullet, as you had it open.
    await status.locator('.outline-item-bullet').click()
    await expect(option).toBeVisible()
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('ControlOrMeta+Alt+ArrowLeft')
    await expect(option).toHaveCount(0)
    await expect(status).toBeVisible()
    await page.keyboard.press('ControlOrMeta+Alt+ArrowLeft')
    await expect(status).toHaveCount(0)
    await expect(fields).toBeVisible()
    await page.keyboard.press('ControlOrMeta+Alt+ArrowLeft')
    await expect(fields).toHaveCount(0)
    // The third level is the field's own rows.
    for (let i = 0; i < 3; i++) await page.keyboard.press('ControlOrMeta+Alt+ArrowRight')
    await expect(option).toBeVisible()
  } finally {
    await ws.close()
  }
})

const D = (id: string, extra = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`
const AUTHOR = 'b1000000-0000-4000-a000-0000000000a1'
/**
 * Every kind of row the Tags page shows: `book` with a field of its own and
 * Template rows; `novel` extending it, its Fields showing only inherited
 * fields and its Template drawn; `bare`, an empty Fields and a drawn
 * Template; and the field `author`, which opens onto its settings and
 * Options.
 */
const EVERY_KIND = `* Root
${D('00000000-0000-0000-0000-000000000001')}** Library
${D('00000000-0000-0000-0000-000000000002')}** Tags
${D('00000000-0000-0000-0000-000000000004')}*** book
${D('b1000000-0000-4000-a000-000000000001')}**** Fields
${D('b1000000-0000-4000-a000-000000000002', ':KIND: fields\n')}***** [[ref:${AUTHOR}][author]]
**** Template
${D('b1000000-0000-4000-a000-000000000003', ':KIND: template\n')}***** Chapter one
${D('b1000000-0000-4000-a000-000000000004')}*** novel
${D('b1000000-0000-4000-a000-000000000011', ':EXTENDS: book\n')}**** Fields
${D('b1000000-0000-4000-a000-000000000012', ':KIND: fields\n')}*** bare
${D('b1000000-0000-4000-a000-000000000021')}**** Fields
${D('b1000000-0000-4000-a000-000000000022', ':KIND: fields\n')}** Properties
${D('00000000-0000-0000-0000-000000000005')}*** author
${D(AUTHOR, ':TYPE: free\n:MULTI: false\n:VALUES: fixed\n')}**** Options
${D('b1000000-0000-4000-a000-0000000000a2', ':KIND: options\n')}***** an author
${D('b1000000-0000-4000-a000-0000000000a3')}`

test('on the Tags page Cmd+Opt+← closes one level a press, back to the tags, whatever kind of row is open, with the caret in a row or nothing focused', async () => {
  const ws = await launch(EVERY_KIND)
  const { page } = ws
  try {
    await gotoSection(page, 'Tags')
    // A level on screen is an outline row or one of an open field's settings rows.
    const shown = () => page.evaluate(() => [...document.querySelectorAll('.outline-item-row, .settings-row')].filter((r) => (r as HTMLElement).offsetParent !== null).length)
    /** The count once it has held the same across two reads, 150 ms apart. */
    const settled = async () => {
      let last = -1
      await expect.poll(async () => {
        const now = await shown()
        const same = now === last
        last = now
        return same
      }, { intervals: [150] }).toBe(true)
      return last
    }
    /** A press that changes the count, or null once it holds for 1.5 s: nothing was left to change. */
    const press = async (key: string, from: number) => {
      await page.keyboard.press(key)
      const moved = await expect.poll(shown, { timeout: 1500 }).not.toBe(from).then(() => true, () => false)
      return moved ? settled() : null
    }
    // The page with every tag closed.
    const tags = await shown()
    for (const caret of [false, true]) {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      // Open level by level until nothing new opens.
      let count = tags
      for (let i = 0; i < 8; i++) {
        const next = await press('ControlOrMeta+Alt+ArrowRight', count)
        if (next === null) break
        count = next
      }
      // The field opens onto its settings and Options.
      await expect(page.getByRole('button', { name: 'Type: Free' })).toBeVisible()
      if (caret) {
        // The caret in a Template row, as a tag's own page can have it.
        await page.locator('.outline-item-row', { has: page.locator('.block-editor-input', { hasText: /^Template$/ }) }).first().locator('.block-editor-input').click()
        await page.keyboard.press(lineEndKey)
      }
      // Each press closes one level, fewer rows each time, down to the tags.
      const seen = [count]
      for (let i = 0; i < 8 && count > tags; i++) {
        const next = await press('ControlOrMeta+Alt+ArrowLeft', count)
        const where = ['press', String(i + 1), 'of Cmd+Opt+← after', seen.join(', '), 'rows'].join(' ')
        if (next === null) throw new Error(`${where}: no row left`)
        expect(next, where).toBeLessThan(count)
        count = next
        seen.push(count)
      }
      expect(count).toBe(tags)
    }
  } finally {
    await ws.close()
  }
})

// The answers of 2026-11-13, with your Home's screenshots: every top-level
// row closed, Tarefas' query panel still open, and Bruno's Properties (a
// #pessoa row with nothing under it, its empty field's chip) too. Then, after
// the first fix: Tarefas stayed open, its panel folded to "› Search". Cmd+Opt+←
// closes a search node whole and a row's Properties with their row's level,
// each panel keeping its own state; Cmd+Opt+→ opens rows alone.
const PANELS_EMAIL = 'cd000000-0000-4000-a000-0000000000e1'
const PANELS = `* Root
${D('00000000-0000-0000-0000-000000000001')}** Home
${D('00000000-0000-0000-0000-000000000008')}*** Equipa
${D('cd000000-0000-4000-a000-000000000001')}**** Bruno  :pessoa:
${D('cd000000-0000-4000-a000-000000000002')}*** Tarefas
${D('cd000000-0000-4000-a000-000000000003', ':KIND: search\n:QUERY: {"filter":{"kind":"all","children":[]}}\n')}*** Reuniões
${D('cd000000-0000-4000-a000-000000000004', ':KIND: search\n:QUERY: {"filter":{"kind":"tag","op":"has-any","tags":["pessoa"]}}\n')}** Library
${D('00000000-0000-0000-0000-000000000002')}** Tags
${D('00000000-0000-0000-0000-000000000004')}*** pessoa
${D('cd000000-0000-4000-a000-000000000010')}**** Fields
${D('cd000000-0000-4000-a000-000000000011', ':KIND: fields\n')}***** [[ref:${PANELS_EMAIL}][email]]
** Properties
${D('00000000-0000-0000-0000-000000000005')}*** email
${D(PANELS_EMAIL, ':TYPE: free\n:MULTI: false\n')}`

test('Cmd+Opt+← closes a search node whole and a row\'s Properties with their row\'s level, each panel keeping its state', async () => {
  const ws = await launch(PANELS)
  const { page } = ws
  try {
    await page.locator('.sidebar-item-label', { hasText: 'Notebook' }).first().click()
    await expect(page.locator('.block-editor-input', { hasText: /^Equipa$/ })).toBeVisible()
    /** Each search node's "Search" toggle on screen, in order: open or folded. */
    const queries = () => page.evaluate(() => [...document.querySelectorAll('.disclosure-toggle')]
      .filter((e) => e.querySelector('.disclosure-toggle-label')?.textContent === 'Search')
      .map((e) => (e.classList.contains('is-expanded') ? 'open' : 'folded')))
    const fields = () => page.locator('.block-properties-item .property-table-row, .block-properties-item .property-tray').count()
    // Everything open: Equipa, then Bruno's Properties; both search nodes with their queries.
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('ControlOrMeta+Alt+ArrowRight')
      await page.waitForTimeout(600)
    }
    await expect.poll(queries).toEqual(['open', 'open'])
    await expect.poll(fields).toBeGreaterThan(0)
    await expect(page.locator('.block-editor-input', { hasText: /^Bruno$/ }).first()).toBeVisible()
    // Reuniões' query folded by its own click: it stays so.
    await page.locator('.disclosure-toggle', { hasText: 'Search' }).nth(1).click()
    await expect.poll(queries).toEqual(['open', 'folded'])
    // Closed a level a press: the search nodes whole, toggles and all, and
    // Bruno's Properties with Equipa's level.
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('ControlOrMeta+Alt+ArrowLeft')
      await page.waitForTimeout(600)
    }
    await expect.poll(queries).toEqual([])
    expect(await fields()).toBe(0)
    await expect(page.locator('.block-editor-input', { hasText: /^Bruno$/ })).toHaveCount(0)
    // Cmd+Opt+→ opens the rows, each query as it was.
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('ControlOrMeta+Alt+ArrowRight')
      await page.waitForTimeout(600)
    }
    await expect(page.locator('.block-editor-input', { hasText: /^Bruno$/ }).first()).toBeVisible()
    await expect.poll(queries).toEqual(['open', 'folded'])
  } finally {
    await ws.close()
  }
})

/** A branch three levels deep beside a leaf, and a sibling with a row of its own. */
const BRANCH = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** Top
**** Branch
***** Twig
****** Leaf of the twig
**** Lone leaf
*** Sibling
**** Under the sibling
`

test('Cmd+↓ opens one more level of the caret\'s row at each press, and rings once nothing under it is left to open', async () => {
  // The Inbox of 2026-11-19: Cmd+↓ opened the row's children, and nothing
  // under them. Each press now opens the next level of that row alone, as
  // Cmd+Opt+→ does across the view.
  const ws = await launch(BRANCH)
  const { page } = ws
  try {
    await page.locator('.sidebar-item-label', { hasText: 'Notebook' }).first().click()
    const shown = (text: string) => page.locator('.block-editor-input', { hasText: new RegExp(`^${text}$`) })
    await shown('Top').click()
    await page.keyboard.press('ControlOrMeta+ArrowDown')
    await expect(shown('Branch')).toBeVisible()
    await expect(shown('Lone leaf')).toBeVisible()
    await expect(shown('Twig')).toHaveCount(0)
    // The next press opens Branch, past the leaf beside it.
    await page.keyboard.press('ControlOrMeta+ArrowDown')
    await expect(shown('Twig')).toBeVisible()
    await expect(shown('Leaf of the twig')).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+ArrowDown')
    await expect(shown('Leaf of the twig')).toBeVisible()
    // Nothing under Top is left to open: the press rings, and the sibling stays closed.
    await page.keyboard.press('ControlOrMeta+ArrowDown')
    await expect(page.locator('.outline-item-row[data-bell]', { has: shown('Top') }).first()).toBeAttached()
    await expect(shown('Under the sibling')).toHaveCount(0)
    // The caret stayed in Top all along.
    await expect(shown('Top')).toBeFocused()
    // Cmd+↑ closes the row whole.
    await page.keyboard.press('ControlOrMeta+ArrowUp')
    await expect(shown('Branch')).toHaveCount(0)
  } finally {
    await ws.close()
  }
})
