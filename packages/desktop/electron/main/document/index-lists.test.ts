// The index's long lists kept by change (backlog #1978, `index-lists.ts`): after each step of a walk of
// placement writes made as the session, a take or the applier could make them, a kept list reads as the
// index's own read does (`DocumentReader.list`), and it is read whole only where its copy can't be trusted.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Database } from 'better-sqlite3'
import { generateKeyBetween, generateNKeysBetween, present, type DocumentEntry } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { statement } from '../db/statements.js'
import { letGo } from '../../../test-support/let-go.js'
import { seeded } from '../../../test-support/writer-workspace.js'
import { IndexLists } from './index-lists.js'
import { DocumentReader } from './reader.js'
import { DocumentTriggers } from './triggers.js'

const AT = Date.UTC(2026, 11, 24, 12)
const PAGES = ['a1978000-0000-4000-b000-000000000001', 'a1978000-0000-4000-b000-000000000002'] as const
const STEPS = Number(process.env['INDEX_LISTS_STEPS'] ?? 300)

/** A list as one string: its blocks in order, a reference marked. */
const asText = (entries: readonly DocumentEntry[]) => entries.map((e) => (e.r === 1 ? `${e.b}*` : e.b)).join()

interface Row {
  id: string
  block_id: string
  position: string
}

describe('the index lists kept by change (#1978)', () => {
  let root: string
  let db: Database
  let triggers: DocumentTriggers
  let reader: DocumentReader
  let truth: DocumentReader
  let lists: IndexLists
  let made = 0

  const newId = () => `a1978000-0000-4000-c000-${String(made++).padStart(12, '0')}`
  const makeBlock = (id = newId()) => {
    statement(db, 'INSERT INTO blocks (id, content, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id, `Row ${id.slice(-5)}`, AT, AT)
    return id
  }
  const place = (block: string, parent: string | null, position: string, ref = 0) =>
    statement(db, 'INSERT INTO placements (id, block_id, parent_id, position, created_at, is_reference) VALUES (?, ?, ?, ?, ?, ?)').run(
      `p-${newId()}`,
      block,
      parent,
      position,
      AT,
      ref,
    )
  const rows = (page: string) => statement(db, 'SELECT id, block_id, position FROM placements WHERE parent_id = ? ORDER BY position, rowid').all(page) as Row[]

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aleph-index-lists-'))
    db = openDatabase(join(root, 'index'))
    db.transaction(() => {
      PAGES.forEach((page, n) => {
        makeBlock(page)
        place(page, null, `a${n}`)
        for (const key of generateNKeysBetween(null, null, 700 + 60 * n)) place(makeBlock(), page, key)
      })
    })()
    triggers = new DocumentTriggers(db)
    triggers.install()
    reader = new DocumentReader(db)
    truth = new DocumentReader(db)
    lists = new IndexLists(db, reader)
  })

  afterEach(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('reads as the index reads after each write of a walk, read whole only where its copy cannot be trusted', async () => {
    const rnd = seeded(0x1978)
    const pick = <T>(xs: readonly T[]): T => present(xs[Math.floor(rnd() * xs.length)])
    const keyAt = (page: string, i: number): string => {
      const r = rows(page)
      return generateKeyBetween(r[i - 1]?.position ?? null, r[i]?.position ?? null)
    }
    // Each write, and the whole reads the next read of the two pages takes.
    const writes: Array<[name: string, whole: number, write: () => void]> = [
      [
        'a row made',
        0,
        () => {
          const page = pick(PAGES)
          place(makeBlock(), page, keyAt(page, Math.floor(rnd() * (rows(page).length + 1))))
        },
      ],
      [
        'a row made at the position of another',
        0,
        () => {
          const page = pick(PAGES)
          place(makeBlock(), page, pick(rows(page)).position)
        },
      ],
      [
        'a row moved in its list',
        0,
        () => {
          const page = pick(PAGES)
          const row = pick(rows(page))
          statement(db, 'UPDATE placements SET position = ? WHERE id = ?').run(keyAt(page, Math.floor(rnd() * rows(page).length)), row.id)
        },
      ],
      [
        'a row moved to the other list',
        0,
        () => {
          const [from, to] = rnd() < 0.5 ? PAGES : [PAGES[1], PAGES[0]]
          const row = pick(rows(from))
          statement(db, 'UPDATE placements SET parent_id = ?, position = ? WHERE id = ?').run(to, keyAt(to, Math.floor(rnd() * rows(to).length)), row.id)
        },
      ],
      [
        'a row taken out',
        0,
        () => {
          statement(db, 'DELETE FROM placements WHERE id = ?').run(pick(rows(pick(PAGES))).id)
        },
      ],
      [
        'a block deleted for good, its places with it',
        0,
        () => {
          statement(db, 'DELETE FROM blocks WHERE id = ?').run(pick(rows(pick(PAGES))).block_id)
        },
      ],
      [
        'a row marked a reference, or no more',
        0,
        () => {
          statement(db, 'UPDATE placements SET is_reference = 1 - is_reference WHERE id = ?').run(pick(rows(pick(PAGES))).id)
        },
      ],
      [
        'a row written again by a replace, which gives it a new rowid',
        0,
        () => {
          const page = pick(PAGES)
          const row = pick(rows(page))
          statement(db, 'INSERT OR REPLACE INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, ?)').run(
            row.id,
            row.block_id,
            page,
            row.position,
            AT,
          )
        },
      ],
      [
        'a paste of 250 rows: read whole',
        1,
        () => {
          const page = PAGES[0]
          const keys = generateNKeysBetween(present(rows(page)[2]).position, present(rows(page)[3]).position, 250)
          db.transaction(() => {
            for (const key of keys) place(makeBlock(), page, key)
          })()
        },
      ],
      // Read inside the transaction, whole; once it is rolled back, the copies stand.
      [
        'writes rolled back',
        0,
        () => {
          const inside: boolean[] = []
          const rolled = db.transaction(() => {
            const page = pick(PAGES)
            place(makeBlock(), page, keyAt(page, 5))
            statement(db, 'DELETE FROM placements WHERE id = ?').run(pick(rows(page)).id)
            for (const p of PAGES) inside.push(asText(lists.read(p)) === asText(truth.list(p)))
            throw new Error('rolled back')
          })
          expect(() => rolled()).toThrow('rolled back')
          expect(inside).toEqual([true, true])
        },
      ],
      [
        'the triggers installed again, with a write between: read whole',
        2,
        () => {
          triggers.uninstall()
          statement(db, 'DELETE FROM placements WHERE id = ?').run(pick(rows(PAGES[1])).id)
          triggers.install()
        },
      ],
    ]
    const whole = vi.spyOn(reader, 'list')
    for (const page of PAGES) expect(asText(lists.read(page))).toBe(asText(truth.list(page)))
    expect(whole).toHaveBeenCalledTimes(2)
    for (let step = 0; step < STEPS; step++) {
      const [name, wholeReads, write] = pick(writes)
      write()
      whole.mockClear()
      for (const page of PAGES) expect(asText(lists.read(page)), `step ${step}: ${name}`).toBe(asText(truth.list(page)))
      expect(whole.mock.calls.length, `step ${step}: ${name}`).toBe(wholeReads)
      if (step % 10 === 9) await letGo()
    }
  })

  it('reads a list whole while it is short, and keeps no copy of the Calendar, a year or a month, or the roots', () => {
    const whole = vi.spyOn(reader, 'list')
    const short = makeBlock()
    for (const key of generateNKeysBetween(null, null, 20)) place(makeBlock(), short, key)
    lists.read(short)
    lists.read(short)
    lists.read('')
    lists.read('')
    expect(whole).toHaveBeenCalledTimes(4)
    expect(asText(lists.read(short))).toBe(asText(truth.list(short)))
  })
})
