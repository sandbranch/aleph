// The catalogue's steps for page layouts, a calendar level's tag and an
// export (backlog #49, #59 and #137, filed by #1590), kept in a file of their
// own so `gestures.spec.ts` stays under its size ceiling. `pageSteps` runs
// inside the spec's test, with the spec's own `step`, so a step is measured
// and named as every other.

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright'
import type { Session } from './harness.js'
import type { Targets } from './targets.js'
import { generateKeyBetween, generateNKeysBetween, present } from '@aleph/shared'
import { keyAfterLast } from '../test-support/in-app.js'

interface StepOptions {
  prepare?: () => Promise<void>
  quiet?: number
  max?: number
  settle?: boolean
  profile?: boolean
}

/** What the spec lends its steps. */
export interface StepKit {
  s: Session
  t: Targets
  step: (name: string, act: () => Promise<void>, opts?: StepOptions) => Promise<void>
  call: <R>(channel: string, args: Record<string, unknown>) => Promise<R>
  /** `AUDIT_ONLY`'s names, or null for every step. */
  only: StepFilter | null
  openUrl: (s: Session, url: string) => Promise<void>
  pause: (page: Page, ms: number) => Promise<void>
}

/** Which steps `AUDIT_ONLY` names. */
export interface StepFilter {
  has: (name: string) => boolean
}

export async function pageSteps({ s, t, step, call, only: ONLY, openUrl, pause }: StepKit): Promise<void> {
  // Page layouts, a calendar level's tag and an export (backlog #49, #59 and
  // #137, filed by #1590). The set-up, through the channels, makes two rows
  // on the day: "Audit shelf", three children each holding a row, whose
  // layout the steps choose from View…, and "Audit long page", 260 rows. The
  // steps run in this order, each one's prepare reaching its own state from
  // any other, so one runs alone. After them the rows are deleted for good,
  // and the window goes back to the day.
  const layouts = ['choose a card layout', 'choose a tab', '+ Add tab']
  const levelTag = 'choose a Calendar level tag'
  const exported = 'export a 260-row page'
  interface Shelf {
    shelf: string
    long: string
  }
  const setUpShelf = async (): Promise<Shelf> => {
    const make = async (content: string, parentId: string, position: string) =>
      (await call<{ block: { id: string } }>('create_block', { content, blockType: null, parentId, position })).block.id
    // The long page goes above the shelf, as it always has: two keys after the day's last row.
    const longKey = await keyAfterLast(s.page, t.day.id)
    const shelf = await make('Audit shelf', t.day.id, generateKeyBetween(longKey, null))
    const tabKeys = generateNKeysBetween(null, null, 3)
    for (const [i, word] of ['one', 'two', 'three'].entries()) {
      const tab = await make(`Audit tab ${word}`, shelf, present(tabKeys[i]))
      await make(`Audit tab ${word} row`, tab, 'a0')
    }
    const long = await make('Audit long page', t.day.id, longKey)
    const paragraphKeys = generateNKeysBetween(null, null, 260)
    for (let i = 0; i < 260; i++) await make(`Audit paragraph ${String(i + 1)}`, long, present(paragraphKeys[i]))
    return { shelf, long }
  }
  let shelves: Shelf | null = null
  if (ONLY === null || [...layouts, levelTag, exported].some((name) => ONLY.has(name))) {
    try {
      shelves = await setUpShelf()
      await s.quiet()
    } catch (err) {
      console.log(`the layouts' set-up: FAILED ${String(err instanceof Error ? err.message.split('\n')[0] : String(err))}`)
    }
  }
  const shelfMade = (): Shelf => {
    if (shelves === null) throw new Error("the layouts' set-up made nothing")
    return shelves
  }
  const viewPanel = s.page.locator('.view-panel-body').first()
  /** The shelf open, its View… panel open, `label` chosen when the shelf is not laid out so already. */
  const shelfIn = async (label: 'Tabs' | 'Cards') => {
    const marker = label === 'Tabs' ? '.node-tabs-strip' : '.card-grid'
    const hoisted = s.page.locator('.app-main .hoist-title', { hasText: 'Audit shelf' })
    if (
      !(await hoisted
        .first()
        .isVisible()
        .catch(() => false))
    ) {
      await openUrl(s, `aleph://id/${shelfMade().shelf}`)
      await hoisted.first().waitFor({ timeout: 60_000 })
    }
    if ((await s.page.locator(`.app-main ${marker}`).count()) > 0) return
    if (!(await viewPanel.isVisible())) await s.page.locator('.page-view-button').click()
    await viewPanel
      .getByRole('radio', { name: label })
      .or(viewPanel.locator('button', { hasText: label }))
      .first()
      .click()
    await s.page.locator(`.app-main ${marker}`).first().waitFor({ timeout: 60_000 })
    await pause(s.page, 500)
  }
  const panelOpen = async () => {
    if (!(await viewPanel.isVisible())) await s.page.locator('.page-view-button').click()
    await viewPanel.waitFor({ timeout: 60_000 })
  }
  const panelShut = async () => {
    if (await viewPanel.isVisible()) await s.page.locator('.page-view-button').click()
  }
  await step(
    'choose a card layout',
    async () => {
      await viewPanel
        .getByRole('radio', { name: 'Cards' })
        .or(viewPanel.locator('button', { hasText: 'Cards' }))
        .first()
        .click()
      await s.page.waitForFunction(() => document.querySelectorAll('.app-main .card-grid > .card-row').length === 3, null, { timeout: 60_000 })
    },
    {
      prepare: async () => {
        await openUrl(s, `aleph://id/${shelfMade().shelf}`)
        await s.page.locator('.app-main .hoist-title', { hasText: 'Audit shelf' }).first().waitFor({ timeout: 60_000 })
        if ((await s.page.locator('.app-main .node-tabs-strip, .app-main .card-grid').count()) > 0) throw new Error('the shelf is laid out already')
        await panelOpen()
      },
    },
  )
  await step(
    'choose a tab',
    async () => {
      await s.page.locator('.app-main .node-tabs-strip .titlebar-tab').nth(1).click()
      await s.page.waitForFunction(
        () =>
          (document.querySelector('.app-main .node-tabs-strip .titlebar-tab[aria-selected="true"]')?.textContent ?? '').includes('Audit tab two') &&
          (document.querySelector('.app-main .node-tabs-panel')?.textContent ?? '').includes('Audit tab two row'),
        null,
        { timeout: 60_000 },
      )
    },
    {
      prepare: async () => {
        await shelfIn('Tabs')
        await panelShut()
      },
    },
  )
  await step(
    '+ Add tab',
    async () => {
      await s.page.locator('.app-main .node-tabs-add').click()
      await s.page.waitForFunction(
        () => {
          const tabs = [...document.querySelectorAll('.app-main .node-tabs-strip .titlebar-tab')]
          return tabs.length === 4 && tabs[3]?.getAttribute('aria-selected') === 'true'
        },
        null,
        { timeout: 60_000 },
      )
    },
    {
      prepare: async () => {
        await shelfIn('Tabs')
        await panelShut()
      },
    },
  )
  await s.page.keyboard.press('Escape')

  // Settings › Calendar › Tags (#59): the day's tag chosen from the picker.
  const dayTagButton = () =>
    s.page.locator('.settings-item', { has: s.page.locator('.settings-item-label', { hasText: 'Tag for every day' }) }).locator('.settings-default-tag')
  /** Waits for `what`, naming it when it never shows. */
  const seen = async (what: string, where: ReturnType<Page['locator']>) => {
    await where
      .first()
      .waitFor({ timeout: 20_000 })
      .catch(() => {
        throw new Error(`no ${what} on screen`)
      })
  }
  const openLevelPicker = async () => {
    await s.page.keyboard.press('Meta+,')
    await seen('settings pane', s.page.locator('.settings-pane'))
    await s.page.locator('.settings-pane-nav .sidebar-item', { hasText: 'Calendar' }).click()
    await seen('day tag row', dayTagButton())
    await dayTagButton().click()
    await seen('picker', s.page.locator('.picker-search'))
  }
  await step(
    levelTag,
    async () => {
      await s.page
        .locator('.picker-item', { hasText: new RegExp(`^#?${t.tag.name}$`) })
        .first()
        .click()
      await dayTagButton().locator('.block-tag', { hasText: t.tag.name }).waitFor({ timeout: 60_000 })
    },
    {
      prepare: async () => {
        await openLevelPicker()
        // The field takes its focus a frame late: typed into first.
        await s.page.waitForFunction(() => document.activeElement?.classList.contains('picker-search') === true, null, { timeout: 20_000 })
        await s.page.locator('.picker-search').pressSequentially(t.tag.name, { delay: 40 })
        await seen(`#${t.tag.name} in the picker`, s.page.locator('.picker-item', { hasText: new RegExp(`^#?${t.tag.name}$`) }))
        await pause(s.page, 300)
      },
    },
  )
  // The choice taken off again (None), so the days are as they were.
  if (ONLY === null || ONLY.has(levelTag)) {
    try {
      await dayTagButton().click()
      await s.page.locator('.picker-item', { hasText: /^None$/ }).click()
      await s.quiet()
    } catch (err) {
      console.log(`the day's tag taken off: FAILED ${String(err instanceof Error ? err.message.split('\n')[0] : String(err))}`)
    }
  }
  await s.page.keyboard.press('Escape')

  // The page of 260 rows exported as Markdown, to a file of the run's own.
  const exportDir = mkdtempSync(join(tmpdir(), 'aleph-audit-export-'))
  const exportFile = join(exportDir, 'long.md')
  await step(
    exported,
    async () => {
      await s.page.keyboard.press('Enter')
      const deadline = Date.now() + 60_000
      while (!existsSync(exportFile) && Date.now() < deadline) await pause(s.page, 100)
      const text = existsSync(exportFile) ? readFileSync(exportFile, 'utf8') : ''
      if (!text.includes('Audit paragraph 260') || !text.includes('# Audit long page')) throw new Error('the export holds no 260 rows')
    },
    {
      prepare: async () => {
        await openUrl(s, `aleph://id/${shelfMade().long}`)
        await s.page.locator('.app-main .hoist-title', { hasText: 'Audit long page' }).first().waitFor({ timeout: 60_000 })
        await s.app.evaluate(({ dialog }, path) => {
          dialog.showSaveDialog = async () => ({ canceled: false, filePath: path })
        }, exportFile)
        await s.page.keyboard.press('Meta+k')
        await s.page.keyboard.type('Export page as Markdown')
        await s.page.locator('.palette-item', { hasText: 'Export page as Markdown' }).first().waitFor({ timeout: 60_000 })
      },
    },
  )
  rmSync(exportDir, { recursive: true, force: true })
  await s.page.keyboard.press('Escape')
  if (shelves !== null) {
    // Out of the trash too, with every row under them (backlog #1973).
    await call('trash_blocks', { blockIds: [shelves.shelf, shelves.long] })
    await call('delete_for_good', { ids: [shelves.shelf, shelves.long] })
    await s.quiet()
    console.log('the layouts and the long page deleted')
    // Then back on the day the steps began from, read with the rows gone. A
    // page deleted for good while on screen stays shown until a later change
    // reaches the window (backlog #2049), and the next step, a live reload,
    // would pay for leaving it: 265 mounts that are none of the reload's. Rows
    // taken off the day on screen would land in it too (#2028).
    await openUrl(s, `aleph://id/${t.day.id}`)
    await pause(s.page, 1500)
  }
}
