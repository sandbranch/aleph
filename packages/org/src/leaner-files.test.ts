// The files leave out the lines a load rebuilds by itself
// (docs/plans/leaner-files.md): a property heading is one link line to its
// definition, a definition writes its type and multi only when they differ
// from the default, and the Calendar's months and days write no times, their
// drawer holding their :ID: alone.

import { describe, expect, it } from 'vitest'
import { dayBlockId, monthBlockId, present, yearBlockId } from '@aleph/shared'
import { joinFolder } from './folder.js'
import { serialize, serializeFolder, serializeTrash } from './serialize.js'
import { serializeSubtree } from './serialize-subtree.js'
import { emptySerializeData, type PropertyDef, type SerializeData } from './serialize-types.js'
import { DAYS_BLOCK_ID, HOME_BLOCK_ID, LIBRARY_BLOCK_ID, PROPERTIES_BLOCK_ID, ROOT_BLOCK_ID } from './types.js'

const ZONE = 'UTC'
const T = Date.UTC(2026, 10, 24, 9, 0)
const FILM = '01a00000-0000-7000-8000-000000000101'
const DEF = '01a00000-0000-7000-8000-0000000001d1'

function base(): SerializeData {
  const data = emptySerializeData(ZONE)
  data.blocks.set(ROOT_BLOCK_ID, ['Root', T, T])
  data.blocks.set(HOME_BLOCK_ID, ['Home', T, T])
  data.blocks.set(PROPERTIES_BLOCK_ID, ['Properties', T, T])
  data.children.set(ROOT_BLOCK_ID, [HOME_BLOCK_ID, PROPERTIES_BLOCK_ID])
  return data
}

/** A film on Home holding a status of `name`, its definition `DEF`. */
function holder(name = 'status'): SerializeData {
  const data = base()
  data.blocks.set(FILM, ['A film', T, T])
  data.children.set(HOME_BLOCK_ID, [FILM])
  data.propertyValues.set(FILM, [{ property: DEF, name, values: [['Todo', null]] }])
  return data
}

const def = (over: Partial<PropertyDef>): PropertyDef => ({
  id: DEF,
  name: 'status',
  type: 'free',
  multi: true,
  valuesMode: 'freeform',
  suggestSaved: true,
  createdAt: T,
  ...over,
})

/** properties.org for one definition `d`. */
function definitionFile(d: PropertyDef): string {
  const data = base()
  data.blocks.set(d.id, [d.name, T, T])
  data.children.set(PROPERTIES_BLOCK_ID, [d.id])
  data.propDefs.push(d)
  return present(serializeFolder(data).get('properties.org'))
}

describe('a property heading', () => {
  it("is one line linking its definition, with no drawer, in a holder's outline", () => {
    const home = present(serializeFolder(holder()).get('home.org'))
    expect(home).toContain(`** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n*** [[id:${DEF}][status]]\n**** Todo\n`)
    expect(home).not.toContain(':PROPERTY:')
  })

  it('keeps its :PROPERTY: drawer when its name flattens to nothing', () => {
    const home = present(serializeFolder(holder('')).get('home.org'))
    expect(home).toContain(`*** \n:PROPERTIES:\n:PROPERTY: ${DEF}\n:END:\n**** Todo\n`)
  })

  it('is a link line in the trash file and in a copy too', () => {
    const data = holder()
    const trash = serializeTrash(data, [{ blockId: FILM, parentId: HOME_BLOCK_ID, asLink: false, as: 'block', marks: [':TRASHED: [2026-11-24 Tue 10:00]'], children: [] }])
    expect(trash).toContain(`*** [[id:${DEF}][status]]\n**** Todo\n`)
    expect(trash).not.toContain(':PROPERTY:')
    const copy = serializeSubtree(data, [{ blockId: FILM, parentId: HOME_BLOCK_ID, asLink: false }], { drawers: true, childAsLink: () => false })
    expect(copy).toContain(`*** [[id:${DEF}][status]]\n**** Todo\n`)
    expect(copy).not.toContain(':PROPERTY:')
  })
})

describe("a definition's type and multi", () => {
  it('are left out for a Free field that holds many', () => {
    const text = definitionFile(def({}))
    expect(text).not.toContain(':TYPE:')
    expect(text).not.toContain(':MULTI:')
  })

  it('are both written for a single Number field', () => {
    const text = definitionFile(def({ type: 'number', multi: false }))
    expect(text).toContain(':TYPE: number\n:MULTI: false\n')
  })

  it('write :MULTI: false alone for a single Free field', () => {
    const text = definitionFile(def({ multi: false }))
    expect(text).not.toContain(':TYPE:')
    expect(text).toContain(':MULTI: false\n')
  })
})

const NOV = monthBlockId(2026, 11)
const D3 = dayBlockId(2026, 11, 3)
const D4 = dayBlockId(2026, 11, 4)
const D5 = '01a00000-0000-7000-8000-0000000001a5'
const ROW3 = '019a4881-5c58-7000-8000-0000000001b3'
const ROW5 = '019a4881-5c58-7000-8000-0000000001b5'

/** A November with its date's id: the 3rd and the 4th with theirs, a row on the 3rd, a note on the 4th, and a 5th with a random id. */
function calendar(): SerializeData {
  const data = base()
  const midnight = (d: number) => Date.UTC(2026, 10, d)
  data.blocks.set(LIBRARY_BLOCK_ID, ['Library', T, T])
  data.blocks.set(DAYS_BLOCK_ID, ['Calendar', T, T])
  data.children.set(ROOT_BLOCK_ID, [HOME_BLOCK_ID, LIBRARY_BLOCK_ID, DAYS_BLOCK_ID, PROPERTIES_BLOCK_ID])
  data.blocks.set(yearBlockId(2026), ['2026', Date.UTC(2026, 0, 1), Date.UTC(2026, 0, 1)])
  data.blocks.set(NOV, ['2026-11 November', midnight(1), midnight(1)])
  data.blocks.set(D3, ['2026-11-03 Tuesday', midnight(3), midnight(3)])
  data.blocks.set(D4, ['2026-11-04 Wednesday', midnight(4), midnight(4)])
  data.blocks.set(D5, ['2026-11-05 Thursday', Date.UTC(2026, 10, 5, 10, 24), Date.UTC(2026, 10, 5, 10, 24)])
  data.blocks.set(ROW3, ['A row on the 3rd', Date.UTC(2026, 10, 3, 9, 15), Date.UTC(2026, 10, 3, 9, 15)])
  data.blocks.set(ROW5, ['A row on the 5th', Date.UTC(2026, 10, 5, 9, 15), Date.UTC(2026, 10, 5, 9, 15)])
  data.children.set(DAYS_BLOCK_ID, [yearBlockId(2026)])
  data.children.set(yearBlockId(2026), [NOV])
  data.children.set(NOV, [D3, D4, D5])
  data.children.set(D3, [ROW3])
  data.children.set(D5, [ROW5])
  data.notes.set(D4, 'A line on the 4th')
  return data
}

const rowDrawer = (id: string, created: string) => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${created}\n:END:\n`
const idDrawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:END:\n`

describe('the Calendar written with no times', () => {
  it("writes a month's file top and each day with a drawer holding its id alone", () => {
    const text = present(serializeFolder(calendar()).get('calendar/2026-11.org'))
    expect(text.startsWith(`${idDrawer(NOV)}#+title: 2026-11 November\n* 2026-11-03 Tuesday\n${idDrawer(D3)}** A row on the 3rd\n${rowDrawer(ROW3, '[2026-11-03 Tue 09:15]')}`)).toBe(true)
  })

  it('keeps the note after the drawer, and writes no times on a day whose id is not its date', () => {
    const text = present(serializeFolder(calendar()).get('calendar/2026-11.org'))
    expect(text).toContain(`* 2026-11-04 Wednesday\n${idDrawer(D4)}A line on the 4th\n`)
    expect(text).toContain(`* 2026-11-05 Thursday\n${idDrawer(D5)}** A row on the 5th\n`)
    expect(text).not.toMatch(/^\* 2026-11-0\d \w+\n:PROPERTIES:\n:ID: \S+\n:(CREATED|UPDATED):/mu)
  })

  it('writes one text that is the folder joined', () => {
    const data = calendar()
    expect(joinFolder(serializeFolder(data))).toEqual({ text: serialize(data), leftOut: [] })
  })
})
