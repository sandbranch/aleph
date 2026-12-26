// The trash file's own keys and its graft (EA4,
// docs/plans/ea4-trash-from-the-index.md): `:TRASHED:` and `:TRASHED_FROM:`
// read as the trash's, each entry put back where its places say before a
// load, and `serializeTrash` closing a drawer with them.

import { describe, expect, it } from 'vitest'
import { DAYS_BLOCK_ID, dayBlockId, hostTimeZone, monthBlockId, present, yearBlockId } from '@aleph/shared'
import { parse as parseIn } from './parse.js'
import { serializeTrash } from './serialize.js'
import { emptySerializeData } from './serialize-types.js'
import {
  formatTrashField,
  formatTrashPlace,
  formatTrashUnlinked,
  graftTrash,
  parseTrashField,
  parseTrashPlace,
  readUnlinked,
  readValueFrom,
  unlinkedColumn,
  valueFromColumn,
} from './trash.js'
import { LIBRARY_BLOCK_ID, PROPERTIES_BLOCK_ID, ROOT_BLOCK_ID } from './types.js'

/** The Mac's zone: the times these tests write and read are its. */
const ZONE = hostTimeZone()
const parse = (text: string) => parseIn(text, ZONE)

const HOME = '00000000-0000-0000-0000-000000000008'
const A = 'aa000000-0000-4000-a000-000000000001'
const B = 'aa000000-0000-4000-a000-000000000002'
const C = 'aa000000-0000-4000-a000-000000000003'
const T = 'bb000000-0000-4000-a000-000000000001'
const U = 'bb000000-0000-4000-a000-000000000002'
const CHILD = 'bb000000-0000-4000-a000-000000000003'
const STAMP = '[2026-10-22 Thu 14:31]'

const h = (lvl: number, title: string, id: string, extra = '') =>
  `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`

// Home with three rows; the Library and Properties, empty.
const MAIN =
  h(1, 'Root', ROOT_BLOCK_ID) +
  h(2, 'Home', HOME) +
  h(3, 'A', A) +
  h(4, 'under A', 'aa000000-0000-4000-a000-0000000000a1') +
  h(3, 'B', B) +
  h(3, 'C', C) +
  h(2, 'Library', LIBRARY_BLOCK_ID) +
  h(2, 'Properties', PROPERTIES_BLOCK_ID)

const from = (parent: string, after: string | null, reference = false) =>
  formatTrashPlace({ parentId: parent, afterId: after, reference }, id => `label of ${id.slice(0, 2)}`)

const entry = (title: string, id: string, places: string[], extra = '') =>
  h(1, title, id, `${extra}:TRASHED: ${STAMP}\n${places.map((p, i) => `:TRASHED_FROM${i === 0 ? '' : '+'}: ${p}\n`).join('')}`)

/** Each heading as its level, then its id or its placement line. */
const outline = (main: string, trash: string) =>
  graftTrash(parse(main), parse(trash)).blocks.map(b => `${b.level} ${b.id ?? b.content}`)

describe('the trash keys', () => {
  it('read as the trash’s, never as fields', () => {
    const [block] = parse(entry('T', T, [from(HOME, A), from(LIBRARY_BLOCK_ID, null, true)], ':rating: 4\n'))
    expect(block).toMatchObject({
      trashedAt: new Date(2026, 9, 22, 14, 31).getTime(),
      trashedFrom: [from(HOME, A), from(LIBRARY_BLOCK_ID, null, true)],
      properties: [['rating', '4']],
    })
  })

  it('a place reads back its parent, its row before, and whether it was a reference', () => {
    expect(parseTrashPlace(from(HOME, A))).toEqual({ parentId: HOME, afterId: A, reference: false })
    expect(parseTrashPlace(from(HOME, null, true))).toEqual({ parentId: HOME, afterId: null, reference: true })
    // A label that says "after" or ends in "reference" is a label.
    expect(parseTrashPlace(`[[id:${HOME}][notes after reference]]`)).toEqual({ parentId: HOME, afterId: null, reference: false })
    expect(parseTrashPlace('nothing here')).toBeNull()
    // A link that names nothing is passed over, and one that never closes names nothing (#2029).
    expect(parseTrashPlace(`[[id:] [[id:${HOME}] after [[id:${A}`)).toEqual({ parentId: HOME, afterId: null, reference: false })
    expect(parseTrashPlace('[[id:[[id:')).toBeNull()
  })
})

describe('the graft', () => {
  it('puts an entry after its row, its rows under it, and keeps when it went', () => {
    const trash = entry('T', T, [from(HOME, A)]) + h(2, 'a row under T', CHILD)
    const grafted = graftTrash(parse(MAIN), parse(trash))
    expect(grafted.blocks.map(b => `${b.level} ${String(b.id)}`)).toEqual([
      `1 ${ROOT_BLOCK_ID}`,
      `2 ${HOME}`,
      `3 ${A}`,
      '4 aa000000-0000-4000-a000-0000000000a1',
      `3 ${T}`,
      `4 ${CHILD}`,
      `3 ${B}`,
      `3 ${C}`,
      `2 ${LIBRARY_BLOCK_ID}`,
      `2 ${PROPERTIES_BLOCK_ID}`,
    ])
    expect([...grafted.trashed]).toEqual([[T, new Date(2026, 9, 22, 14, 31).getTime()]])
  })

  it('first, and last when its row is gone', () => {
    const trash = entry('T', T, [from(HOME, null)]) + entry('U', U, [from(HOME, 'aa000000-0000-4000-a000-0000000000ff')])
    expect(outline(MAIN, trash).slice(1, 7)).toEqual([`2 ${HOME}`, `3 ${T}`, `3 ${A}`, '4 aa000000-0000-4000-a000-0000000000a1', `3 ${B}`, `3 ${C}`])
    expect(outline(MAIN, trash)[7]).toBe(`3 ${U}`)
  })

  it('two trashed neighbours keep their order, whichever the file lists first', () => {
    const trash = entry('U', U, [from(HOME, T)]) + entry('T', T, [from(HOME, B)])
    expect(outline(MAIN, trash).slice(4, 8)).toEqual([`3 ${B}`, `3 ${T}`, `3 ${U}`, `3 ${C}`])
  })

  it('writes its other places as placement lines, by reference where it was one', () => {
    const trash = entry('T', T, [from(HOME, C), from(LIBRARY_BLOCK_ID, null, true)])
    expect(outline(MAIN, trash).slice(-3)).toEqual([`2 ${LIBRARY_BLOCK_ID}`, `3 [[ref:${T}][T]]`, `2 ${PROPERTIES_BLOCK_ID}`])
    expect(outline(MAIN, trash)).toContain(`3 ${T}`)
  })

  // The outline's order puts the place under A first, wherever the lines
  // put it: the load reads the order from `places` (backlog #1841).
  it('keeps the order its lines name its places in, home first, for an entry and for a block trashed inside one', () => {
    const inner = h(2, 'a row trashed on its own', CHILD, `:TRASHED: ${STAMP}\n:TRASHED_FROM: ${from(C, null)}\n:TRASHED_FROM+: ${from(A, null, true)}\n`)
    const trash = entry('T', T, [from(C, null), from(A, null, true), from('cc000000-0000-4000-a000-000000000009', null), from(B, null)]) + inner
    const grafted = graftTrash(parse(MAIN), parse(trash))
    expect([...grafted.places]).toEqual([
      [T, [C, A, B]],
      [CHILD, [C, A]],
    ])
    // One place names no order.
    expect(graftTrash(parse(MAIN), parse(entry('U', U, [from(HOME, A)]))).places.size).toBe(0)
  })

  it('files an entry with no parent left in the Library', () => {
    const trash = entry('T', T, [from('cc000000-0000-4000-a000-000000000009', null)])
    expect(outline(MAIN, trash).slice(-3)).toEqual([`2 ${LIBRARY_BLOCK_ID}`, `3 ${T}`, `2 ${PROPERTIES_BLOCK_ID}`])
  })

  it('a block trashed inside an entry keeps its time and its places outside it', () => {
    const trash = entry('T', T, [from(HOME, A)]) + h(2, 'a row trashed on its own', CHILD, `:TRASHED: ${STAMP}\n:TRASHED_FROM: ${from(LIBRARY_BLOCK_ID, null)}\n`)
    const grafted = graftTrash(parse(MAIN), parse(trash))
    expect([...grafted.trashed.keys()]).toEqual([T, CHILD])
    expect(grafted.blocks.map(b => `${b.level} ${b.id ?? b.content}`).slice(-3)).toEqual([
      `2 ${LIBRARY_BLOCK_ID}`,
      `3 [[id:${CHILD}][a row trashed on its own]]`,
      `2 ${PROPERTIES_BLOCK_ID}`,
    ])
  })

  it('drops an entry, or a row in one, that the org file holds again', () => {
    const trash = entry('B, put back in Emacs', B, [from(HOME, A)]) + entry('T', T, [from(HOME, A)]) + h(2, 'C, put back too', C) + h(3, 'under C', CHILD)
    const grafted = graftTrash(parse(MAIN), parse(trash))
    expect(grafted.blocks.filter(b => b.id === B)).toHaveLength(1)
    expect(grafted.blocks.filter(b => b.id === C)).toHaveLength(1)
    expect(grafted.blocks.map(b => b.id)).not.toContain(CHILD)
    expect([...grafted.trashed.keys()]).toEqual([T])
  })

  // A month made before ids held their dates (EA13) has a random one, and
  // the month a trash entry's day needs went before it by id: under a year
  // retitled outside Aleph, which the load's sort leaves alone, it stayed
  // first (reload.test.ts's seed 46, 2026-11-19).
  for (const year of ['2026', '2026 retitled in Emacs']) {
    it(`makes a day the files leave out in date order among its siblings, whatever their ids: under ${year === '2026' ? 'a year' : 'a retitled year'}`, () => {
      const SEPT = '5273ac7f-5e14-41ed-9ac9-2e085a0f8f7e'
      const OCT = '35b80e89-81be-4c80-961f-4cc962778f90'
      const DEC = '01a18261-a600-7000-8000-000000000012'
      const calendar =
        h(1, 'Root', ROOT_BLOCK_ID) +
        h(2, 'Calendar', DAYS_BLOCK_ID) +
        h(3, year, yearBlockId(2026)) +
        h(4, '2026-09 September', SEPT) +
        h(4, '2026-10 October', OCT) +
        h(4, '2026-12 December', DEC) +
        h(2, 'Library', LIBRARY_BLOCK_ID)
      const trash = entry('T', T, [`[[id:${dayBlockId(2026, 11, 5)}][2026-11-05 Thursday]]`])
      expect(outline(calendar, trash)).toEqual([
        `1 ${ROOT_BLOCK_ID}`,
        `2 ${DAYS_BLOCK_ID}`,
        `3 ${yearBlockId(2026)}`,
        `4 ${SEPT}`,
        `4 ${OCT}`,
        `4 ${monthBlockId(2026, 11)}`,
        `5 ${dayBlockId(2026, 11, 5)}`,
        `6 ${T}`,
        `4 ${DEC}`,
        `2 ${LIBRARY_BLOCK_ID}`,
      ])
    })
  }

  // docs/plans/leaner-files.md: a month or a day written bare has no id in
  // the text. Matched by id alone, a second day with the date's id went in
  // beside it, and the load gave the bare one a fresh random id.
  it('finds a month and a day written bare by their headings, adds no second, and puts the entry under the day', () => {
    const calendar =
      h(1, 'Root', ROOT_BLOCK_ID) +
      h(2, 'Calendar', DAYS_BLOCK_ID) +
      h(3, '2026', yearBlockId(2026)) +
      '**** 2026-11 November\n***** 2026-11-03 Tuesday\n' +
      h(6, 'A row on the 3rd', A) +
      h(2, 'Library', LIBRARY_BLOCK_ID)
    const trash = entry('T', T, [`[[id:${dayBlockId(2026, 11, 3)}][2026-11-03 Tuesday]]`])
    const blocks = graftTrash(parse(calendar), parse(trash)).blocks
    expect(blocks.filter(b => b.content === '2026-11-03 Tuesday')).toHaveLength(1)
    expect(blocks.filter(b => b.content === '2026-11 November')).toHaveLength(1)
    expect(blocks.map(b => `${b.level} ${b.id ?? b.content}`)).toEqual([
      `1 ${ROOT_BLOCK_ID}`,
      `2 ${DAYS_BLOCK_ID}`,
      `3 ${yearBlockId(2026)}`,
      // Each given the id its date gives it, as a load gives it.
      `4 ${monthBlockId(2026, 11)}`,
      `5 ${dayBlockId(2026, 11, 3)}`,
      `6 ${T}`,
      `6 ${A}`,
      `2 ${LIBRARY_BLOCK_ID}`,
    ])
  })

  it('finds a month with a random id by its heading, and makes the day under it', () => {
    const NOV = '01a18261-a600-7000-8000-000000000011'
    const calendar =
      h(1, 'Root', ROOT_BLOCK_ID) +
      h(2, 'Calendar', DAYS_BLOCK_ID) +
      h(3, '2026', yearBlockId(2026)) +
      h(4, '2026-11 November', NOV) +
      h(2, 'Library', LIBRARY_BLOCK_ID)
    const trash = entry('T', T, [`[[id:${dayBlockId(2026, 11, 5)}][2026-11-05 Thursday]]`])
    expect(outline(calendar, trash)).toEqual([
      `1 ${ROOT_BLOCK_ID}`,
      `2 ${DAYS_BLOCK_ID}`,
      `3 ${yearBlockId(2026)}`,
      `4 ${NOV}`,
      `5 ${dayBlockId(2026, 11, 5)}`,
      `6 ${T}`,
      `2 ${LIBRARY_BLOCK_ID}`,
    ])
  })

  it('an entry with no time or no id is not the trash’s', () => {
    const trash = h(1, 'typed in Emacs', T, `:TRASHED_FROM: ${from(HOME, null)}\n`) + `* no drawer\n`
    expect(outline(MAIN, trash)).toEqual(outline(MAIN, ''))
  })
})

describe('serializeTrash', () => {
  it('closes each drawer with the trash’s lines, its rows and placement lines under it', () => {
    const data = emptySerializeData(ZONE)
    const at = new Date(2026, 9, 22, 14, 31).getTime()
    data.blocks.set(T, ['T', at, at])
    data.blocks.set(CHILD, ['a row', at, at])
    data.blocks.set(A, ['A', at, at])
    data.propertyValues.set(T, [{ property: null, name: 'rating', values: [['4', null]] }])
    const marks = [`:TRASHED: ${STAMP}`, `:TRASHED_FROM: ${from(HOME, B)}`]
    const text = serializeTrash(data, [
      {
        blockId: T,
        parentId: HOME,
        asLink: false,
        as: 'block',
        marks,
        children: [
          { blockId: CHILD, parentId: T, asLink: false, as: 'block', marks: [], children: [] },
          { blockId: A, parentId: T, asLink: true, as: 'block', marks: [], children: [] },
        ],
      },
    ])
    expect(text).toBe(
      `* T\n:PROPERTIES:\n:ID: ${T}\n:CREATED: ${STAMP}\n${marks.join('\n')}\n:END:\n` +
        '** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n*** rating\n**** 4\n' +
        `** a row\n:PROPERTIES:\n:ID: ${CHILD}\n:CREATED: ${STAMP}\n:END:\n` +
        `** [[id:${A}][A]]\n`,
    )
    // And reads back: the entry, its time and its place, the rows under it.
    const read = parse(text)
    expect(read.map(b => [b.level, b.id, b.trashedAt !== null])).toEqual([
      [1, T, true],
      [2, CHILD, false],
      [2, null, false],
    ])
    expect(present(read[0]).trashedFrom).toEqual([from(HOME, B)])
    expect(present(read[0]).properties).toEqual([['rating', '4']])
  })
})

// What an entry's going changed (docs/plans/restore-puts-links-back.md).
describe('what a Delete everywhere made plain, and the row and field a value left', () => {
  const FIELD = 'fb000000-0000-4000-a000-000000000001'
  const record = {
    mentions: [
      { blockId: A, before: `see [[id:${T}][T]] here  ` },
      { blockId: B, before: `odd ]] and :END: and [[id:${T}][T]] é 漢字` },
    ],
    values: [
      { holderId: C, plainId: U },
      { holderId: A, plainId: CHILD },
    ],
  }
  const withRecord = (lines: string[]) => entry('T', T, [from(HOME, A)], '').replace(':END:\n', `${lines.join('\n')}\n:END:\n`)

  it('writes mentions then values, `+` on the later lines, and reads every text back whole', () => {
    const lines = formatTrashUnlinked(record)
    expect(lines.map(l => l.slice(0, l.indexOf(' ')))).toEqual([':TRASHED_MENTION:', ':TRASHED_MENTION+:', ':TRASHED_VALUE:', ':TRASHED_VALUE+:'])
    const grafted = graftTrash(parse(MAIN), parse(withRecord(lines)))
    expect(grafted.unlinked.get(T)).toEqual(record)
    expect(unlinkedColumn(present(grafted.unlinked.get(T)))).toBe(unlinkedColumn(record))
    // Never a field of the entry.
    expect(present(parse(withRecord(lines))[0]).properties).toEqual([])
  })

  it('reads the record of a block trashed inside an entry, and none for an entry the org file holds again', () => {
    const lines = formatTrashUnlinked({ mentions: [{ blockId: A, before: 'x' }], values: [] })
    const inner = h(2, 'a row trashed on its own', CHILD, `:TRASHED: ${STAMP}\n:TRASHED_FROM: ${from(LIBRARY_BLOCK_ID, null)}\n${lines.join('\n')}\n`)
    const held = entry('B, put back in Emacs', B, [from(HOME, A)], '').replace(':END:\n', `${lines.join('\n')}\n:END:\n`)
    const grafted = graftTrash(parse(MAIN), parse(withRecord([]) + inner + held))
    expect([...grafted.unlinked.keys()]).toEqual([CHILD])
  })

  it('leaves the org file’s own drawer with these keys alone', () => {
    const lines = formatTrashUnlinked(record)
    const main = MAIN.replace(`:ID: ${C}\n:CREATED: ${STAMP}\n`, `:ID: ${C}\n:CREATED: ${STAMP}\n${lines.join('\n')}\n`)
    const grafted = graftTrash(parse(main), parse(withRecord([])))
    expect(grafted.unlinked.size).toBe(0)
    expect(present(parse(main).find(b => b.id === C)).properties).toEqual([])
  })

  it('labels a value’s plain node with the value’s own label, reads it back whole, and reads a bare link as no label (#1809)', () => {
    const labelled = {
      mentions: [],
      values: [
        { holderId: C, plainId: U, label: 'The desert novel' },
        { holderId: A, plainId: CHILD, label: 'odd ]] and [[ and ends] ' },
        { holderId: B, plainId: T },
      ],
    }
    const lines = formatTrashUnlinked(labelled)
    expect(lines[0]).toBe(`:TRASHED_VALUE: [[id:${C}]] [[id:${U}][The desert novel]]`)
    expect(lines[2]).toBe(`:TRASHED_VALUE+: [[id:${B}]] [[id:${T}]]`)
    const grafted = graftTrash(parse(MAIN), parse(withRecord(lines)))
    expect(grafted.unlinked.get(T)).toEqual(labelled)
    const column = present(unlinkedColumn(labelled))
    expect(column).toContain(`{"holderId":"${C}","plainId":"${U}","label":"The desert novel"}`)
    expect(column).toContain(`{"holderId":"${B}","plainId":"${T}"}`)
    expect(unlinkedColumn(readUnlinked(column))).toBe(column)
    // An empty label is none, in the column and in the file.
    expect(unlinkedColumn({ mentions: [], values: [{ holderId: B, plainId: T, label: '' }] })).toBe(
      unlinkedColumn({ mentions: [], values: [{ holderId: B, plainId: T }] }),
    )
    expect(formatTrashUnlinked({ mentions: [], values: [{ holderId: B, plainId: T, label: '' }] })).toEqual([`:TRASHED_VALUE: [[id:${B}]] [[id:${T}]]`])
  })

  it('skips a line that names nothing, and reads no record from none', () => {
    const grafted = graftTrash(parse(MAIN), parse(withRecord([':TRASHED_MENTION: no link here', ':TRASHED_VALUE: [[id:x]] plain'])))
    expect(grafted.unlinked.size).toBe(0)
    expect(unlinkedColumn({ mentions: [], values: [] })).toBeNull()
  })

  it('writes the row and a defined field, or a loose key, and reads them back', () => {
    const defined = { holderId: A, fieldId: FIELD, key: null }
    const loose = { holderId: A, fieldId: null, key: 'mood' }
    expect(formatTrashField(defined)).toBe(`:TRASHED_FIELD: [[id:${A}]] [[id:${FIELD}]]`)
    expect(formatTrashField(loose)).toBe(`:TRASHED_FIELD: [[id:${A}]] mood`)
    for (const f of [defined, loose]) {
      const grafted = graftTrash(parse(MAIN), parse(withRecord([formatTrashField(f)])))
      expect(grafted.from.get(T)).toEqual(f)
      const column = present(valueFromColumn(f))
      expect(valueFromColumn(readValueFrom(column))).toBe(column)
    }
    expect(valueFromColumn(defined)).toBe(`{"holderId":"${A}","fieldId":"${FIELD}"}`)
    expect(parseTrashField('[[id:x]] two words')).toBeNull()
    expect(parseTrashField('nothing')).toBeNull()
    expect(graftTrash(parse(MAIN), parse(withRecord([':TRASHED_FIELD: odd']))).from.size).toBe(0)
    expect(readValueFrom('not json')).toBeNull()
  })
})
