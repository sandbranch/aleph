// A trailing space after a link: content that differs from
// one link only by whitespace wore a clone's look while behaving as a
// wrapper. updateBlock stores such content trimmed, and any other text
// without the spaces it ends in, as a load reads it (#1739).

import { expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import type { Ctx } from './context.js'
import { updateBlock } from './block-edits.js'

const STAMP = '[2026-10-04 Sat 09:00]'
const ALPHA = 'aa000000-0000-4000-a000-000000000001'
const ROW = 'bb000000-0000-4000-a000-000000000001'
const SOURCE =
  `* Root\n:PROPERTIES:\n:ID: 00000000-0000-0000-0000-000000000001\n:CREATED: ${STAMP}\n:END:\n` +
  `** Library\n:PROPERTIES:\n:ID: 00000000-0000-0000-0000-000000000002\n:CREATED: ${STAMP}\n:END:\n` +
  `*** Alpha\n:PROPERTIES:\n:ID: ${ALPHA}\n:CREATED: ${STAMP}\n:END:\n` +
  `*** a row\n:PROPERTIES:\n:ID: ${ROW}\n:CREATED: ${STAMP}\n:END:\n`

it('stores a sole link trimmed, and any other text without the spaces it ends in', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-sole-link-'))
  try {
    const db = openDatabase(dir)
    try {
      loadWorkspace(db, SOURCE)
      const ctx: Ctx = { db, requestOrgSync: () => {} }
      const link = `[[id:${ALPHA}][Alpha]]`
      expect(updateBlock(ctx, ROW, `  ${link}  `, null).content).toBe(link)
      expect(updateBlock(ctx, ROW, `mentions ${link} `, null).content).toBe(`mentions ${link}`)
    } finally {
      db.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
