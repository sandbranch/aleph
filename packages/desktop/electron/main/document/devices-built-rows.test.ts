// Built rows on two computers (docs/plans/built-text.md, D10): a built row's
// record holds its typed text as its text, beside its :TEXT_BY: (`textBy`)
// and the :TEXT: a stopped row keeps (`typed`). The built text is each
// computer's own to build, so a build records nothing and leaves no copy,
// and a take settles each line by the rule a load reads the files by.
//
// Nothing builds after a write yet (stage 3): where a computer would build or
// stop building, the walk writes what that would leave.

import { describe, expect, it } from 'vitest'
import { HOME_BLOCK_ID, LIBRARY_BLOCK_ID, PROPERTIES_BLOCK_ID, ROOT_BLOCK_ID, TAGS_BLOCK_ID } from '@aleph/shared'
import { headingHash } from '@aleph/org'
import { exchange, loadsAsSaved, same, settled, withDevices, type Device } from '../../../test-support/devices.js'
import { DocumentReader } from './reader.js'
import { counted } from '../../../test-support/counted.js'

const id = (n: number) => `bd000000-0000-4000-a000-${String(n).padStart(12, '0')}`
const MEETING = id(1)
const RETRO = id(2)
const STANDUP = id(3)
const KICKOFF = id(11)
const MOVED = id(12)
const REVIEW = id(13)
const DAILY = id(14)

const BUILT = 'Kickoff — Ada Brook · 16 Oct'
const REVIEWED = 'Retro — notes'

const h = (level: number, title: string, of: string, keys = '') =>
  `${'*'.repeat(level)} ${title}\n:PROPERTIES:\n:ID: ${of}\n:CREATED: [2026-10-16 Fri 09:00]\n${keys}:END:\n`

// A row built from its typed text, one whose building stopped, one carrying
// two tags with formulas, and one whose tag has none yet.
const SOURCE =
  h(1, 'Root', ROOT_BLOCK_ID) +
  h(2, 'Library', LIBRARY_BLOCK_ID) +
  h(2, 'Home', HOME_BLOCK_ID) +
  h(3, `${BUILT}  :meeting:`, KICKOFF, `:TEXT: Kickoff\n:BUILT: ${headingHash(BUILT)}\n`) +
  h(3, 'Moved by hand  :meeting:', MOVED, ':TEXT_BY: typed\n:TEXT: Moved\n') +
  h(3, `${REVIEWED}  :meeting:retro:`, REVIEW, `:TEXT_BY: #retro\n:TEXT: Retro\n:BUILT: ${headingHash(REVIEWED)}\n`) +
  h(3, 'Daily  :standup:', DAILY) +
  h(2, 'Tags', TAGS_BLOCK_ID) +
  h(3, 'meeting', MEETING, ':TEXT_BY: formula\n') +
  h(3, 'retro', RETRO, ':TEXT_BY: formula\n') +
  h(3, 'standup', STANDUP) +
  h(2, 'Properties', PROPERTIES_BLOCK_ID)

const recordOf = (d: Device, row: string) => {
  const reader = new DocumentReader(d.ctx.db)
  reader.begin()
  return reader.block(row)?.own
}
const textOf = (d: Device, row: string) => d.ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(row) as string
const lineOf = (d: Device, row: string) =>
  d.ctx.db.prepare('SELECT tag_id, typed, stopped FROM built_rows WHERE block_id = ?').get(row) as
    | { tag_id: string; typed: string; stopped: number }
    | undefined
const rowsWith = (d: Device, text: string) => d.ctx.db.prepare('SELECT count(*) FROM blocks WHERE content = ?').pluck().get(text) as number

/** Both computers read alike, and each one's files load as its index reads. */
function inStep(a: Device, b: Device, label: string): void {
  same(a, b, label)
  for (const d of [a, b]) expect(loadsAsSaved(d.ctx.db), label).toEqual([])
}

describe('built rows on two computers (D10)', () => {
  it('records the typed text as the text, with :TEXT_BY: and a stopped row’s :TEXT:', async () => {
    await withDevices(
      (a, b) => {
        expect(recordOf(a, KICKOFF)).toMatchObject({ text: 'Kickoff' })
        expect(recordOf(a, KICKOFF)).not.toHaveProperty('textBy')
        expect(recordOf(a, MOVED)).toMatchObject({ text: 'Moved by hand', textBy: 'typed', typed: 'Moved' })
        expect(recordOf(a, REVIEW)).toMatchObject({ text: 'Retro', textBy: RETRO })
        expect(recordOf(a, DAILY)).toMatchObject({ text: 'Daily' })
        inStep(a, b, 'seeded')
      },
      [true, true],
      SOURCE,
    )
  }, 120_000)

  it('reads each block, a built row or a plain one, in the statement that reads its row (#1868)', async () => {
    await withDevices(
      (a) => {
        const reader = new DocumentReader(a.ctx.db)
        reader.begin()
        for (const row of [KICKOFF, MOVED, REVIEW, DAILY, MEETING]) {
          // A seed reads every block: a statement of its own for the built line was one more a block.
          const { sources } = counted(a.ctx.db, () => reader.block(row))
          expect(
            sources.filter((sql) => /^SELECT[^]*FROM built_rows r WHERE r\.block_id = \?/.test(sql)),
            row,
          ).toEqual([])
          expect(
            sources.filter((sql) => sql.includes('FROM blocks WHERE id = ?') && sql.includes('built_rows')),
            row,
          ).toHaveLength(1)
        }
      },
      [true, true],
      SOURCE,
    )
  }, 120_000)

  it('takes another computer’s typed text into the line, the built text kept until it builds', async () => {
    await withDevices(
      (a, b) => {
        a.ctx.db.prepare('UPDATE built_rows SET typed = ? WHERE block_id = ?').run('Kickoff, moved', KICKOFF)
        settled(a)
        exchange([a, b])
        expect(lineOf(b, KICKOFF)).toEqual({ tag_id: MEETING, typed: 'Kickoff, moved', stopped: 0 })
        expect(textOf(b, KICKOFF)).toBe(BUILT)
        inStep(a, b, 'after the take')
      },
      [true, true],
      SOURCE,
    )
  }, 120_000)

  it('records nothing for a build, so a row built two ways on two computers makes no copy', async () => {
    await withDevices(
      (a, b) => {
        a.ctx.db.prepare('UPDATE blocks SET content = ? WHERE id = ?').run('Kickoff — built on a', KICKOFF)
        b.ctx.db.prepare('UPDATE blocks SET content = ? WHERE id = ?').run('Kickoff — built on b', KICKOFF)
        settled(a)
        settled(b)
        exchange([a, b])
        expect(textOf(a, KICKOFF)).toBe('Kickoff — built on a')
        expect(textOf(b, KICKOFF)).toBe('Kickoff — built on b')
        for (const d of [a, b]) {
          expect(rowsWith(d, 'Kickoff — built on a') + rowsWith(d, 'Kickoff — built on b')).toBe(1)
          expect(lineOf(d, KICKOFF)).toEqual({ tag_id: MEETING, typed: 'Kickoff', stopped: 0 })
        }
        same(a, b, 'built apart')
      },
      [true, true],
      SOURCE,
    )
  }, 120_000)

  it('stops building on the other computer when it stopped on one', async () => {
    await withDevices(
      (a, b) => {
        // An edit of the heading outside Aleph, as a reload of the file reads it (D6, case 4).
        a.ctx.db.prepare('UPDATE blocks SET content = ? WHERE id = ?').run('Kickoff, renamed in Emacs', KICKOFF)
        a.ctx.db.prepare('UPDATE built_rows SET stopped = 1 WHERE block_id = ?').run(KICKOFF)
        settled(a)
        expect(recordOf(a, KICKOFF)).toMatchObject({ text: 'Kickoff, renamed in Emacs', textBy: 'typed', typed: 'Kickoff' })
        exchange([a, b])
        expect(textOf(b, KICKOFF)).toBe('Kickoff, renamed in Emacs')
        expect(lineOf(b, KICKOFF)).toEqual({ tag_id: MEETING, typed: 'Kickoff', stopped: 1 })
        inStep(a, b, 'stopped')
      },
      [true, true],
      SOURCE,
    )
  }, 120_000)

  it('builds a tag’s rows on the other computer once it has a formula', async () => {
    await withDevices(
      (a, b) => {
        // The tag's Text set to Formula, and its row's line as starting leaves it (D9, stage 3).
        a.ctx.db.prepare('INSERT INTO tag_text_formulas (tag_id) VALUES (?)').run(STANDUP)
        a.ctx.db.prepare('INSERT INTO built_rows (block_id, tag_id, typed) VALUES (?, ?, ?)').run(DAILY, STANDUP, 'Daily')
        settled(a)
        exchange([a, b])
        expect(b.ctx.db.prepare('SELECT tag_id FROM tag_text_formulas WHERE tag_id = ?').pluck().get(STANDUP)).toBe(STANDUP)
        expect(lineOf(b, DAILY)).toEqual({ tag_id: STANDUP, typed: 'Daily', stopped: 0 })
        inStep(a, b, 'a formula given')
      },
      [true, true],
      SOURCE,
    )
  }, 120_000)

  it('puts the typed text back on the other computer when a tag’s formula goes', async () => {
    await withDevices(
      (a, b) => {
        // Text set to Typed, as stopping leaves the rows (D9, stage 3): a row
        // built goes back to its typed text, a stopped one keeps its own, and
        // one a second tag builds stays built.
        a.ctx.db.prepare('DELETE FROM tag_text_formulas WHERE tag_id = ?').run(MEETING)
        a.ctx.db.prepare('UPDATE blocks SET content = ? WHERE id = ?').run('Kickoff', KICKOFF)
        a.ctx.db.prepare('DELETE FROM built_rows WHERE block_id IN (?, ?)').run(KICKOFF, MOVED)
        settled(a)
        exchange([a, b])
        expect(textOf(b, KICKOFF)).toBe('Kickoff')
        expect(textOf(b, MOVED)).toBe('Moved by hand')
        for (const row of [KICKOFF, MOVED]) expect(lineOf(b, row)).toBeUndefined()
        expect(lineOf(b, REVIEW)).toEqual({ tag_id: RETRO, typed: 'Retro', stopped: 0 })
        expect(recordOf(b, REVIEW)).not.toHaveProperty('textBy')
        inStep(a, b, 'a formula gone')
      },
      [true, true],
      SOURCE,
    )
  }, 120_000)
})
