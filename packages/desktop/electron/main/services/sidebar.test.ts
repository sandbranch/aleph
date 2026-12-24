// The sidebar's Recent and its settings (TASKS.md, Sidebar, 2026-10-18).

import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_SIDEBAR_SETTINGS, present, readSidebarSettings } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { openActivityDb } from '../db/activity/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import type { Preferences, PreferenceStore } from '../preferences.js'
import { readWorkspaceSettings, settingsPath, writeWorkspaceSettings } from '../workspace-settings.js'
import type { Ctx } from './context.js'
import { recentNodes } from './sidebar.js'
import { trashBlock } from './trash.js'
import { createActivityLog } from './activity-log.js'

const STAMP = '[2026-10-18 Sun 10:00]'
const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n:END:\n`
const HOME = '00000000-0000-0000-0000-000000000008'
const DAY = 'rc000000-0000-4000-a000-0000000000d1'
const [A, B, C, D] = ['a', 'b', 'c', 'd'].map((x) => `rc000000-0000-4000-a000-00000000000${x}`)

const SOURCE =
  `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}` +
  `** Home\n${drawer(HOME)}` +
  `*** Alpha\n${drawer(present(A))}*** Bravo\n${drawer(present(B))}*** Charlie\n${drawer(present(C))}*** Delta\n${drawer(present(D))}` +
  `** Calendar\n${drawer('00000000-0000-0000-0000-000000000003')}` +
  `*** 2026\n**** 2026-10 October\n***** 2026-10-18 Sunday\n${drawer(DAY)}`

function withCtx<T>(fn: (ctx: Ctx) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-sidebar-'))
  try {
    const db = openDatabase(dir)
    const prefs: Preferences = { recordActivity: true, keymap: {}, connections: { mcp: false, api: false, token: null, claudeDesktopEntry: null }, places: { on: false, precision: 'neighbourhood' }, map: { detail: 'unasked', world: 'unasked' }, features: { graph: true, map: true }, updates: { auto: true } }
    const preferences: PreferenceStore = { get: () => prefs, set: () => {} }
    const activity = createActivityLog(openActivityDb(dir), { preferences })
    try {
      loadWorkspace(db, SOURCE)
      return fn({ db, requestOrgSync: () => {}, activity, indexDir: dir })
    } finally {
      activity.close()
      db.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const view = (ctx: Ctx, block: string) => { present(ctx.activity).report({ kind: 'view', at: Date.now(), via: 'link', block }) }

describe('Recent', () => {
  it('lists the last nodes opened, distinct, the latest first; anchors, days and the trashed left out', () => {
    withCtx((ctx) => {
      for (const id of [present(A), present(B), present(A), HOME, DAY, present(C), present(D)]) view(ctx, id)
      trashBlock(ctx, present(C))
      expect(recentNodes(ctx, 3).map((r) => r.block.id)).toEqual([D, A, B])
      expect(recentNodes(ctx, 10).map((r) => r.block.id)).toEqual([D, A, B])
      expect(recentNodes(ctx, 1).map((r) => r.block.id)).toEqual([D])
    })
  })
})

describe('the sidebar settings', () => {
  it('default when none are kept, and read back as kept, in the workspace’s settings file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aleph-sidebar-settings-'))
    try {
      expect(readWorkspaceSettings(dir).sidebar).toEqual(DEFAULT_SIDEBAR_SETTINGS)
      const kept = writeWorkspaceSettings(dir, {
        sidebar: { recentCount: 10, sections: [{ id: 'recent', shown: true }, { id: 'pinned', shown: false }] },
      }).sidebar
      expect(readWorkspaceSettings(dir).sidebar).toEqual(kept)
      expect(kept.sections.map((s) => s.id)).toEqual(['recent', 'pinned'])
      // A section not understood is the defaults, and the others stay.
      writeFileSync(settingsPath(dir), JSON.stringify({ sidebar: 'not settings', spellcheck: true }), 'utf8')
      expect(readWorkspaceSettings(dir)).toMatchObject({ sidebar: DEFAULT_SIDEBAR_SETTINGS, spellcheck: true })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads what it understands: a bad count goes back to five, a missing list joins the end, shown', () => {
    expect(readSidebarSettings({ recentCount: 0, sections: [{ id: 'recent', shown: false }, { id: 'bogus', shown: true }] })).toEqual({
      recentCount: 5,
      sections: [{ id: 'recent', shown: false }, { id: 'pinned', shown: true }],
    })
  })
})
