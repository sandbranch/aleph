// The Alfred step that logs a search under a row in today's day
// (`scripts/alfred-log-search.py`, backlog #66), run as Alfred runs it,
// against the local API: the first search makes the row, the next ones go
// under it, a search made while Aleph can't be reached waits in the
// workflow's cache and lands with the next, and a [[ stays as typed. A day
// whose tag's Template holds the row draws it, and the search goes under
// that row, made the day's own copy, with no second one made (#1737).

import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { present } from '@aleph/shared'
import { chooseDayTag } from './day-tag.js'
import { gotoSection, launchWith, workspaceText, type Workspace } from './workspace.js'
import { drawer } from '../test-support/org-headings.js'

// The app's clock, pinned: the day the Calendar holds and the day the API calls today are one (#1325).
const NOW = '2026-03-18T10:00:00'

const SOURCE = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}`

const SCRIPT = join(import.meta.dirname, '..', 'scripts', 'alfred-log-search.py')

/** A port nothing holds now, so the user's own Aleph on 7316 never meets the test's. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.on('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number }
      probe.close(() => {
        resolve(port)
      })
    })
  })
}

interface Row {
  id: string
  text: string
  drawn?: true
  rows?: Row[]
}

/** The local API turned on, the Alfred step run against it with its cache in `cache`, and today's rows read through it. */
async function connect(page: Page, cache: string) {
  const on = await page.evaluate(() => window.aleph.setConnections({ api: true }))
  if (!on) throw new Error('the connections did not answer')
  const alfred = (entry: string, api = on.apiUrl) => {
    const run = spawnSync('python3', [SCRIPT, entry], {
      env: { ...process.env, ALEPH_API: api, ALEPH_TOKEN: on.token, heading: 'Searches', alfred_workflow_cache: cache },
      encoding: 'utf8',
      timeout: 20_000,
    })
    // The step hands the search on unchanged.
    expect(run.stdout).toBe(entry)
    return run
  }
  /** Today's page: its id, which a day not made yet has none of, and its rows. */
  const todayPage = async (): Promise<{ id?: string; rows: Row[] }> => {
    const res = await fetch(`${on.apiUrl}/tools/today`, { method: 'POST', headers: { Authorization: `Bearer ${on.token}` }, body: '{}' })
    return JSON.parse(((await res.json()) as { text: string }).text) as { id?: string; rows: Row[] }
  }
  const today = async () => (await todayPage()).rows
  const under = async () => (await today()).filter((r) => r.text === 'Searches').map((r) => (r.rows ?? []).map((c) => c.text))
  return { alfred, todayPage, today, under }
}

/** A launch with the API on its own port, and the workflow's cache folder, both let go after `act`. */
async function withAlfred(source: string, act: (ws: Workspace, cache: string) => Promise<void>): Promise<void> {
  const ws = await launchWith(source, { now: NOW, env: { ALEPH_API_PORT: String(await freePort()) } })
  const cache = mkdtempSync(join(tmpdir(), 'aleph-alfred-'))
  try {
    await act(ws, cache)
  } finally {
    rmSync(cache, { recursive: true, force: true })
    await ws.close()
  }
}

test('an Alfred search lands under its row in today, made once, and one made while Aleph is away lands with the next', async () => {
  await withAlfred(SOURCE, async ({ page }, cache) => {
    await gotoSection(page, 'Notebook')
    const { alfred, under } = await connect(page, cache)

    alfred('olive oil')
    expect(await under()).toEqual([['olive oil']])
    alfred('tide tables [[porto]]')
    expect(await under()).toEqual([['olive oil', 'tide tables [​[porto]]']])

    // Aleph away: the search waits, with a word in the step's log.
    const away = alfred('ferry times', 'http://127.0.0.1:1')
    expect(away.stderr).toContain('Aleph:')
    expect(readFileSync(join(cache, 'searches-waiting.txt'), 'utf8')).toBe('ferry times\n')
    expect(await under()).toEqual([['olive oil', 'tide tables [​[porto]]']])
    // The next one that reaches it brings it.
    alfred('bus to the coast')
    expect(await under()).toEqual([['olive oil', 'tide tables [​[porto]]', 'ferry times', 'bus to the coast']])
    expect(readFileSync(join(cache, 'searches-waiting.txt'), 'utf8')).toBe('')
  })
})

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const pad = (n: number) => String(n).padStart(2, '0')
const SEARCHES = 'ad000000-0000-4000-a000-000000000002'

/** A datetree holding one row on the pinned day. */
function calendar(): string {
  const d = new Date(NOW)
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${present(DAYS[d.getDay()])}`
  return `*** ${d.getFullYear()}\n**** ${d.getFullYear()}-${pad(d.getMonth() + 1)} ${present(MONTHS[d.getMonth()])}\n***** ${day}\n****** written today\n`
}

// #journal's Template: Searches, then Tomorrow. The Calendar holds `days`.
const withTemplate = (days: string) => `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}${days}** Tags
${drawer('00000000-0000-0000-0000-000000000004')}*** journal
${drawer('ad000000-0000-4000-a000-000000000001')}**** Template
${drawer('ad000000-0000-4000-a000-000000000004', ':KIND: template\n')}***** Searches
${drawer(SEARCHES)}***** Tomorrow
${drawer('ad000000-0000-4000-a000-000000000003')}** Properties
${drawer('00000000-0000-0000-0000-000000000005')}`

/** The texts of the page's rows, in order. */
const rowTexts = (page: Page) => page.locator('.app-main .outline-item-row .block-editor-input').allInnerTexts()

test('an Alfred search goes under the Searches row the day’s tag’s Template puts on today, made the day’s own, and no second one is made', async () => {
  await withAlfred(withTemplate(calendar()), async (ws, cache) => {
    const { page } = ws
    await gotoSection(page, 'Calendar')
    await expect(page.locator('.block-editor-input', { hasText: 'written today' })).toBeVisible()
    await chooseDayTag(page, 'journal')
    await expect.poll(() => rowTexts(page)).toEqual(['Searches', 'Tomorrow', 'written today'])
    const { alfred, today, under } = await connect(page, cache)
    // The API lists the Template's rows as the day shows them, marked drawn.
    const drawn = (await today()).map((r) => [r.text, r.drawn ?? false])

    alfred('olive oil')
    alfred('tide tables')
    // Once the file holds the searches, the day shows one Searches, the Template's, with the searches under it.
    await expect.poll(() => workspaceText(ws.dir)).toContain('tide tables')
    await expect.poll(() => rowTexts(page)).toEqual(['Searches', 'Tomorrow', 'written today'])
    expect(await under()).toEqual([['olive oil', 'tide tables']])
    expect(drawn).toEqual([
      ['Searches', true],
      ['Tomorrow', true],
      ['written today', false],
    ])
    expect((await today()).map((r) => [r.text, r.drawn ?? false])).toEqual([
      ['Searches', false],
      ['Tomorrow', true],
      ['written today', false],
    ])
    // The file holds the Template row's copy, marked as its copy, with the searches under it.
    const written = workspaceText(ws.dir)
    expect(written).toContain(`:TEMPLATE_SOURCE: ${SEARCHES}`)
    expect(written.match(/\* Searches\n/g)?.length).toBe(2)
  })
})

/**
 * The main process's clock moved on a day, as for an app left running
 * overnight: the API's today is a date with no day yet, since the window
 * made today's at the launch and nothing has opened the next one.
 */
async function nextMorning(ws: Workspace): Promise<void> {
  await ws.app.evaluate(
    (_electron, day) => {
      const Real = Date
      const Fake = new Proxy(Real, {
        construct: (target, args: unknown[], newTarget: new () => object): object => {
          const made: unknown = Reflect.construct(target, args.length === 0 ? [Real.now() + day] : args, newTarget)
          if (!(made instanceof Real)) throw new Error('no date')
          return made
        },
        get: (target, key, receiver): unknown => (key === 'now' ? () => Real.now() + day : Reflect.get(target, key, receiver)),
      })
      Object.defineProperty(globalThis, 'Date', { value: Fake, configurable: true, writable: true })
    },
    24 * 60 * 60 * 1000,
  )
}

test('the first Alfred search of a morning, on a day not made yet, goes under the Searches row its Template will put there, and no second one is made', async () => {
  await withAlfred(withTemplate(''), async (ws, cache) => {
    const { page } = ws
    await gotoSection(page, 'Calendar')
    await chooseDayTag(page, 'journal')
    const { alfred, todayPage, under } = await connect(page, cache)
    await nextMorning(ws)
    const before = await todayPage()
    // Today has no day yet, and the API lists what it will draw once made.
    expect(before.id).toBeUndefined()
    expect(before.rows.map((r) => [r.text, r.drawn ?? false])).toEqual([
      ['Searches', true],
      ['Tomorrow', true],
    ])

    alfred('olive oil')
    alfred('tide tables')
    expect(await under()).toEqual([['olive oil', 'tide tables']])
    const after = await todayPage()
    expect(after.rows.map((r) => [r.id, r.drawn ?? false])).toEqual([
      [present(before.rows[0]).id, false],
      [present(before.rows[1]).id, true],
    ])
    await expect.poll(() => workspaceText(ws.dir)).toContain('tide tables')
    const written = workspaceText(ws.dir)
    expect(written).toContain(`:TEMPLATE_SOURCE: ${SEARCHES}`)
    expect(written.match(/\* Searches\n/g)?.length).toBe(2)
  })
})
