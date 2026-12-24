// The Library's view (EA12c, docs/plans/ea12-the-folder-of-org-files.md, The
// drawer trimmed): no file holds it. A load gives it Created, newest first;
// a view you set is written to the folder's `.aleph/settings.json`, in the
// drawer's words, and every open brings it into the index from there.

import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_LIBRARY_SETTINGS, LIBRARY_RESTING_VIEW, formatViewWhere, readLibrarySettings, type SearchQuery } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { serializeWorkspace } from '../org-sync/sync.js'
import { readWorkspaceSettings } from '../workspace-settings.js'
import { createPropertyDefinition } from './property-definitions.js'
import type { Ctx } from './context.js'
import { applyLibraryView, getBlockView, setBlockView } from './views.js'

const LIBRARY = '00000000-0000-0000-0000-000000000002'
const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-10-09 Fri 09:00]\n:END:\n`
// A Library a file from before wrote with a sort of its own, which no load reads.
const SOURCE =
  `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}` +
  `** Home\n${drawer('00000000-0000-0000-0000-000000000008')}` +
  `** Library\n:PROPERTIES:\n:ID: ${LIBRARY}\n:SORT: text asc\n:END:\n` +
  `** Properties\n${drawer('00000000-0000-0000-0000-000000000005')}`

function withWorkspace(fn: (ctx: Ctx, folder: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-library-view-'))
  try {
    const db = openDatabase(join(dir, 'index'))
    try {
      loadWorkspace(db, SOURCE)
      // A workspace is a folder holding home.org, and no write makes it (#1694).
      const folder = join(dir, 'folder')
      mkdirSync(folder)
      writeFileSync(join(folder, 'home.org'), SOURCE)
      fn({ db, requestOrgSync: () => {}, folder }, folder)
    } finally {
      db.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe("the Library's view (EA12c)", () => {
  it('is Created, newest first, after a load, whatever a drawer says', () => {
    withWorkspace(ctx => {
      expect(getBlockView(ctx.db, LIBRARY)?.sort).toEqual({ by: 'created', propertyId: null, desc: true })
    })
  })

  it('is written to the folder’s settings, in the drawer’s words, and to no file', () => {
    withWorkspace((ctx, folder) => {
      const rating = createPropertyDefinition(ctx, 'rating', 'number', false)
      setBlockView(ctx, LIBRARY, { sort: { by: 'field', propertyId: rating.id, desc: false }, groupPropertyId: null, hideDone: true, showFields: null, showPath: false })
      expect(readWorkspaceSettings(folder).library).toEqual({ view: { sort: 'field rating', group: null, filter: 'hide-done', where: null, show: null } })
      expect((JSON.parse(readFileSync(join(folder, '.aleph', 'settings.json'), 'utf8')) as { library?: unknown }).library).toBeDefined()
      expect(serializeWorkspace(ctx.db)).toMatch(/\*\* Library\n:PROPERTIES:\n:ID: [^\n]+\n:END:\n/)
      // Turned off: the pages oldest first, kept as no view.
      setBlockView(ctx, LIBRARY, null)
      expect(readWorkspaceSettings(folder).library).toEqual({ view: null })
      expect(getBlockView(ctx.db, LIBRARY)).toBeNull()
    })
  })

  it('comes into the index from the settings at an open, its fields by their keys', () => {
    withWorkspace(ctx => {
      const rating = createPropertyDefinition(ctx, 'rating', 'number', false)
      expect(applyLibraryView(ctx.db, { view: { sort: 'field rating desc', group: null, filter: null, where: null, show: null } }, Date.now())).toBe(true)
      expect(getBlockView(ctx.db, LIBRARY)?.sort).toEqual({ by: 'field', propertyId: rating.id, desc: true })
      applyLibraryView(ctx.db, DEFAULT_LIBRARY_SETTINGS, Date.now())
      expect(getBlockView(ctx.db, LIBRARY)?.sort).toEqual({ by: 'created', propertyId: null, desc: true })
    })
  })

  it("keeps a filter in the folder's settings, in the drawer's words, and brings it back at an open", () => {
    withWorkspace((ctx, folder) => {
      const where: SearchQuery = { filter: { kind: 'text', text: 'saga' } }
      setBlockView(ctx, LIBRARY, { ...LIBRARY_RESTING_VIEW, where })
      const settings = readWorkspaceSettings(folder).library
      expect(settings.view?.where).toBe(formatViewWhere(where))
      // No file holds it.
      expect(serializeWorkspace(ctx.db)).not.toContain('FILTER_QUERY')
      // An open brings it from the settings into the index.
      applyLibraryView(ctx.db, DEFAULT_LIBRARY_SETTINGS, Date.now())
      expect(getBlockView(ctx.db, LIBRARY)?.where ?? null).toBeNull()
      expect(applyLibraryView(ctx.db, settings, Date.now())).toBe(true)
      expect(getBlockView(ctx.db, LIBRARY)?.where).toEqual(where)
      // Cleared, the settings hold none.
      setBlockView(ctx, LIBRARY, LIBRARY_RESTING_VIEW)
      expect(readWorkspaceSettings(folder).library.view?.where ?? null).toBeNull()
    })
  })

  it('reads what the settings hold, and the default for anything else', () => {
    expect(readLibrarySettings(undefined)).toEqual(DEFAULT_LIBRARY_SETTINGS)
    expect(readLibrarySettings({ view: 'created' })).toEqual(DEFAULT_LIBRARY_SETTINGS)
    expect(readLibrarySettings({ view: null })).toEqual({ view: null })
    expect(readLibrarySettings({ view: { sort: ' text asc ', group: 3 } })).toEqual({ view: { sort: 'text asc', group: null, filter: null, where: null, show: null } })
  })
})
