// Two computers on one workspace through Nextcloud (macedotavares/aleph#4):
// each has its own copy of the folder, which Nextcloud's own client keeps in
// step with a server, as on two machines. Edits on both reach both; an
// offline spell, when both take the writer's role, leaves Nextcloud's
// conflict copies, which the load leaves out and names in a toast; a file
// Nextcloud's virtual files keep online only is read as missing.
//
// It needs a Nextcloud server and its client: ALEPH_E2E_NCSYNC names a
// command that runs one sync round of the folder it is given (for example
// nextcloudcmd against a throwaway server in docker). ALEPH_E2E_NC_OUT, a
// folder, keeps a report of what each step saw. Without them it runs nothing.

import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { APP, HIDDEN_WINDOW, fileHolding, quitApp, workspaceText, writeWorkspaceText } from './workspace.js'
import { invokeIn, keyAfterLast } from '../test-support/in-app.js'
import { madeAt } from '../test-support/org-headings.js'

const SYNC = process.env['ALEPH_E2E_NCSYNC']
const OUT = process.env['ALEPH_E2E_NC_OUT'] ?? mkdtempSync(join(tmpdir(), 'aleph-nc-out-'))
const STAMP = '[2026-12-01 Tue 09:00]'
const { drawer } = madeAt(STAMP)
const PLANS = 'nc000000-0000-4000-a000-000000000001'
const ORG =
  `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer('00000000-0000-0000-0000-000000000008')}` +
  `** Library\n${drawer('00000000-0000-0000-0000-000000000002')}*** Plans for the garden\n${drawer(PLANS)}`

/** A computer stops counting as running after this long without a word (role.ts, ROLE_STALE_MS), and a margin. */
const STALE = 135_000

const started = Date.now()
function note(line: string): void {
  const at = ((Date.now() - started) / 1000).toFixed(0).padStart(5)
  appendFileSync(join(OUT, 'report.md'), `${at}s  ${line}\n`)
}

function sync(dir: string): void {
  execFileSync(SYNC ?? 'false', [dir], { stdio: 'ignore', timeout: 120_000 })
}

/** Sync rounds in the background, each folder in turn, as two desktop clients would. */
function syncLoop(dirs: string[]): { stop: () => Promise<void> } {
  const script = `while true; do for d in ${dirs.map((d) => `'${d}'`).join(' ')}; do '${SYNC ?? 'false'}' "$d" >/dev/null 2>&1; done; sleep 4; done`
  const child: ChildProcess = spawn('bash', ['-c', script], { stdio: 'ignore', detached: true })
  return {
    stop: async () => {
      if (child.pid !== undefined) process.kill(-child.pid, 'SIGTERM')
      await new Promise((r) => setTimeout(r, 1000))
    },
  }
}

/** Every file in the folder but the sync client's journal, with its size. */
function listing(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (!/^\.sync_.*\.db/u.test(e.name)) out.push(`${relative(dir, p)} (${statSync(p).size})`)
    }
  }
  walk(dir)
  return out.sort()
}
const conflictCopies = (dir: string) => listing(dir).filter((f) => f.includes('conflicted copy'))

/** Who holds the writer's role, as each computer's device.json in `dir` says. */
function roles(dir: string): string {
  const devices = join(dir, '.aleph', 'devices')
  if (!existsSync(devices)) return '(no devices yet)'
  return readdirSync(devices)
    .map((id) => {
      const file = join(devices, id, 'device.json')
      if (!existsSync(file)) return `${id.slice(0, 6)}: no device.json`
      const d = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
      const writes = d['writes'] as Record<string, unknown> | null | undefined
      const seen = typeof d['seen'] === 'number' ? `${((Date.now() - d['seen']) / 1000).toFixed(0)}s ago` : '?'
      return `${id.slice(0, 6)}: seen ${seen}, writes ${writes ? (writes['yielded'] ? 'yielded' : 'held') : 'none'}`
    })
    .join('; ')
}

interface Computer {
  name: string
  dir: string
  app: ElectronApplication
  page: Page
  close: () => Promise<void>
}

/** A computer: Aleph with its own app data and temp folder, on its own copy of the workspace. */
async function computer(name: string, dir: string, root: string): Promise<Computer> {
  const userData = join(root, `${name}-userdata`)
  const temp = join(root, `${name}-tmp`)
  mkdirSync(userData, { recursive: true })
  mkdirSync(temp, { recursive: true })
  writeFileSync(join(userData, 'config.json'), JSON.stringify({ workspaceDir: dir }), 'utf8')
  const app = await electron.launch({
    executablePath: APP,
    args: [`--user-data-dir=${userData}`, ...(process.platform === 'linux' ? ['--enable-unsafe-swiftshader'] : [])],
    env: { ...process.env, ALEPH_BACKGROUND: HIDDEN_WINDOW, ALEPH_UPDATES: '0', TMPDIR: temp } as Record<string, string>,
  })
  app.on('console', (m) => {
    appendFileSync(join(OUT, `${name}-console.log`), `${((Date.now() - started) / 1000).toFixed(0).padStart(5)}s  ${m.text()}\n`)
    if (/error|left out|conflict|couldn/iu.test(m.text())) note(`${name} console: ${m.text().slice(0, 300)}`)
  })
  const page = await app.firstWindow()
  await page.waitForSelector('.sidebar-item-label', { timeout: 180_000 })
  return { name, dir, app, page, close: () => quitApp(app) }
}

const invoke = invokeIn

async function addRow(c: Computer, text: string): Promise<void> {
  await invoke(c.page, 'create_block', { content: text, blockType: null, parentId: PLANS, position: await keyAfterLast(c.page, PLANS) })
  note(`${c.name} adds "${text}"`)
}

/** The rows' texts a computer's window knows under the page, by a search for each. */
async function knows(c: Computer, text: string): Promise<boolean> {
  const found = await invoke<Array<{ block: { content: string } }>>(c.page, 'search_all', { query: text, limit: 5 })
  return found.some((r) => r.block.content === text)
}

async function toasts(c: Computer): Promise<string[]> {
  return c.page.locator('.toast').allTextContents()
}

async function settle(label: string, check: () => Promise<boolean>, timeout: number): Promise<boolean> {
  const until = Date.now() + timeout
  while (Date.now() < until) {
    if (await check()) {
      note(`${label}: yes`)
      return true
    }
    await new Promise((r) => setTimeout(r, 5000))
  }
  note(`${label}: NO after ${timeout / 1000}s`)
  return false
}

// The ratchet counts a skipped test, so none is declared without a sync command (as online-only.spec.ts).
if (SYNC !== undefined)
  test.describe('two computers through Nextcloud', () => {
    test('edits on both computers reach both, an offline spell leaves conflict copies, and a file kept online only', async () => {
      test.setTimeout(60 * 60_000)
      mkdirSync(OUT, { recursive: true })
      const root = mkdtempSync(join(tmpdir(), 'aleph-nc-'))
      const dirA = join(root, 'A')
      const dirB = join(root, 'B')
      mkdirSync(dirA)
      mkdirSync(dirB)
      note(`## run at ${new Date().toISOString()}, app ${APP}`)
      writeWorkspaceText(dirA, ORG)
      const results: Record<string, boolean | string[]> = {}
      let loop: { stop: () => Promise<void> } | null = null
      const open: Computer[] = []
      try {
        // 1. A alone: it writes the files, and the folder reaches the server and B's copy.
        const a = await computer('A', dirA, root)
        open.push(a)
        await addRow(a, 'Plant the garlic before the frost')
        await settle('A wrote its row into its org files', async () => workspaceText(dirA).includes('Plant the garlic'), 60_000)
        sync(dirA)
        sync(dirA)
        sync(dirB)
        note(`B's copy after the first sync: ${listing(dirB).length} files`)

        // 2. B joins, both running, syncing every few seconds.
        loop = syncLoop([dirA, dirB])
        const b = await computer('B', dirB, root)
        open.push(b)
        results['B sees A’s row'] = await settle('B knows A’s row', () => knows(b, 'Plant the garlic before the frost'), 180_000)
        await addRow(b, 'Order seed potatoes')
        results['A sees B’s row'] = await settle('A knows B’s row', () => knows(a, 'Order seed potatoes'), 300_000)
        results['both rows in A’s files'] = await settle(
          'both rows in A’s org files',
          async () => workspaceText(dirA).includes('Order seed potatoes') && workspaceText(dirA).includes('Plant the garlic'),
          300_000,
        )
        results['both rows in B’s files'] = await settle(
          'both rows in B’s org files',
          async () => workspaceText(dirB).includes('Order seed potatoes') && workspaceText(dirB).includes('Plant the garlic'),
          300_000,
        )
        note(`roles: ${roles(dirA)}`)
        results['conflict copies while online'] = [...conflictCopies(dirA), ...conflictCopies(dirB)]
        note(`conflict copies while online: ${JSON.stringify(results['conflict copies while online'])}`)

        // 3. Offline: the sync stops, each computer goes on alone past ROLE_STALE_MS, so each takes the role.
        await loop.stop()
        loop = null
        note('sync stopped (offline)')
        await addRow(a, 'Offline on A: fix the fence')
        await addRow(b, 'Offline on B: buy compost')
        await new Promise((r) => setTimeout(r, STALE))
        await addRow(a, 'Offline on A: water the beans')
        await addRow(b, 'Offline on B: mend the hose')
        await new Promise((r) => setTimeout(r, 60_000))
        note(`roles on A's copy: ${roles(dirA)}`)
        note(`roles on B's copy: ${roles(dirB)}`)
        note(
          `A's files hold B's offline rows: ${String(workspaceText(dirA).includes('buy compost'))}; B's files hold A's: ${String(workspaceText(dirB).includes('fix the fence'))}`,
        )

        loop = syncLoop([dirA, dirB])
        note('sync resumed')
        await new Promise((r) => setTimeout(r, 90_000))
        const copies = [...conflictCopies(dirA).map((f) => `A: ${f}`), ...conflictCopies(dirB).map((f) => `B: ${f}`)]
        results['conflict copies after the offline spell'] = copies
        note(`conflict copies after the offline spell: ${JSON.stringify(copies)}`)
        for (const c of open) note(`${c.name} toasts: ${JSON.stringify(await toasts(c))}`)
        const offline = ['Offline on A: fix the fence', 'Offline on B: buy compost', 'Offline on A: water the beans', 'Offline on B: mend the hose']
        for (const c of open) {
          results[`${c.name} knows all four offline rows`] = await settle(
            `${c.name} knows all four offline rows`,
            async () => (await Promise.all(offline.map((t) => knows(c, t)))).every(Boolean),
            300_000,
          )
          results[`${c.name}'s files hold all four offline rows`] = await settle(
            `${c.name}'s org files hold all four offline rows`,
            async () => offline.every((t) => workspaceText(c.dir).includes(t)),
            300_000,
          )
        }
        note(`roles after: ${roles(dirA)}`)
        for (const c of open) note(`${c.name} toasts after: ${JSON.stringify(await toasts(c))}`)
        await a.page.screenshot({ path: join(OUT, 'A-after-offline.png') })
        await b.page.screenshot({ path: join(OUT, 'B-after-offline.png') })

        // 4. A file kept online only, as the Linux client's virtual files (suffix mode) leave it:
        // `<name>.nextcloud` in the file's place, the file itself gone. Simulated on B's copy.
        await loop.stop()
        loop = null
        const held = fileHolding(dirB, PLANS)
        const rel = relative(dirB, held)
        renameSync(held, `${held}.nextcloud`)
        writeFileSync(`${held}.nextcloud`, '')
        note(`B: ${rel} replaced by ${rel}.nextcloud (empty), as a virtual file kept online only`)
        // Past the watch's wait (WATCH_SETTLE_MS): asked at once, B answers from before it has looked.
        await new Promise((r) => setTimeout(r, 10_000))
        results['B still knows A’s first row with its file online only'] = await settle(
          'B still knows "Plant the garlic" with its file online only',
          () => knows(b, 'Plant the garlic before the frost'),
          60_000,
        )
        note(`B toasts: ${JSON.stringify(await toasts(b))}`)
        note(
          `B's folder now: ${listing(dirB)
            .filter((f) => !f.startsWith('.aleph'))
            .join(', ')}`,
        )
        await b.page.screenshot({ path: join(OUT, 'B-online-only.png') })
        rmSync(`${held}.nextcloud`)
        writeFileSync(held, readFileSync(fileHolding(dirA, PLANS)))
        note(`B: ${rel} back`)
        await new Promise((r) => setTimeout(r, 30_000))
        results['B knows the row again'] = await knows(b, 'Plant the garlic before the frost')
        note(`B knows the row again: ${String(results['B knows the row again'])}`)

        note(`A's folder at the end: ${listing(dirA).join(', ')}`)
        writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2))
      } finally {
        await loop?.stop()
        for (const c of open) await c.close().catch(() => undefined)
        if (process.env['ALEPH_E2E_NC_KEEP'] !== '1') rmSync(root, { recursive: true, force: true })
        else note(`kept ${root}`)
      }
      expect(results['B sees A’s row']).toBe(true)
      expect(results['A sees B’s row']).toBe(true)
    })

    // The order run 1 met by chance: after an offline spell in which both
    // computers wrote the files, A's org file reaches B before A's device.json,
    // which names that file's version, does. B, writing, finds a file whose
    // version no computer it knows named.
    test('A’s org file reaching B before A’s device.json keeps B’s offline rows', async () => {
      test.setTimeout(30 * 60_000)
      mkdirSync(OUT, { recursive: true })
      const root = mkdtempSync(join(tmpdir(), 'aleph-nc-order-'))
      const dirA = join(root, 'A')
      const dirB = join(root, 'B')
      mkdirSync(dirA)
      mkdirSync(dirB)
      note(`## order test at ${new Date().toISOString()}`)
      writeWorkspaceText(dirA, ORG)
      const open: Computer[] = []
      let loop: { stop: () => Promise<void> } | null = null
      const offline = ['Offline on A: fix the fence', 'Offline on B: buy compost', 'Offline on A: water the beans', 'Offline on B: mend the hose']
      const verdict: Record<string, boolean> = {}
      try {
        const a = await computer('A', dirA, root)
        open.push(a)
        await addRow(a, 'Plant the garlic before the frost')
        await settle('A wrote its row', async () => workspaceText(dirA).includes('Plant the garlic'), 60_000)
        sync(dirA)
        sync(dirA)
        sync(dirB)
        loop = syncLoop([dirA, dirB])
        const b = await computer('B', dirB, root)
        open.push(b)
        await settle('B knows A’s row', () => knows(b, 'Plant the garlic before the frost'), 180_000)
        await new Promise((r) => setTimeout(r, 20_000))
        await loop.stop()
        loop = null
        note('offline')
        await addRow(a, offline[0] ?? '')
        await addRow(b, offline[1] ?? '')
        await new Promise((r) => setTimeout(r, STALE))
        await addRow(a, offline[2] ?? '')
        await addRow(b, offline[3] ?? '')
        await new Promise((r) => setTimeout(r, 30_000))
        note(`roles on A's copy: ${roles(dirA)}`)
        note(`roles on B's copy: ${roles(dirB)}`)

        // A's org file alone reaches B, as Nextcloud leaves it when the server
        // took A's upload first: B's own version becomes a conflict copy.
        const file = fileHolding(dirA, PLANS)
        const rel = relative(dirA, file)
        const theirs = join(dirB, rel)
        renameSync(theirs, join(dirB, rel.replace(/\.org$/u, ' (conflicted copy 2026-12-22 120000).org')))
        writeFileSync(theirs, readFileSync(file))
        note(`B: ${rel} replaced by A's, its own kept as a conflict copy; A's device.json not yet delivered`)
        await new Promise((r) => setTimeout(r, 30_000))
        verdict['B still knows its offline rows before A’s device.json arrives'] = (
          await Promise.all([offline[1], offline[3]].map((t) => knows(b, t ?? '')))
        ).every(Boolean)
        note(`B still knows its own offline rows: ${String(verdict['B still knows its offline rows before A’s device.json arrives'])}`)
        note(`B's org file holds its own offline rows: ${String(workspaceText(dirB).includes('buy compost'))}`)

        // Then everything else, by Nextcloud.
        sync(dirB)
        loop = syncLoop([dirA, dirB])
        for (const c of open) {
          verdict[`${c.name} knows all four offline rows in the end`] = await settle(
            `${c.name} knows all four offline rows`,
            async () => (await Promise.all(offline.map((t) => knows(c, t)))).every(Boolean),
            240_000,
          )
          verdict[`${c.name}'s files hold all four in the end`] = await settle(
            `${c.name}'s org files hold all four offline rows`,
            async () => offline.every((t) => workspaceText(c.dir).includes(t.replace(/^Offline on [AB]: /u, ''))),
            120_000,
          )
        }
        writeFileSync(join(OUT, 'order-results.json'), JSON.stringify(verdict, null, 2))
      } finally {
        await loop?.stop()
        for (const c of open) await c.close().catch(() => undefined)
        if (process.env['ALEPH_E2E_NC_KEEP'] !== '1') rmSync(root, { recursive: true, force: true })
        else note(`kept ${root}`)
      }
      for (const [k, v] of Object.entries(verdict)) expect(v, k).toBe(true)
    })

    // A file kept online only on one of two running computers: what the other
    // shows meanwhile, and what a row typed in the away file's page does. The
    // command-line client has no virtual files and would send the placeholder
    // up as a file of its own, so the devices' records alone are carried here.
    for (const where of ['the computer that writes the files', 'the other computer'])
      test(`a file kept online only on ${where} loses no rows on either`, async () => {
        test.setTimeout(30 * 60_000)
        mkdirSync(OUT, { recursive: true })
        const root = mkdtempSync(join(tmpdir(), 'aleph-nc-away-'))
        const dirA = join(root, 'A')
        const dirB = join(root, 'B')
        mkdirSync(dirA)
        mkdirSync(dirB)
        note(`## online only on ${where}, at ${new Date().toISOString()}`)
        writeWorkspaceText(dirA, ORG)
        const rows = ['Plant the garlic before the frost', 'Order seed potatoes']
        const open: Computer[] = []
        let loop: { stop: () => Promise<void> } | null = null
        let carry: ReturnType<typeof setInterval> | null = null
        const verdict: Record<string, boolean> = {}
        const devicesOf = (dir: string) => join(dir, '.aleph', 'devices')
        const all = async (c: Computer) => (await Promise.all(rows.map((t) => knows(c, t)))).every(Boolean)
        try {
          const a = await computer('A', dirA, root)
          open.push(a)
          await addRow(a, rows[0] ?? '')
          await settle('A wrote its row', async () => workspaceText(dirA).includes('Plant the garlic'), 60_000)
          const idA = readdirSync(devicesOf(dirA))[0] ?? ''
          sync(dirA)
          sync(dirA)
          sync(dirB)
          loop = syncLoop([dirA, dirB])
          const b = await computer('B', dirB, root)
          open.push(b)
          await addRow(b, rows[1] ?? '')
          for (const c of open) {
            expect(await settle(`${c.name} knows both rows`, () => all(c), 300_000)).toBe(true)
            expect(await settle(`${c.name}'s files hold both rows`, async () => rows.every((t) => workspaceText(c.dir).includes(t)), 300_000)).toBe(true)
          }
          await loop.stop()
          loop = null

          const idB = readdirSync(devicesOf(dirB)).find((id) => id !== idA) ?? ''
          const recordA = JSON.parse(readFileSync(join(devicesOf(dirA), idA, 'device.json'), 'utf8')) as { writes?: { yielded?: unknown } | null }
          const aWrites = Boolean(recordA.writes) && !recordA.writes?.yielded
          note(`A is ${idA.slice(0, 6)}, B is ${idB.slice(0, 6)}, ${aWrites ? 'A' : 'B'} writes; ${roles(dirA)}`)
          const away = aWrites === (where === 'the computer that writes the files') ? a : b
          const other = away === a ? b : a
          carry = setInterval(() => {
            for (const [id, from, to] of [
              [idA, dirA, dirB],
              [idB, dirB, dirA],
            ] as const)
              try {
                cpSync(join(devicesOf(from), id), join(devicesOf(to), id), { recursive: true, preserveTimestamps: true })
              } catch (e) {
                note(`carry: ${String(e)}`)
              }
          }, 4000)

          const file = fileHolding(away.dir, PLANS)
          const bytes = readFileSync(file)
          rmSync(file)
          writeFileSync(`${file}.nextcloud`, '')
          note(`${away.name}: ${relative(away.dir, file)} kept online only; ${other.name} has its file still`)
          await new Promise((r) => setTimeout(r, 60_000))
          for (const c of [away, other]) {
            verdict[`${c === away ? 'its computer' : 'the other computer'} knows the rows while the file is away`] = await all(c)
            note(`${c.name} knows the rows while the file is away: ${String(await all(c))}; toasts ${JSON.stringify(await toasts(c))}`)
          }
          note(`${other.name}'s files hold the rows: ${String(rows.every((t) => workspaceText(other.dir).includes(t)))}`)
          await other.page.screenshot({ path: join(OUT, 'other-while-away.png') })

          const typed = 'Typed while the file was away'
          const made = await addRow(away, typed).then(
            () => true,
            (e: unknown) => {
              note(`${away.name} cannot add a row to the page: ${String(e).slice(0, 300)}`)
              return false
            },
          )
          await new Promise((r) => setTimeout(r, 60_000))
          const wrote = existsSync(file)
          verdict['no new file is written beside the placeholder'] = !wrote
          note(`a row was added: ${String(made)}; a new file beside the placeholder: ${String(wrote)}`)
          if (wrote) {
            const now = readFileSync(file, 'utf8')
            writeFileSync(join(OUT, 'written-beside-placeholder.org'), now)
            note(`it is ${now.length} bytes against ${bytes.length}, and holds ${JSON.stringify([...rows, typed].filter((t) => now.includes(t)))}`)
          }
          for (const c of [away, other]) note(`${c.name} after the typing: the rows ${String(await all(c))}, the typed row ${String(await knows(c, typed))}`)

          rmSync(`${file}.nextcloud`)
          writeFileSync(file, bytes)
          note(`${away.name}: the file is back as it was`)
          await new Promise((r) => setTimeout(r, 60_000))
          for (const c of [away, other]) {
            const who = c === away ? 'its computer' : 'the other computer'
            verdict[`${who} knows the rows once the file is back`] = await all(c)
            if (made) verdict[`${who} knows the typed row once the file is back`] = await knows(c, typed)
          }
          verdict['the file is still in the folder, with its rows'] = existsSync(file) && rows.every((t) => readFileSync(file, 'utf8').includes(t))
          writeFileSync(join(OUT, 'away-results.json'), JSON.stringify(verdict, null, 2))
          note(JSON.stringify(verdict))
        } finally {
          if (carry !== null) clearInterval(carry)
          await loop?.stop()
          for (const c of open) await c.close().catch(() => undefined)
          if (process.env['ALEPH_E2E_NC_KEEP'] !== '1') rmSync(root, { recursive: true, force: true })
          else note(`kept ${root}`)
        }
        for (const [k, v] of Object.entries(verdict)) expect(v, k).toBe(true)
      })
  })
