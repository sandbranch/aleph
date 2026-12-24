// The probe of a day that draws a search from its tag's Template (backlog #1586,
// docs/plans/calendar-tags.md, part 4): what opening such a day costs, beside the same day
// with no tag on the days' level. The set-up, through the channels, makes a tag, "audit-daily",
// whose Template holds a plain row and a search for a word of the workspace's busiest page,
// and chooses it for every day in Settings › Calendar. For each measure: the time felt, the
// calls and their statements, and the main process's longest hold.
//
//   1  the day opened, no tag on the level          (the baseline)
//   2  a day with a Template search, opened         (the step the plan names)
//   3  the same day opened again
//   4  the drawn search opened on its results
//   5  a row written on the day, and the drawn search run again once writing pauses
//   6  the Calendar opened, a tag on every day
//   7  a day with a due-on-this-day Template search, opened  (#1587, docs/plans/day-search-clause.md)
//   8  the same search kept on the day, opened
//
// Before step 7, not measured: a Date field, "audit-due", held by 2,000 new rows, its
// values spread over the 400 days around the measured day, 5 on it; a third Template row,
// a search whose due is this day; the text search turned into a plain row, so the drawn
// run step 7 counts is the due search's alone.
//
//   env -u ELECTRON_RUN_AS_NODE AUDIT_INDEX_MINUTES=0 AUDIT_SPEC=day-template-search.spec.ts \
//     AUDIT_APP=<build> AUDIT_WORKSPACE=<folder> AUDIT_LABEL=dts-100k pnpm efficiency

import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from '@playwright/test'
import { calendarLabel, dayHeading, generateKeyBetween, present } from '@aleph/shared'
import { fieldRowId } from '../electron/main/services/tag-fields.js'
import { invokeIn, openSession, type Measured, type Session } from './harness.js'
import { keyAfterLast } from '../test-support/in-app.js'
import { findTargets } from './targets.js'

const label = process.env['AUDIT_LABEL'] ?? 'dts'
const outDir = resolve(import.meta.dirname, 'results')
const TAG = 'audit-daily'
const SEARCH_ROW = 'Audit search'
const DUE_ROW = 'Audit due'
const OWN_DUE_ROW = 'Audit due, own'
const PLAIN_ROW = 'Audit notes'
const HOME = '00000000-0000-0000-0000-000000000008'
const CALENDAR = '00000000-0000-0000-0000-000000000003'

const openUrl = (s: Session, url: string) =>
  s.app.evaluate(
    ({ app }, u) =>
      app.emit(
        'open-url',
        {
          preventDefault() {
            /* a stand-in event: there is no default to prevent */
          },
        },
        u,
      ),
    url,
  )

/** What a measure cost, as the write-up reads it. */
function costOf(m: Measured) {
  const calls = Object.fromEntries(
    Object.entries(m.main.calls)
      .filter(([, c]) => c.count > 0)
      .map(([channel, c]) => [channel, { count: c.count, ms: Math.round(c.ms * 10) / 10 }]),
  )
  return {
    gesture: m.gesture,
    felt: Math.round(m.window.felt),
    busy: Math.round(m.busy),
    held: m.main.held ?? null,
    calls,
    statements: m.main.sql.reduce((n, q) => n + q.count, 0),
    sqlMs: Math.round(m.main.sql.reduce((n, q) => n + q.ms, 0) * 10) / 10,
    slowest: [...m.main.sql]
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 5)
      .map((q) => ({ ms: Math.round(q.ms * 10) / 10, count: q.count, sql: q.sql.replace(/\s+/g, ' ').slice(0, 160) })),
    timedOut: m.timedOut === true,
  }
}

test('a day with a Template search', async () => {
  const s = await openSession(label)
  console.log(`[probe] ${String(s.run.blocks)} blocks`)
  mkdirSync(outDir, { recursive: true })
  const out: Array<ReturnType<typeof costOf>> = []
  const t = findTargets(s.text())
  const call = <R>(channel: string, args: Record<string, unknown>) => invokeIn<R>(s.page, channel, args)
  const main = '.app-main:not(.app-main--side)'
  // The title the day's page shows, from its heading in the file.
  const [y, m, d] = t.day.title.slice(0, 10).split('-').map(Number)
  const dayTitle = present(calendarLabel('day', dayHeading(present(y), present(m), present(d))))
  const dayOpen = async (row: string | null) => {
    await openUrl(s, `aleph://id/${t.day.id}`)
    await s.page.waitForFunction(
      (title) =>
        (document.querySelector('.app-main .section-title')?.textContent ?? '').includes(title) && !document.documentElement.classList.contains('view-fading'),
      dayTitle,
      { timeout: 60_000 },
    )
    if (row !== null) await s.page.locator(`${main} .block-editor-input`, { hasText: row }).first().waitFor({ timeout: 60_000 })
  }
  /** A section opened by its link, which no sidebar's state stands in the way of. */
  const sectionOpen = async (id: string) => {
    await openUrl(s, `aleph://id/${id}`)
    await s.page.waitForTimeout(800)
  }
  const measured = async (gesture: string, act: () => Promise<void>, opts: { settle?: boolean } = {}) => {
    try {
      const m = await s.measure(gesture, act, { max: 120_000, ...opts })
      const cost = costOf(m)
      out.push(cost)
      console.log(
        `[probe] ${gesture}: felt ${String(cost.felt)} ms, busy ${String(cost.busy)} ms, held ${String(cost.held)} ms, ${String(cost.statements)} statements in ${String(cost.sqlMs)} ms`,
      )
      console.log(`[probe]   calls ${JSON.stringify(cost.calls)}`)
    } catch (err) {
      console.log(`[probe] ${gesture}: FAILED ${String(err instanceof Error ? err.message.split('\n')[0] : String(err))}`)
    }
  }

  try {
    // The tag and its Template: a plain row, and a search for a word of the busiest page.
    const tagId = await call<string>('get_or_create_tag_block', { tag: TAG })
    const plain = await call<{ row: { block: { id: string } } }>('add_tag_slot_row', { tagBlockId: tagId, kind: 'template' })
    await call('update_block', { id: plain.row.block.id, content: PLAIN_ROW, blockType: null })
    const search = await call<{ row: { block: { id: string } } }>('add_tag_slot_row', { tagBlockId: tagId, kind: 'template' })
    await call('update_block', { id: search.row.block.id, content: SEARCH_ROW, blockType: null })
    await call('set_block_kind', { blockId: search.row.block.id, kind: 'search' })
    await call('set_search_query', { blockId: search.row.block.id, query: { filter: { kind: 'text', text: t.word } } })
    await s.quiet()
    console.log(`[probe] the day ${t.day.title} holds ${String(t.day.rows)} rows; the search reads "${t.word}"`)

    await sectionOpen(HOME)
    await measured('the day opened, no tag on the level', () => dayOpen(null))

    // The tag chosen for every day, in Settings › Calendar.
    await sectionOpen(HOME)
    await s.page.keyboard.press('Meta+,')
    await s.page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Calendar' }).click()
    const dayRow = s.page.locator('.settings-item', { has: s.page.locator('.settings-item-label', { hasText: 'Tag for every day' }) })
    await dayRow.locator('.settings-default-tag').click()
    await s.page.waitForFunction(() => document.activeElement?.classList.contains('picker-search') === true, null, { timeout: 20_000 })
    await s.page.locator('.picker-search').pressSequentially(TAG, { delay: 40 })
    await s.page
      .locator('.picker-item', { hasText: new RegExp(`^#?${TAG}$`) })
      .first()
      .click()
    await dayRow.locator('.block-tag', { hasText: TAG }).waitFor({ timeout: 60_000 })
    await s.page.keyboard.press('Escape')
    await s.quiet()

    await measured('a day with a Template search, opened', () => dayOpen(SEARCH_ROW))
    await sectionOpen(HOME)
    await s.quiet()
    await measured('the same day opened again', () => dayOpen(SEARCH_ROW))

    await measured('the drawn search opened on its results', async () => {
      await s.page.locator(`${main} .block-editor-input`, { hasText: SEARCH_ROW }).first().click()
      await s.page.keyboard.press('Meta+ArrowDown')
      await s.page.waitForTimeout(500)
    })
    const listed = await s.page.locator(`${main} .outline-item-row`).count()
    console.log(`[probe] ${String(listed)} rows on the page with the search open`)

    await measured(
      'a row written on the day, the drawn search run again',
      async () => {
        // Below the drawn rows, which stay drawn.
        await call('create_block', { content: 'audit row written', blockType: null, parentId: t.day.id, position: await keyAfterLast(s.page, t.day.id) })
        await s.page.waitForTimeout(1500)
      },
      { settle: true },
    )

    await sectionOpen(HOME)
    await s.quiet()
    await measured('the Calendar opened, a tag on every day', async () => {
      await sectionOpen(CALENDAR)
      await s.page.waitForTimeout(500)
    })

    // #1587: a Date field 2,000 rows hold, 5 of them on the measured day.
    const due = await call<{ id: string }>('create_property_definition', { name: 'audit-due', propType: 'date', multi: false })
    const page = await call<{ block: { id: string } }>('create_block', {
      content: 'Audit due rows',
      blockType: null,
      parentId: HOME,
      position: await keyAfterLast(s.page, HOME),
    })
    const dated = (offset: number) => {
      const at = new Date(present(y), present(m) - 1, present(d) + offset)
      return `${String(at.getFullYear())}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`
    }
    let position: string | null = null
    for (let i = 0; i < 2000; i++) {
      position = generateKeyBetween(position, null)
      const row = await call<{ block: { id: string } }>('create_block', {
        content: `audit due row ${String(i)}`,
        blockType: null,
        parentId: page.block.id,
        position,
      })
      // Five on the day; the rest over the 400 days around it.
      const offset = i < 5 ? 0 : ((i * 7) % 400) - 200 || 1
      await call('add_property_value', {
        field: { id: fieldRowId(row.block.id, due.id), blockId: row.block.id, propertyId: due.id },
        value: dated(offset),
        refBlockId: null,
      })
    }
    const dueQuery = { filter: { kind: 'property', key: 'audit-due', op: 'eq', values: [{ type: 'date', raw: '', dateConstant: 'this-day' }] } }
    const dueRow = await call<{ row: { block: { id: string } } }>('add_tag_slot_row', { tagBlockId: tagId, kind: 'template' })
    await call('update_block', { id: dueRow.row.block.id, content: DUE_ROW, blockType: null })
    await call('set_block_kind', { blockId: dueRow.row.block.id, kind: 'search' })
    await call('set_search_query', { blockId: dueRow.row.block.id, query: dueQuery })
    await call('set_block_kind', { blockId: search.row.block.id, kind: null })
    await sectionOpen(HOME)
    await s.quiet()
    await measured('a day with a due-on-this-day Template search, opened', () => dayOpen(DUE_ROW))

    const own = await call<{ block: { id: string } }>('create_block', {
      content: OWN_DUE_ROW,
      blockType: null,
      parentId: t.day.id,
      position: await keyAfterLast(s.page, t.day.id),
    })
    await call('set_block_kind', { blockId: own.block.id, kind: 'search' })
    await call('set_search_query', { blockId: own.block.id, query: dueQuery })
    await sectionOpen(HOME)
    await s.quiet()
    await measured('the same search kept on the day, opened', () => dayOpen(OWN_DUE_ROW))
  } finally {
    const file = join(outDir, `${label}-day-template-search.json`)
    writeFileSync(file, JSON.stringify({ label, blocks: s.run.blocks, day: { rows: t.day.rows }, results: out }, null, 2))
    console.log(`[probe] written to ${file}`)
    await s.close()
  }
})
