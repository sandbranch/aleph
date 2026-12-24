// A node's Properties outline, read by the load (docs/plans/fields-as-rows.md,
// Part 1): the corpus with every drawer value written as a Properties outline
// loads to the index its drawer lines load to, which the render shows. Since
// Part 2 the render writes the outline itself.

import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { createdOfId, resolveDrawerKey, slugifyPropertyName } from '@aleph/org'
import { hostTimeZone, present } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { loadFiles } from './load-files.js'
import { renderWorkspace } from './sync.js'
import { renderTrash } from './trash-render.js'
import { corpusText } from './test-support.js'
import { addPropertyValue, getBlockProperties } from '../services/block-properties.js'
import { hideBlockField } from '../services/value-removal.js'
import { addTagProperty } from '../services/tag-schema.js'
import { addTag } from '../services/tag-edits.js'
import { getBlockView, setBlockView } from '../services/views.js'
import { createPropertyDefinition } from '../services/property-definitions.js'
import { getRenderingCount } from '../services/block-reads.js'
import { restoreBlock, trashBlock } from '../services/trash.js'
import { deleteForGood } from '../services/trash-view.js'
import { fieldRowId } from '../services/tag-fields.js'
import { writtenLabel } from '../services/labels.js'

const NOW = Date.UTC(2026, 10, 24, 12)
const trash = readFileSync(join(import.meta.dirname, 'corpus', 'trash.org'), 'utf8')
const VALUE = /^:([^:\s]+?)\+?: (.*)$/u
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu
const SOLE = /^\[\[id:([0-9a-f-]{36})\]\[([^\]]*)\]\]$/u

function withIndex<T>(text: string, read: (db: Database) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-properties-outline-'))
  const db = openDatabase(dir)
  try {
    loadFiles(db, text, { zone: hostTimeZone(), trash, now: NOW })
    return read(db)
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * `text` with each node's drawer values written as its Properties outline,
 * after its drawer and note: a property heading naming its definition, a
 * bare line for a value whose node has a heading, a heading with the value's
 * id for one whose node has none, and a heading of its text for a value
 * written whole on its line.
 */
function asOutlines(text: string, defs: Array<{ id: string; name: string }>): { text: string; values: number } {
  const ids = new Set(defs.map(d => d.id))
  const slugs = new Map<string, string[]>()
  for (const d of defs) {
    const slug = slugifyPropertyName(d.name)
    if (slug !== null) slugs.set(slug, [...(slugs.get(slug) ?? []), d.id])
  }
  const headed = new Set([...text.matchAll(/^:ID: (\S+)$/gmu)].map(m => present(m[1])))
  const lines = text.split('\n')
  const out: string[] = []
  let level = 0
  let values = 0
  for (let i = 0; i < lines.length; i++) {
    const line = present(lines[i])
    const stars = /^(\*+) /u.exec(line)
    if (stars !== null) level = present(stars[1]).length
    if (line !== ':PROPERTIES:' || level === 0) {
      out.push(line)
      continue
    }
    const drawer: string[] = [line]
    const found: Array<[string, string]> = []
    let created: string | null = null
    let j = i + 1
    for (; lines[j] !== ':END:'; j++) {
      const v = VALUE.exec(present(lines[j]))
      if (v !== null && v[1] !== present(v[1]).toUpperCase()) found.push([present(v[1]), present(v[2])])
      else drawer.push(present(lines[j]))
      if (present(lines[j]).startsWith(':CREATED: ')) created = present(lines[j])
    }
    drawer.push(':END:')
    // The note, up to the next heading.
    for (j++; j < lines.length && !/^\*+ /u.test(present(lines[j])); j++) drawer.push(present(lines[j]))
    out.push(...drawer)
    i = j - 1
    if (found.length === 0) continue
    const s = '*'.repeat(level + 1)
    out.push(`${s} Properties`, ':PROPERTIES:', ':KIND: properties', ':END:')
    const byKey = new Map<string, string[]>()
    for (const [key, value] of found) byKey.set(key, [...(byKey.get(key) ?? []), value])
    for (const [key, list] of byKey) {
      const def = resolveDrawerKey(key, ids, slugs)
      out.push(`${s}* ${def === null ? key : present(defs.find(d => d.id === def)).name}`)
      if (def !== null) out.push(':PROPERTIES:', `:PROPERTY: ${def}`, ':END:')
      for (const value of list) {
        values++
        const link = SOLE.exec(value)
        if (link !== null && headed.has(present(link[1]))) out.push(`${s}** ${value}`)
        // A value heading carries its times, as the writer writes one: an id
        // that holds none takes its holder's creation, as the drawer's read does.
        else if (link !== null) {
          out.push(`${s}** ${String(link[2])}`, ':PROPERTIES:', `:ID: ${String(link[1])}`)
          if (createdOfId(present(link[1])) === null && created !== null) out.push(created)
          out.push(':END:')
        }
        else out.push(`${s}** ${value}`)
      }
    }
  }
  return { text: out.join('\n'), values }
}

describe('a Properties outline at load', () => {
  it('loads the corpus’s values as its drawer lines do, and renders the same files', () => {
    const text = corpusText()
    const { rendered, defs } = withIndex(text, db => ({
      rendered: renderWorkspace(db).text,
      defs: db.prepare('SELECT b.id AS id, b.content AS name FROM property_definitions d JOIN blocks b ON b.id = d.id').all() as Array<{ id: string; name: string }>,
    }))
    const outlined = asOutlines(text, defs)
    expect(outlined.values).toBeGreaterThanOrEqual(8)
    expect(outlined.text).toContain(':KIND: properties')
    expect(outlined.text).not.toMatch(/^:mood: /mu)
    // The ids a load makes for a heading typed with no drawer differ at each
    // load: each reads as the order it first appears in.
    const known = new Set(text.match(UUID) ?? [])
    const settled = (rendered: string) => {
      const made = new Map<string, string>()
      return rendered.replace(UUID, id => (known.has(id) ? id : (made.get(id) ?? (made.set(id, `made-${made.size}`), `made-${made.size - 1}`))))
    }
    expect(settled(withIndex(outlined.text, db => renderWorkspace(db).text))).toBe(settled(rendered))
  })

  it('reads the corpus’s outlines: a picked node, a node made in its field and shared, a Date, a value with a row, an outline after a row', () => {
    const SCREENING = '01a1f600-0000-7a00-a000-000000000031'
    const SECOND = '01a1f600-0000-7a00-a000-000000000037'
    const LENA = '01a1f600-0000-7a00-a000-000000000032'
    withIndex(corpusText(), db => {
      const ctx = { db, requestOrgSync: () => {} }
      const fields = (id: string) =>
        Object.fromEntries(getBlockProperties(ctx, id).map(f => [f.key, f.values.map(v => [writtenLabel(db, v.id) ?? v.value, v.refBlockId])]))
      const screening = fields(SCREENING)
      expect(screening['crew']).toEqual([['Ana', 'fd000000-0000-4000-a000-000000000004'], ['Lena Varga', LENA]])
      expect(screening['rating']?.map(([label]) => label)).toEqual(['4'])
      expect(screening['hora']?.[0]?.[1]).toBe('01a1f600-0000-7a00-a000-000000000033')
      expect(screening['mood']?.[0]?.[1]).toBe('01a1f600-0000-7a00-a000-000000000034')
      expect(fields(SECOND)['crew']).toEqual([['Lena Varga', LENA]])
      // A node made in its field has no place; its row is its value's.
      expect(db.prepare('SELECT COUNT(*) FROM placements WHERE block_id = ?').pluck().get(LENA)).toBe(0)
      expect(db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().get('01a1f600-0000-7a00-a000-000000000035')).toBe('01a1f600-0000-7a00-a000-000000000034')
      // The screening's own children: its row alone, and its note kept.
      expect(db.prepare('SELECT b.content FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? ORDER BY p.position').pluck().all(SCREENING)).toEqual(['A row of the screening'])
      expect(db.prepare('SELECT note FROM blocks WHERE id = ?').pluck().get(SCREENING)).toBe('A note on the screening.')
      // The times a value heading carries.
      const lena = db.prepare('SELECT created_at, updated_at FROM blocks WHERE id = ?').get(LENA) as { created_at: number; updated_at: number }
      expect(lena.updated_at).toBeGreaterThan(lena.created_at)
    })
  })

  it('gives a value heading its own times', () => {
    const text = corpusText().replace(
      /^(\*+)( Meeting {2}:event:\n:PROPERTIES:\n(?::[^\n]*\n)*?:END:\n)/mu,
      '$1$2$1* Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n$1** remark\n$1*** seen twice\n:PROPERTIES:\n:ID: 01a1f600-0000-7a00-a000-0000000000f1\n:CREATED: [2026-11-02 Mon 08:15]\n:UPDATED: [2026-11-03 Tue 09:30]\n:END:\n',
    )
    expect(text).toContain('seen twice')
    const times = withIndex(text, db => db.prepare('SELECT created_at, updated_at FROM blocks WHERE id = ?').get('01a1f600-0000-7a00-a000-0000000000f1')) as { created_at: number; updated_at: number }
    const local = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo, d, h, mi).getTime()
    expect(times).toEqual({ created_at: local(2026, 10, 2, 8, 15), updated_at: local(2026, 10, 3, 9, 30) })
  })
})

describe('a line naming a value’s node, typed under a row', () => {
  const STAMP = '[2026-11-25 Wed 09:00]'
  const h = (lvl: number, title: string, id: string, extra = '') => `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`
  const id = (n: number) => `0d000000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`
  const FILM = id(1)
  /** The typed value of the film's `summary`: a node with no row of its own. */
  const TYPED = id(2)
  const UNDER = id(3)
  const LIST = id(4)
  const SUMMARY = id(5)
  const film = (line: string) =>
    h(1, 'Root', '00000000-0000-0000-0000-000000000001') +
    h(2, 'Home', '00000000-0000-0000-0000-000000000008') +
    h(3, 'A film', FILM) +
    '**** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n' +
    `***** [[id:${SUMMARY}][summary]]\n` +
    h(6, 'A slow first act', TYPED) +
    h(7, 'the kitchen scene', UNDER) +
    h(3, 'A list', LIST) +
    line +
    h(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
    h(3, 'summary', SUMMARY, ':TYPE: free\n')

  const LIBRARY = '00000000-0000-0000-0000-000000000002'
  const index = (db: Database) => ({
    places: (db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().all(TYPED) as string[]).sort(),
    underList: db.prepare('SELECT b.id, b.content FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ?').raw().all(LIST) as Array<[string, string]>,
    values: db.prepare('SELECT COUNT(*) FROM block_property_values WHERE ref_block_id = ?').pluck().get(TYPED),
    count: getRenderingCount({ db, requestOrgSync: () => {} }, TYPED),
    blocks: db.prepare('SELECT COUNT(*) FROM blocks').pluck().get() as number,
    text: db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(TYPED),
    under: db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().all(UNDER),
  })
  const loaded = (text: string) => withIndex(text, db => ({ index: index(db), rendered: renderWorkspace(db).text }))

  it('a link line, the node’s label with it, loads as a second place of the node, and a render and a second load give the same index', () => {
    const first = loaded(film(`**** [[id:${TYPED}][A slow first act]]\n`))
    // Its place under the list, and the Library's entry: a node with a row and a field is a clone, which the Library files.
    expect(first.index.places).toEqual([LIBRARY, LIST].sort())
    expect(first.index.underList).toEqual([[TYPED, 'A slow first act']])
    expect(first.index.values).toBe(1)
    expect(first.index.count).toBe(3)
    expect(first.index.under).toEqual([TYPED])
    // No block made for the line.
    expect(first.index.blocks).toBe(loaded(film('')).index.blocks)
    // The rendered files write the anchors and what else a load makes, so the
    // count of blocks is held against the film's own render.
    const second = loaded(first.rendered)
    expect({ ...second.index, blocks: 0 }).toEqual({ ...first.index, blocks: 0 })
    expect(second.index.blocks).toBe(loaded(loaded(film('')).rendered).index.blocks)
    expect(second.rendered).toBe(first.rendered)
  })

  /** A render with the ids a load mints (a tag Aleph makes, its Fields) as one word, so two loads' renders compare. */
  const minted = (text: string) => text.replace(UUID, x => (/^0[0d]000000-/u.test(x) ? x : '<minted>'))

  it('a link with no label loads as the line with its label, for a value’s node as for a node with a row (2026-11-26)', () => {
    // A placement line is told from a row by its drawer alone (CLAUDE.md, rule 2).
    const names: Record<string, string> = { [TYPED]: 'A slow first act', [UNDER]: 'the kitchen scene' }
    for (const target of [TYPED, UNDER]) {
      const bare = loaded(film(`**** [[id:${target}]]\n`))
      const labelled = loaded(film(`**** [[id:${target}][${String(names[target])}]]\n`))
      expect(bare.index).toEqual(labelled.index)
      expect(bare.index.underList).toEqual([[target, names[target]]])
      // The save writes the name in.
      expect(minted(bare.rendered)).toBe(minted(labelled.rendered))
    }
  })

  it('a property heading and a value line with no label load as their labelled forms', () => {
    const bare = loaded(film('').replace(`***** [[id:${SUMMARY}][summary]]`, `***** [[id:${SUMMARY}]]`))
    const plain = loaded(film(''))
    expect(bare.index).toEqual(plain.index)
    expect(minted(bare.rendered)).toBe(minted(plain.rendered))
    // The list holding the film's value as its own: a value line naming it with no label.
    const held = (value: string) => loaded(film(`**** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n***** [[id:${SUMMARY}]]\n****** ${value}\n`))
    const bareValue = held(`[[id:${TYPED}]]`)
    const labelledValue = held(`[[id:${TYPED}][A slow first act]]`)
    expect(bareValue.index).toEqual(labelledValue.index)
    expect(bareValue.index.values).toBe(2)
    expect(minted(bareValue.rendered)).toBe(minted(labelledValue.rendered))
  })

  const HOME = '00000000-0000-0000-0000-000000000008'
  /** The anchor (a heading with two stars: Home, the Library) the heading holding `:ID: <at>` stands under. */
  const anchorOf = (text: string, at: string): string | undefined => {
    const lines = text.split('\n')
    return lines
      .slice(0, lines.indexOf(`:ID: ${at}`))
      .reverse()
      .find(l => l.startsWith('** '))
      ?.slice(3)
  }
  /** A link line of `stars` stars naming `target` with `label`, alone on its line. */
  const linkLine = (stars: number, target: string, label: string) => new RegExp(`^\\*{${stars}} \\[\\[id:${target}\\]\\[${label}\\]\\]$`, 'mu')
  const rowsAt = (db: Database, parent: string) => db.prepare('SELECT block_id FROM placements WHERE parent_id = ? ORDER BY position').pluck().all(parent) as string[]
  const placesAt = (db: Database, node: string) => db.prepare('SELECT parent_id FROM placements WHERE block_id = ? ORDER BY parent_id').pluck().all(node) as string[]
  const blocksIn = (db: Database) => db.prepare('SELECT COUNT(*) FROM blocks').pluck().get() as number
  /** The film with `line` after the typed value's row, the kitchen scene: one of the value's rows, or a second value. */
  const afterTheScene = (line: string) => film('').replace(h(7, 'the kitchen scene', UNDER), h(7, 'the kitchen scene', UNDER) + line)

  it('a reference line with no label naming a value’s node loads as the labelled one, a reference place of the node (backlog #92)', () => {
    const bare = loaded(film(`**** [[ref:${TYPED}]]\n`))
    const labelled = loaded(film(`**** [[ref:${TYPED}][A slow first act]]\n`))
    expect(bare.index).toEqual(labelled.index)
    expect(bare.index.underList).toEqual([[TYPED, 'A slow first act']])
    expect(minted(bare.rendered)).toBe(minted(labelled.rendered))
    const reference = withIndex(film(`**** [[ref:${TYPED}]]\n`), db => db.prepare('SELECT is_reference FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(TYPED, LIST))
    expect(reference).toBe(1)
  })

  it('the save writes the value’s node once, in the Library with its row, and its link line under the row and in its holder’s outline (backlog #92)', () => {
    expect(anchorOf(film(''), TYPED)).toBe('Home')
    const { rendered } = loaded(film(`**** [[id:${TYPED}]]\n`))
    expect([...rendered.matchAll(new RegExp(`^:ID: ${TYPED}$`, 'gmu'))]).toHaveLength(1)
    expect(anchorOf(rendered, TYPED)).toBe('Library')
    expect(anchorOf(rendered, UNDER)).toBe('Library')
    expect(rendered).toMatch(linkLine(4, TYPED, 'A slow first act'))
    expect(rendered).toMatch(linkLine(6, TYPED, 'A slow first act'))
  })

  it('a line among a value’s rows places its node under the value, with no label as with one (backlog #92)', () => {
    const read = (text: string) => withIndex(text, db => ({ under: rowsAt(db, TYPED), list: placesAt(db, LIST), blocks: blocksIn(db), rendered: renderWorkspace(db).text }))
    const bare = read(afterTheScene(`******* [[id:${LIST}]]\n`))
    const labelled = read(afterTheScene(`******* [[id:${LIST}][A list]]\n`))
    expect(bare.under).toEqual([UNDER, LIST])
    expect(bare.list).toContain(TYPED)
    expect(bare.list).toContain(HOME)
    expect(bare.blocks).toBe(read(film('')).blocks)
    expect({ ...bare, rendered: minted(bare.rendered) }).toEqual({ ...labelled, rendered: minted(labelled.rendered) })
    expect(bare.rendered).toMatch(linkLine(7, LIST, 'A list'))
    const again = read(bare.rendered)
    expect({ ...again, blocks: 0 }).toEqual({ ...bare, blocks: 0 })
  })

  it('a value line with a row under it, which only a hand edit writes, loads as a node of its own holding the line, its row under it (backlog #92)', () => {
    const read = (source: string) =>
      withIndex(source, db => {
        const values = db
          .prepare('SELECT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id = ? AND bp.property_id = ? ORDER BY v.position')
          .pluck()
          .all(FILM, SUMMARY) as string[]
        const held = present(values[1])
        return {
          values: values.length,
          first: values[0],
          held,
          text: db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(held),
          rows: db.prepare('SELECT b.content FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? ORDER BY p.position').pluck().all(held),
          list: placesAt(db, LIST),
          rendered: renderWorkspace(db).text,
        }
      })
    const first = read(afterTheScene(`****** [[id:${LIST}][A list]]\n******* a row under the line\n`))
    expect(first.values).toBe(2)
    expect(first.first).toBe(TYPED)
    expect(first.held).not.toBe(LIST)
    expect(first.text).toBe(`[[id:${LIST}][A list]]`)
    expect(first.rows).toEqual(['a row under the line'])
    expect(first.list).toEqual([HOME])
    expect(first.rendered).toContain(`:ID: ${first.held}\n`)
    expect(read(first.rendered)).toEqual(first)
  })
})

describe('a field whose definition is in the trash (backlog #1366)', () => {
  // The writer named such a field by its drawer key and a load read it as a field of its own: `prop@<id>` for a
  // name with no slug, the slug for another, and a live field of the same slug took its values.
  const STAMP = '[2026-11-24 Tue 09:00]'
  const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n:END:\n`
  const FIRST = '01a00000-0000-7000-8000-0000000000f1'
  const SECOND = '01a00000-0000-7000-8000-0000000000f2'
  const SOURCE =
    `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer('00000000-0000-0000-0000-000000000008')}` +
    `*** A first row\n${drawer(FIRST)}*** A second row\n${drawer(SECOND)}** Library\n${drawer('00000000-0000-0000-0000-000000000002')}`
  const fieldsOf = (db: Database, row: string) =>
    db.prepare('SELECT key, property_id, source FROM block_properties WHERE block_id = ? ORDER BY key').raw().all(row)
  const shown = (db: Database, row: string) => getBlockProperties({ db, requestOrgSync: () => {} }, row).map((p) => [p.key, p.propertyId])

  it('loads from the saved files as the session holds it: its definition’s, on no row until it comes back', () => {
    const root = mkdtempSync(join(tmpdir(), 'aleph-trashed-field-'))
    const zone = hostTimeZone()
    try {
      const db = openDatabase(join(root, 'session'))
      try {
        loadFiles(db, SOURCE, { zone, now: NOW })
        const ctx = { db, requestOrgSync: () => {} }
        const star = createPropertyDefinition(ctx, '⭐', 'free', false).id
        const venue = createPropertyDefinition(ctx, 'Venue', 'free', false).id
        addPropertyValue(ctx, { id: fieldRowId(FIRST, star), blockId: FIRST, propertyId: star }, 'five', null)
        addPropertyValue(ctx, { id: fieldRowId(FIRST, venue), blockId: FIRST, propertyId: venue }, 'Cinema Nova', null)
        trashBlock(ctx, star)
        trashBlock(ctx, venue)
        const again = createPropertyDefinition(ctx, 'Venue', 'free', false).id
        addPropertyValue(ctx, { id: fieldRowId(SECOND, again), blockId: SECOND, propertyId: again }, 'Teatro Sul', null)
        const { text, written } = renderWorkspace(db)
        const trash = renderTrash(db, written).text
        expect(text).toContain(`[[id:${star}][⭐]]`)
        expect(text).toContain(`[[id:${venue}][Venue]]`)
        const loaded = openDatabase(join(root, 'loaded'))
        try {
          loadFiles(loaded, text, { zone, trash, now: NOW })
          for (const row of [FIRST, SECOND]) expect(fieldsOf(loaded, row)).toEqual(fieldsOf(db, row))
          expect(fieldsOf(loaded, FIRST)).toEqual([['Venue', venue, 'adhoc'], ['⭐', star, 'adhoc']])
          expect(shown(loaded, FIRST)).toEqual([])
          expect(shown(loaded, SECOND)).toEqual([['Venue', again]])
          restoreBlock({ db: loaded, requestOrgSync: () => {} }, star)
          expect(shown(loaded, FIRST)).toEqual([['⭐', star]])
        } finally {
          loaded.close()
        }
      } finally {
        db.close()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('writes a field whose definition neither file holds by its name, and a load reads it so, with its value (backlog #1384)', () => {
    // An index from before the delete for good set its holders' rows loose kept them bound to a definition whose
    // block is gone. The writer linked it, and a load read the link as a field of its own keyed `prop@<id>`.
    const root = mkdtempSync(join(tmpdir(), 'aleph-gone-field-'))
    const zone = hostTimeZone()
    try {
      const db = openDatabase(join(root, 'session'))
      try {
        loadFiles(db, SOURCE, { zone, now: NOW })
        const ctx = { db, requestOrgSync: () => {} }
        const venue = createPropertyDefinition(ctx, 'Venue', 'free', false).id
        addPropertyValue(ctx, { id: fieldRowId(FIRST, venue), blockId: FIRST, propertyId: venue }, 'Cinema Nova', null)
        trashBlock(ctx, venue)
        deleteForGood(ctx, [venue])
        db.pragma('foreign_keys = OFF')
        db.prepare("INSERT OR IGNORE INTO property_definitions (id, type, multi, created_at, updated_at) VALUES (?, 'free', 0, 0, 0)").run(venue)
        db.prepare('UPDATE block_properties SET property_id = ? WHERE block_id = ?').run(venue, FIRST)
        db.pragma('foreign_keys = ON')
        const { text, written } = renderWorkspace(db)
        const trash = renderTrash(db, written).text
        expect(text).not.toContain(`[[id:${venue}]`)
        const loaded = openDatabase(join(root, 'loaded'))
        try {
          loadFiles(loaded, text, { zone, trash, now: NOW })
          expect(fieldsOf(loaded, FIRST)).toEqual([['Venue', null, 'adhoc']])
          expect(shown(loaded, FIRST).map(([key]) => key)).toEqual(['Venue'])
        } finally {
          loaded.close()
        }
      } finally {
        db.close()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('a view and a hidden mark naming a field in the trash (backlog #1376)', () => {
  // The writer left out a view's sort, group and shown place, and a hidden mark, on a field in the trash, and the
  // kept open dropped them from the index: Restore brought back none of them.
  const STAMP = '[2026-11-24 Tue 09:00]'
  const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n:END:\n`
  const LIST = '01a00000-0000-7000-8000-0000000000e1'
  const ROW = '01a00000-0000-7000-8000-0000000000e2'
  const HIDING = '01a00000-0000-7000-8000-0000000000e3'
  const SOURCE =
    `* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer('00000000-0000-0000-0000-000000000008')}` +
    `*** A list\n${drawer(LIST)}**** A row in it\n${drawer(ROW)}*** A row hiding a field\n${drawer(HIDING)}` +
    `** Library\n${drawer('00000000-0000-0000-0000-000000000002')}`
  const hiddenOf = (db: Database) =>
    db.prepare('SELECT block_id, property_id FROM block_hidden_fields ORDER BY block_id').raw().all()

  it('writes them by the field’s id, and a load and a Restore keep them', () => {
    const root = mkdtempSync(join(tmpdir(), 'aleph-trashed-field-view-'))
    const zone = hostTimeZone()
    try {
      const db = openDatabase(join(root, 'session'))
      try {
        loadFiles(db, SOURCE, { zone, now: NOW })
        const ctx = { db, requestOrgSync: () => {} }
        const venue = createPropertyDefinition(ctx, 'Venue', 'free', false).id
        const seats = createPropertyDefinition(ctx, 'Seats', 'number', false).id
        addPropertyValue(ctx, { id: fieldRowId(ROW, venue), blockId: ROW, propertyId: venue }, 'Cinema Nova', null)
        const view = { sort: { by: 'field' as const, propertyId: venue, desc: false }, groupPropertyId: venue, hideDone: false, showFields: [venue, seats], showPath: false }
        setBlockView(ctx, LIST, view)
        addTagProperty(ctx, 'event', venue)
        addTag(ctx, HIDING, 'event')
        hideBlockField(ctx, HIDING, venue)
        expect(hiddenOf(db)).toEqual([[HIDING, venue]])
        trashBlock(ctx, venue)
        const { text, written } = renderWorkspace(db)
        const trash = renderTrash(db, written).text
        expect(text).toContain(`:SORT: field prop@${venue}\n`)
        expect(text).toContain(`:GROUP: field prop@${venue}\n`)
        expect(text).toContain(`:HIDDEN: prop@${venue}\n`)
        const loaded = openDatabase(join(root, 'loaded'))
        try {
          loadFiles(loaded, text, { zone, trash, now: NOW })
          expect(getBlockView(loaded, LIST)).toEqual(getBlockView(db, LIST))
          expect(getBlockView(loaded, LIST)).toEqual(view)
          expect(hiddenOf(loaded)).toEqual([[HIDING, venue]])
          restoreBlock({ db: loaded, requestOrgSync: () => {} }, venue)
          expect(getBlockView(loaded, LIST)).toEqual(view)
          expect(hiddenOf(loaded)).toEqual([[HIDING, venue]])
        } finally {
          loaded.close()
        }
      } finally {
        db.close()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
