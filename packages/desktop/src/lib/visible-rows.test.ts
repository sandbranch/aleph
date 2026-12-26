import { describe, expect, it } from 'vitest'
import { RANK, RowsModel, listsCalendar, type RowFacts } from './visible-rows.js'
import { ringsFixed } from './selection-rows.js'
import { DAYS_BLOCK_ID, present } from '@aleph/shared'

function facts(key: string, extra: Partial<RowFacts> = {}): RowFacts {
  return {
    key,
    blockId: `b:${key}`,
    placementId: key.startsWith('value:') ? null : key,
    collapseKey: null,
    parentBlockId: null,
    propertyValueId: key.startsWith('value:') ? key.slice(6) : null,
    propertyId: null,
    libraryEntry: false,
    notTreePosition: false,
    hidden: false,
    calendar: false,
    placeFixed: false,
    frame: false,
    stayOpen: false,
    foldable: true,
    foldShows: false,
    holds: false,
    task: null,
    content: key,
    ...extra,
  }
}

/** A row's element: `.outline-item-row` with an editor inside. */
function rowEl(key: string, focusables = 1): HTMLElement {
  const el = document.createElement('div')
  el.className = 'outline-item-row'
  el.dataset.rowKey = key
  for (let i = 0; i < focusables; i++) {
    const editor = document.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    editor.dataset.blockId = `b:${key}`
    editor.textContent = `${key}#${i}`
    el.appendChild(editor)
  }
  return el
}

function stopEl(label: string): HTMLElement {
  const el = document.createElement('div')
  el.tabIndex = -1
  el.textContent = label
  return el
}

/** A model with rows registered under parents, and lists giving the order. */
function build() {
  const m = new RowsModel()
  const ids = new Map<string, number>()
  const row = (key: string, parent: string | null, extra?: Partial<RowFacts>, el = rowEl(key)) => {
    const id = m.newId()
    ids.set(key, id)
    m.setEntry(id, parent === null ? null : present(ids.get(parent)), key, el, facts(key, extra))
    return id
  }
  const stop = (key: string, parent: string | null, el = stopEl(key)) => {
    const id = m.newId()
    ids.set(key, id)
    m.setEntry(id, parent === null ? null : present(ids.get(parent)), key, el, null)
    return id
  }
  const list = (parent: string | null, rank: readonly [number, number?], keys: string[]) => {
    const id = m.newId()
    m.setList(id, parent === null ? null : present(ids.get(parent)), rank, keys)
    return id
  }
  return { m, ids, row, stop, list }
}

const keys = (m: RowsModel) => m.all().map((e) => e.key)

describe('RowsModel', () => {
  it('orders a parent’s lists by rank, each list’s keys in order, then what is under each row', () => {
    const { m, row, list } = build()
    row('a', null)
    row('b', null)
    row('a1', 'a')
    row('a2', 'a')
    row('a2x', 'a2')
    list(null, [RANK.children], ['a', 'b'])
    list('a', [RANK.children], ['a1', 'a2'])
    list('a2', [RANK.children], ['a2x'])
    expect(keys(m)).toEqual(['a', 'a1', 'a2', 'a2x', 'b'])
    const rows = m.visible()
    expect(rows.map((r) => r.depth)).toEqual([0, 1, 1, 2, 0])
    expect(present(rows[3]).parent?.key).toBe('a2')
    expect(RowsModel.ancestors(present(rows[3])).map((r) => r.key)).toEqual(['a', 'a2'])
    expect(rows.map((r) => r.open)).toEqual([true, false, true, false, false])
  })

  it('registration order does not matter: the lists decide', () => {
    const { m, row, list } = build()
    list(null, [RANK.children], ['x', 'y', 'z'])
    row('z', null)
    row('x', null)
    row('y', null)
    expect(keys(m)).toEqual(['x', 'y', 'z'])
  })

  it('sections under a row come in rank order, and a section’s lists by their index', () => {
    const { m, row, list } = build()
    row('host', null)
    list(null, [RANK.children], ['host'])
    row('child', 'host')
    row('value:v1', 'host')
    row('ref1', 'host')
    row('ref2', 'host')
    row('key1', 'host', { hidden: true })
    list('host', [RANK.children], ['child'])
    list('host', [RANK.references, 1], ['ref2'])
    list('host', [RANK.references, 0], ['ref1'])
    list('host', [RANK.properties, 0], ['key1', 'value:v1'])
    expect(keys(m)).toEqual(['host', 'key1', 'value:v1', 'ref1', 'ref2', 'child'])
    const rows = m.visible()
    expect(rows.map((r) => r.key)).toEqual(['host', 'value:v1', 'ref1', 'ref2', 'child'])
    expect(m.all().find((e) => e.key === 'key1')).toMatchObject({ kind: 'row', hidden: true, inProperties: true })
    expect(rows.find((r) => r.key === 'value:v1')).toMatchObject({ inProperties: true, inReferences: false })
    expect(rows.find((r) => r.key === 'ref1')).toMatchObject({ inReferences: true, inProperties: false })
    expect(m.levels().map((r) => r.key)).toEqual(['host', 'child'])
  })

  it('a formula’s list comes after its typed rows, and before the row that adds one (FX6, D29)', () => {
    const { m, row, stop, list } = build()
    row('formula', null)
    list(null, [RANK.children], ['formula'])
    row('typed', 'formula')
    row('item1', 'formula')
    row('item2', 'formula')
    stop('stop:more-items', 'formula')
    stop('stop:add', 'formula')
    list('formula', [RANK.add], ['stop:add'])
    list('formula', [RANK.formulaList], ['item1', 'item2', 'stop:more-items'])
    list('formula', [RANK.children], ['typed'])
    expect(keys(m)).toEqual(['formula', 'typed', 'item1', 'item2', 'stop:more-items', 'stop:add'])
    // An item is a row under the formula's: one level in, as a typed row is.
    expect(m.visible().map((r) => [r.key, r.depth])).toEqual([
      ['formula', 0],
      ['typed', 1],
      ['item1', 1],
      ['item2', 1],
    ])
  })

  it('a formula listing its own typed rows: the arrows stop at each copy too, and a selection knows each row once (#1708)', () => {
    const { m, ids, row, list } = build()
    /** An item of the list, which names it by a key of its own (`ListedRows`); its row's key is its placement's. */
    const item = (key: string) => {
      const id = m.newId()
      ids.set(`item:${key}`, id)
      m.setEntry(id, present(ids.get('formula')), `item:${key}`, rowEl(`item ${key}`), facts(key))
    }
    row('formula', null)
    row('after', null)
    list(null, [RANK.children], ['formula', 'after'])
    row('three', 'formula')
    row('nine', 'formula')
    item('nine')
    item('three')
    item('elsewhere')
    list('formula', [RANK.children], ['three', 'nine'])
    list('formula', [RANK.formulaList], ['item:nine', 'item:three', 'item:elsewhere'])
    // The first copy is open: the row under it is drawn again too.
    row('under nine', 'nine')
    list('nine', [RANK.children], ['under nine'])
    row('under nine', 'item:nine')
    list('item:nine', [RANK.children], ['under nine'])
    expect(m.focusables().map((el) => el.textContent)).toEqual([
      'formula#0',
      'three#0',
      'nine#0',
      'under nine#0',
      'item nine#0',
      'under nine#0',
      'item three#0',
      'item elsewhere#0',
      'after#0',
    ])
    // A selection names a row by its key: with a key met twice, Shift+↓ would stand still at the copy.
    const once = ['formula', 'three', 'nine', 'under nine', 'elsewhere', 'after']
    expect(m.visible().map((r) => r.key)).toEqual(once)
    expect(m.known().map((r) => r.key)).toEqual(once)
    expect(m.unlisted()).toEqual([])
  })

  it('a key under two parents is two rows, each in its parent’s place', () => {
    const { m, row, list } = build()
    row('p', null)
    row('q', null)
    list(null, [RANK.children], ['p', 'q'])
    row('shared', 'p')
    row('shared', 'q')
    list('p', [RANK.children], ['shared'])
    list('q', [RANK.children], ['shared'])
    expect(keys(m)).toEqual(['p', 'shared', 'q', 'shared'])
    expect(present(m.visible()[1]).parent?.key).toBe('p')
    expect(present(m.visible()[3]).parent?.key).toBe('q')
  })

  it('a listed key with no mounted row is skipped; a mounted row no list names is unlisted', () => {
    const { m, row, list } = build()
    row('a', null)
    row('lost', null)
    list(null, [RANK.children], ['a', 'gone'])
    expect(keys(m)).toEqual(['a'])
    expect(m.unlisted().map((r) => r.key)).toEqual(['lost'])
    list(null, [RANK.add], ['lost'])
    expect(m.unlisted()).toEqual([])
  })

  it('stops sit in the order and count among the focusables, not the rows', () => {
    const { m, row, stop, list } = build()
    stop('stop:title', null)
    row('a', null, {}, rowEl('a', 2))
    row('b', null)
    stop('stop:add', null)
    list(null, [RANK.title], ['stop:title'])
    list(null, [RANK.children], ['a', 'b'])
    list(null, [RANK.add], ['stop:add'])
    expect(keys(m)).toEqual(['stop:title', 'a', 'b', 'stop:add'])
    expect(m.visible().map((r) => r.key)).toEqual(['a', 'b'])
    expect(m.focusables().map((el) => el.textContent)).toEqual(['stop:title', 'a#0', 'a#1', 'b#0', 'stop:add'])
  })

  it('finds the entry holding a node, a row by key and a value’s row', () => {
    const { m, row, list } = build()
    const a = rowEl('a')
    row('a', null, {}, a)
    row('value:v', 'a')
    list(null, [RANK.children], ['a'])
    list('a', [RANK.properties], ['value:v'])
    expect(m.at(a.firstElementChild)?.key).toBe('a')
    expect(m.rowAt(a)?.key).toBe('a')
    expect(m.at(document.body)).toBeNull()
    expect(m.byKey('value:v')?.propertyValueId).toBe('v')
    expect(m.valueRow('v')?.key).toBe('value:v')
  })

  it('an entry registered again moves, and a removed one goes', () => {
    const { m, ids, row, list } = build()
    row('a', null)
    row('b', null)
    row('c', 'a')
    list(null, [RANK.children], ['a', 'b'])
    list('a', [RANK.children], ['c'])
    list('b', [RANK.children], ['c'])
    expect(keys(m)).toEqual(['a', 'c', 'b'])
    m.setEntry(present(ids.get('c')), present(ids.get('b')), 'c', rowEl('c'), facts('c'))
    expect(keys(m)).toEqual(['a', 'b', 'c'])
    m.removeEntry(present(ids.get('c')))
    expect(keys(m)).toEqual(['a', 'b'])
  })

  it('a list set again replaces its keys, and a removed list takes its rows out of the order', () => {
    const { m, row, list } = build()
    row('a', null)
    row('b', null)
    const l = list(null, [RANK.children], ['a', 'b'])
    expect(keys(m)).toEqual(['a', 'b'])
    m.setList(l, null, [RANK.children], ['b'])
    expect(keys(m)).toEqual(['b'])
    m.removeList(l)
    expect(keys(m)).toEqual([])
    expect(m.unlisted().map((r) => r.key).sort()).toEqual(['a', 'b'])
  })

  it('a row knows its list, mounted keys and not, and the lists under a row or the page (stage 3)', () => {
    const { m, row, list } = build()
    // The page lists five entries; the window mounted two of them.
    list(null, [RANK.children], ['a', 'b', 'c', 'd', 'e'])
    row('b', null)
    row('c', null)
    row('c1', 'c')
    list('c', [RANK.children], ['c1', 'c2'])
    const rows = m.visible()
    expect(rows.map((r) => r.key)).toEqual(['b', 'c', 'c1'])
    const c = present(rows[1])
    expect(c.listAt).toBe(2)
    expect(RowsModel.listedAfter(c)).toEqual(['d', 'e'])
    expect(RowsModel.listedAfter(present(rows[0]))).toEqual(['c', 'd', 'e'])
    expect(RowsModel.listedAfter(present(rows[2]))).toEqual(['c2'])
    expect(m.listedUnder(null, RANK.children)).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(m.listedUnder(c, RANK.children)).toEqual(['c1', 'c2'])
    expect(m.listedUnder(present(rows[0]), RANK.children)).toEqual([])
    expect(RowsModel.topOf(present(rows[2])).key).toBe('c')
    expect(RowsModel.topOf(c).key).toBe('c')
  })

  it('known(): a windowed list’s rows the window left out, with their facts and no element, in their places (docs/plans/select-all-windowed.md)', () => {
    const { m, row } = build()
    row('b', null)
    const id = m.newId()
    const listed = new Map(['a', 'b', 'c'].map((k) => [k, facts(k, { content: `${k} as listed` })]))
    m.setList(id, null, [RANK.children], ['a', 'b', 'c'], listed)
    // On screen: the mounted row alone.
    expect(m.visible().map((r) => r.key)).toEqual(['b'])
    const known = m.known()
    expect(known.map((r) => [r.key, r.el === null, r.listAt])).toEqual([['a', true, 0], ['b', false, 1], ['c', true, 2]])
    // A mounted row wins over its list's facts.
    expect(present(known[1]).content).toBe('b')
    expect(present(known[0]).content).toBe('a as listed')
    // A list with no facts names its unmounted keys and nothing more.
    m.setList(id, null, [RANK.children], ['a', 'b', 'c'])
    expect(m.known().map((r) => r.key)).toEqual(['b'])
  })
})

// A year, a month or a day stays at its date (#1334): only a day holds rows,
// and a selection holding one takes no tree gesture.
describe('the Calendar\'s rows', () => {
  // A month's page: two days, the first with a row of its own.
  function monthPage() {
    const b = build()
    b.row('day1', null, { parentBlockId: 'month', placeFixed: true, calendar: true })
    b.row('day2', null, { parentBlockId: 'month', placeFixed: true, calendar: true })
    b.row('note', 'day1', { parentBlockId: 'b:day1' })
    b.list(null, [RANK.children], ['day1', 'day2'])
    b.list('day1', [RANK.children], ['note'])
    return b
  }

  it('the list of Calendar, a year or a month is the calendar\'s own; a day\'s list is rows', () => {
    const { m } = monthPage()
    expect(listsCalendar(m.visible(), DAYS_BLOCK_ID)).toBe(true)
    expect(listsCalendar(m.visible(), 'month')).toBe(true)
    expect(listsCalendar(m.visible(), 'b:day1')).toBe(false)
    expect(listsCalendar(m.visible(), 'b:day2')).toBe(false)
  })

  it('a Date value\'s row is a calendar row that stays a row: its list takes rows', () => {
    const { m, row, list } = build()
    row('date', null, { parentBlockId: 'page', calendar: true })
    list(null, [RANK.children], ['date'])
    expect(listsCalendar(m.visible(), 'page')).toBe(false)
  })

  it('a selection holding a day rings and refuses; one of a day\'s rows does not', () => {
    const { m } = monthPage()
    const day1 = present(m.visible().find((r) => r.key === 'day1')).el
    expect(ringsFixed(m, new Set(['note']))).toBe(false)
    expect(day1.hasAttribute('data-bell')).toBe(false)
    expect(ringsFixed(m, new Set(['note', 'day2']))).toBe(true)
    expect(present(m.visible().find((r) => r.key === 'day2')).el.hasAttribute('data-bell')).toBe(true)
    expect(ringsFixed(m, new Set(['day1', 'note']))).toBe(true)
    expect(day1.hasAttribute('data-bell')).toBe(true)
  })
})
