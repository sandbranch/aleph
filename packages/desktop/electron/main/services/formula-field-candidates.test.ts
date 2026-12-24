// The properties the formula picker offers inside a field's brackets (FX4,
// docs/plans/fx4-formulas-in-fields.md 2.15, `formula-field-candidates.ts`),
// on an invented invoice page: Price and Qty (Number), Total set by the
// formula `[@Price]*[@Qty]`, Note (Free) and Made (Date, set by Created),
// #invoice binding them; Invoices holding two invoices, the first with a
// Note `=[@Price]*2`; a loose node with a Price of its own; a search node
// for what is under Invoices. One node's properties are held to the order
// its Properties list them (`getBlockProperties`) on a parcel carrying two
// tags, one extending two that share a tag above, and to three statements
// however many properties it has.
//
// In a property's own formula a property picked with `@`, or a click on its
// row or on one node's value of it, is read on each node, `[@…]`, by what
// its type yields; anywhere else it is linked as any row (backlog #1556).

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { formatOrgLink, type FormulaCandidate, type FormulaFieldCandidate, type FormulaSlotShape } from '@aleph/shared'
import { storedFormula } from '../../../test-support/writer-workspace.js'
import { counted, countedAsync } from '../../../test-support/counted.js'
import { openDatabase } from '../db/index.js'
import { partialIndexes, planOf, wholeScans } from '../db/whole-scans.js'
import { loadWorkspace } from '../org-sync/load.js'
import { createBlock } from './block-edits.js'
import { addPropertyValue, getBlockProperties } from './block-properties.js'
import { hideBlockField } from './value-removal.js'
import type { Ctx } from './context.js'
import { formulaCandidates, formulaFits } from './formula-candidates.js'
import { formulaFieldAnswer, formulaFieldCandidates, type FormulaFieldOf } from './formula-field-candidates.js'
import { FormulaKeeper } from './formula-kept.js'
import { searchResultIds } from './search.js'
import { getSearchQuery } from './search-queries.js'
import { createPropertyDefinition } from './property-definitions.js'
import { addTag } from './tag-edits.js'
import { setTagExtends } from './tag-extends.js'
import { fieldRowId } from './tag-fields.js'
import { liveTagIdOf } from './tag-lineage.js'
import { addTagProperty } from './tag-schema.js'
import { trashBlock } from './trash.js'

const id = (n: number) => `01b2f700-0000-7a00-a000-${n.toString(16).padStart(12, '0')}`
const ROOT = '00000000-0000-0000-0000-000000000001'
const HOME = '00000000-0000-0000-0000-000000000008'
const PRICE = id(1)
const QTY = id(2)
const TOTAL = id(3)
const TOTAL_FORMULA = id(4)
const NOTE = id(5)
const MADE = id(6)
const INVOICE = id(7)
const LIST = id(10)
const INV1 = id(11)
const INV2 = id(12)
const LOOSE = id(13)
const NOTE1 = id(14)
const ROW = id(20)
const RESULTS = id(25)

const STAMP = '[2026-11-24 Tue 10:00]'
const head = (lvl: number, title: string, at: string, extra = '') =>
  `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${at}\n:CREATED: ${STAMP}\n${extra}:END:\n`
const props = (lvl: number) => `${'*'.repeat(lvl)} Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n`
const link = (at: string, label: string) => formatOrgLink(at, label)
const value = (lvl: number, def: string, name: string, text: string, at: string, extra = '') =>
  `${'*'.repeat(lvl)} ${link(def, name)}\n${head(lvl + 1, text, at, extra)}`
const P = `[@${link(PRICE, 'Price')}]`
const Q = `[@${link(QTY, 'Qty')}]`

const SOURCE =
  head(1, 'Root', ROOT) +
  head(2, 'Library', '00000000-0000-0000-0000-000000000002') +
  head(2, 'Home', HOME) +
  head(3, 'Invoices', LIST) +
  head(4, 'Invoice 1  :invoice:', INV1) +
  props(5) +
  value(6, PRICE, 'Price', '12', id(30)) +
  value(6, QTY, 'Qty', '3', id(31)) +
  value(6, NOTE, 'Note', storedFormula(`=${P}*2`), NOTE1, ':KIND: formula\n') +
  head(4, 'Invoice 2  :invoice:', INV2) +
  props(5) +
  value(6, PRICE, 'Price', '10', id(32)) +
  head(3, 'Loose', LOOSE) +
  props(4) +
  value(5, PRICE, 'Price', '7', id(33)) +
  head(3, storedFormula('=1+1'), ROW, ':KIND: formula\n') +
  head(3, 'Results', RESULTS, `:KIND: search\n:QUERY: {"filter":{"kind":"relation","relation":"descendant-of","target":"${LIST}"}}\n`) +
  head(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
  head(3, 'invoice', INVOICE) +
  head(4, 'Fields', id(9), ':KIND: fields\n') +
  `***** [[ref:${PRICE}][Price]]\n***** [[ref:${QTY}][Qty]]\n***** [[ref:${TOTAL}][Total]]\n***** [[ref:${NOTE}][Note]]\n***** [[ref:${MADE}][Made]]\n` +
  head(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  head(3, 'Price', PRICE, ':TYPE: number\n:MULTI: false\n') +
  head(3, 'Qty', QTY, ':TYPE: number\n:MULTI: false\n') +
  head(3, 'Total', TOTAL, ':TYPE: number\n:MULTI: false\n:SET_BY: formula\n') +
  head(4, storedFormula(`=${P}*${Q}`), TOTAL_FORMULA, ':KIND: formula\n') +
  head(3, 'Note', NOTE, ':MULTI: false\n') +
  head(3, 'Made', MADE, ':TYPE: date\n:MULTI: false\n:SET_BY: created\n')

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-formula-field-candidates-'))
  db = openDatabase(dir)
  loadWorkspace(db, SOURCE)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** A keeper opened on the index as it stands, its values worked out. */
async function opened(): Promise<Ctx> {
  const keeper = new FormulaKeeper({
    searchRows: async (c, node) => (getSearchQuery(c, node) === null ? null : await searchResultIds(c, node)),
  })
  const ctx: Ctx = { db, requestOrgSync: () => {}, formulas: keeper }
  keeper.open(ctx)
  await keeper.settled()
  return ctx
}

const names = (list: readonly FormulaFieldCandidate[]) => list.map((c) => c.name)
const shown = (list: readonly FormulaFieldCandidate[]) => Object.fromEntries(list.map((c) => [c.name, c.value]))
const num = (n: number) => ({ value: { kind: 'number', value: n } })
/** Whose properties brackets after a link read; its own type, so the key isn't read as a string's. */
const linkTo = (at: string): { readonly link: string } => ({ link: at })

/** `n` more invoices under Invoices, each tagged, as a long list grows. */
function moreInvoices(ctx: Ctx, n: number): void {
  for (let i = 0; i < n; i++) {
    const made = createBlock(ctx, `Invoice ${String(i + 3)}`, null, LIST, `z${String(i).padStart(5, '0')}`).block.id
    addTag(ctx, made, 'invoice')
  }
}

describe('the properties a field’s brackets offer', () => {
  it('in a formula value, THIS’s: its holder’s in its Properties’ order with their values, the value’s own left out', async () => {
    const ctx = await opened()
    const got = await formulaFieldCandidates(ctx, NOTE1, 'this', '')
    expect(names(got)).toEqual(['Price', 'Qty', 'Total', 'Made'])
    expect(shown(got)).toMatchObject({ Price: num(12), Qty: num(3), Total: num(36) })
    expect(got[0]).toMatchObject({ id: PRICE, type: 'number' })
  })

  it('in a property’s own formula, THIS’s: the properties of the tags binding it, in binding order, itself left out, with no value', async () => {
    const ctx = await opened()
    const got = await formulaFieldCandidates(ctx, TOTAL_FORMULA, 'this', '')
    expect(names(got)).toEqual(['Price', 'Qty', 'Note', 'Made'])
    expect(got.every((c) => c.value === undefined)).toBe(true)
  })

  it('after a link to a tag: the tag’s properties in binding order', async () => {
    const ctx = await opened()
    expect(names(await formulaFieldCandidates(ctx, ROW, linkTo(INVOICE), ''))).toEqual(['Price', 'Qty', 'Total', 'Note', 'Made'])
  })

  it('after a link to a node with rows or a search node: the rows’ properties, the most common first, with no value', async () => {
    const ctx = await opened()
    // Invoice 2 has its tag's alone; Loose, beside them under Home, a Price of its own.
    const listed = await formulaFieldCandidates(ctx, ROW, linkTo(LIST), '')
    expect(names(listed)).toEqual(['Price', 'Qty', 'Total', 'Note', 'Made'])
    expect(listed.every((c) => c.value === undefined)).toBe(true)
    const home = await formulaFieldCandidates(ctx, ROW, linkTo(HOME), '')
    expect(names(home)[0]).toBe('Price')
    expect(names(await formulaFieldCandidates(ctx, ROW, linkTo(RESULTS), ''))).toEqual(['Price', 'Qty', 'Total', 'Note', 'Made'])
  })

  it('after a link to a single node, and THIS in a formula row: its own properties, with their values', async () => {
    const ctx = await opened()
    const loose = await formulaFieldCandidates(ctx, ROW, linkTo(LOOSE), '')
    expect(names(loose)).toEqual(['Price'])
    expect(shown(loose)).toEqual({ Price: num(7) })
    expect(await formulaFieldCandidates(ctx, ROW, 'this', '')).toEqual([])
  })

  it('matched by name as the picker matches words, up to 20', async () => {
    const ctx = await opened()
    expect(names(await formulaFieldCandidates(ctx, NOTE1, 'this', 'q'))).toEqual(['Qty'])
    expect(names(await formulaFieldCandidates(ctx, ROW, linkTo(INVOICE), 'MA'))).toEqual(['Made'])
    expect(await formulaFieldCandidates(ctx, ROW, linkTo(INVOICE), 'zz')).toEqual([])
  })

  it('after PARENT and ANCESTOR: the node found above, its own with their values after `[@`; none there, why (#1576)', async () => {
    const ctx = await opened()
    const under = createBlock(ctx, '', null, INV1, 'zz').block.id
    const own = await formulaFieldAnswer(ctx, { self: under, of: 'parent', own: true, query: '' })
    expect(names(own.fields)).toEqual(['Price', 'Qty', 'Total', 'Note', 'Made'])
    expect(shown(own.fields)).toMatchObject({ Price: num(12), Qty: num(3) })
    const tagged = await formulaFieldAnswer(ctx, { self: under, of: { ancestor: { tag: INVOICE } }, own: true, query: 'pr' })
    expect(names(tagged.fields)).toEqual(['Price'])
    // Above the formula row under Home: Home alone, then Root, which is no level.
    expect(await formulaFieldAnswer(ctx, { self: ROW, of: { ancestor: { levels: 3 } }, own: true, query: '' })).toEqual({
      fields: [],
      missing: 'Fewer than 3 levels are above this node. Use a smaller count.',
    })
    expect(await formulaFieldAnswer(ctx, { self: ROW, of: { ancestor: { tag: INVOICE } }, own: true, query: '' })).toEqual({
      fields: [],
      missing: 'No node above this one carries #invoice. Tag one, or move this node under one.',
    })
    // A count worked out: any property.
    expect(names(await formulaFieldCandidates(ctx, ROW, { ancestor: null }, '', true))).toContain('Price')
    // In a property's own formula each holder's parent differs: every property.
    expect(names(await formulaFieldCandidates(ctx, TOTAL_FORMULA, 'parent', '', true))).toEqual(['Made', 'Note', 'Price', 'Qty', 'Total'])
  })

  it('in a property’s own formula, CHILDREN and ABOVE offer every property, as any node’s rows may hold any', async () => {
    const ctx = await opened()
    expect(names(await formulaFieldCandidates(ctx, TOTAL_FORMULA, 'children', ''))).toEqual(['Made', 'Note', 'Price', 'Qty', 'Total'])
    // Above the formula row under Home: Loose, with a Price of its own, and Invoices, with none.
    expect(names(await formulaFieldCandidates(ctx, ROW, 'above', ''))).toEqual(['Price'])
  })

  it('where a function takes a property’s name, after REFS(x; : every live property by name, case aside, up to 50, with no value, in one statement (FX6, D11)', async () => {
    const ctx = await opened()
    const every = await formulaFieldAnswer(ctx, { self: ROW, of: 'all', own: false, query: '' })
    expect(names(every.fields)).toEqual(['Made', 'Note', 'Price', 'Qty', 'Total'])
    expect(every.fields.every((f) => f.value === undefined)).toBe(true)
    expect(every.missing).toBeUndefined()
    // The same list wherever the formula is: a formula value's holder and a property's own formula read no node here.
    for (const self of [NOTE1, TOTAL_FORMULA]) expect(names(await formulaFieldCandidates(ctx, self, 'all', ''))).toEqual(names(every.fields))
    expect(names(await formulaFieldCandidates(ctx, ROW, 'all', 'pr'))).toEqual(['Price'])
    expect(await formulaFieldCandidates(ctx, ROW, 'all', 'zz')).toEqual([])
    // A property in the Trash leaves the list; 60 more made, the first 50 by name are listed, a small letter beside its capital.
    const plain: Ctx = { db, requestOrgSync: () => {} }
    trashBlock(plain, QTY)
    for (let i = 0; i < 60; i++) createPropertyDefinition(plain, `${i % 2 === 0 ? 'l' : 'L'}ot ${String(i).padStart(2, '0')}`, 'free', false)
    const many = await formulaFieldCandidates(ctx, ROW, 'all', '')
    expect(names(many)).toHaveLength(50)
    expect(names(many)).not.toContain('Qty')
    expect(names(many).slice(0, 4)).toEqual(['lot 00', 'Lot 01', 'lot 02', 'Lot 03'])
    expect(names(many).slice(-1)).toEqual(['Lot 49'])
    expect(names(await formulaFieldCandidates(ctx, ROW, 'all', 'lot 5'))).toEqual(expect.arrayContaining(['lot 50', 'Lot 59']))
    const read = await countedAsync(db, () => formulaFieldCandidates(ctx, ROW, 'all', ''))
    expect(read.runs).toBe(1)
  })

  it('one node’s, in its Properties’ order: its tags’ in the order it got them, a tag’s from the farthest tag it extends, a hidden one and one in the trash left out, then its own', async () => {
    const plain: Ctx = { db, requestOrgSync: () => {} }
    const made = new Map<string, string>()
    const def = (name: string): string => {
      const at = made.get(name) ?? createPropertyDefinition(plain, name, 'free', false).id
      made.set(name, at)
      return at
    }
    const parcel = createBlock(plain, 'Parcel', null, HOME, 'zz1').block.id
    const scratch = createBlock(plain, 'Scratch', null, HOME, 'zz2').block.id
    // #both extends #left then #right; #left extends #far then #base; #right extends #base: #base is met twice, two steps up.
    const binds: Array<[string, string[]]> = [
      ['base', ['Weight', 'Shared', 'Depot']],
      ['far', ['Origin']],
      ['left', ['Lane', 'Shared']],
      ['right', ['Route', 'Weight']],
      ['both', ['Label']],
      ['other', ['Stamp', 'Lane', 'Seal']],
    ]
    for (const [tag, fields] of binds) {
      addTag(plain, scratch, tag)
      for (const field of fields) addTagProperty(plain, tag, def(field))
    }
    const tag = (name: string) => liveTagIdOf(db, name) ?? ''
    setTagExtends(plain, tag('left'), ['far', 'base'])
    setTagExtends(plain, tag('right'), ['base'])
    setTagExtends(plain, tag('both'), ['left', 'right'])
    addTag(plain, parcel, 'both')
    addTag(plain, parcel, 'other')
    // A row no tag binds, a row of a bound one, one hidden, one whose definition is in the trash.
    addPropertyValue(plain, { id: fieldRowId(parcel, def('Loose')), blockId: parcel, propertyId: def('Loose') }, 'by hand', null)
    addPropertyValue(plain, { id: fieldRowId(parcel, def('Shared')), blockId: parcel, propertyId: def('Shared') }, 'held', null)
    hideBlockField(plain, parcel, def('Route'))
    trashBlock(plain, def('Seal'))

    const ctx = await opened()
    const got = await formulaFieldCandidates(ctx, ROW, linkTo(parcel), '')
    // Farthest first: #far's, #base's that no nearer tag binds, #left's, #right's, #both's own; then #other's that #both did not bring; then its own row.
    expect(names(got)).toEqual(['Origin', 'Depot', 'Lane', 'Shared', 'Weight', 'Label', 'Stamp', 'Loose'])
    const listed = getBlockProperties(plain, parcel).flatMap((p) => (p.hidden !== true && p.propertyId !== null ? [p.key] : []))
    expect(names(got)).toEqual(listed)
    expect(shown(got)).toMatchObject({ Shared: { value: { kind: 'text', value: 'held' } }, Origin: { value: { kind: 'empty' } } })
  })

  it('one node’s in three statements, with 4 properties and with 16', async () => {
    const plain: Ctx = { db, requestOrgSync: () => {} }
    const runs = async (): Promise<{ runs: number; names: string[] }> => {
      const ctx = await opened()
      const c = await countedAsync(db, () => formulaFieldCandidates(ctx, NOTE1, 'this', ''))
      // None of the three reads a large table whole, by the rule the budgets hold every gesture to.
      const partial = partialIndexes(db)
      for (const sql of c.sources) {
        // The plan is the same whatever the parameters hold.
        const named = Object.fromEntries([...sql.matchAll(/@(\w+)/gu)].map((m) => [m[1] ?? '', '']))
        const plan = planOf(db, sql, Object.keys(named).length > 0 ? [named] : [...sql.matchAll(/\?/gu)].map(() => ''))
        expect(plan.length).toBeGreaterThan(0)
        expect(wholeScans(sql, plan, partial)).toEqual([])
      }
      return { runs: c.runs, names: names(c.result) }
    }
    const few = await runs()
    expect(few).toEqual({ runs: 3, names: ['Price', 'Qty', 'Total', 'Made'] })
    for (let i = 0; i < 12; i++) addTagProperty(plain, 'invoice', createPropertyDefinition(plain, `Extra ${String(i)}`, 'number', false).id)
    const many = await runs()
    expect(many.names).toHaveLength(16)
    expect(many.runs).toBe(3)
  })

  it('reads as many statements with 2 invoices as with 600, for each of the five', async () => {
    const asks: Array<[string, FormulaFieldOf]> = [
      [NOTE1, 'this'],
      [TOTAL_FORMULA, 'this'],
      [ROW, linkTo(INVOICE)],
      [ROW, linkTo(LIST)],
      [ROW, linkTo(LOOSE)],
    ]
    const runs = async (): Promise<number[]> => {
      const ctx = await opened()
      const out: number[] = []
      for (const [self, of] of asks) {
        // The search thread's read aside: the list's lists are read whole in one statement here.
        const c = counted(db, () => formulaFieldCandidates(ctx, self, of, ''))
        await c.result
        out.push(c.runs)
      }
      return out
    }
    const small = await runs()
    moreInvoices({ db, requestOrgSync: () => {} }, 598)
    expect(await runs()).toEqual(small)
  })
})

describe('a property picked in a property’s own formula is read on each node (backlog #1556)', () => {
  const ANY: FormulaSlotShape = { shape: 'value', takes: 'any' }
  const NUMBER: FormulaSlotShape = { shape: 'value', takes: 'number' }
  const LIST: FormulaSlotShape = { shape: 'list', takes: 'any' }
  /** The properties the list offers as `[@…]`, by name. */
  const fields = (list: readonly FormulaCandidate[]) => list.flatMap((c) => (c.as === 'field' ? [c.label] : []))
  const PRICE_1 = id(30)

  it('@ offers the properties of the tags that have it, first and in binding order, as [@…], by what the place takes, itself left out', async () => {
    const ctx = await opened()
    // After `=` any value: every one but Total itself, with no value, since the formula is every node's.
    const any = formulaCandidates(ctx, TOTAL_FORMULA, '', ANY)
    expect(fields(any)).toEqual(['Price', 'Qty', 'Note', 'Made'])
    expect(any.slice(0, 4).every((c) => c.as === 'field' && c.value === undefined && c.rows === undefined)).toBe(true)
    expect(any.find((c) => c.label === 'Price')).toMatchObject({ id: PRICE, as: 'field' })
    // The rows beside it under Properties are those same properties: never listed again as rows linked.
    expect(any.filter((c) => c.as !== 'field').map((c) => c.id)).not.toContain(PRICE)
    // After `*` a number: Note, a Free property, doesn't fit; Made, a date, does.
    expect(fields(formulaCandidates(ctx, TOTAL_FORMULA, '', NUMBER))).toEqual(['Price', 'Qty', 'Made'])
    expect(fields(formulaCandidates(ctx, TOTAL_FORMULA, 'q', NUMBER))).toEqual(['Qty'])
    expect(fields(formulaCandidates(ctx, TOTAL_FORMULA, 'tot', ANY))).toEqual([])
    // A list place takes no one value.
    expect(fields(formulaCandidates(ctx, TOTAL_FORMULA, '', LIST))).toEqual([])
  })

  it('a click on a property’s row, or on one node’s value of it, fits as [@…] by the property’s type', async () => {
    const ctx = await opened()
    const price = { as: 'field', id: PRICE, name: 'Price' }
    expect(formulaFits(ctx, TOTAL_FORMULA, NUMBER, [PRICE, PRICE_1, NOTE, TOTAL])).toEqual({ [PRICE]: price, [PRICE_1]: price })
    expect(formulaFits(ctx, TOTAL_FORMULA, ANY, [NOTE])).toEqual({ [NOTE]: { as: 'field', id: NOTE, name: 'Note' } })
    // A node that is no property is pointed at as ever.
    expect(formulaFits(ctx, TOTAL_FORMULA, ANY, [LOOSE])).toEqual({ [LOOSE]: { as: 'link' } })
  })

  it('anywhere else a property’s row and a value are linked as any row: a formula row, a formula value', async () => {
    const ctx = await opened()
    expect(formulaFits(ctx, ROW, ANY, [PRICE])).toEqual({ [PRICE]: { as: 'link' } })
    expect(formulaFits(ctx, ROW, NUMBER, [PRICE])).toEqual({})
    expect(formulaFits(ctx, NOTE1, NUMBER, [PRICE_1])).toEqual({ [PRICE_1]: { as: 'link' } })
    expect(fields(formulaCandidates(ctx, ROW, '', ANY))).toEqual([])
  })

  it('@ and a click in a property’s own formula read as many statements with 2 invoices as with 600, none reading a large table whole', async () => {
    const runs = async (): Promise<number[]> => {
      const ctx = await opened()
      const asked = [
        counted(db, () => formulaCandidates(ctx, TOTAL_FORMULA, '', NUMBER)),
        counted(db, () => formulaFits(ctx, TOTAL_FORMULA, NUMBER, [PRICE, PRICE_1])),
      ]
      const partial = partialIndexes(db)
      // The formula's places, the properties the nodes stand for, the tags' properties.
      const named = [...new Set(asked.flatMap((c) => c.sources))].filter((sql) => sql.includes('property_definitions'))
      expect(named).toHaveLength(3)
      for (const sql of named) {
        expect(
          wholeScans(
            sql,
            planOf(
              db,
              sql,
              [...sql.matchAll(/\?/gu)].map(() => '[]'),
            ),
            partial,
          ),
          sql,
        ).toEqual([])
      }
      return asked.map((c) => c.runs)
    }
    const small = await runs()
    moreInvoices({ db, requestOrgSync: () => {} }, 598)
    expect(await runs()).toEqual(small)
  })
})
