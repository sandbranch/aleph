// The phone's captures (M2, docs/plans/m2-snapshot-and-captures.md): a file
// put in `captures/` is filed at the end of its day, the day made in date
// order if needed, and the file goes only once the org file holds it. A lone
// capture lands at once. A file still being written waits; one that never
// parses stays, and so does one the filing refuses, until it changes; a
// hidden or a temporary one is never read; a capture filed twice lands once;
// and a capture, an edit Aleph holds unsaved and an edit made outside Aleph
// all survive together. The windows hear it as a write another window made.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFolderText, writeFolderText } from './org-sync/test-support.js'
import { DAYS_BLOCK_ID, PHONE_CAPTURES_DIR, present, type CaptureDraft, type PhoneCapture } from '@aleph/shared'
import { GRAPH_CHANGED_CHANNEL } from './ipc/graph-changed.js'
import { readOrgFileState } from './org-file-state.js'
import { updateBlock } from './services/block-edits.js'
import { getChildren } from './services/child-rows.js'
import { workspaceKey } from './workspace-index.js'
import { PhoneCaptures } from './phone-captures.js'
import { createWorkspaceSession, type WorkspaceSession } from './workspace-session.js'
import { sleep, waitUntil as until, watchArmed } from '../../test-support/session-waits.js'

const sent = vi.hoisted(() => [] as Array<{ channel: string; payload: unknown }>)
vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () => [{ webContents: { send: (channel: string, payload: unknown) => sent.push({ channel, payload }) } }],
  },
}))
// The services refuse no capture that reads today: this text makes one they do.
vi.mock('./services/quick-capture.js', async importOriginal => {
  const real = await importOriginal<typeof import('./services/quick-capture.js')>()
  return {
    ...real,
    fileCapture: (...args: Parameters<typeof real.fileCapture>) => {
      if (args[1].content === 'Refused by the services') throw new Error('refused')
      return real.fileCapture(...args)
    },
  }
})

const NOTE = 'pc000000-0000-4000-a000-000000000001'
const OTHER = 'pc000000-0000-4000-a000-000000000002'
const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-10-19 Mon 09:00]\n:END:\n`
const ORG = `* Root
${drawer('00000000-0000-0000-0000-000000000001')}** Home
${drawer('00000000-0000-0000-0000-000000000008')}*** A note worth keeping
${drawer(NOTE)}*** Another note
${drawer(OTHER)}** Calendar
${drawer('00000000-0000-0000-0000-000000000003')}*** 2026
${drawer('pc000000-0000-4000-a000-0000000000a1')}**** 2026-10 October
${drawer('pc000000-0000-4000-a000-0000000000a2')}***** 2026-10-20 Tuesday
${drawer('pc000000-0000-4000-a000-0000000000a3')}****** Already on Tuesday
${drawer('pc000000-0000-4000-a000-0000000000a4')}`

const FIRST = 'cafe0000-0000-4000-a000-000000000001'
const SECOND = 'cafe0000-0000-4000-a000-000000000002'
const THIRD = 'cafe0000-0000-4000-a000-000000000003'
/** 08:10 on Sunday 18 October 2026, on this clock. */
const SUNDAY = new Date(2026, 9, 18, 8, 10).getTime()

let root: string
let org: string
let session: WorkspaceSession | null = null
let errors: string[] = []

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-phone-captures-'))
  mkdirSync(join(root, 'workspace', PHONE_CAPTURES_DIR), { recursive: true })
  writeFolderText(join(root, 'workspace'), ORG)
  org = join(root, 'workspace', 'home.org')
  sent.length = 0
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    errors.push(args.map(String).join(' '))
  })
})

afterEach(() => {
  session?.close()
  session = null
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

const captures = () => join(root, 'workspace', PHONE_CAPTURES_DIR)

function start(): WorkspaceSession {
  const s = createWorkspaceSession(join(root, 'app'), 'build-1')
  s.open({ path: org, dir: join(root, 'workspace'), status: 'ready' })
  session = s
  return s
}

/** Open, and let the watches start: macOS can drop an event that close to one. */
async function started(): Promise<WorkspaceSession> {
  const s = start()
  await watchArmed(join(root, 'workspace'))
  return s
}

/** A capture's file, as the phone writes it. */
function capture(id: string, day: string, content: string, createdAt: number, patch: Partial<CaptureDraft> = {}): string {
  const draft: CaptureDraft = { id, content, note: '', tags: [], task: null, createdAt, ...patch }
  const file: PhoneCapture = { version: 1, day, draft }
  return JSON.stringify(file)
}
function put(name: string, text: string): string {
  const path = join(captures(), name)
  writeFileSync(path, text)
  return path
}

const ctxOf = (s: WorkspaceSession) => present(s.getCtx())
const contentOf = (s: WorkspaceSession, id: string) =>
  ctxOf(s).db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string | undefined
const contentsOf = (s: WorkspaceSession) => ctxOf(s).db.prepare('SELECT content FROM blocks').pluck().all() as string[]
const rowsOf = (s: WorkspaceSession, parentId: string) => getChildren(ctxOf(s), parentId).map(c => c.block.content)
/** A calendar row's id, by its heading, read without making it. */
const idOf = (s: WorkspaceSession, heading: string) =>
  ctxOf(s).db.prepare('SELECT id FROM blocks WHERE content = ?').pluck().get(heading) as string
/** What a load of the folder reads: its files joined. */
const orgText = () => readFolderText(join(root, 'workspace'))

describe('the phone’s captures', () => {
  it('files a capture at the end of its day, with its id and time, and deletes its file', async () => {
    const s = await started()
    const path = put(`${FIRST}.json`, capture(FIRST, '2026-10-20', 'Captured on the train', SUNDAY + 2 * 86_400_000))
    await until(() => !existsSync(path))
    expect(rowsOf(s, idOf(s, '2026-10-20 Tuesday'))).toEqual(['Already on Tuesday', 'Captured on the train'])
    expect(orgText()).toContain(`****** Captured on the train\n:PROPERTIES:\n:ID: ${FIRST}\n:CREATED: [2026-10-20 Tue 08:10]\n`)
    // Saved at once: the index stays in step with the file, no mark left behind the save.
    await sleep(50)
    expect(readOrgFileState(ctxOf(s).db)?.dirty).toBe(false)
    // Heard as a write another window made: each window reads again what it
    // shows, the new row and its day's list among it (EA6).
    expect(sent).toContainEqual({
      channel: GRAPH_CHANGED_CHANNEL,
      payload: expect.objectContaining({
        from: [-1],
        blocks: expect.arrayContaining([FIRST]),
        lists: expect.arrayContaining([idOf(s, '2026-10-20 Tuesday')]),
      }),
    })
  })

  it('files a lone capture as soon as it lands, with no wait for the folder to go quiet (#2027)', async () => {
    const s = await started()
    put(`${FIRST}.json`, capture(FIRST, '2026-10-18', 'Landed at once', SUNDAY))
    // The quiet a burst waits for is 300 ms, and the window's budget for an answer is 250 ms.
    await until(() => contentOf(s, FIRST) !== undefined, 250, 5)
    expect(contentOf(s, FIRST)).toBe('Landed at once')
  })

  it('deletes a file only once the save that carries its capture is written', async () => {
    const s = await started()
    // A file where a save stages its texts, in app data: every save fails.
    const blocker = join(root, 'app', 'workspaces', workspaceKey(join(root, 'workspace')), 'org-write')
    rmSync(blocker, { recursive: true, force: true })
    writeFileSync(blocker, '')
    const path = put(`${FIRST}.json`, capture(FIRST, '2026-10-18', 'Kept until saved', SUNDAY))
    await until(() => contentOf(s, FIRST) === 'Kept until saved')
    await sleep(600)
    expect(existsSync(path)).toBe(true)
    expect(orgText()).not.toContain('Kept until saved')
    rmSync(blocker, { recursive: true })
    // The next save carries it, and its file goes with that write.
    updateBlock(ctxOf(s), NOTE, 'Typed once the disk took writes again', null)
    await until(() => !existsSync(path))
    expect(orgText()).toContain(`:ID: ${FIRST}\n`)
    expect(orgText()).toContain('Typed once the disk took writes again')
  })

  it('waits for a file still being written, and files it once whole', async () => {
    const s = await started()
    const whole = capture(FIRST, '2026-10-18', 'Half synced, then whole', SUNDAY)
    const path = put(`${FIRST}.json`, whole.slice(0, whole.length / 2))
    await sleep(800)
    expect(contentOf(s, FIRST)).toBeUndefined()
    expect(existsSync(path)).toBe(true)
    put(`${FIRST}.json`, whole)
    await until(() => !existsSync(path))
    expect(contentOf(s, FIRST)).toBe('Half synced, then whole')
    expect(errors.filter(e => e.includes(FIRST))).toEqual([])
  })

  it('leaves a file that never parses where it is, logged once; never reads a hidden or a temporary one', async () => {
    const s = await started()
    const broken = put('broken.json', '{ "version": 1, "day": "2026-10-18", "draft": nothing }')
    const hidden = put(`.${SECOND}.json`, capture(SECOND, '2026-10-18', 'Hidden', SUNDAY))
    const temporary = put(`${THIRD}.json.tmp`, capture(THIRD, '2026-10-18', 'Temporary', SUNDAY))
    await sleep(700)
    // A capture arriving makes another pass, which finds the broken one unchanged.
    const first = put(`${FIRST}.json`, capture(FIRST, '2026-10-18', 'Arrived beside it', SUNDAY))
    await until(() => !existsSync(first))
    expect(existsSync(broken)).toBe(true)
    expect(existsSync(hidden)).toBe(true)
    expect(existsSync(temporary)).toBe(true)
    expect(contentOf(s, SECOND)).toBeUndefined()
    expect(contentOf(s, THIRD)).toBeUndefined()
    expect(errors.filter(e => e.includes('broken.json'))).toHaveLength(1)
    // Another pass logs it no more.
    const again = put(`${SECOND}.json`, capture(SECOND, '2026-10-18', 'And another', SUNDAY + 60_000))
    await until(() => !existsSync(again))
    expect(existsSync(broken)).toBe(true)
    expect(errors.filter(e => e.includes('broken.json'))).toHaveLength(1)
  })

  it('leaves a capture the filing refuses where it is, logged once, until it changes', async () => {
    const s = await started()
    const refused = put(`${FIRST}.json`, capture(FIRST, '2026-10-18', 'Refused by the services', SUNDAY))
    await until(() => errors.some(e => e.includes(`${FIRST}.json`)))
    const second = put(`${SECOND}.json`, capture(SECOND, '2026-10-18', 'Filed past it', SUNDAY))
    await until(() => !existsSync(second))
    expect(existsSync(refused)).toBe(true)
    expect(contentOf(s, FIRST)).toBeUndefined()
    expect(errors.filter(e => e.includes(`${FIRST}.json`))).toHaveLength(1)
    // Written again, it is read again, and files.
    put(`${FIRST}.json`, capture(FIRST, '2026-10-18', 'Filed once it changed', SUNDAY + 60_000))
    await until(() => !existsSync(refused))
    expect(contentOf(s, FIRST)).toBe('Filed once it changed')
  })

  it('keeps a capture, an edit Aleph holds unsaved and an edit made outside Aleph, all three', async () => {
    const s = await started()
    updateBlock(ctxOf(s), NOTE, 'Typed in Aleph', null)
    writeFileSync(org, readFileSync(org, 'utf8').replace('Another note', 'Another note, from Emacs'))
    const path = put(`${FIRST}.json`, capture(FIRST, '2026-10-18', 'Captured meanwhile', SUNDAY))
    await until(() => {
      const text = orgText()
      return !existsSync(path) && text.includes('Typed in Aleph') && text.includes('Another note, from Emacs')
    })
    expect(contentOf(s, NOTE)).toBe('Typed in Aleph')
    expect(contentOf(s, OTHER)).toBe('Another note, from Emacs')
    expect(contentOf(s, FIRST)).toBe('Captured meanwhile')
    expect(orgText()).toContain(`:ID: ${FIRST}\n`)
  })

  it('lands a capture once, however often its file comes back', async () => {
    const s = await started()
    const text = capture(FIRST, '2026-10-18', 'Only once', SUNDAY)
    const path = put(`${FIRST}.json`, text)
    await until(() => !existsSync(path))
    // Synced again, and a sync's conflict copy beside it.
    put(`${FIRST}.json`, text)
    put(`${FIRST} 2.json`, text)
    await until(() => readdirSync(captures()).length === 0)
    expect(contentsOf(s).filter(c => c === 'Only once')).toHaveLength(1)
    expect(orgText().match(/\* Only once\n/g)).toHaveLength(1)
  })

  it('makes a missing day in date order, its month and year too', async () => {
    const s = await started()
    const sunday = put(`${FIRST}.json`, capture(FIRST, '2026-10-18', 'On Sunday', SUNDAY))
    const eve = put(`${SECOND}.json`, capture(SECOND, '2025-12-31', 'On New Year’s Eve', new Date(2025, 11, 31, 23, 0).getTime()))
    await until(() => !existsSync(sunday) && !existsSync(eve))
    expect(rowsOf(s, DAYS_BLOCK_ID)).toEqual(['2025', '2026'])
    expect(rowsOf(s, idOf(s, '2025'))).toEqual(['2025-12 December'])
    expect(rowsOf(s, idOf(s, '2026-10 October'))).toEqual(['2026-10-18 Sunday', '2026-10-20 Tuesday'])
    expect(rowsOf(s, idOf(s, '2026-10-18 Sunday'))).toEqual(['On Sunday'])
    expect(rowsOf(s, idOf(s, '2025-12-31 Wednesday'))).toEqual(['On New Year’s Eve'])
    const text = orgText()
    expect(text.indexOf('*** 2025\n')).toBeLessThan(text.indexOf('*** 2026\n'))
    expect(text.indexOf('***** 2026-10-18 Sunday\n')).toBeLessThan(text.indexOf('***** 2026-10-20 Tuesday\n'))
  })

  it('files what waited while Aleph was closed at open, oldest first', async () => {
    put(`${SECOND}.json`, capture(SECOND, '2026-10-20', 'Made second', SUNDAY + 2 * 86_400_000 + 60_000))
    put(`${FIRST}.json`, capture(FIRST, '2026-10-20', 'Made first', SUNDAY + 2 * 86_400_000))
    const s = start()
    await until(() => readdirSync(captures()).length === 0)
    expect(rowsOf(s, idOf(s, '2026-10-20 Tuesday'))).toEqual(['Already on Tuesday', 'Made first', 'Made second'])
  })

  it('deletes the file of a capture that holds nothing, and files nothing', async () => {
    const s = await started()
    const before = contentsOf(s).length
    const path = put(`${FIRST}.json`, capture(FIRST, '2026-10-18', '   ', SUNDAY))
    await until(() => !existsSync(path))
    expect(contentsOf(s)).toHaveLength(before)
    expect(orgText()).not.toContain('2026-10-18')
  })

  it('finds the folder the phone makes after the open as soon as a capture lands in it (#2027)', async () => {
    rmSync(captures(), { recursive: true })
    const polls = vi.spyOn(PhoneCaptures.prototype, 'poll')
    const s = await started()
    // A second after one of the session's polls, once the read of the folder it asked for has
    // run, so the next poll is four seconds away and only the workspace's watch can find the new
    // folder sooner. Before then no capture path exists, so each call counted here is a poll's.
    const seen = polls.mock.calls.length
    await until(() => polls.mock.calls.length > seen, 8000)
    await sleep(1000)
    mkdirSync(captures())
    // As the phone writes it: a hidden temporary file, then one rename, so the folder's own watch,
    // made when the temporary file is heard, may start too late to hear the rename.
    const path = join(captures(), `${FIRST}.json`)
    writeFileSync(`${join(captures(), `.${FIRST}.json`)}.tmp`, capture(FIRST, '2026-10-18', 'In a folder made later', SUNDAY))
    renameSync(`${join(captures(), `.${FIRST}.json`)}.tmp`, path)
    await until(() => !existsSync(path), 1500)
    expect(contentOf(s, FIRST)).toBe('In a folder made later')
  }, 15_000)
})
