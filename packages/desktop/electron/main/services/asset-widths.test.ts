// An image row's resized width (A2, docs/plans/attachments.md): kept in
// the index beside graph positions. It survives a load — the wipe is an
// allowlist asset_widths is kept off — so the width outlives the session the
// way the trash list does, and the folder keeps a copy of it (V2).

import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { WorkspaceCopies } from '../workspace-files.js'
import type { Ctx } from './context.js'
import { getAssetWidth, setAssetWidth } from './asset-widths.js'

const STAMP = '[2026-10-02 Thu 09:00]'
const BLOCK = 'aa000000-0000-4000-a000-000000000001'
const SOURCE =
  `* Root\n:PROPERTIES:\n:ID: 00000000-0000-0000-0000-000000000001\n:CREATED: ${STAMP}\n:END:\n` +
  `** Library\n:PROPERTIES:\n:ID: 00000000-0000-0000-0000-000000000002\n:CREATED: ${STAMP}\n:END:\n` +
  `*** [[file:assets/shot.png][shot.png]]\n:PROPERTIES:\n:ID: ${BLOCK}\n:CREATED: ${STAMP}\n:END:\n`

/** `fn` on a loaded index, its folder standing in for the workspace's. */
function withCtx<T>(fn: (ctx: Ctx, dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-asset-widths-'))
  // The workspace folder holds `home.org`: no write lands in one that doesn't (#1694).
  writeFileSync(join(dir, 'home.org'), '')
  try {
    const db = openDatabase(dir)
    try {
      loadWorkspace(db, SOURCE)
      return fn({ db, requestOrgSync: () => {} }, dir)
    } finally {
      db.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const SHOT = 'assets/shot.png'

describe('asset widths', () => {
  it('defaults to null, saves rounded, and clears to the default', () => {
    withCtx(ctx => {
      expect(getAssetWidth(ctx, BLOCK, SHOT)).toBeNull()
      setAssetWidth(ctx, BLOCK, SHOT, 341.7)
      expect(getAssetWidth(ctx, BLOCK, SHOT)).toBe(342)
      setAssetWidth(ctx, BLOCK, SHOT, 200)
      expect(getAssetWidth(ctx, BLOCK, SHOT)).toBe(200)
      setAssetWidth(ctx, BLOCK, SHOT, null)
      expect(getAssetWidth(ctx, BLOCK, SHOT)).toBeNull()
    })
  })

  it('keys by block AND path: two images in one row resize apart', () => {
    withCtx(ctx => {
      setAssetWidth(ctx, BLOCK, SHOT, 300)
      setAssetWidth(ctx, BLOCK, 'assets/other.png', 500)
      expect(getAssetWidth(ctx, BLOCK, SHOT)).toBe(300)
      expect(getAssetWidth(ctx, BLOCK, 'assets/other.png')).toBe(500)
    })
  })

  it('survives a reload of the workspace', () => {
    withCtx(ctx => {
      setAssetWidth(ctx, BLOCK, SHOT, 420)
      loadWorkspace(ctx.db, SOURCE)
      expect(getAssetWidth(ctx, BLOCK, SHOT)).toBe(420)
    })
  })

  it('reaches the folder’s copy, follows a renamed file, and leaves it when cleared (V2)', () => {
    withCtx((ctx, dir) => {
      const copies = new WorkspaceCopies(ctx.db, dir)
      copies.install()
      const copy = () => JSON.parse(readFileSync(join(dir, '.aleph', 'image-widths.json'), 'utf8')) as unknown
      setAssetWidth(ctx, BLOCK, SHOT, 341.7)
      copies.flushLayout()
      expect(copy()).toEqual({ [BLOCK]: { [SHOT]: 342 } })
      // As a rename of the file in assets/ moves its width (asset-links.ts).
      ctx.db.prepare('UPDATE asset_widths SET path = ? WHERE path = ?').run('assets/renamed.png', SHOT)
      copies.flushLayout()
      expect(copy()).toEqual({ [BLOCK]: { 'assets/renamed.png': 342 } })
      setAssetWidth(ctx, BLOCK, 'assets/renamed.png', null)
      copies.flushLayout()
      expect(copy()).toEqual({})
      copies.close()
    })
  })
})
