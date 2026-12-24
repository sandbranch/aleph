// The registry checks a past version's id before its handler runs (S5).

import Database from 'better-sqlite3'
import { describe, expect, it, vi } from 'vitest'
import { HANDLERS } from './registry.js'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

describe('history_open', () => {
  it('refuses an id that is not 40 hexadecimal characters, and passes a full one on', () => {
    const db = new Database(':memory:')
    const ctx = { db, requestOrgSync: () => {} }
    const open = HANDLERS['history_open']
    if (open === undefined) throw new Error('history_open is not registered')
    for (const commit of ['--output=/tmp/x', '-r', 'HEAD', 'abc', 'g'.repeat(40)]) {
      expect(() => open(ctx, { commit, blockId: 'b' })).toThrow(/InvalidInput: .*commit id/)
    }
    // No history is open in this context, so a good call answers null: it got past the check.
    expect(open(ctx, { commit: 'a'.repeat(40), blockId: 'b' })).toBeNull()
    db.close()
  })
})

describe('create_block', () => {
  it('refuses a position that is not an order key, and passes a key on (backlog #1982)', () => {
    const db = new Database(':memory:')
    const ctx = { db, requestOrgSync: () => {} }
    const create = HANDLERS['create_block']
    if (create === undefined) throw new Error('create_block is not registered')
    const row = (position: string) => () => create(ctx, { content: 'A row', blockType: null, parentId: 'a-day', position })
    // The budget run's keys, a key with a trailing zero, and none at all.
    for (const position of ['zzzz', 'zzzy', 'z0', 'b0', 'a0000', '']) {
      expect(row(position)).toThrow(/InvalidInput: .*not an order key/)
    }
    // An empty index has no tables, so a good key fails further on: it got past the check.
    expect(row('a0')).toThrow(/no such table/)
    db.close()
  })
})
