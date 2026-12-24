// A node's Properties outline read into its values
// (docs/plans/fields-as-rows.md, Part 1).

import { formatOrgLink, present } from '@aleph/shared'
import { describe, expect, it } from 'vitest'
import { parse } from './parse.js'
import { parsePropertyValues } from './property-values.js'
import { serialize, serializeTrash } from './serialize.js'
import { emptySerializeData, type TrashNode } from './serialize-types.js'
import { ROOT_BLOCK_ID } from './types.js'

const d = (id: string, extra = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-11-24 Tue 09:00]\n${extra}:END:\n`
const FILM = '01a00000-0000-7000-8000-000000000001'
const LENA = '01a00000-0000-7000-8000-000000000009'
const DUE = '01a00000-0000-7000-8000-0000000000e2'
const RATING = '01a00000-0000-7000-8000-0000000000e3'
const DEF_DUE = '01a00000-0000-7000-8000-0000000000d2'

const props = (lines: string) => `** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n${lines}`

describe('a Properties outline', () => {
  it('reads each value into its holder, a value heading as FD5 reads one', () => {
    const text =
      `* A film\n${d(FILM)}A note on the film.\n` +
      props(
        `*** director\n**** [[id:${LENA}][Lena Varga]]\n` +
          `*** due\n:PROPERTIES:\n:PROPERTY: ${DEF_DUE}\n:END:\n**** <2026-11-26 Thu>\n${d(DUE)}` +
          `*** rating\n**** 4\n${d(RATING)}***** a row under the value\n${d('01a00000-0000-7000-8000-0000000000e4')}` +
          `*** mood\n**** calm\n`,
      ) +
      `** A row of notes\n${d('01a00000-0000-7000-8000-000000000002')}`
    const blocks = parse(text, 'UTC')
    expect(blocks.map(b => [b.level, b.content, b.kind])).toEqual([
      [1, 'A film', null],
      [2, '<2026-11-26 Thu>', 'value'],
      [2, '4', 'value'],
      [3, 'a row under the value', null],
      [2, 'A row of notes', null],
    ])
    expect(present(blocks[0]).properties).toEqual([
      ['director', `[[id:${LENA}][Lena Varga]]`],
      [`prop@${DEF_DUE}`, `[[id:${DUE}][<2026-11-26 Thu>]]`],
      ['rating', `[[id:${RATING}][4]]`],
      ['mood', 'calm'],
    ])
    expect(present(blocks[0]).note).toBe('A note on the film.')
    // The value's own times, from its heading.
    expect(present(blocks[1]).id).toBe(DUE)
    expect(present(blocks[1]).createdAt).toBe(Date.UTC(2026, 10, 24, 9, 0))
  })

  it('reads a property heading and a value line with no label as their labelled forms (2026-11-26)', () => {
    const text = (due: string, director: string) =>
      `* A film\n${d(FILM)}` + props(`*** ${due}\n**** <2026-11-26 Thu>\n${d(DUE)}*** director\n**** ${director}\n`)
    const [bare] = parse(text(`[[id:${DEF_DUE}]]`, `[[id:${LENA}]]`), 'UTC')
    const [labelled] = parse(text(`[[id:${DEF_DUE}][due]]`, `[[id:${LENA}][Lena Varga]]`), 'UTC')
    // The definition's key either way; the value names its node, its label
    // empty, which follows the node's name.
    expect(present(bare).properties).toEqual([
      [`prop@${DEF_DUE}`, `[[id:${DUE}][<2026-11-26 Thu>]]`],
      ['director', `[[id:${LENA}][]]`],
    ])
    expect(present(labelled).properties.map(([k]) => k)).toEqual(present(bare).properties.map(([k]) => k))
    expect(parsePropertyValues(present(present(bare).properties[1])[1])).toEqual([['', LENA]])
    // A bare link beside words stays the value's text.
    const [worded] = parse(text('due', `See [[id:${LENA}]]`), 'UTC')
    expect(present(worded).properties[1]).toEqual(['director', `See [[id:${LENA}]]`])
  })

  it('reads the same after a child, beside drawer values', () => {
    const text = `* A film\n${d(FILM, ':rating: 3\n')}** A row of notes\n${d('01a00000-0000-7000-8000-000000000002')}` + props('*** rating\n**** 4\n')
    const [film, row] = parse(text, 'UTC')
    expect(present(film).properties).toEqual([['rating', '3'], ['rating', '4']])
    expect(present(row).content).toBe('A row of notes')
  })

  it('reads a value’s own outline, a node held as a value holding values', () => {
    const text = `* A film\n${d(FILM)}` + props(`*** director\n**** Lena Varga\n${d(LENA)}***** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n****** born\n******* 1970\n`)
    const blocks = parse(text, 'UTC')
    expect(blocks.map(b => [b.level, b.content])).toEqual([[1, 'A film'], [2, 'Lena Varga']])
    expect(present(blocks[1]).properties).toEqual([['born', '1970']])
  })

  it('is told by its marker and no id: a heading named Properties, holding ::, or with an id, is a row', () => {
    const text =
      `* A film\n${d(FILM)}** Properties\n${d('01a00000-0000-7000-8000-000000000005')}** due :: soon\n${d('01a00000-0000-7000-8000-000000000006')}` +
      `** Marked, with an id\n${d('01a00000-0000-7000-8000-000000000007', ':KIND: properties\n')}*** rating\n${d('01a00000-0000-7000-8000-000000000008')}`
    const blocks = parse(text, 'UTC')
    expect(blocks.map(b => b.content)).toEqual(['A film', 'Properties', 'due :: soon', 'Marked, with an id', 'rating'])
    expect(present(blocks[0]).properties).toEqual([])
  })

  describe('a property heading written as one link to its definition (docs/plans/leaner-files.md)', () => {
    const DEF = '01a00000-0000-7000-8000-0000000000f1'
    const OTHER = '01a00000-0000-7000-8000-0000000000f2'
    const keys = (heading: string) => present(parse(`* A film\n${d(FILM)}` + props(`${heading}**** Todo\n`), 'UTC')[0]).properties

    it('folds its values to the definition the link names', () => {
      expect(keys(`*** [[id:${DEF}][status]]\n`)).toEqual([[`prop@${DEF}`, 'Todo']])
    })

    it('folds to the :PROPERTY: id when an older drawer names another', () => {
      expect(keys(`*** [[id:${DEF}][status]]\n:PROPERTIES:\n:PROPERTY: ${OTHER}\n:END:\n`)).toEqual([[`prop@${OTHER}`, 'Todo']])
    })

    it('reads a ref: link title verbatim', () => {
      expect(keys(`*** [[ref:${DEF}][status]]\n`)).toEqual([[`[[ref:${DEF}][status]]`, 'Todo']])
    })

    it('folds a label holding an escaped bracket to the id', () => {
      expect(keys(`*** ${formatOrgLink(DEF, 'odd]')}\n`)).toEqual([[`prop@${DEF}`, 'Todo']])
      expect(keys(`*** ${formatOrgLink(DEF, 'a [[b]] c')}\n`)).toEqual([[`prop@${DEF}`, 'Todo']])
    })
  })

  it('leaves a Properties node with no heading above it as a row', () => {
    const text = props('*** rating\n**** 4\n').replace(/^\*\*/u, '*').replace('*** rating', '** rating').replace('**** 4', '*** 4')
    expect(parse(text, 'UTC').map(b => b.content)).toEqual(['Properties', 'rating', '4'])
  })
})

// Part 2, the writer (docs/plans/fields-as-rows.md, section 5.1): what the
// serializer writes, the reader reads back to the same values.
describe('a Properties outline, written', () => {
  const ROOT = ROOT_BLOCK_ID
  const ZONE = 'UTC'
  const T = Date.UTC(2026, 10, 24, 9, 0)
  const VASE = '01a00000-0000-7000-8000-0000000000b1'
  const CUP = '01a00000-0000-7000-8000-0000000000b2'
  const SHARED = '01a00000-0000-7000-8000-0000000000e5'
  const ROW = '01a00000-0000-7000-8000-0000000000e6'
  const DEF_DIRECTOR = '01a00000-0000-7000-8000-0000000000d1'

  const film = () => {
    const data = emptySerializeData(ZONE)
    data.blocks.set(ROOT, ['Root', T])
    data.children.set(ROOT, [FILM, VASE, CUP])
    for (const [id, text] of [[FILM, 'A film'], [VASE, 'A vase'], [CUP, 'A cup'], [LENA, 'Lena Varga'], [ROW, 'a row of notes']] as const) {
      data.blocks.set(id, [text, T])
    }
    data.children.set(FILM, [ROW])
    data.children.set(VASE, [])
    // The values the film writes in full: they have no place of their own.
    data.blocks.set(DUE, ['<2026-11-26 Thu>', T, T + 3 * 60_000])
    data.blocks.set(RATING, ['4', T])
    data.blocks.set(SHARED, ['glass', T])
    data.notes.set(RATING, 'out of five')
    data.children.set(RATING, ['01a00000-0000-7000-8000-0000000000e4'])
    data.blocks.set('01a00000-0000-7000-8000-0000000000e4', ['a row under the value', T])
    data.valueHeadings.set(FILM, [DUE, RATING])
    data.valueHeadings.set(VASE, [SHARED])
    data.propertyValues.set(FILM, [
      { property: DEF_DIRECTOR, name: 'director', values: [[`[[id:${LENA}][Lena Varga]]`, LENA]] },
      { property: DEF_DUE, name: 'due', values: [['<2026-11-26 Thu>', DUE]] },
      { property: null, name: 'rating', values: [[`[[id:${RATING}][4]]`, RATING]] },
      { property: null, name: 'Mood', values: [['calm', null], ['bright', null]] },
      { property: null, name: 'empty', values: [] },
    ])
    data.propertyValues.set(VASE, [{ property: null, name: 'material', values: [[`[[id:${SHARED}][glass]]`, SHARED]] }])
    data.propertyValues.set(CUP, [{ property: null, name: 'material', values: [[`[[id:${SHARED}][glass]]`, SHARED]] }])
    return data
  }

  it('writes the node, a heading per property and per value, first under the holder', () => {
    const text = serialize(film())
    expect(text).toContain(
      `** A film\n${d(FILM)}` +
        '*** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n' +
        `**** [[id:${DEF_DIRECTOR}][director]]\n***** [[id:${LENA}][Lena Varga]]\n` +
        `**** [[id:${DEF_DUE}][due]]\n***** <2026-11-26 Thu>\n` +
        `:PROPERTIES:\n:ID: ${DUE}\n:CREATED: [2026-11-24 Tue 09:00]\n:UPDATED: [2026-11-24 Tue 09:03]\n:END:\n` +
        `**** rating\n***** 4\n${d(RATING)}out of five\n****** a row under the value\n` +
        d('01a00000-0000-7000-8000-0000000000e4') +
        '**** Mood\n***** calm\n***** bright\n' +
        `*** a row of notes\n`,
    )
    // The drawer keeps Aleph's own keys alone; a property with no value writes nothing.
    expect(text).not.toMatch(/^:(director|due|rating|Mood|empty)\+?:/mu)
    expect(text).not.toContain('**** empty')
    expect(text).not.toContain(':KIND: value')
  })

  it('keeps the kind a value’s own drawer holds beside the value marker: a formula value stays one (FX4)', () => {
    const text =
      `* Root\n${d(ROOT_BLOCK_ID)}** A film\n${d(FILM)}*** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n` +
      `**** rating\n***** =2*3\n:PROPERTIES:\n:ID: ${RATING}\n:CREATED: [2026-11-24 Tue 09:00]\n:KIND: formula\n:END:\n`
    const rating = present(parse(text, ZONE).find(b => b.id === RATING))
    expect([rating.kind, rating.valueKind, rating.content]).toEqual(['value', 'formula', '=2*3'])
  })

  it('reads back to the same values, the value nodes with their times, notes and rows', () => {
    const blocks = parse(serialize(film()), ZONE)
    const filmBlock = present(blocks.find(b => b.id === FILM))
    expect(filmBlock.properties).toEqual([
      [`prop@${DEF_DIRECTOR}`, `[[id:${LENA}][Lena Varga]]`],
      [`prop@${DEF_DUE}`, `[[id:${DUE}][<2026-11-26 Thu>]]`],
      ['rating', `[[id:${RATING}][4]]`],
      ['Mood', 'calm'],
      ['Mood', 'bright'],
    ])
    const due = present(blocks.find(b => b.id === DUE))
    expect([due.kind, due.createdAt, due.updatedAt]).toEqual(['value', T, T + 3 * 60_000])
    const rating = present(blocks.find(b => b.id === RATING))
    expect([rating.kind, rating.note]).toEqual(['value', 'out of five'])
    // Neither holds a kind of its own.
    expect([due.valueKind, rating.valueKind]).toEqual([null, null])
    expect(blocks.map(b => b.content)).not.toContain('Properties')
    expect(blocks.map(b => b.content)).toContain('a row under the value')
  })

  it('writes a shared value in full under its home holder, a line under the others', () => {
    const text = serialize(film())
    expect(text.split(`:ID: ${SHARED}\n`)).toHaveLength(2)
    expect(text).toContain(`** A cup\n${d(CUP)}*** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n**** material\n***** [[id:${SHARED}][glass]]\n`)
    const blocks = parse(text, ZONE)
    expect(present(blocks.find(b => b.id === VASE)).properties).toEqual([['material', `[[id:${SHARED}][glass]]`]])
    expect(present(blocks.find(b => b.id === CUP)).properties).toEqual([['material', `[[id:${SHARED}][glass]]`]])
  })

  it('keeps a label of the value’s own on the node it writes in full, in the org file and the trash file, and reads it back (#1862)', () => {
    const data = film()
    // The vase shows its material, the node `glass`, as `clear [glass]`: the heading holds the node's text.
    data.propertyValues.set(VASE, [{ property: null, name: 'material', values: [[formatOrgLink(SHARED, 'clear [glass]'), SHARED, 'clear [glass]']] }])
    const node = (stars: string) => `${stars} glass\n:PROPERTIES:\n:ID: ${SHARED}\n:CREATED: [2026-11-24 Tue 09:00]\n:VALUE_LABEL: clear [glass]\u200B\n:END:\n`
    const text = serialize(data)
    expect(text).toContain(`** A vase\n${d(VASE)}*** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n**** material\n${node('*****')}`)
    const blocks = parse(text, ZONE)
    expect(parsePropertyValues(present(present(blocks.find(b => b.id === VASE)).properties[0])[1])).toEqual([['clear [glass]', SHARED]])
    // The cup's line names the node by its name, as before.
    expect(present(blocks.find(b => b.id === CUP)).properties).toEqual([['material', `[[id:${SHARED}][glass]]`]])
    const shared: TrashNode = { blockId: SHARED, parentId: VASE, asLink: false, as: 'value', marks: [], children: [] }
    const trash = serializeTrash(data, [{ blockId: VASE, parentId: ROOT, asLink: false, as: 'block', marks: [':TRASHED: [2026-11-25 Wed 10:00]'], children: [shared] }])
    expect(trash).toContain(`*** material\n${node('****')}`)
    expect(present(parse(trash, ZONE)[0]).properties.map(([, line]) => parsePropertyValues(line))).toEqual([[['clear [glass]', SHARED]]])
  })

  it('reads back a value heading whose title ends in a bracket as one value, its node kept', () => {
    const [film] = parse(`* A film\n${d(FILM)}${props(`*** note\n**** Q1 [draft]\n${d(DUE)}`)}`, ZONE)
    const [line] = present(film).properties
    expect(parsePropertyValues(present(line)[1])).toEqual([['Q1 [draft]', DUE]])
  })

  it('reads back a value heading whose title holds a link with its links whole, as the drawer line held it', () => {
    // A kept page's local copy, and words beside a mention: their labels
    // alone would lose the file's address and the mention.
    const file = '[[file:assets/A saved page.html][A saved page]]'
    const mention = `Directed by [[id:${LENA}][Lena Varga]], with others`
    const [film] = parse(
      `* A film\n${d(FILM)}${props(`*** copy\n**** ${file}\n${d(DUE)}*** credit\n**** ${mention}\n${d(RATING)}`)}`,
      ZONE,
    )
    expect(present(film).properties.map(([, line]) => parsePropertyValues(line))).toEqual([[[file, DUE]], [[mention, RATING]]])
  })

  it('labels a formula or a code value with the label its node goes by, so the value follows the node (#1930)', () => {
    const code = `${d(LENA, ':KIND: code\n')}#+begin_src python\nprint("hello")\n#+end_src\n`
    const [film] = parse(
      `* A film\n${d(FILM)}${props(`*** rent\n**** Rent =800\n${d(DUE, ':KIND: formula\n')}*** rating\n**** =2*3\n${d(RATING, ':KIND: formula\n')}*** script\n****\n${code}`)}`,
      ZONE,
    )
    expect(present(film).properties.map(([, line]) => parsePropertyValues(line))).toEqual([[['Rent', DUE]], [['2*3', RATING]], [['print("hello")', LENA]]])
  })

  it('reads a title with no definition as its key, as written, as a drawer key is read', () => {
    const read = (title: string) =>
      present(parse(`* A cup\n${d(CUP)}${props(`*** ${title}\n**** blue\n`)}`, ZONE)[0]).properties
    expect(read('Mood')).toEqual([['Mood', 'blue']])
    expect(read('préço')).toEqual([['préço', 'blue']])
    expect(read('Energy level')).toEqual([['Energy level', 'blue']])
  })
})
