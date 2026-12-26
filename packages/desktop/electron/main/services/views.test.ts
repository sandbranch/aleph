// A list's view (V1, docs/plans/views.md): kept in the file as `:SORT:`,
// `:GROUP:`, `:FILTER:`, `:SHOW:` and `:LAYOUT:`, read back as written; a list in its
// view keeps your order and gives each row its place and group, and the
// values of the fields it shows; done tasks hidden; a search node's results
// with their paths.

import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { serializeWorkspace } from '../org-sync/sync.js'
import { updatePropertyDefinition } from './property-definitions.js'
import type { Ctx } from './context.js'
import { getChildren } from './child-rows.js'
import { executeSearchQuery } from './search.js'
import { getSearchQuery } from './search-queries.js'
import { getBlockView, setBlockView } from './views.js'
import { FormulaKeeper } from './formula-kept.js'
import { formulaCellKey, present } from '@aleph/shared'
import { formula, INV1, INV2, INVOICES, LIST as INVOICE_LIST, NOTE, NOTE1, P, TOTAL, TOTAL_FORMULA } from '../../../test-support/invoice-workspace.js'
import { updateBlock } from './block-edits.js'

const STAMP = '[2026-10-09 Fri 09:00]'
const ROOT = '00000000-0000-0000-0000-000000000001'
const HOME = '00000000-0000-0000-0000-000000000008'
const TAGS = '00000000-0000-0000-0000-000000000004'
const PROPS = '00000000-0000-0000-0000-000000000005'
const LIST = 'vw000000-0000-4000-a000-000000000001'
const STATUS = 'vw000000-0000-4000-a000-000000000002'
const OPTIONS = 'vw000000-0000-4000-a000-000000000003'
const TODO = 'vw000000-0000-4000-a000-000000000004'
const DOING = 'vw000000-0000-4000-a000-000000000005'
const PEAR = 'vw000000-0000-4000-a000-000000000011'
const APPLE = 'vw000000-0000-4000-a000-000000000012'
const FIG = 'vw000000-0000-4000-a000-000000000013'
const DATE = 'vw000000-0000-4000-a000-000000000014'
const TASK_TAG = 'vw000000-0000-4000-a000-000000000020'
const DOSES = 'vw000000-0000-4000-a000-000000000030'
// Each row's value is a block of its own, as every value the app makes is.
const dose = (n: number) => `vw000000-0000-4000-a000-00000000004${n}`

const h = (lvl: number, title: string, id: string, extra = '') =>
  `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n:UPDATED: ${STAMP}\n${extra}:END:\n`

const SOURCE =
  h(1, 'Root', ROOT) +
  h(2, 'Home', HOME) +
  h(3, 'Fruit', LIST, ':SORT: field status desc\n:GROUP: field status\n:FILTER: hide-done\n') +
  h(4, 'Pear', PEAR, `:status: [[id:${TODO}][To do]]\n:doses: [[id:${dose(1)}][4]]\n`) +
  h(4, 'Apple', APPLE, `:status: [[id:${DOING}][Doing]]\n:doses: [[id:${dose(2)}][2]]\n`) +
  h(4, 'DONE Fig', FIG, `:doses: [[id:${dose(3)}][4]]\n`) +
  h(4, 'Date', DATE, `:status: [[id:${TODO}][To do]]\n:doses: [[id:${dose(4)}][4]]\n`) +
  h(2, 'Tags', TAGS) +
  h(3, 'thing', TASK_TAG) +
  h(2, 'Properties', PROPS) +
  h(3, 'status', STATUS, ':TYPE: free\n:MULTI: false\n:VALUES: fixed\n') +
  h(4, 'Options', OPTIONS, ':KIND: options\n') +
  h(5, 'To do', TODO) +
  h(5, 'Doing', DOING) +
  h(3, 'doses', DOSES, ':TYPE: number\n:MULTI: false\n')

function withWorkspace(fn: (ctx: Ctx, db: Database) => void, source = SOURCE): void {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-views-'))
  const db = openDatabase(dir)
  try {
    loadWorkspace(db, source)
    fn({ db, requestOrgSync: () => {} }, db)
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

const drawerOf = (text: string, id: string) => {
  const at = text.indexOf(`:ID: ${id}`)
  return text.slice(at, text.indexOf(':END:', at))
}

describe("a list's view", () => {
  it('reads from the drawer, and writes back as it was', () => {
    withWorkspace((_ctx, db) => {
      expect(getBlockView(db, LIST)).toEqual({
        sort: { by: 'field', propertyId: STATUS, desc: true },
        groupPropertyId: STATUS,
        hideDone: true,
        showFields: null,
        showPath: false,
      })
      const drawer = drawerOf(serializeWorkspace(db), LIST)
      expect(drawer).toContain(':SORT: field status desc\n:GROUP: field status\n:FILTER: hide-done\n')
    })
  })

  it('names its field by the drawer key, which a rename moves', () => {
    withWorkspace((ctx, db) => {
      updatePropertyDefinition(ctx, STATUS, { name: 'stage' })
      expect(drawerOf(serializeWorkspace(db), LIST)).toContain(':SORT: field stage desc\n:GROUP: field stage\n')
    })
  })

  it('places rows by group in its options order, then by the sort, the done task left out', () => {
    withWorkspace((ctx) => {
      const rows = getChildren(ctx, LIST)
      // Your order is kept; the done task is gone.
      expect(rows.map(r => r.block.content)).toEqual(['Pear', 'Apple', 'Date'])
      const shown = [...rows].sort((a, b) => present(a.view).rank - present(b.view).rank)
      expect(shown.map(r => [present(r.view).group?.label, r.block.content])).toEqual([
        ['To do', 'Pear'],
        ['To do', 'Date'],
        ['Doing', 'Apple'],
      ])
      expect(present(present(shown[0]).view).group?.nodeId).toBe(TODO)
    })
  })

  it('sorts by text, either way, and the rows with no text last', () => {
    withWorkspace((ctx) => {
      setBlockView(ctx, LIST, { sort: { by: 'text', propertyId: null, desc: true }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false })
      const shown = [...getChildren(ctx, LIST)].sort((a, b) => present(a.view).rank - present(b.view).rank)
      expect(shown.map(r => r.block.content)).toEqual(['Pear', 'Fig', 'Date', 'Apple'])
      expect(shown.every(r => present(r.view).group === null)).toBe(true)
    })
  })

  it('heads a group by a date as its field reads it and by a yes/no as Yes or No (#1793)', () => {
    const DUE = 'vw000000-0000-4000-a000-000000000051'
    const URGENT = 'vw000000-0000-4000-a000-000000000052'
    const rows =
      h(4, 'Plum', 'vw000000-0000-4000-a000-000000000053', ':due: <2026-12-24 Thu>\n:urgent: true\n') +
      h(4, 'Kiwi', 'vw000000-0000-4000-a000-000000000054', ':due: <2026-12-25 Fri>\n:urgent: false\n')
    const defs = h(3, 'due', DUE, ':TYPE: date\n:MULTI: false\n') + h(3, 'urgent', URGENT, ':TYPE: boolean\n:MULTI: false\n')
    const source = (field: string) => SOURCE.replace(':GROUP: field status\n', `:GROUP: field ${field}\n`).replace(h(4, 'Pear', PEAR, `:status: [[id:${TODO}][To do]]\n:doses: [[id:${dose(1)}][4]]\n`), rows) + defs
    const heads = (field: string) => {
      let out: string[] = []
      withWorkspace((ctx) => {
        out = [...getChildren(ctx, LIST)]
          .sort((a, b) => present(a.view).rank - present(b.view).rank)
          .flatMap(r => present(r.view).group?.label ?? [])
      }, source(field))
      return [...new Set(out)]
    }
    expect(heads('due')).toEqual(expect.arrayContaining(['Thursday, 24 December', 'Friday, 25 December']))
    expect(heads('urgent')).toEqual(expect.arrayContaining(['Yes', 'No']))
  })

  it('cleared, leaves the drawer and the list as they were', () => {
    withWorkspace((ctx, db) => {
      setBlockView(ctx, LIST, null)
      expect(getBlockView(db, LIST)).toBeNull()
      expect(drawerOf(serializeWorkspace(db), LIST)).not.toContain(':SORT:')
      const rows = getChildren(ctx, LIST)
      expect(rows.map(r => r.block.content)).toEqual(['Pear', 'Apple', 'Fig', 'Date'])
      expect(rows.every(r => r.view === undefined)).toBe(true)
    })
  })

  it("keeps its filter as :FILTER_QUERY:, written only while it holds a criterion, and reads it back", () => {
    withWorkspace((ctx, db) => {
      const where = { filter: { kind: 'text' as const, text: 'pear' } }
      setBlockView(ctx, LIST, { ...present(getBlockView(db, LIST)), where })
      const drawer = drawerOf(serializeWorkspace(db), LIST)
      expect(drawer).toContain(':FILTER: hide-done\n:FILTER_QUERY: {"filter":{"kind":"text","text":"pear"}}\n')
      // A load of that file reads it back.
      withWorkspace((_ctx, again) => { expect(getBlockView(again, LIST)?.where).toEqual(where) }, serializeWorkspace(db))
      // An empty group filters nothing, and writes nothing.
      setBlockView(ctx, LIST, { ...present(getBlockView(db, LIST)), where: { filter: { kind: 'all', children: [] } } })
      expect(drawerOf(serializeWorkspace(db), LIST)).not.toContain(':FILTER_QUERY:')
      expect(getBlockView(db, LIST)?.where).toBeUndefined()
    })
  })

  it('keeps its layout as :LAYOUT:, alone or beside the rest, reads it back, and writes nothing for the outline', () => {
    withWorkspace((ctx, db) => {
      // Beside a sort, a group and a filter: written after them, and a load reads it back.
      setBlockView(ctx, LIST, { ...present(getBlockView(db, LIST)), layout: 'document' })
      expect(drawerOf(serializeWorkspace(db), LIST)).toContain(':FILTER: hide-done\n:LAYOUT: document\n')
      withWorkspace((_ctx, again) => { expect(getBlockView(again, LIST)?.layout).toBe('document') }, serializeWorkspace(db))
      // Alone, a view of its own: the rows keep your order, every one of them.
      setBlockView(ctx, PEAR, { sort: null, groupPropertyId: null, hideDone: false, showFields: null, showPath: false, layout: 'document' })
      expect(getBlockView(db, PEAR)).toEqual({ sort: null, groupPropertyId: null, hideDone: false, showFields: null, showPath: false, layout: 'document' })
      expect(drawerOf(serializeWorkspace(db), PEAR)).toContain(':LAYOUT: document\n')
      withWorkspace((_ctx, again) => { expect(getBlockView(again, PEAR)?.layout).toBe('document') }, serializeWorkspace(db))
      // The outline is no view: the row goes, and the drawer says nothing.
      setBlockView(ctx, PEAR, { sort: null, groupPropertyId: null, hideDone: false, showFields: null, showPath: false, layout: 'outline' })
      expect(getBlockView(db, PEAR)).toBeNull()
      expect(drawerOf(serializeWorkspace(db), PEAR)).not.toContain(':LAYOUT:')
    })
  })

  it('keeps its numbers as :NUMBERED: t, alone or beside the rest, under any layout, and writes nothing for off', () => {
    withWorkspace((ctx, db) => {
      setBlockView(ctx, PEAR, { sort: null, groupPropertyId: null, hideDone: false, showFields: null, showPath: false, numbered: true })
      setBlockView(ctx, LIST, { ...present(getBlockView(db, LIST)), layout: 'tabs', numbered: true })
      const text = serializeWorkspace(db)
      expect(drawerOf(text, PEAR)).toContain(':NUMBERED: t\n')
      expect(drawerOf(text, LIST)).toContain(':LAYOUT: tabs\n:NUMBERED: t\n')
      withWorkspace((_ctx, again) => {
        expect(getBlockView(again, PEAR)?.numbered).toBe(true)
        expect(getBlockView(again, LIST)).toMatchObject({ layout: 'tabs', numbered: true })
      }, text)
      setBlockView(ctx, PEAR, { sort: null, groupPropertyId: null, hideDone: false, showFields: null, showPath: false, numbered: false })
      expect(getBlockView(db, PEAR)).toBeNull()
      expect(drawerOf(serializeWorkspace(db), PEAR)).not.toContain(':NUMBERED:')
    })
  })

  it("keeps a property of your own called numbered apart from its numbers, which are another key", () => {
    const source = SOURCE.replace(':FILTER: hide-done\n', ':FILTER: hide-done\n:numbered: seven\n:NUMBERED: t\n')
    withWorkspace((_ctx, db) => {
      expect(getBlockView(db, LIST)?.numbered).toBe(true)
      expect(db.prepare("SELECT key FROM block_properties WHERE block_id = ? AND key = 'numbered'").pluck().all(LIST)).toEqual(['numbered'])
      // Yours is written as a property of its own, apart from the drawer's line.
      const text = serializeWorkspace(db)
      expect(drawerOf(text, LIST)).toContain(':NUMBERED: t\n')
      expect(text).toMatch(/\*+ numbered\n\*+ seven\n/u)
      withWorkspace((_again, again) => {
        expect(getBlockView(again, LIST)?.numbered).toBe(true)
        expect(again.prepare("SELECT key FROM block_properties WHERE block_id = ? AND key = 'numbered'").pluck().all(LIST)).toEqual(['numbered'])
      }, text)
    }, source)
  })

  it('counts each group of a numbered list from 1', () => {
    withWorkspace((ctx, db) => {
      setBlockView(ctx, LIST, { ...present(getBlockView(db, LIST)), numbered: true })
      const rows = getChildren(ctx, LIST).filter((r) => r.view !== undefined).sort((a, b) => present(a.view).rank - present(b.view).rank)
      expect(rows.map((r) => [present(r.view).headed === true, r.view?.groupAt])).toEqual([[true, 0], [false, 1], [true, 0]])
    })
  })

  it('reads Tabs and Cards in any case, keeps them through a save, and leaves a word it does not know', () => {
    const source = SOURCE.replace(':FILTER: hide-done\n', ':FILTER: hide-done\n:LAYOUT: Cards\n')
    withWorkspace((_ctx, db) => {
      expect(getBlockView(db, LIST)?.layout).toBe('cards')
      expect(drawerOf(serializeWorkspace(db), LIST)).toContain(':LAYOUT: cards\n')
    }, source)
    // A word it does not know is no layout, and is not kept as a field either.
    withWorkspace((_ctx, db) => {
      expect(getBlockView(db, LIST)?.layout).toBeUndefined()
      expect(drawerOf(serializeWorkspace(db), LIST)).not.toContain('LAYOUT')
    }, SOURCE.replace(':FILTER: hide-done\n', ':FILTER: hide-done\n:LAYOUT: scroll\n'))
  })

  it('shows on each card its own first fields holding a value, unless Show names some or none', () => {
    withWorkspace((ctx) => {
      const cards = { sort: null, groupPropertyId: null, hideDone: false, showFields: null, showPath: false, layout: 'cards' as const }
      const detailsOf = () =>
        new Map([...getChildren(ctx, LIST)].map(r => [r.block.content, (r.view?.details ?? []).map(d => `${d.name} ${d.values.join(',')}`)]))
      // No field chosen: each card's own, in the order they were added; Fig has no status.
      setBlockView(ctx, LIST, cards)
      expect(detailsOf().get('Pear')).toEqual(['status To do', 'doses 4'])
      expect(detailsOf().get('DONE Fig') ?? detailsOf().get('Fig')).toEqual(['doses 4'])
      // Show's own list wins, in its order.
      setBlockView(ctx, LIST, { ...cards, showFields: [DOSES] })
      expect(detailsOf().get('Pear')).toEqual(['doses 4'])
      // Show set to nothing shows nothing.
      setBlockView(ctx, LIST, { ...cards, showFields: [] })
      expect(detailsOf().get('Pear')).toEqual([])
      // Kept as written, and read back so: a card's default is its own fields, which nothing equals.
      expect(drawerOf(serializeWorkspace(ctx.db), LIST)).toContain(':SHOW: none\n:LAYOUT: cards\n')
      withWorkspace((_ctx, again) => { expect(getBlockView(again, LIST)?.showFields).toEqual([]) }, serializeWorkspace(ctx.db))
      // The outline with no field chosen shows none.
      setBlockView(ctx, LIST, { ...cards, layout: 'outline', sort: { by: 'text', propertyId: null, desc: false } })
      expect(detailsOf().get('Pear')).toEqual([])
    })
  })

  it('groups rows with no value last, under "No status"', () => {
    withWorkspace((ctx) => {
      setBlockView(ctx, LIST, { sort: null, groupPropertyId: STATUS, hideDone: false, showFields: null, showPath: false })
      const shown = [...getChildren(ctx, LIST)].sort((a, b) => present(a.view).rank - present(b.view).rank)
      expect(shown.map(r => [present(r.view).group?.label, r.block.content])).toEqual([
        ['To do', 'Pear'],
        ['To do', 'Date'],
        ['Doing', 'Apple'],
        ['No status', 'Fig'],
      ])
    })
  })

  it('groups equal values that are blocks of their own as one, under a label', () => {
    withWorkspace((ctx) => {
      setBlockView(ctx, LIST, { sort: null, groupPropertyId: DOSES, hideDone: false, showFields: null, showPath: false })
      const shown = [...getChildren(ctx, LIST)].sort((a, b) => present(a.view).rank - present(b.view).rank)
      expect(shown.map(r => [present(r.view).group?.label, r.block.content])).toEqual([
        ['2', 'Apple'],
        ['4', 'Pear'],
        ['4', 'Fig'],
        ['4', 'Date'],
      ])
      const fours = shown.filter(r => present(r.view).group?.label === '4').map(r => present(r.view).group)
      expect(new Set(fours.map(g => present(g).key)).size).toBe(1)
      expect(fours.every(g => present(g).nodeId === null)).toBe(true)
    })
  })
})

describe('what a list shows', () => {
  const SORTED = { sort: { by: 'field' as const, propertyId: DOSES, desc: false }, groupPropertyId: null, hideDone: false }
  const details = (ctx: Ctx) =>
    Object.fromEntries(getChildren(ctx, LIST).map(r => [r.block.content, (r.view?.details ?? []).map(d => `${d.name}: ${d.values.join(', ')}`)]))

  it("shows the sort's field on each row by itself, and writes no :SHOW:", () => {
    withWorkspace((ctx, db) => {
      setBlockView(ctx, LIST, { ...SORTED, showFields: null, showPath: false })
      expect(details(ctx)).toEqual({ Pear: ['doses: 4'], Apple: ['doses: 2'], Fig: ['doses: 4'], Date: ['doses: 4'] })
      expect(drawerOf(serializeWorkspace(db), LIST)).not.toContain(':SHOW:')
    })
  })

  it('writes the whole list once it differs, and reads it back', () => {
    withWorkspace((ctx, db) => {
      setBlockView(ctx, LIST, { ...SORTED, showFields: [DOSES, STATUS], showPath: false })
      // An option shows as its text; a row with no value in a field shows nothing for it.
      expect(details(ctx)).toEqual({
        Pear: ['doses: 4', 'status: To do'],
        Apple: ['doses: 2', 'status: Doing'],
        Fig: ['doses: 4'],
        Date: ['doses: 4', 'status: To do'],
      })
      const out = serializeWorkspace(db)
      expect(drawerOf(out, LIST)).toContain(':SORT: field doses\n:SHOW: field doses, field status\n')
      withWorkspace((_ctx, again) => {
        expect(getBlockView(again, LIST)).toEqual({ sort: SORTED.sort, groupPropertyId: null, hideDone: false, showFields: [DOSES, STATUS], showPath: false })
        expect(serializeWorkspace(again)).toBe(out)
      }, out)
    })
  })

  it("hides the sort's field as none", () => {
    withWorkspace((ctx, db) => {
      setBlockView(ctx, LIST, { ...SORTED, showFields: [], showPath: false })
      expect(Object.values(details(ctx)).every(d => d.length === 0)).toBe(true)
      const out = serializeWorkspace(db)
      expect(drawerOf(out, LIST)).toContain(':SHOW: none\n')
      withWorkspace((_ctx, again) => { expect(getBlockView(again, LIST)?.showFields).toEqual([]) }, out)
    })
  })

  it('keeps a list equal to the default as the default', () => {
    withWorkspace((ctx, db) => {
      setBlockView(ctx, LIST, { ...SORTED, showFields: [DOSES], showPath: false })
      expect(getBlockView(db, LIST)?.showFields).toBeNull()
      // Then a sort by text shows nothing, as a load of the file would.
      setBlockView(ctx, LIST, { ...present(getBlockView(db, LIST)), sort: { by: 'text', propertyId: null, desc: false } })
      expect(Object.values(details(ctx)).every(d => d.length === 0)).toBe(true)
      expect(drawerOf(serializeWorkspace(db), LIST)).not.toContain(':SHOW:')
    })
  })

  it('names its fields by their drawer keys, which a rename moves', () => {
    withWorkspace((ctx, db) => {
      setBlockView(ctx, LIST, { sort: null, groupPropertyId: null, hideDone: false, showFields: [STATUS], showPath: false })
      updatePropertyDefinition(ctx, STATUS, { name: 'stage' })
      expect(drawerOf(serializeWorkspace(db), LIST)).toContain(':SHOW: field stage\n')
    })
  })

  it('refuses a field that is not one', () => {
    withWorkspace((ctx) => {
      expect(() => { setBlockView(ctx, LIST, { ...SORTED, showFields: [PEAR], showPath: false }) }).toThrow(/no such field to show/)
    })
  })

  describe("a search node's paths", () => {
    const PLACES = 'vw000000-0000-4000-a000-000000000060'
    const LISBON = 'vw000000-0000-4000-a000-000000000061'
    const PORTO = 'vw000000-0000-4000-a000-000000000062'
    const CITIES = 'vw000000-0000-4000-a000-000000000063'
    const CITY = 'vw000000-0000-4000-a000-000000000064'
    const QUERY = '{"filter":{"kind":"tag","op":"has-any","tags":["city"]}}'
    const source = (show: string) =>
      h(1, 'Root', ROOT) +
      h(2, 'Home', HOME) +
      h(3, 'Places', PLACES) +
      h(4, 'Lisbon  :city:', LISBON) +
      h(4, 'Porto  :city:', PORTO) +
      h(3, 'Cities', CITIES, `:KIND: search\n:QUERY: ${QUERY}\n${show}`) +
      h(2, 'Tags', TAGS) +
      h(3, 'city', CITY)

    const results = async (ctx: Ctx) => executeSearchQuery(ctx, CITIES, present(getSearchQuery(ctx, CITIES)))

    it('gives each result the place it lives, written as path', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'aleph-views-'))
      const db = openDatabase(dir)
      try {
        loadWorkspace(db, source(':SHOW: path\n'))
        const ctx = { db, requestOrgSync: () => {} } as Ctx
        expect(getBlockView(db, CITIES)?.showPath).toBe(true)
        const rows = await results(ctx)
        const paths = rows.map(r => [r.block.content, r.view?.path?.map(a => a.content)])
        expect(paths.sort()).toEqual([
          ['Lisbon', ['Home', 'Places']],
          ['Porto', ['Home', 'Places']],
        ])
        expect(drawerOf(serializeWorkspace(db), CITIES)).toContain(':SHOW: path\n')
        setBlockView(ctx, CITIES, { ...present(getBlockView(db, CITIES)), showPath: false })
        expect(getBlockView(db, CITIES)).toBeNull()
        expect((await results(ctx)).every(r => r.view?.path === undefined)).toBe(true)
        expect(drawerOf(serializeWorkspace(db), CITIES)).not.toContain(':SHOW:')
      } finally {
        db.close()
        rmSync(dir, { recursive: true, force: true })
      }
    })
  })
})

describe('a tag, a field and their containers', () => {
  const TAG = 'vw000000-0000-4000-a000-000000000050'
  const FIELDS = 'vw000000-0000-4000-a000-000000000051'
  const DEF = 'vw000000-0000-4000-a000-000000000052'
  const OPTS = 'vw000000-0000-4000-a000-000000000053'
  const source =
    h(1, 'Root', ROOT) +
    h(2, 'Tags', TAGS) +
    h(3, 'recipe', TAG, ':SORT: text\n') +
    h(4, 'Fields', FIELDS, ':KIND: fields\n:SORT: text\n') +
    `***** [[ref:${DEF}][time]]\n` +
    h(2, 'Properties', PROPS) +
    h(3, 'time', DEF, ':TYPE: free\n:MULTI: false\n:VALUES: fixed\n:SORT: text desc\n') +
    h(4, 'Options', OPTS, ':KIND: options\n:SORT: text\n') +
    h(5, 'Slow', 'vw000000-0000-4000-a000-000000000054') +
    h(5, 'Fast', 'vw000000-0000-4000-a000-000000000055')

  it('take no view: one in the file is left out', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aleph-views-'))
    const db = openDatabase(dir)
    try {
      loadWorkspace(db, source)
      const ctx = { db, requestOrgSync: () => {} } as Ctx
      for (const id of [TAG, FIELDS, DEF, OPTS]) expect(getBlockView(db, id)).toBeNull()
      // The schema's order, and no view on the rows for their chips.
      const options = getChildren(ctx, OPTS)
      expect(options.map(r => r.block.content)).toEqual(['Slow', 'Fast'])
      expect(options.every(r => r.view === undefined)).toBe(true)
      expect(getChildren(ctx, TAGS).find(r => r.block.id === TAG)?.block.view).toBeUndefined()
      expect(() => { setBlockView(ctx, TAG, { sort: { by: 'text', propertyId: null, desc: false }, groupPropertyId: null, hideDone: false, showFields: null, showPath: false }) }).toThrow(/a tag, a field and their containers take no view/)
      // A container's stays in the file as written; a tag's and a
      // definition's drawers never carried one.
      const out = serializeWorkspace(db)
      expect(drawerOf(out, FIELDS)).toContain(':SORT: text\n')
      expect(drawerOf(out, OPTS)).toContain(':SORT: text\n')
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// Show on a list of invoices (FX4 2.16): Total, set by `[@Price]*[@Qty]`,
// shows its value worked out for each row, kept; a Note that is a formula its
// result; an error its token; `…` while the keeper works one out.
describe('what a list shows of formulas', () => {
  const shown = (ctx: Ctx) =>
    Object.fromEntries(getChildren(ctx, INVOICE_LIST).map(r => [r.block.id, (r.view?.details ?? []).map(d => `${d.name}: ${d.values.join(', ')}`)]))

  it('shows a computed value, kept, and a formula value’s result; `…` while one is worked out', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aleph-views-'))
    const db = openDatabase(dir)
    try {
      loadWorkspace(db, INVOICES)
      const keeper = new FormulaKeeper()
      const ctx: Ctx = { db, requestOrgSync: () => {}, formulas: keeper }
      keeper.open(ctx)
      setBlockView(ctx, INVOICE_LIST, { sort: null, groupPropertyId: null, hideDone: false, showFields: [TOTAL, NOTE], showPath: false })
      // Total is worked out as Show reads it; the Note, a formula row of the keeper's open, lands with the open.
      expect(shown(ctx)[INV1]).toEqual(['Total: 36', 'Note: …'])
      await keeper.settled()
      // Invoice 2 has no Qty: 10 times empty is 0. Its Note is empty, and left out.
      expect(shown(ctx)).toEqual({ [INV1]: ['Total: 36', 'Note: 24'], [INV2]: ['Total: 0'] })
      expect(keeper.fact(formulaCellKey(INV1, TOTAL))).toEqual({ value: { kind: 'number', value: 36 } })
      // A formula reading its own property shows the cycle's token.
      updateBlock(ctx, NOTE1, formula(`=[@[[id:${NOTE}][Note]]]+1`), null)
      updateBlock(ctx, TOTAL_FORMULA, formula(`=${P}*1000`), null)
      keeper.open(ctx)
      await keeper.settled()
      expect(shown(ctx)[INV1]).toEqual([`Total: 12\u202f000`, 'Note: #REF!'])
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('shows nothing of a computed property with no keeper, and `…` for a formula value', () => {
    withWorkspace((ctx) => {
      setBlockView(ctx, INVOICE_LIST, { sort: null, groupPropertyId: null, hideDone: false, showFields: [TOTAL, NOTE], showPath: false })
      expect(shown(ctx)).toEqual({ [INV1]: ['Note: …'], [INV2]: [] })
    }, INVOICES)
  })
})
