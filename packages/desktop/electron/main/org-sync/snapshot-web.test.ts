// What the phone's snapshot carries of the web (backlog #1772,
// `snapshot-web.ts`): the sites' icons as app data keeps them, and the pages
// of the cards shown whose addresses its rows name, each once, the rest left
// out; the same from the thread, at a quit and at a switch's flush.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Database } from 'better-sqlite3'
import { present, snapshotProblems, type GraphSnapshot } from '@aleph/shared'
import { SOURCE, STEP } from '../../../test-support/writer-workspace.js'
import { DB_FILENAME } from '../db/index.js'
import { openWorkspaceIndex } from '../open-workspace.js'
import { loadWorkspace } from './load.js'
import { SnapshotWriter } from './snapshot.js'
import { snapshotsHere, startSnapshotThread } from './snapshot-builds.js'
import { withWeb, type SnapshotWeb } from './snapshot-web.js'
import { writeFolderText } from './test-support.js'

const GARDENS = 'https://example.org/gardens'
const SIGN_IN = 'https://example.org/in'
// A step that links two pages, and a row under it that is one of them alone.
const WITH_LINKS = SOURCE.replace('* A step\n', `* See [[${GARDENS}][the gardens]] and [[${SIGN_IN}]]\n`).replace('* A detail\n', `* [[${GARDENS}]]\n`)

// The picture the Mac shrank for the gardens' card (backlog #1788): its path, and no file read.
const PICTURE = '.aleph/link-pictures/0123456789abcdef0123456789abcdef.jpg'
const WEB: SnapshotWeb = {
  siteIcons: { 'example.org': 'data:image/png;base64,AAAA' },
  linkPreviews: {
    [GARDENS]: { title: 'Notes on gardens', siteName: 'Example Journal', picture: PICTURE },
    [SIGN_IN]: {},
    // A page of a row since deleted, or of another workspace.
    'https://example.org/elsewhere': { title: 'Somewhere else', picture: '.aleph/link-pictures/fedcba9876543210fedcba9876543210.png' },
  },
}
const CARRIED = { [GARDENS]: { title: 'Notes on gardens', siteName: 'Example Journal', picture: PICTURE }, [SIGN_IN]: {} }

let root: string
let folder: string
let db: Database

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-snapshot-web-'))
  folder = join(root, 'w')
  writeFolderText(folder, WITH_LINKS, 'Europe/Lisbon')
  const opened = openWorkspaceIndex(join(root, 'index'), folder, {
    load: (on: Database, content: string, trash: string) => {
      loadWorkspace(on, content, { trash })
    },
    loadVersion: 'b',
    zone: 'Europe/Lisbon',
  })
  if (!opened.ok) throw opened.error
  db = opened.db
})
afterEach(() => {
  db.close()
  rmSync(root, { recursive: true, force: true })
})

const written = () => JSON.parse(readFileSync(join(folder, '.aleph', 'snapshot.json'), 'utf8')) as GraphSnapshot

describe('what the snapshot carries of the web', () => {
  it('carries the sites’ icons, and the pages of the cards its rows name, each once', async () => {
    const here = snapshotsHere(folder, () => db)
    const built = present(await here.build())
    await here.write(new Map(), built.orgSha256, WEB)
    const snapshot = written()
    expect(snapshot.siteIcons).toEqual(WEB.siteIcons)
    expect(snapshot.linkPreviews).toEqual(CARRIED)
    expect(
      present(snapshot.nodes[STEP])
        .runs?.filter((r) => r.t === 'web')
        .map((r) => r.s),
    ).toEqual(['the gardens', SIGN_IN])
    expect(snapshotProblems(snapshot)).toEqual([])
  })

  it('leaves both out when it holds none, and the pages when its rows name none', () => {
    const bare = (): GraphSnapshot => ({ ...written0(), nodes: { [STEP]: { title: 'A step', created: 0, updated: 0 } } })
    expect(withWeb(bare(), {})).not.toHaveProperty('siteIcons')
    expect(withWeb(bare(), {})).not.toHaveProperty('linkPreviews')
    expect(withWeb(bare(), { siteIcons: {}, linkPreviews: {} })).not.toHaveProperty('siteIcons')
    const unnamed = withWeb(bare(), WEB)
    expect(unnamed).not.toHaveProperty('linkPreviews')
    expect(unnamed.siteIcons).toEqual(WEB.siteIcons)
  })

  it('crosses to the snapshot’s thread, which writes what the main process does', async () => {
    // The thread's TypeScript runs through tsx, by a shim that registers it.
    process.env['ALEPH_TSX_WORKER_ENTRY'] = resolve(import.meta.dirname, '../snapshot-worker.ts')
    const thread = startSnapshotThread({
      workerPath: resolve(import.meta.dirname, '../../../test-support/tsx-worker.mjs'),
      indexPath: join(root, 'index', DB_FILENAME),
      folder,
      db: () => db,
    })
    try {
      const built = present(await thread.build())
      await thread.write(new Map(), built.orgSha256, WEB)
      expect(written().linkPreviews).toEqual(CARRIED)
      expect(written().siteIcons).toEqual(WEB.siteIcons)
    } finally {
      thread.stop()
    }
  }, 60_000)

  it('is written at a quit, and at a switch’s flush, as the session gives it', async () => {
    const session = {
      folder,
      ctx: () => ({ db, requestOrgSync: () => {} }),
      builds: () => snapshotsHere(folder, () => db),
      pending: () => false,
      web: () => WEB,
    }
    const quit = new SnapshotWriter(session)
    quit.saved()
    await quit.finish(2_000)
    expect(written().linkPreviews).toEqual(CARRIED)
    rmSync(join(folder, '.aleph', 'snapshot.json'))
    const flushed = new SnapshotWriter(session)
    flushed.saved()
    flushed.flush()
    expect(written().linkPreviews).toEqual(CARRIED)
    expect(written().siteIcons).toEqual(WEB.siteIcons)
    quit.close()
    flushed.close()
  })
})

/** The top of a snapshot, its nodes aside. */
function written0(): Omit<GraphSnapshot, 'nodes'> {
  return {
    version: 1,
    writtenAt: 0,
    orgSha256: '',
    resultsSha256: '',
    roots: { home: STEP, library: STEP, calendar: STEP, tags: STEP, pinned: [] },
    days: {},
    tags: {},
    fields: {},
  }
}
