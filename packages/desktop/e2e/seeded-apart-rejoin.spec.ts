// A computer that started its own document joins the workspace's (backlog
// #1378, docs/plans/seeded-apart-rejoin.md, step 8). Two sessions on one
// folder stand for two computers (`launchPeer`). The first writes its base,
// then a row, so its files change after its seed. The base is held away and
// the second opens with no wait (`ALEPH_BASE_WAIT_MS=0`): it seeds its own
// document from the files, apart from the first's. While the base is away its
// quiet line says what you write stays on this computer, and it shows none of
// the first computer's later rows. The base back, the line takes the first
// computer's changes in, each computer shows the other's rows, a key typed
// meanwhile lands, and the files end holding both computers' rows.

import { cpSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from 'playwright'
import { gotoSection, launchPeer, launchWith } from './workspace.js'
import { lineEndKey } from './line-keys.js'
import { drawer } from '../test-support/org-headings.js'
import { keyAfterLast } from '../test-support/in-app.js'
import { generateNKeysBetween, present } from '@aleph/shared'

const HOME = '00000000-0000-0000-0000-000000000008'
const HOME_ROW = 'A row on Home'
const SOURCE =
  `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}` + `** Home\n${drawer(HOME)}*** ${HOME_ROW}\n${drawer('1e000000-0000-4000-a000-000000000001')}`

const BEFORE = 'Written on the first before the second came'
const FIRST = 'Written on the first after the second came'
const SECOND = 'Written on the second'
const HELD = 'Keeping what you write on this computer until your other devices’ changes arrive…'

/** A row made under Home, as a window's call makes it. */
const addRow = (page: Page, content: string, position: string): Promise<unknown> =>
  page.evaluate(
    ([text, parent, pos]) =>
      (Reflect.get(window, 'aleph') as { invoke: (c: string, a: unknown) => Promise<unknown> }).invoke('create_block', {
        content: text,
        blockType: null,
        parentId: parent,
        position: pos,
      }),
    [content, HOME, position] as const,
  )

/** Whether the folder's whole base is there: its manifest, and its packs at their sizes. */
function baseWhole(dir: string): boolean {
  const documentDir = join(dir, '.aleph', 'document')
  if (!existsSync(documentDir)) return false
  return readdirSync(documentDir).some((version) => {
    const file = join(documentDir, version, 'manifest.json')
    if (version.endsWith('.partial') || !existsSync(file)) return false
    const manifest = JSON.parse(readFileSync(file, 'utf8')) as { packs: number; sizes: number[] }
    const pack = (p: number) => join(documentDir, version, `pack-${String(p).padStart(2, '0')}.loro`)
    return manifest.sizes.filter((size, p) => existsSync(pack(p)) && statSync(pack(p)).size === size).length === manifest.packs
  })
}

/** Every org file's text in the folder, the hidden folders left out. */
function filesText(dir: string): string {
  const out: string[] = []
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'userdata') continue
      const path = join(at, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name.endsWith('.org')) out.push(readFileSync(path, 'utf8'))
    }
  }
  walk(dir)
  return out.join('\n')
}

const rowOn = (page: Page, text: string) => page.locator('.app-main .outline-item-row .block-editor-input', { hasText: text })

test('a computer that started its own document joins the workspace’s once its base arrives (#1378)', async () => {
  test.setTimeout(180_000)
  const ws = await launchWith(SOURCE)
  let firstDevice = ''
  // Three keys after Home's rows, in the order the rows are written.
  let keys: string[] = []
  const held = join(ws.dir, '..', `${ws.dir.split('/').at(-1) ?? 'ws'}-held-base`)
  const peer = await (async () => {
    await expect.poll(() => baseWhole(ws.dir), { timeout: 30_000 }).toBe(true)
    // The files change after the first computer's seed: a seed of them now makes other operations.
    const first = await keyAfterLast(ws.page, HOME)
    keys = [first, ...generateNKeysBetween(first, null, 2)]
    await addRow(ws.page, BEFORE, present(keys[0]))
    await expect.poll(() => filesText(ws.dir).includes(BEFORE), { timeout: 15_000 }).toBe(true)
    firstDevice = readdirSync(join(ws.dir, '.aleph', 'devices'))[0] ?? ''
    // The base has not reached the second computer.
    renameSync(join(ws.dir, '.aleph', 'document'), held)
    return launchPeer(ws, { env: { ALEPH_BASE_WAIT_MS: '0', ALEPH_TAKE_TICK_MS: '0', ALEPH_TAKE_PAUSE_MS: '100' } })
  })()
  try {
    const b = peer.page
    await gotoSection(b, 'Notebook')
    await gotoSection(ws.page, 'Notebook')
    await expect(rowOn(b, BEFORE)).toHaveCount(1, { timeout: 15_000 })
    // Apart: the quiet line says what you write stays here, with no end time.
    const toast = b.locator('.toast')
    await expect(toast).toHaveText(HELD, { timeout: 30_000 })

    await addRow(ws.page, FIRST, present(keys[1]))
    await addRow(b, SECOND, present(keys[2]))
    await b.waitForTimeout(8_000)
    await expect(rowOn(b, FIRST), 'the first computer’s row waits for the base').toHaveCount(0)
    await expect(toast).toHaveText(HELD)

    // The base arrives: the second computer joins it, the line in place.
    // A base written meanwhile stays beside it: the first computer writes one when its upkeep finds none.
    const documentDir = join(ws.dir, '.aleph', 'document')
    if (existsSync(documentDir)) {
      for (const version of readdirSync(documentDir)) {
        const file = join(documentDir, version, 'manifest.json')
        // A base whose manifest is still to be written names no writer yet.
        if (!existsSync(file)) continue
        const by = (JSON.parse(readFileSync(file, 'utf8')) as { by: string }).by
        expect(by, 'a base written while the base was away is the first computer’s (#1390)').toBe(firstDevice)
      }
    }
    cpSync(held, documentDir, { recursive: true })
    await expect(toast).toHaveText(/^Took in .+ from /u, { timeout: 45_000 })
    // A key typed into a row while the line shows lands.
    const row = rowOn(b, HOME_ROW).first()
    await row.click()
    await b.keyboard.press(lineEndKey)
    await b.keyboard.type(' typed', { delay: 20 })
    await expect(rowOn(b, `${HOME_ROW} typed`)).toHaveCount(1)
    await expect(rowOn(b, FIRST)).toHaveCount(1, { timeout: 15_000 })
    await expect(rowOn(b, SECOND)).toHaveCount(1)
    await expect(rowOn(ws.page, SECOND)).toHaveCount(1, { timeout: 30_000 })

    // A gesture on the second computer, and the files hold both computers' rows.
    await b.keyboard.type(' again', { delay: 20 })
    await expect
      .poll(
        () => {
          const text = filesText(ws.dir)
          return [BEFORE, FIRST, SECOND, `${HOME_ROW} typed again`].filter((t) => !text.includes(t))
        },
        { timeout: 45_000 },
      )
      .toEqual([])
  } finally {
    await peer.close()
    rmSync(held, { recursive: true, force: true })
    await ws.close()
  }
})
