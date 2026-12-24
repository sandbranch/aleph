// A link with no label, typed alone on a heading in Emacs (the user's answer
// of 2026-11-26; docs/plans/values-as-places.md, "For the backlog" 6). A
// heading with no drawer whose whole text is one link is a placement line
// (CLAUDE.md, rule 2), with its label or without: `[[id:X]]` loads as
// `[[id:X][<X's name>]]` does, and the next save writes the name in. The
// drawer alone tells a place from a row.

import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { hostTimeZone } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { loadFiles } from './load-files.js'
import { renderWorkspace } from './sync.js'

const NOW = Date.UTC(2026, 10, 26, 12)
const STAMP = '[2026-11-26 Thu 09:00]'
const id = (n: number) => `0e000000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`
const h = (lvl: number, title: string, at: string, extra = '') => `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${at}\n:CREATED: ${STAMP}\n${extra}:END:\n`

const ROOT = '00000000-0000-0000-0000-000000000001'
const HOME = '00000000-0000-0000-0000-000000000008'
const TAGS = '00000000-0000-0000-0000-000000000004'
const PROPERTIES = '00000000-0000-0000-0000-000000000005'
const LIBRARY = '00000000-0000-0000-0000-000000000002'
/** A page with a row of its own, placed again by the line under the list. */
const PAGE = id(1)
const CHILD = id(2)
const LIST = id(3)
const TAG = id(4)
const FIELDS = id(5)
const DEF = id(6)
/** An id no block has. */
const NOBODY = id(99)

const workspace = (line: string, binding = `[[ref:${DEF}][status]]`) =>
  h(1, 'Root', ROOT) +
  h(2, 'Home', HOME) +
  h(3, 'A garden plan', PAGE) +
  h(4, 'Sow the beans', CHILD) +
  h(3, 'A list', LIST) +
  line +
  h(2, 'Tags', TAGS) +
  h(3, 'plan', TAG) +
  `${h(4, 'Fields', FIELDS, ':KIND: fields\n')}***** ${binding}\n` +
  h(2, 'Properties', PROPERTIES) +
  h(3, 'status', DEF, ':TYPE: free\n')

function withIndex<T>(text: string, read: (db: Database) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-bare-link-'))
  const db = openDatabase(dir)
  try {
    loadFiles(db, text, { zone: hostTimeZone(), trash: '', now: NOW })
    return read(db)
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

/** What the line can change: the places, the rows under the list, the blocks, the tag's fields. */
const index = (db: Database) => ({
  places: db.prepare('SELECT block_id, parent_id, is_reference FROM placements WHERE block_id IN (?, ?) ORDER BY block_id, parent_id').raw().all(PAGE, NOBODY),
  underList: (db.prepare('SELECT b.id, b.content FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? ORDER BY p.position').raw().all(LIST) as Array<[string, string]>).map(
    ([row, text]) => [[PAGE, NOBODY].includes(row) ? row : '<row>', text],
  ),
  blocks: db.prepare('SELECT COUNT(*) FROM blocks').pluck().get() as number,
  page: db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(PAGE),
  bindings: db.prepare('SELECT tag, property_id FROM tag_properties ORDER BY position').raw().all(),
})
const loaded = (text: string) => withIndex(text, db => ({ index: index(db), rendered: renderWorkspace(db).text }))

describe('a link with no label alone on a heading', () => {
  it('loads as the labelled line does: a place of its node, no block of its own', () => {
    const bare = loaded(workspace(`**** [[id:${PAGE}]]\n`))
    const labelled = loaded(workspace(`**** [[id:${PAGE}][A garden plan]]\n`))
    expect(bare.index).toEqual(labelled.index)
    expect(bare.index.underList).toEqual([[PAGE, 'A garden plan']])
    expect(bare.index.blocks).toBe(loaded(workspace('')).index.blocks)
  })

  it('reads a reference line with no label as one with its label', () => {
    const bare = loaded(workspace(`**** [[ref:${PAGE}]]\n`))
    expect(bare.index).toEqual(loaded(workspace(`**** [[ref:${PAGE}][A garden plan]]\n`)).index)
    expect(bare.index.places).toContainEqual([PAGE, LIST, 1])
  })

  it('reads a Fields binding with no label as one with its label', () => {
    const bare = loaded(workspace('', `[[ref:${DEF}]]`))
    expect(bare.index).toEqual(loaded(workspace('')).index)
    expect(bare.index.bindings).toEqual([['plan', DEF]])
  })

  it('a save writes the name in, and a load of that gives the same index', () => {
    const first = loaded(workspace(`**** [[id:${PAGE}]]\n`))
    expect(first.rendered).toContain(`**** [[id:${PAGE}][A garden plan]]\n`)
    expect(first.rendered).not.toContain(`[[id:${PAGE}]]\n`)
    const second = loaded(first.rendered)
    expect(second.index).toEqual(first.index)
    expect(second.rendered).toBe(first.rendered)
  })

  it('with a drawer, stays a row holding the link', () => {
    const row = id(10)
    const built = loaded(workspace(h(4, `[[id:${PAGE}]]`, row))).index
    expect(built.underList).toEqual([['<row>', `[[id:${PAGE}]]`]])
    expect(built.places).toEqual([[PAGE, HOME, 0]])
    expect(built.blocks).toBe(loaded(workspace('')).index.blocks + 1)
  })

  it('with words beside it, stays text', () => {
    for (const title of [`See [[id:${PAGE}]]`, `[[id:${PAGE}]] again`]) {
      const built = loaded(workspace(`**** ${title}\n`)).index
      expect(built.underList).toEqual([['<row>', title]])
      expect(built.places).toEqual([[PAGE, HOME, 0]])
    }
  })

  it('naming an id no block has, loads as the labelled line naming it does', () => {
    const bare = loaded(workspace(`**** [[id:${NOBODY}]]\n`)).index
    const labelled = loaded(workspace(`**** [[id:${NOBODY}][Gone]]\n`)).index
    expect(bare).toEqual(labelled)
  })
})

// The Library files a node by its places: a page placed again by a bare line
// is a clone, as one placed by a labelled line is.
describe('a bare line and the Library', () => {
  it('files the node as the labelled line does', () => {
    const libraryOf = (text: string) =>
      withIndex(text, db => db.prepare('SELECT COUNT(*) FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(PAGE, LIBRARY))
    expect(libraryOf(workspace(`**** [[id:${PAGE}]]\n`))).toBe(libraryOf(workspace(`**** [[id:${PAGE}][A garden plan]]\n`)))
  })
})

// A value line with no label in a Properties outline, naming an id no block
// has (backlog #104): there is no name for the empty label to follow, so the
// line stays the text it was typed as, as a bare link in a drawer value does.
describe('a value line with no label naming an id no block has', () => {
  const FILM = id(20)
  const SUMMARY = id(21)
  const summary = (value: string) => `**** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n***** [[id:${SUMMARY}][summary]]\n****** ${value}\n`
  const film = (value: string, another?: string) =>
    h(1, 'Root', ROOT) +
    h(2, 'Home', HOME) +
    h(3, 'A film', FILM) +
    summary(value) +
    (another === undefined ? '' : h(3, 'Another film', id(22)) + summary(another)) +
    h(2, 'Properties', PROPERTIES) +
    h(3, 'summary', SUMMARY, ':TYPE: free\n')
  const read = (text: string) =>
    withIndex(text, db => ({
      nameless: db.prepare("SELECT COUNT(*) FROM blocks WHERE content = ''").pluck().get() as number,
      named: db.prepare('SELECT COUNT(*) FROM blocks WHERE id = ?').pluck().get(NOBODY) as number,
      name: db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(NOBODY) as string | undefined,
      values: db.prepare('SELECT b.content FROM block_property_values v JOIN blocks b ON b.id = v.ref_block_id').pluck().all() as string[],
      rendered: renderWorkspace(db).text,
    }))

  it('makes no node with no name, and keeps the line as typed through a save', () => {
    const first = read(film(`[[id:${NOBODY}]]`))
    expect(first.nameless).toBe(0)
    expect(first.named).toBe(0)
    expect(first.values).toEqual([`[[id:${NOBODY}]]`])
    expect(first.rendered).toContain(`****** [[id:${NOBODY}]]\n`)
    expect(first.rendered).not.toContain(`:ID: ${NOBODY}`)
    const second = read(first.rendered)
    expect(second.values).toEqual(first.values)
    expect(second.rendered).toBe(first.rendered)
  })

  // Backlog #1830: the outline hands a bare line on as `[[id:X][]]`, the form
  // an older file's drawer holds an empty value in when its node has no
  // heading, and #104's rule turned that value into the text `[[id:X]]`.
  it("leaves a drawer's value written with an empty label an empty value, its node made", () => {
    const drawn =
      h(1, 'Root', ROOT) +
      h(2, 'Home', HOME) +
      h(3, 'A film', FILM, `:summary: [[id:${NOBODY}][]]\n`) +
      h(2, 'Properties', PROPERTIES) +
      h(3, 'summary', SUMMARY, ':TYPE: free\n')
    const built = read(drawn)
    expect(built.named).toBe(1)
    expect(built.name).toBe('')
    expect(built.values).toEqual([''])
    expect(read(built.rendered).rendered).toBe(built.rendered)
  })

  it('a labelled line still makes the node with its label as its name', () => {
    const built = read(film(`[[id:${NOBODY}][Gone]]`))
    expect(built.named).toBe(1)
    expect(built.nameless).toBe(0)
  })

  // Backlog #1783: the load kept the first line's label for the id, so a
  // bare line read first named the node with nothing.
  it('a bare line and a labelled one naming it: the node takes the label, whichever comes first', () => {
    for (const [first, second] of [[`[[id:${NOBODY}]]`, `[[id:${NOBODY}][Gone]]`], [`[[id:${NOBODY}][Gone]]`, `[[id:${NOBODY}]]`]] as const) {
      const built = read(film(first, second))
      expect(built.name).toBe('Gone')
      expect(built.nameless).toBe(0)
      expect(read(built.rendered).rendered).toBe(built.rendered)
    }
  })
})
