// Launch the PACKAGED app against a disposable workspace.
//
// Never the real one: every test gets its own `--user-data-dir` and its own
// workspace folder in a temp directory, its org files cut from the text the
// spec gives (EA12a, `splitText`), so a test can create, delete and retype
// whatever it likes. The packaged binary is used on purpose — it is the
// artifact the user actually runs, native module and all.

import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { joinFolder, namedByLayout, splitText, splitWrittenMark } from '@aleph/org'
import { hostTimeZone, present } from '@aleph/shared'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { quitApp } from '../test-support/quit-app.js'

// The quit every spec takes: between turns, as a person's quit is (`quit-app.ts`).
export { quitApp }

// The one `pnpm package` builds, or `E2E_APP`: a build kept apart, so a
// run leaves the Aleph in use on its own build, as the probe's `AUDIT_APP`.
export const APP = process.env['E2E_APP'] ?? resolve(import.meta.dirname, '../release/mac-arm64/Aleph.app/Contents/MacOS/Aleph')

// The suite drives the app over CDP, which never needed the window on
// screen: showing it activates the app and takes the screen, the keyboard
// and the pointer away from whatever the user is doing, thirty-one times a
// run. `ALEPH_BACKGROUND` keeps the window hidden and the animation clock
// running — see `electron/main/index.ts`.
//
// `ALEPH_VERIFY_ORG_WRITES` makes every save also render the whole file and
// compare (P2, docs/plans/p2-saves-write-what-changed.md); a difference goes
// in the index folder's `org-write-divergence.log`. `ALEPH_VERIFY_CHANGES`
// holds every change set against a diff of the tables (EA6,
// docs/plans/ea6-every-write-says-what-it-changed.md); a name one missed
// goes in `change-set-misses.log`, and what a window showed unlike a fresh
// read once a landing settled in `window-change-misses.log`.
// `ALEPH_VERIFY_RELOAD` loads the files afresh after every reload by heading
// (EA11, docs/plans/ea11-a-reload-that-takes-what-changed.md); a difference
// goes in `reload-divergence.log`. Any of them fails the spec when the
// workspace closes. `ALEPH_SAVE_POOL_BYTES` at 0 sends every save's ids and
// writes through the thread pool, as a large file's go (EA15b, part 1c,
// docs/plans/ea15-the-budgets.md), where the suite's small files would land
// at once.
/**
 * `ALEPH_BACKGROUND` for every spec's launch: the window kept hidden on the
 * Mac, and shown on Linux. A Linux window never shown is never mapped, and
 * Chromium paints it no frame, so a screenshot waits for one until it times
 * out. Linux's e2e runs in the cloud on a virtual display no one sees
 * (docs/testing.md, In the cloud), where showing it takes nothing from anyone.
 */
export const HIDDEN_WINDOW = process.platform === 'darwin' ? '1' : '0'

/**
 * Chromium's switches for a Linux launch. The cloud's container has no GPU,
 * and Chromium falls back to its software WebGL only when told to: without
 * it the Graph and the Map have no WebGL2 and never draw. The Mac's launch
 * takes none.
 */
const LINUX_SWITCHES = process.platform === 'linux' ? ['--enable-unsafe-swiftshader'] : []

/**
 * The packaged build encrypts cookies with a Keychain item (the
 * `enableCookieEncryption` fuse, 2026-12-03). Each ad-hoc build is a new
 * binary, so macOS asks before it opens the item, the prompt never shows in a
 * hidden window, and every network request of the main process waits behind
 * it: the places' lookup, the page keeper, the Map and the web embeds all
 * hung. The mock keychain keeps the cookie store off the real one.
 */
const MAC_SWITCHES = process.platform === 'darwin' ? ['--use-mock-keychain'] : []
const PLATFORM_SWITCHES = [...LINUX_SWITCHES, ...MAC_SWITCHES]

const BACKGROUND_ENV = {
  ...process.env,
  ALEPH_BACKGROUND: HIDDEN_WINDOW,
  ALEPH_VERIFY_ORG_WRITES: '1',
  ALEPH_VERIFY_CHANGES: '1',
  ALEPH_VERIFY_RELOAD: '1',
  ALEPH_SAVE_POOL_BYTES: '0',
  // The update service stays off: no check reaches the releases repository from a test.
  ALEPH_UPDATES: '0',
  // Claude Desktop's own settings stay out of reach (docs/plans/claude-desktop-setup.md): the app looks
  // for them in a folder that doesn't exist, unless a spec names a stand-in of its own.
  ALEPH_CLAUDE_DESKTOP_DIR: join(tmpdir(), 'aleph-e2e-no-claude-desktop'),
} as Record<string, string>

/** The app's clock pinned at `now` (`ALEPH_NOW`), or the real clock with none. */
function nowEnv(now: string | undefined): Record<string, string> {
  return now === undefined ? {} : { ALEPH_NOW: now }
}

/** What the checks found, read before the index folder goes. */
function divergences(userData: string): string {
  const root = join(userData, 'workspaces')
  if (!existsSync(root)) return ''
  const found = (log: string, says: string) =>
    readdirSync(root)
      .map((key) => join(root, key, log))
      .filter(existsSync)
      .map((file) => `${says}:\n${readFileSync(file, 'utf8')}`)
      .join('')
  return (
    found('org-write-divergence.log', 'a save differed from a full render') +
    found('change-set-misses.log', 'a change set missed what a write changed') +
    found('window-change-misses.log', 'a window showed what a fresh read did not') +
    found('reload-divergence.log', 'a reload by heading differed from a load of the files')
  )
}

export interface Workspace {
  app: ElectronApplication
  page: Page
  dir: string
  close: () => Promise<void>
  /**
   * Quit and reopen against the same workspace, and return the new page.
   *
   * The org file is the source of truth and SQLite is a derived index, so a
   * reload is the only way to ask whether a change actually landed in the
   * file or merely in the index. Tag deletion is where that distinction bit:
   * the tag block was trashed, `block_tags` kept every carrier, and the
   * loader put the tag back on the next sync.
   *
   * The index is kept between launches since P1
   * (docs/plans/p1-index-outlives-launch.md), so this deletes it first: the
   * new launch builds it from the folder alone, the org file and `.aleph/`
   * (V2). `relaunch` keeps it.
   *
   * Mutates `page` and `app` in place so a caller can keep using `ws`.
   */
  reopen: () => Promise<Page>
  /** Quit and launch again with the index kept, as a user's relaunch does; `between`, a change made outside Aleph while it is closed. */
  relaunch: (between?: () => Promise<void>) => Promise<Page>
  /** How the last open of the workspace went: `kept`, `recovered` or `rebuilt`. */
  lastOpen: () => string | null
  /** Every line the main process printed since the last launch, kept from the moment the launch returns. */
  lines: string[]
}

/**
 * `checkChanges: false` leaves the change sets' check off (EA6), for a spec
 * that counts what the app reads: the window's check reads every list on
 * screen again after each landing.
 */
export async function launchWith(
  org: string,
  {
    checkChanges = true,
    env = {},
    now,
    parent,
  }: {
    checkChanges?: boolean
    env?: Record<string, string>
    /** The time the app's clock starts at, in ISO form ("2026-03-02T10:00:00", local time): `ALEPH_NOW` (docs/plans/app-clock.md). */
    now?: string
    /**
     * The folder the workspace is made in: iCloud Drive's, for a spec that needs a sync service; the app data then
     * lies in a temporary folder of its own, outside it, since a live index never sits in a synced folder (CLAUDE.md).
     */
    parent?: string
  } = {},
): Promise<Workspace> {
  // `dir` is the workspace folder (docs/plans/workspace-vault.md): its org
  // files, with the test's own user-data directory tucked inside.
  const dir = mkdtempSync(join(parent ?? tmpdir(), 'aleph-e2e-'))
  const userData = parent === undefined ? join(dir, 'userdata') : mkdtempSync(join(tmpdir(), 'aleph-e2e-data-'))
  mkdirSync(userData, { recursive: true })
  const lines: string[] = []
  writeWorkspaceText(dir, org)
  writeFileSync(join(userData, 'config.json'), JSON.stringify({ workspaceDir: dir }), 'utf8')

  const start = async () => {
    lines.length = 0
    const next = await electron.launch({
      executablePath: APP,
      args: [`--user-data-dir=${userData}`, ...PLATFORM_SWITCHES],
      // A test's own variables after the harness's: a stand-in for a web service.
      env: { ...(checkChanges ? BACKGROUND_ENV : { ...BACKGROUND_ENV, ALEPH_VERIFY_CHANGES: '0' }), ...nowEnv(now), ...env },
    })
    next.on('console', (msg) => {
      lines.push(msg.text())
    })
    const page = await next.firstWindow()
    // The renderer boots, asks the main process for the workspace and paints.
    // Waiting on the sidebar rather than a fixed delay keeps the suite honest
    // on a slow machine.
    await page.waitForSelector('.sidebar-item-label', { timeout: 30_000 })
    return { next, page }
  }
  const first = await start()

  const ws: Workspace = {
    app: first.next,
    page: first.page,
    dir,
    lines,
    close: async () => {
      await quitApp(ws.app)
      const found = divergences(userData)
      rmSync(dir, { recursive: true, force: true })
      if (parent !== undefined) rmSync(userData, { recursive: true, force: true })
      if (found !== '') throw new Error(found)
    },
    reopen: async () => {
      await quitApp(ws.app)
      const found = divergences(userData)
      if (found !== '') throw new Error(found)
      rmSync(join(userData, 'workspaces'), { recursive: true, force: true })
      const { next, page } = await start()
      ws.app = next
      ws.page = page
      return page
    },
    relaunch: async (between?: () => Promise<void>) => {
      await quitApp(ws.app)
      await between?.()
      const { next, page } = await start()
      ws.app = next
      ws.page = page
      return page
    },
    lastOpen: () => {
      // One workspace, so one index folder (electron/main/workspace-index.ts).
      const root = join(userData, 'workspaces')
      if (!existsSync(root)) return null
      for (const key of readdirSync(root)) {
        const file = join(root, key, 'last-open.json')
        if (existsSync(file)) return (JSON.parse(readFileSync(file, 'utf8')) as { path: string }).path
      }
      return null
    },
  }
  return ws
}

/**
 * `launchWith` with the app's clock pinned at `now` for every launch a spec
 * makes (docs/plans/app-clock.md): a spec that reads the day names it once, in
 * ISO form and local time ("2026-03-18T10:00:00"), and reads its own dates
 * from the same constant.
 */
export function launchOn(now: string): typeof launchWith {
  return (org, options) => launchWith(org, { now, ...options })
}

/** A second computer on the workspace of `ws` (`launchPeer`). */
export interface Peer {
  app: ElectronApplication
  page: Page
  /** Quit the second computer and remove what it kept: its app data and its temp folder. */
  close: () => Promise<void>
}

/**
 * A second session on the folder of `ws`, standing for another computer
 * (EA13; as the audit harness's `joinPeer` does): its own app data and its
 * own temp folder, which a copy of Aleph on a workspace holds its lock in
 * (`workspace-lock.ts`). Its checks are off unless `env` turns them on: the
 * first session's `close` holds the folder to them.
 */
export async function launchPeer(ws: Workspace, { env = {}, now }: { env?: Record<string, string>; now?: string } = {}): Promise<Peer> {
  const root = mkdtempSync(join(tmpdir(), 'aleph-e2e-peer-'))
  const userData = join(root, 'userdata')
  const temp = join(root, 'tmp')
  mkdirSync(userData, { recursive: true })
  mkdirSync(temp, { recursive: true })
  writeFileSync(join(userData, 'config.json'), JSON.stringify({ workspaceDir: ws.dir }), 'utf8')
  try {
    const app = await electron.launch({
      executablePath: APP,
      args: [`--user-data-dir=${userData}`, ...PLATFORM_SWITCHES],
      env: { ...BACKGROUND_ENV, ALEPH_VERIFY_ORG_WRITES: '0', ALEPH_VERIFY_CHANGES: '0', ALEPH_VERIFY_RELOAD: '0', TMPDIR: temp, ...nowEnv(now), ...env },
    })
    const page = await app.firstWindow()
    await page.waitForSelector('.sidebar-item-label', { timeout: 30_000 })
    return {
      app,
      page,
      close: async () => {
        await quitApp(app)
        rmSync(root, { recursive: true, force: true })
      },
    }
  } catch (err) {
    rmSync(root, { recursive: true, force: true })
    throw err
  }
}

/**
 * Open a section by its label.
 *
 * The sidebar holds Home, Calendar and Graph; the Library, Tags, Properties
 * and the Trash fold at its bottom (TV1). Tags and Properties land at their
 * top level, as they did when they were a switcher's segments: a sidebar
 * click returns to the last page inside a section, so from a tag's or a
 * property's page the section's crumb opens its top.
 */
export async function gotoSection(page: Page, label: string): Promise<void> {
  if (label === 'Library' || label === 'Tags' || label === 'Properties' || label === 'Trash') {
    // Folded at the sidebar's bottom (TV1): open the fold when it is shut.
    const item = page.locator('.sidebar-folded .sidebar-item-label', { hasText: label })
    if ((await item.count()) === 0) await page.locator('.sidebar-fold-toggle').click()
    await item.first().click()
  } else {
    await page.locator('.sidebar-item-label', { hasText: label }).first().click()
  }
  await sectionShows(page, label)
  // The page's own title and crumbs: a side pane showing a page has its own,
  // which this walk leaves where it is.
  const main = '.app-main:not(.app-main--side)'
  if ((label === 'Tags' || label === 'Properties') && (await page.locator(`${main} .hoist-title`).count()) > 0) {
    await page.locator(`${main} .breadcrumb-bar .crumb`).first().click()
    await sectionShows(page, label)
    await page.waitForFunction((sel) => document.querySelector(sel) === null, `${main} .hoist-title`)
  }
}

/**
 * Waits for the section's own marks: its sidebar item lit, the cross-fade
 * that carries the switch over (`html.view-fading`, set while it runs) done
 * so the old page is no longer on screen, a single page title where a page
 * hands over to another, and for the Graph and the Map the kept scene
 * showing. A section switch lands the new view whole under the fade, so
 * these hold together once it ends.
 */
async function sectionShows(page: Page, label: string): Promise<void> {
  await page.locator('aside.sidebar .sidebar-item--active .sidebar-item-label', { hasText: label }).first().waitFor()
  await page.waitForFunction(() => !document.documentElement.classList.contains('view-fading'))
  // Attached, not visible: a kept scene's box may still be sizing.
  if (label === 'Graph') await page.locator('.graph-keeper[data-showing="true"]').waitFor({ state: 'attached' })
  if (label === 'Map') await page.locator('.map-keeper[data-showing="true"]').waitFor({ state: 'attached' })
  await page.waitForFunction(() => document.querySelectorAll('.app-main:not(.app-main--side) .hoist-title').length <= 1)
}

/**
 * An empty optional field waits in the tray above the Properties table, as a
 * chip; its click opens the field in the table with the caret on its + row.
 * `name` is the chip's label, the field's display name ("Status").
 */
export async function openFieldFromTray(page: Page, name: string): Promise<void> {
  await page
    .locator('.property-tray .dashed-add-button', { hasText: new RegExp(`^\\+ ${name}$`) })
    .first()
    .click()
  await page.waitForTimeout(300)
}

const STAMP = '[2026-09-23 Wed 09:00]'
const STATUS = 'a1000000-0000-4000-a000-0000000000a1'
const NOTES = 'a1000000-0000-4000-a000-0000000000a2'

/**
 * One text property bound to one tag, so the same definition is reachable
 * three ways: under the Properties anchor, hoisted, and inside the tag's
 * `Fields` container.
 */
export const ONE_PROPERTY_ONE_TAG = `* Root
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000001
:CREATED: ${STAMP}
:END:
** Library
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000002
:CREATED: ${STAMP}
:END:
*** Write the thing  :task:
:PROPERTIES:
:ID: aa000000-0000-4000-a000-000100000001
:CREATED: ${STAMP}
:status: [[id:aa000000-0000-4000-a000-000100000009][in progress]]
:END:
*** in progress
:PROPERTIES:
:ID: aa000000-0000-4000-a000-000100000009
:CREATED: ${STAMP}
:END:
** Tags
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000004
:CREATED: ${STAMP}
:END:
*** task
**** Fields
:PROPERTIES:
:ID: cc000000-0000-4000-a000-000000000001
:CREATED: ${STAMP}
:KIND: fields
:END:
***** [[ref:${STATUS}][status]]
** Properties
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000005
:CREATED: ${STAMP}
:END:
*** status
:PROPERTIES:
:ID: ${STATUS}
:CREATED: ${STAMP}
:TYPE: free
:MULTI: false
:END:
*** notes
:PROPERTIES:
:ID: ${NOTES}
:CREATED: [2026-09-23 Wed 09:01]
:TYPE: boolean
:MULTI: false
:END:
`

export const IDS = { STATUS, NOTES }

const STAGE = 'a1000000-0000-4000-a000-0000000000a3'
const FIELDS = 'cc000000-0000-4000-a000-0000000000f1'
const OPTIONS = 'cc000000-0000-4000-a000-0000000000f2'

/**
 * A workspace for characterising the value cell.
 *
 * `Draft` carries #task and NO property values, so both bound properties
 * render their add-row and a click gives an EDITABLE cell — value blocks are
 * orphan by design (no placement), so they are not clone pills.
 *
 * `status` is freeform with suggestions on; `stage` is fixed with three
 * options. Between them they cover both candidate lists.
 */
export const VALUE_EDITING = `* Root
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000001
:CREATED: ${STAMP}
:END:
** Library
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000002
:CREATED: ${STAMP}
:END:
*** Draft  :task:
:PROPERTIES:
:ID: aa000000-0000-4000-a000-000100000011
:CREATED: ${STAMP}
:END:
*** Anchor target
:PROPERTIES:
:ID: aa000000-0000-4000-a000-000100000012
:CREATED: ${STAMP}
:END:
** Tags
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000004
:CREATED: ${STAMP}
:END:
*** task
**** Fields
:PROPERTIES:
:ID: ${FIELDS}
:CREATED: ${STAMP}
:KIND: fields
:END:
***** [[ref:${STATUS}][status]]
***** [[ref:${STAGE}][stage]]
** Properties
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000005
:CREATED: ${STAMP}
:END:
*** status
:PROPERTIES:
:ID: ${STATUS}
:CREATED: ${STAMP}
:TYPE: free
:MULTI: true
:END:
*** stage
:PROPERTIES:
:ID: ${STAGE}
:CREATED: [2026-09-23 Wed 09:02]
:TYPE: free
:MULTI: false
:VALUES: fixed
:END:
**** Options
:PROPERTIES:
:ID: ${OPTIONS}
:CREATED: ${STAMP}
:KIND: options
:END:
***** Backlog
***** Todo
***** Doing
`

export const EDIT_IDS = { STATUS, STAGE, FIELDS, OPTIONS }

const MIRA = 'a1000000-0000-4000-a000-0000000000b1'
const WRAPPER = 'a1000000-0000-4000-a000-0000000000b2'
const MEETING = 'a1000000-0000-4000-a000-0000000000b3'

/**
 * A canonical block and a wrapper of it, both carrying the same label.
 *
 * `mira` is the identity. The heading under `Reunião` has a drawer of its own
 * AND a child, which is what makes it a wrapper block rather than a bare
 * placement: a local rendering of `mira` that owns its own children.
 *
 * Both contain the literal word `mira` — the wrapper inside its link label —
 * so FTS matches both, and before `services/canonical.ts` the mention picker
 * listed the two as identical rows. Picking the wrapper wrote a link to a
 * rendering. That is how a workspace grew a "mira" whose two halves
 * pointed at each other with no canonical anywhere.
 */
export const CANONICAL_AND_WRAPPER = `* Root
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000001
:CREATED: ${STAMP}
:END:
** Library
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000002
:CREATED: ${STAMP}
:END:
*** mira
:PROPERTIES:
:ID: ${MIRA}
:CREATED: ${STAMP}
:END:
*** Reunião
:PROPERTIES:
:ID: ${MEETING}
:CREATED: ${STAMP}
:END:
**** [[id:${MIRA}][mira]]
:PROPERTIES:
:ID: ${WRAPPER}
:CREATED: ${STAMP}
:END:
***** nem sempre sabemos
`

export const CLONE_IDS = { MIRA, WRAPPER, MEETING }

const ANTONIO = 'a1000000-0000-4000-a000-0000000000c1'

/**
 * One block placed twice, so its rows render as clone pills. Both places are
 * in Home, so the Library files it as well (O7).
 *
 * The second placement is a bare sole-link heading with no drawer, which the
 * loader reads as a PLACEMENT of `António` rather than a block of its own.
 * Two renderings put both rows into pill mode, which is the state that swaps
 * the contentEditable div for `PillWidget` and its drawn caret.
 */
export const CLONE_ROW = `* Root
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000001
:CREATED: ${STAMP}
:END:
** Home
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000008
:CREATED: ${STAMP}
:END:
*** António
:PROPERTIES:
:ID: ${ANTONIO}
:CREATED: ${STAMP}
:END:
*** mais coisas
**** [[id:${ANTONIO}][António]]
**** coisas
`

const PILL_DRAFT = 'aa000000-0000-4000-a000-000100000021'
const PILL_ANCHOR = 'aa000000-0000-4000-a000-000100000022'
const PILL_TODO = 'aa000000-0000-4000-a000-000100000023'
const PILL_FIRST = 'aa000000-0000-4000-a000-000100000024'
const PILL_LAST = 'aa000000-0000-4000-a000-000100000025'
const PILL_STATUS = 'a1000000-0000-4000-a000-0000000000d1'
const PILL_STAGE = 'a1000000-0000-4000-a000-0000000000d2'

/**
 * Values that render as pills: a value bound to a block that also lives
 * somewhere else has two renderings, so its cell rests as `PillWidget`.
 *
 * `stage` is single and fixed, bound to the `Todo` option — a person's
 * gender picked from its Options is the same shape. `status` is multi and
 * holds text, then the shared `Anchor target`, then text, so a removal has a
 * neighbour on each side and the pill sits between two editors.
 *
 * The text values are links to blocks the file never defines, which is how
 * the app writes a value: the loader backs each with an orphan. A bare
 * `:status: first` is the legacy form, and the loader places its backing
 * block in Library — a second rendering, so it would rest as a pill too.
 */
// Anchor target has a row in Home as well as its value, so the value is a
// pill: a node whose one place is the field is the node itself, its text
// (docs/plans/exact-clones.md, the answer of 2026-11-19).
export const VALUE_PILLS = `* Root
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000001
:CREATED: ${STAMP}
:END:
** Home
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000008
:CREATED: ${STAMP}
:END:
*** [[id:${PILL_ANCHOR}][Anchor target]]
** Library
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000002
:CREATED: ${STAMP}
:END:
*** Draft  :task:
:PROPERTIES:
:ID: ${PILL_DRAFT}
:CREATED: ${STAMP}
:status: [[id:${PILL_FIRST}][first]]
:status: [[id:${PILL_ANCHOR}][Anchor target]]
:status: [[id:${PILL_LAST}][last]]
:stage: [[id:${PILL_TODO}][Todo]]
:END:
*** Anchor target
:PROPERTIES:
:ID: ${PILL_ANCHOR}
:CREATED: ${STAMP}
:END:
** Tags
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000004
:CREATED: ${STAMP}
:END:
*** task
**** Fields
:PROPERTIES:
:ID: cc000000-0000-4000-a000-0000000000f3
:CREATED: ${STAMP}
:KIND: fields
:END:
***** [[ref:${PILL_STATUS}][status]]
***** [[ref:${PILL_STAGE}][stage]]
** Properties
:PROPERTIES:
:ID: 00000000-0000-0000-0000-000000000005
:CREATED: ${STAMP}
:END:
*** status
:PROPERTIES:
:ID: ${PILL_STATUS}
:CREATED: ${STAMP}
:TYPE: free
:MULTI: true
:END:
*** stage
:PROPERTIES:
:ID: ${PILL_STAGE}
:CREATED: ${STAMP}
:TYPE: free
:MULTI: false
:VALUES: fixed
:END:
**** Options
:PROPERTIES:
:ID: cc000000-0000-4000-a000-0000000000f4
:CREATED: ${STAMP}
:KIND: options
:END:
***** Backlog
***** Todo
:PROPERTIES:
:ID: ${PILL_TODO}
:CREATED: ${STAMP}
:END:
***** Doing
`

export const PILL_IDS = { DRAFT: PILL_DRAFT, ANCHOR: PILL_ANCHOR, TODO: PILL_TODO }

const undoDrawer = (id: string, extra = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-09-28 Mon 09:00]\n${extra}:END:\n`

const U_EDUARDO = 'ee000000-0000-4000-a000-000000000001'
const U_ROLE = 'ee000000-0000-4000-a000-000000000002'
const U_NOTES = 'ee000000-0000-4000-a000-000000000003'
const U_DESIGNER = 'ee000000-0000-4000-a000-000000000004'

/**
 * For undo, gesture by gesture (`undo-gestures.spec.ts`).
 *
 * Home holds a parent with two children, two plain rows and one with a pill.
 * Eduardo is a `#pessoa` with a `role`; `notes` is a property bound to nothing.
 */
export const UNDO_HOME = `* Root
${undoDrawer('00000000-0000-0000-0000-000000000001')}** Home
${undoDrawer('00000000-0000-0000-0000-000000000008')}*** Groceries
**** milk
**** eggs
*** Plans for May
*** Call [[id:${U_EDUARDO}][Eduardo]] tomorrow
*** Eduardo  :pessoa:
${undoDrawer(U_EDUARDO, `:role: [[id:${U_DESIGNER}][designer]]\n`)}** Library
${undoDrawer('00000000-0000-0000-0000-000000000002')}** Tags
${undoDrawer('00000000-0000-0000-0000-000000000004')}*** pessoa
**** Fields
${undoDrawer('ee000000-0000-4000-a000-0000000000f1', ':KIND: fields\n')}***** [[ref:${U_ROLE}][role]]
** Properties
${undoDrawer('00000000-0000-0000-0000-000000000005')}*** role
${undoDrawer(U_ROLE, ':TYPE: free\n:MULTI: false\n')}*** notes
${undoDrawer(U_NOTES, ':TYPE: free\n:MULTI: false\n')}`

export const UNDO_IDS = { EDUARDO: U_EDUARDO, ROLE: U_ROLE, NOTES: U_NOTES, DESIGNER: U_DESIGNER }

/** `text`, one text as the writer writes it whole, written into the workspace folder `dir` as its files. */
export function writeWorkspaceText(dir: string, text: string): void {
  for (const [path, file] of splitText(text, hostTimeZone())) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), file, 'utf8')
  }
}

/** The org files of the workspace folder `dir`, by their paths in it, each without its written mark (#1845). */
export function workspaceFiles(dir: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const place of ['', 'calendar', 'library']) {
    let names: string[]
    try {
      names = readdirSync(join(dir, place))
    } catch {
      continue
    }
    for (const name of names) {
      const path = place === '' ? name : `${place}/${name}`
      if (namedByLayout(path)) out.set(path, splitWrittenMark(readFileSync(join(dir, path), 'utf8')).body)
    }
  }
  return out
}

/** What a load of the workspace folder `dir` reads: its org files joined into one text. */
export function workspaceText(dir: string): string {
  return joinFolder(workspaceFiles(dir)).text
}

/** The path of the org file in `dir` that holds `id`'s heading, for an edit made outside Aleph. */
export function fileHolding(dir: string, id: string): string {
  const found = [...workspaceFiles(dir)].find(([, text]) => text.includes(`:ID: ${id}\n`))
  if (found === undefined) throw new Error(`no org file in ${dir} holds ${id}`)
  return join(dir, found[0])
}

/**
 * The hash the index records of the folder (`org-file-state.ts`'s
 * `folderHash`): each file's path and git blob id, in the paths' order. The
 * phone's snapshot names it as `orgSha256`.
 */
export function workspaceHash(dir: string): string {
  const blob = (text: string) =>
    createHash('sha1')
      .update(`blob ${Buffer.byteLength(text, 'utf8')}\0`)
      .update(text, 'utf8')
      .digest('hex')
  const files = workspaceFiles(dir)
  const hash = createHash('sha256')
  for (const path of [...files.keys()].sort()) hash.update(`${path} ${blob(present(files.get(path)))}\n`)
  return hash.digest('hex')
}

/** What `tapInvokes` does with the window's calls to the main process: `aleph:invoke`, and `aleph:invoke_many` for calls made in one tick. */
export interface InvokeTap {
  /** Channels whose calls are recorded when they arrive, each with the shape of its answer once it lands. */
  record?: string[]
  /** Channels whose calls answer `ms` late, those whose arguments' JSON holds `argsInclude` when it is given. A batch holding one such call is late once. */
  delay?: { channels: string[]; ms: number; argsInclude?: string }
  /**
   * Channels whose next `times` calls (all of them when left out) the main
   * process refuses, as it refuses an edit that names a row where it no
   * longer is: the call throws before it runs, so nothing is written.
   */
  refuse?: { channels: string[]; times?: number }
}

/** A call a tap recorded. `rowCounts` has, for an answer that is a list of windows, the rows each one holds. */
export interface InvokedCall {
  channel: string
  args: unknown
  rowCounts?: Array<number | null>
}

/**
 * Taps the main process's two invoke handlers from now on, keeping what it
 * records under the main process's global `key`. The one place that reaches
 * Electron's `ipcMain._invokeHandlers`, which has no public form: a rename
 * in Electron is an edit here (EA16). Read the calls with `invokedCalls`.
 */
export async function tapInvokes(app: ElectronApplication, key: string, tap: InvokeTap): Promise<void> {
  await app.evaluate(
    ({ ipcMain }, { key, record, delay, refuse }) => {
      type Handler = (event: unknown, ...args: unknown[]) => unknown
      interface Seen {
        channel: string
        args: unknown
        rowCounts?: Array<number | null> | undefined
      }
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers
      const held = globalThis as unknown as Record<string, Seen[]>
      const log: Seen[] = []
      held[key] = log
      const late = (calls: Array<[string, unknown]>) =>
        delay !== null &&
        calls.some(([channel, args]) => delay.channels.includes(channel) && (delay.argsInclude === null || JSON.stringify(args).includes(delay.argsInclude)))
      /** The recorded calls of the list, by their place in it. */
      const note = (calls: Array<[string, unknown]>) => {
        const found: Array<[number, Seen]> = []
        calls.forEach(([channel, args], i) => {
          if (record.includes(channel)) found.push([i, { channel, args }])
        })
        log.push(...found.map(([, entry]) => entry))
        return found
      }
      const shape = (value: unknown): Array<number | null> | undefined =>
        Array.isArray(value) ? value.map((window: { rows?: unknown } | null) => (Array.isArray(window?.rows) ? window.rows.length : null)) : undefined
      const wait = (calls: Array<[string, unknown]>) => (delay !== null && late(calls) ? new Promise((resolve) => setTimeout(resolve, delay.ms)) : undefined)
      let refusals = refuse === null ? 0 : (refuse.times ?? Infinity)
      /** True for a call the tap refuses, using up one of its refusals. */
      const refused = (channel: string): boolean => {
        if (refuse === null || refusals <= 0 || !refuse.channels.includes(channel)) return false
        refusals--
        return true
      }
      const refusal = (channel: string) => `The row moved since the edit was made: refused by the tap (${channel})`
      const one = handlers.get('aleph:invoke')
      const many = handlers.get('aleph:invoke_many')
      if (one === undefined || many === undefined) throw new Error('the main process has no invoke handlers to tap')
      handlers.set('aleph:invoke', async (event, channel, args) => {
        const calls: Array<[string, unknown]> = [[channel as string, args]]
        const seen = note(calls)
        await wait(calls)
        if (refused(channel as string)) throw new Error(refusal(channel as string))
        const out = (await one(event, channel, args)) as { value?: unknown } | undefined
        for (const [, entry] of seen) entry.rowCounts = shape(out?.value)
        return out
      })
      handlers.set('aleph:invoke_many', async (event, list) => {
        const calls = list as Array<[string, unknown]>
        const seen = note(calls)
        await wait(calls)
        const no = calls.map(([channel]) => refused(channel))
        const out = (await many(
          event,
          calls.filter((_, i) => !no[i]),
        )) as { answers: Array<{ ok?: boolean; value?: unknown; error?: string }> }
        let next = 0
        const answers = calls.map(([channel], i) =>
          no[i] ? { ok: false, error: refusal(channel) } : (out.answers[next++] ?? { ok: false, error: 'no answer' }),
        )
        for (const [i, entry] of seen) entry.rowCounts = shape(answers[i]?.value)
        return { ...out, answers }
      })
    },
    {
      key,
      record: tap.record ?? [],
      delay: tap.delay === undefined ? null : { channels: tap.delay.channels, ms: tap.delay.ms, argsInclude: tap.delay.argsInclude ?? null },
      refuse: tap.refuse === undefined ? null : { channels: tap.refuse.channels, times: tap.refuse.times ?? null },
    },
  )
}

/** The calls the tap kept under `key` recorded so far. */
export function invokedCalls(app: ElectronApplication, key: string): Promise<InvokedCall[]> {
  return app.evaluate((_, key) => (globalThis as unknown as Record<string, InvokedCall[]>)[key] ?? [], key)
}

/** Forgets the calls the tap kept under `key` recorded, to count again from nothing. */
export async function clearInvokedCalls(app: ElectronApplication, key: string): Promise<void> {
  await app.evaluate((_, key) => {
    ;(globalThis as unknown as Record<string, InvokedCall[]>)[key] = []
  }, key)
}
