// The formula picker's store (FX3, docs/plans/fx3-picking-and-pointing.md
// 2.5 to 2.7): what it lists and in what order, the highlight, the calls with
// their pause, the shut-until-input rule, and what a pick puts in; inside a
// field's brackets, the properties and the `]` that picks (FX4,
// docs/plans/fx4-formulas-in-fields.md 2.15). Every example is invented.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  formatOrgLink,
  type FormulaCandidate,
  type FormulaCaret,
  type FormulaFieldAnswer,
  type FormulaFieldCandidate,
  type FormulaPreview,
  type FormulaSlotShape,
} from '@aleph/shared'
import { getCursorOffset, insertContentAtCursor, selectOffsets, serializeEditorDOM, setCursorAt, setEditorContent } from './editor-dom.js'
import { FORMULA_ASSIST_PAUSE_MS, FormulaAssist, type FormulaAssistCalls } from './formula-assist.js'
import { openChip } from './inline-formula-edit.js'
import { INSERT_EVENT, type InsertDetail } from './insert-link.js'

const SELF = 'self-0000'
const OPTIONS = () => ({ decimalMark: '.' as const, separator: ';' as const })
const GROCERIES = 'groc-0001'

function node(id: string, label: string, extra: Partial<FormulaCandidate> = {}): FormulaCandidate {
  return { id, label, as: 'link', ancestors: [], tags: [], ...extra }
}

/** A promise and the hand that settles it. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

let el: HTMLDivElement
let inserts: InsertDetail[]
let asked: Array<{ query: string; slot: FormulaSlotShape; tags?: boolean; answer: ReturnType<typeof deferred<FormulaCandidate[]>> }>
let previewed: Array<{ body: string; answer: ReturnType<typeof deferred<FormulaPreview>> }>
let fieldsAsked: Array<{
  of: NonNullable<FormulaCaret['field']>['of']
  own: boolean
  query: string
  answer: ReturnType<typeof deferred<FormulaFieldCandidate[] | FormulaFieldAnswer>>
}>
let assist: FormulaAssist

const calls: FormulaAssistCalls = {
  candidates: (args) => {
    const answer = deferred<FormulaCandidate[]>()
    asked.push({ query: args.query, slot: args.slot, ...(args.tags === true ? { tags: true } : {}), answer })
    return answer.promise
  },
  fields: (args) => {
    const answer = deferred<FormulaFieldCandidate[] | FormulaFieldAnswer>()
    fieldsAsked.push({ of: args.of, own: args.own, query: args.query, answer })
    return answer.promise.then((got) => (Array.isArray(got) ? { fields: got } : got))
  },
  preview: (args) => {
    const answer = deferred<FormulaPreview>()
    previewed.push({ body: args.body, answer })
    return answer.promise
  },
}

/** The editor showing `content` (canonical), the caret at visible offset `caret` (its end by default), read as typed. */
function type(content: string, caret?: number): void {
  setEditorContent(el, content)
  setCursorAt(el, caret ?? el.textContent.length)
  assist.read(true)
}

/** Let the answers settle. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
}

const picker = () => assist.getSnapshot().picker

/** The editor focused, as the row's is while typed in: the test's DOM focuses a contenteditable only with a tab index. */
function focusEditor(): void {
  el.tabIndex = 0
  el.focus()
}
const keys = () => picker()?.rows.map((r) => r.key) ?? null

beforeEach(() => {
  vi.useFakeTimers()
  el = document.createElement('div')
  el.contentEditable = 'true'
  document.body.appendChild(el)
  inserts = []
  asked = []
  previewed = []
  fieldsAsked = []
  // The row editor's listener, as `useBlockEditor` holds it.
  el.addEventListener(INSERT_EVENT, (e) => {
    const detail = (e as CustomEvent<InsertDetail>).detail
    inserts.push(detail)
    selectOffsets(el, detail.from, detail.to)
    insertContentAtCursor(el, detail.content)
  })
  assist = new FormulaAssist(el, SELF, calls, OPTIONS)
})

afterEach(() => {
  assist.dispose()
  el.remove()
  vi.useRealTimers()
})

describe('what the picker lists', () => {
  it('lists the functions and words at once, then the nodes after the pause, the near rows last', async () => {
    type('=S')
    // A formula's start takes a list too, so SIBLINGS comes after the functions (#1747).
    expect(keys()).toEqual(['f:SEARCH', 'f:SORT', 'f:SORTBY', 'f:SUBSTITUTE', 'f:SUM', 'f:SUMIF', 'w:SIBLINGS'])
    expect(picker()).toMatchObject({ at: false, anchor: 1, words: 7, highlight: 0, answered: false })
    expect(asked).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    expect(asked.map((a) => [a.query, a.slot])).toEqual([['S', { shape: 'value', takes: 'any' }]])
    asked[0]?.answer.resolve([node('a', 'Sailing', { near: true }), node('b', 'Savings')])
    await settle()
    expect(keys()).toEqual([...['f:SEARCH', 'f:SORT', 'f:SORTBY', 'f:SUBSTITUTE', 'f:SUM', 'f:SUMIF', 'w:SIBLINGS'], 'n:link:b', 'n:link:a'])
    expect(picker()).toMatchObject({ words: 7, answered: true })
  })

  it('gives a function its signature and description, a word its description', () => {
    type('=SUM(CHI')
    const rows = picker()?.rows ?? []
    expect(rows[0]).toMatchObject({ kind: 'word', name: 'CHILDREN', description: 'This formula’s children' })
    type('=ROU')
    expect(picker()?.rows[0]).toMatchObject({
      kind: 'function',
      name: 'ROUND',
      signature: 'ROUND(number; [digits])',
      description: 'Rounds a number to the number of digits you choose',
    })
  })

  it('stays shut while nothing fits a word, so Enter is the row’s', async () => {
    type('=1+Gro')
    expect(picker()).toBeNull()
    expect(assist.key('Enter', false)).toBe(false)
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    asked[0]?.answer.resolve([])
    await settle()
    expect(picker()).toBeNull()
  })

  it('asks for the nodes once a word typed at 60 ms a key rests', async () => {
    for (const text of ['=G', '=Gr', '=Gro', '=Groc']) {
      type(text)
      await vi.advanceTimersByTimeAsync(60)
    }
    expect(asked).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    expect(asked.map((a) => a.query)).toEqual(['Groc'])
  })

  it('drops an answer to an older query', async () => {
    type('=1+Gr')
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    type('=1+Gro')
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    expect(asked.map((a) => a.query)).toEqual(['Gr', 'Gro'])
    asked[1]?.answer.resolve([node(GROCERIES, 'Groceries', { as: 'sum', rows: 3 })])
    await settle()
    asked[0]?.answer.resolve([node('g2', 'Green tea')])
    await settle()
    expect(keys()).toEqual([`n:sum:${GROCERIES}`])
  })

  it('opens on @ for nodes alone, asks at once with nothing typed, and shows the empty state once answered', async () => {
    type('=@')
    expect(asked.map((a) => [a.query, a.slot])).toEqual([['', { shape: 'value', takes: 'any' }]])
    expect(picker()).toMatchObject({ at: true, anchor: 1, rows: [], answered: false })
    asked[0]?.answer.resolve([])
    await settle()
    expect(picker()).toMatchObject({ at: true, rows: [], answered: true })
    type('=SUM(@Su')
    expect(keys()).toEqual([])
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    expect(asked[1]).toMatchObject({ query: 'Su', slot: { shape: 'either', takes: 'number' } })
  })

  it('opens straight after the `=`, before any letter, and closes when the caret leaves', () => {
    setEditorContent(el, '=')
    setCursorAt(el, 1)
    assist.read(true)
    expect(picker()).not.toBeNull()
    expect(keys()).toContain('f:SUM')
    setCursorAt(el, 0)
    assist.read(false)
    expect(picker()).toBeNull()
  })

  it('shows nothing bare after a name typed past the `=`', () => {
    setEditorContent(el, 'Rent =1')
    setCursorAt(el, 7)
    assist.read(true)
    expect(picker()).toBeNull()
  })

  it('opens on typing alone, and a caret move out of the word closes it', () => {
    setEditorContent(el, '=SU')
    setCursorAt(el, 3)
    assist.read(false)
    expect(picker()).toBeNull()
    assist.read(true)
    expect(keys()).toEqual(['f:SUBSTITUTE', 'f:SUM', 'f:SUMIF'])
    setCursorAt(el, 0)
    assist.read(false)
    expect(picker()).toBeNull()
  })

  it('works out the highlighted list’s sum once the highlight rests', async () => {
    type('=1+Gro')
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    asked[0]?.answer.resolve([
      node(GROCERIES, 'Groceries', { as: 'sum', rows: 3 }),
      node('n1', '12.40', { value: { value: { kind: 'number', value: 12.4 } } as never }),
    ])
    await settle()
    expect(previewed).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    expect(previewed.map((p) => p.body)).toEqual([`SUM(${formatOrgLink(GROCERIES, 'Groceries')})`])
    const sum: FormulaPreview = { value: { kind: 'number', value: 43.55 } } as never
    previewed[0]?.answer.resolve(sum)
    await settle()
    expect(picker()?.previews.get(`n:sum:${GROCERIES}`)).toEqual(sum)
    // A row taken as a value asks for no sum.
    assist.key('ArrowDown', false)
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    expect(previewed).toHaveLength(1)
  })

  it('asks for no sum while a word is typed at 60 ms a key, the highlight on the same row', async () => {
    // `=SUM(ABOVE)` as the catalogue types it: ABOVE alone fits from `ABO`, and typing it on is no rest.
    for (const text of ['=SUM(A', '=SUM(AB', '=SUM(ABO', '=SUM(ABOV', '=SUM(ABOVE', '=SUM(ABOVE)']) {
      type(text)
      await vi.advanceTimersByTimeAsync(60)
    }
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    expect(previewed).toHaveLength(0)
    // Typing rests on the word: its sum is worked out.
    type('=SUM(ABOVE')
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    expect(previewed.map((p) => p.body)).toEqual(['SUM(ABOVE)'])
  })
})

describe('the keys', () => {
  it('moves the highlight with ↓ and ↑, held at the first and the last row', () => {
    type('=SUM')
    expect(picker()?.highlight).toBe(0)
    expect(assist.key('ArrowUp', false)).toBe(true)
    expect(picker()?.highlight).toBe(0)
    assist.key('ArrowDown', false)
    expect(picker()?.highlight).toBe(1)
    assist.key('ArrowDown', false)
    expect(picker()?.highlight).toBe(1)
    assist.key('ArrowUp', false)
    expect(picker()?.highlight).toBe(0)
  })

  it('leaves ⇧Tab and the other keys to the row', () => {
    type('=S')
    expect(assist.key('Tab', true)).toBe(false)
    expect(assist.key('ArrowLeft', false)).toBe(false)
  })

  it('keeps the picker shut after Esc until the next input, the word kept', () => {
    type('=SU')
    expect(assist.key('Escape', false)).toBe(true)
    expect(picker()).toBeNull()
    expect(el.textContent).toBe('=SU')
    assist.read(false)
    expect(picker()).toBeNull()
    expect(assist.key('Escape', false)).toBe(false)
    type('=SUM')
    expect(keys()).toEqual(['f:SUM', 'f:SUMIF'])
  })

  it('keeps the picker shut after a pick until the next input', () => {
    type('=TRUE')
    expect(keys()).toEqual(['w:TRUE'])
    expect(assist.key('Enter', false)).toBe(true)
    expect(serializeEditorDOM(el)).toBe('=TRUE')
    assist.read(false)
    expect(picker()).toBeNull()
    expect(assist.key('Enter', false)).toBe(false)
  })
})

describe('what a pick puts in', () => {
  it('puts a function in with its (, the caret after it', () => {
    type('=1+AB')
    expect(assist.key('Tab', false)).toBe(true)
    expect(inserts).toEqual([{ content: 'ABS(', from: 3, to: 5 }])
    expect(serializeEditorDOM(el)).toBe('=1+ABS(')
    expect(getCursorOffset(el)).toBe(7)
  })

  it('puts a function’s name alone before a ( already there, the caret after that (', () => {
    type('=AB(1)', 3)
    assist.key('Enter', false)
    expect(inserts).toEqual([{ content: 'ABS', from: 1, to: 3 }])
    expect(serializeEditorDOM(el)).toBe('=ABS(1)')
    expect(getCursorOffset(el)).toBe(5)
  })

  it('replaces the whole word under the caret, the letters after it too (backlog #1506)', () => {
    type('=1+SUM', 5)
    assist.key('Enter', false)
    expect(serializeEditorDOM(el)).toBe('=1+SUM(')
    type('=SUM(ABOVE', 8)
    assist.key('Enter', false)
    expect(serializeEditorDOM(el)).toBe('=SUM(ABOVE')
    // A ( already after the word stays, and the caret goes past it.
    type('=SUMXYZ(1)', 4)
    assist.key('Enter', false)
    expect(serializeEditorDOM(el)).toBe('=SUM(1)')
    expect(getCursorOffset(el)).toBe(5)
  })

  it('takes the list for the word under the caret when the key comes before the caret move is heard (backlog #1995)', () => {
    type('=SUM')
    expect(keys()).toEqual(['f:SUM', 'f:SUMIF'])
    // The arrow has moved the caret, and `selectionchange` has not arrived.
    setCursorAt(el, '=SU'.length)
    expect(assist.key('Enter', false)).toBe(true)
    expect(serializeEditorDOM(el)).toBe('=SUBSTITUTE(')
  })

  it('leaves Enter to the row when the caret has left the word before the list heard of it', () => {
    type('=1+SUM')
    setCursorAt(el, '=1+'.length - 1)
    expect(assist.key('Enter', false)).toBe(false)
    expect(serializeEditorDOM(el)).toBe('=1+SUM')
  })

  it('puts a word in, in capitals', () => {
    type('=SUM(abo')
    assist.key('Enter', false)
    expect(serializeEditorDOM(el)).toBe('=SUM(ABOVE')
  })

  it('puts a node in as a link, and a list as its sum', async () => {
    type('=1+Gro')
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    asked[0]?.answer.resolve([node(GROCERIES, 'Groceries', { as: 'sum', rows: 3 }), node('n1', '12.40')])
    await settle()
    assist.key('ArrowDown', false)
    assist.key('Enter', false)
    expect(serializeEditorDOM(el)).toBe(`=1+${formatOrgLink('n1', '12.40')}`)
    type('=2*Gro')
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    asked[1]?.answer.resolve([node(GROCERIES, 'Groceries', { as: 'sum', rows: 3 })])
    await settle()
    assist.key('Enter', false)
    expect(serializeEditorDOM(el)).toBe(`=2*SUM(${formatOrgLink(GROCERIES, 'Groceries')})`)
    expect(getCursorOffset(el)).toBe(el.textContent.length)
  })

  it('replaces the @ and its query', async () => {
    type('=SUM(@Gro')
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    asked[0]?.answer.resolve([node(GROCERIES, 'Groceries', { rows: 3 })])
    await settle()
    assist.key('Enter', false)
    expect(serializeEditorDOM(el)).toBe(`=SUM(${formatOrgLink(GROCERIES, 'Groceries')}`)
  })
})

describe('what pointing puts in', () => {
  it('puts a link at the caret, the caret after it, and the place filled disarms pointing', () => {
    type('=SUM(')
    assist.point('n3', '23.00', 'link')
    expect(serializeEditorDOM(el)).toBe(`=SUM(${formatOrgLink('n3', '23.00')}`)
    // After the link, before the zero-width space that follows a link at the end (backlog #1564).
    expect(getCursorOffset(el)).toBe('=SUM(23.00'.length)
    expect(el.textContent).toBe('=SUM(23.00​')
    expect(assist.getSnapshot().slot).toBeNull()
  })

  it('replaces the word or the @query typed at the caret, the picker shut or open, and puts a list in as its sum', () => {
    type('=1+Gro')
    assist.dismiss()
    assist.point(GROCERIES, 'Groceries', 'sum')
    expect(serializeEditorDOM(el)).toBe(`=1+SUM(${formatOrgLink(GROCERIES, 'Groceries')})`)
    type('=SUM(@Groceries fo')
    assist.point('n5', 'Groceries for the weekend', 'link')
    expect(serializeEditorDOM(el)).toBe(`=SUM(${formatOrgLink('n5', 'Groceries for the weekend')}`)
    expect(picker()).toBeNull()
  })

  it('escapes a label as the file writes it', () => {
    type('=')
    assist.point('n6', 'Plan [b]', 'link')
    expect(serializeEditorDOM(el)).toBe(`=${formatOrgLink('n6', 'Plan [b]')}`)
  })
})

describe('the offsets in the visible text', () => {
  // `Q1 [draft]` is written `Q1 [draft]` and a zero-width space in the file: its `]` closes the label otherwise.
  const draft = formatOrgLink('d', 'Q1 [draft]')

  it('maps the word across a link whose label holds an escaped ]', () => {
    type(`=${draft}+Gro`)
    expect(el.textContent).toBe('=Q1 [draft]+Gro')
    // No function starts GRO: the picker waits for the nodes.
    expect(picker()).toBeNull()
    type(`=${draft}+AB`)
    expect(picker()?.anchor).toBe(12)
    assist.key('Enter', false)
    expect(inserts).toEqual([{ content: 'ABS(', from: 12, to: 14 }])
    expect(serializeEditorDOM(el)).toBe(`=${draft}+ABS(`)
  })

  it('anchors the signature at the function’s name past a link, and the zero-width space after a pill as the editor holds it', () => {
    type(`=${draft}*ABS(`)
    expect(assist.getSnapshot().signature?.anchor).toBe(12)
    // The editor keeps a zero-width space after a pill it ended on; typing goes after it.
    setEditorContent(el, `=${formatOrgLink('a', 'A')}`)
    const tail = el.lastChild
    if (tail !== null) tail.textContent = '​+AB'
    setCursorAt(el, el.textContent.length)
    assist.read(true)
    expect(picker()?.anchor).toBe(4)
  })
})

describe('the signature', () => {
  it('shows the function the caret is in, with the argument under the caret', () => {
    type('=IF(1;')
    const signature = assist.getSnapshot().signature
    expect(signature?.anchor).toBe(1)
    expect(signature?.parts.map((p) => p.text).join('')).toBe('IF(test; then; [else])')
    expect(signature?.parts.find((p) => p.current === true)?.text).toBe('then')
    type('=IF(1;', 4)
    expect(assist.getSnapshot().signature?.parts.find((p) => p.current === true)?.text).toBe('test')
    type('=IF(1;2)')
    expect(assist.getSnapshot().signature).toBeNull()
  })

  it('goes with the focus', () => {
    type('=SUM(')
    expect(assist.getSnapshot().signature).not.toBeNull()
    assist.blur()
    expect(assist.getSnapshot()).toMatchObject({ picker: null, signature: null, slot: null })
  })

  it('tells pointing the place under the caret, at the @ while one is typed', () => {
    type('=SUM(')
    expect(assist.getSnapshot().slot).toEqual({ shape: 'either', takes: 'number' })
    type('=1+@Gro')
    expect(assist.getSnapshot().slot).toEqual({ shape: 'value', takes: 'number' })
    type('=1+2')
    expect(assist.getSnapshot().slot).toBeNull()
  })

  it('tells its readers only when something they show changed', () => {
    const heard = vi.fn()
    assist.subscribe(heard)
    type('=SUM(1')
    const calls = heard.mock.calls.length
    assist.read(false)
    expect(heard.mock.calls.length).toBe(calls)
  })
})

const PRICE = 'def-price'
const QTY = 'def-qty'
const INVOICES = 'list-invoices'
/** Whose properties brackets after a link read; its own type, so the key isn't read as a string's. */
const linkTo = (at: string): { readonly link: string } => ({ link: at })
const price: FormulaFieldCandidate = { id: PRICE, name: 'Price', type: 'number', value: { value: { kind: 'number', value: 12 } } }
const qty: FormulaFieldCandidate = { id: QTY, name: 'Qty', type: 'number', value: { value: { kind: 'number', value: 3 } } }

describe('inside a field’s brackets (FX4)', () => {
  it('asks at once for THIS’s properties at [@, lists them alone, and names the typed word in the empty state', async () => {
    type('=[@')
    expect(fieldsAsked.map((a) => [a.of, a.query])).toEqual([['this', '']])
    expect(asked).toHaveLength(0)
    expect(picker()).toMatchObject({ field: true, query: '', rows: [], answered: false })
    fieldsAsked[0]?.answer.resolve([price, qty])
    await settle()
    expect(keys()).toEqual([`p:${PRICE}`, `p:${QTY}`])
    expect(picker()).toMatchObject({ field: true, words: 0, answered: true })
    type('=[@Zz')
    expect(fieldsAsked[1]).toMatchObject({ of: 'this', query: 'Zz' })
    fieldsAsked[1]?.answer.resolve([])
    await settle()
    expect(picker()).toMatchObject({ field: true, query: 'Zz', rows: [], answered: true })
  })

  it('reads a link’s properties in the brackets after it', () => {
    type(`=SUM(${formatOrgLink(INVOICES, 'Invoices')}[Pr`)
    expect(fieldsAsked.map((a) => [a.of, a.query])).toEqual([[linkTo(INVOICES), 'Pr']])
  })

  it('puts the property in as a link and the ] that closes the brackets on Enter, the caret after it', async () => {
    type('=[@Pr')
    fieldsAsked[0]?.answer.resolve([price])
    await settle()
    expect(assist.key('Enter', false)).toBe(true)
    expect(serializeEditorDOM(el)).toBe(`=[@${formatOrgLink(PRICE, 'Price')}]`)
    expect(getCursorOffset(el)).toBe(el.textContent.length)
    expect(picker()).toBeNull()
  })

  it('lists THIS’s properties at a [ typed where a value is due, and the pick writes the @ with the link (backlog #1556)', async () => {
    type('=[')
    expect(fieldsAsked.map((a) => [a.of, a.query])).toEqual([['this', '']])
    fieldsAsked[0]?.answer.resolve([price, qty])
    await settle()
    expect(keys()).toEqual([`p:${PRICE}`, `p:${QTY}`])
    expect(assist.key('Enter', false)).toBe(true)
    expect(serializeEditorDOM(el)).toBe(`=[@${formatOrgLink(PRICE, 'Price')}]`)
    // After an operator too, and a ] typed on a name the list holds picks it the same way.
    type(`=[@${formatOrgLink(PRICE, 'Price')}]*[qty`)
    fieldsAsked[1]?.answer.resolve([qty])
    await settle()
    expect(assist.key(']', false)).toBe(true)
    expect(serializeEditorDOM(el)).toBe(`=[@${formatOrgLink(PRICE, 'Price')}]*[@${formatOrgLink(QTY, 'Qty')}]`)
  })

  it('writes the @ in the brackets after THIS, as one node’s own is written', async () => {
    type('=THIS[Pr')
    fieldsAsked[0]?.answer.resolve([price])
    await settle()
    expect(assist.key('Enter', false)).toBe(true)
    // One node's own is written with its `@`, whatever opened the brackets (#1576, D10).
    expect(serializeEditorDOM(el)).toBe(`=THIS[@${formatOrgLink(PRICE, 'Price')}]`)
  })

  it('puts the link alone before a ] already there, the caret after that ]', async () => {
    setEditorContent(el, '=[@Pr]*2')
    setCursorAt(el, '=[@Pr'.length)
    assist.read(true)
    fieldsAsked[0]?.answer.resolve([price])
    await settle()
    assist.key('Enter', false)
    expect(serializeEditorDOM(el)).toBe(`=[@${formatOrgLink(PRICE, 'Price')}]*2`)
    expect(getCursorOffset(el)).toBe(el.textContent.length - '*2'.length)
  })

  it('replaces the property the brackets already hold after the caret, as a chip opened in place holds it (backlog #1640)', async () => {
    setEditorContent(el, `=[@${formatOrgLink(PRICE, 'Price')}]*2`)
    setCursorAt(el, '=[@'.length)
    assist.read(true)
    expect(fieldsAsked.map((a) => [a.of, a.query])).toEqual([['this', '']])
    fieldsAsked[0]?.answer.resolve([price, qty])
    await settle()
    assist.move(1)
    expect(assist.key('Enter', false)).toBe(true)
    expect(serializeEditorDOM(el)).toBe(`=[@${formatOrgLink(QTY, 'Qty')}]*2`)
    expect(inserts.at(-1)).toMatchObject({ from: '=[@'.length, to: '=[@Price'.length })
    expect(getCursorOffset(el)).toBe(el.textContent.length - '*2'.length)
    // A word typed before it goes with it.
    setEditorContent(el, `=[@Q${formatOrgLink(PRICE, 'Price')}]`)
    setCursorAt(el, '=[@Q'.length)
    assist.read(true)
    fieldsAsked[1]?.answer.resolve([qty])
    await settle()
    expect(assist.key('Enter', false)).toBe(true)
    expect(serializeEditorDOM(el)).toBe(`=[@${formatOrgLink(QTY, 'Qty')}]`)
  })

  it('picks with a ] typed on a name the list holds exactly, case aside, and leaves a ] on part of a name to the row', async () => {
    type('=[@qty')
    fieldsAsked[0]?.answer.resolve([price, qty])
    await settle()
    expect(assist.key(']', false)).toBe(true)
    expect(serializeEditorDOM(el)).toBe(`=[@${formatOrgLink(QTY, 'Qty')}]`)
    type('=[@Pri')
    fieldsAsked[1]?.answer.resolve([price])
    await settle()
    expect(assist.key(']', false)).toBe(false)
    expect(serializeEditorDOM(el)).toBe('=[@Pri')
  })

  it('holds a ] typed before the list answers, then picks the name it closes, or puts it in as typed', async () => {
    focusEditor()
    type('=[@qty')
    expect(assist.key(']', false)).toBe(true)
    expect(serializeEditorDOM(el)).toBe('=[@qty')
    fieldsAsked[0]?.answer.resolve([price, qty])
    await settle()
    expect(serializeEditorDOM(el)).toBe(`=[@${formatOrgLink(QTY, 'Qty')}]`)
    expect(picker()).toBeNull()

    type('=[@Pri')
    expect(assist.key(']', false)).toBe(true)
    fieldsAsked[1]?.answer.resolve([price])
    await settle()
    expect(serializeEditorDOM(el)).toBe('=[@Pri]')
    expect(getCursorOffset(el)).toBe(el.textContent.length)
    expect(picker()).toBeNull()
  })

  it('puts a held ] in as typed when the next key comes first, and leaves that key to the row', () => {
    focusEditor()
    type('=[@qty')
    expect(assist.key(']', false)).toBe(true)
    expect(assist.key('Enter', false)).toBe(false)
    expect(serializeEditorDOM(el)).toBe('=[@qty]')
    expect(picker()).toBeNull()
    // The answer, late, finds nothing held.
    fieldsAsked[0]?.answer.resolve([qty])
    expect(serializeEditorDOM(el)).toBe('=[@qty]')
  })
})

describe('tags in the list (FX4)', () => {
  it('lists the tags after the nodes and before the near rows', async () => {
    type('=SUM(inv')
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    asked[0]?.answer.resolve([node('near', 'Inventory', { near: true }), node('tag', 'invoice', { tag: true, rows: 2 }), node('list', 'Invoices', { rows: 2 })])
    await settle()
    expect(keys()).toEqual(['n:link:list', 'n:link:tag', 'n:link:near'])
    assist.key('ArrowDown', false)
    assist.key('Enter', false)
    expect(serializeEditorDOM(el)).toBe(`=SUM(${formatOrgLink('tag', 'invoice')}`)
  })
})

describe('the nodes above (#1576)', () => {
  it('asks for the parent’s own properties after PARENT[, and the pick writes the @', async () => {
    type('=PARENT[')
    expect(fieldsAsked.map((a) => [a.of, a.own])).toEqual([['parent', true]])
    fieldsAsked[0]?.answer.resolve([price])
    await settle()
    assist.key('Enter', false)
    expect(serializeEditorDOM(el)).toBe(`=PARENT[@${formatOrgLink(PRICE, 'Price')}]`)
  })

  it('asks for the rows’ properties where a list is taken, with no @', async () => {
    type('=SUM(ANCESTOR(2)[')
    expect(fieldsAsked.map((a) => [a.of, a.own])).toEqual([[{ ancestor: { levels: 2 } }, false]])
  })

  it('shows why when no node is there', async () => {
    type('=PARENT[')
    fieldsAsked[0]?.answer.resolve({ fields: [], missing: 'This node has no parent. Move it under another node.' })
    await settle()
    expect(picker()?.missing).toBe('This node has no parent. Move it under another node.')
  })

  it('opens the tags alone at a # where a tag fits, and a # elsewhere stays a character', async () => {
    type('=ANCESTOR(#mee')
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    expect(asked.map((a) => [a.query, a.tags])).toEqual([['mee', true]])
    asked[0]?.answer.resolve([node('tag', 'meeting', { tag: true, rows: 4 })])
    await settle()
    assist.key('Enter', false)
    expect(serializeEditorDOM(el)).toBe(`=ANCESTOR(${formatOrgLink('tag', 'meeting')}`)
    type('="C#')
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    expect(asked.filter((a) => a.tags === true)).toHaveLength(1)
  })
})

describe('nodes, lists and a property’s name (FX6)', () => {
  it('offers THIS where a node is taken, with its words, and puts it in', () => {
    type('=REFS(TH')
    expect(picker()?.rows).toEqual([{ kind: 'word', key: 'w:THIS', name: 'THIS', description: 'This formula’s node' }])
    expect(assist.key('Enter', false)).toBe(true)
    expect(serializeEditorDOM(el)).toBe('=REFS(THIS')
    // Nowhere else: a value's place knows no THIS.
    type('=1+TH')
    expect(picker()).toBeNull()
    type('=COUNTA(DESCENDANTS(')
    expect(assist.getSnapshot().slot).toEqual({ shape: 'node', takes: 'any' })
    type('=COUNTA(DESCENDANTS(P')
    expect(keys()).toEqual(['w:PARENT'])
  })

  it('offers SIBLINGS and ANCESTORS where a list is taken, each with its words, and works out a highlighted one’s sum', async () => {
    type('=SUM(SI')
    expect(picker()?.rows).toEqual([{ kind: 'word', key: 'w:SIBLINGS', name: 'SIBLINGS', description: 'The nodes beside this formula' }])
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    expect(previewed.map((p) => p.body)).toEqual(['SUM(SIBLINGS)'])
    type('=COUNTA(ANCESTOR')
    expect(keys()).toEqual(['f:ANCESTOR', 'w:ANCESTORS'])
    expect(picker()?.rows[1]).toMatchObject({ description: 'Every node above this formula, nearest first' })
    type('=COUNTA(ANCESTORS')
    expect(keys()).toEqual(['w:ANCESTORS'])
    // Where one value is taken neither is offered, as CHILDREN isn't.
    type('=1+SI')
    expect(picker()).toBeNull()
  })

  it('offers the list functions by their fit, each with its signature and words', () => {
    type('=FIL')
    expect(picker()?.rows[0]).toMatchObject({
      kind: 'function',
      name: 'FILTER',
      signature: 'FILTER(list; test; [fallback])',
      description: 'Keeps the items of a list that pass a test',
    })
    type('=SUM(RE')
    expect(picker()?.rows.find((r) => r.key === 'f:REFS')).toMatchObject({
      signature: 'REFS(node; [property])',
      description: 'Lists the nodes that link to a node, or name it in a property',
    })
    // A number's place takes no list.
    type('=1+S')
    expect(keys()).toEqual(['f:SEARCH', 'f:SUM', 'f:SUMIF'])
    // LET's names are typed by hand: nothing is offered for one, nor a bound name where it is read.
    type('=LET(ro')
    expect(picker()).toBeNull()
    type('=LET(rows; CHILDREN; SUM(row')
    expect(picker()).toBeNull()
  })

  it('asks for the nodes where a node is taken, puts one in as its link, and asks for no sum of a tag or a list there', async () => {
    type('=COUNTA(REFS(Gro')
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    expect(asked.map((a) => [a.query, a.slot])).toEqual([['Gro', { shape: 'node', takes: 'any' }]])
    asked[0]?.answer.resolve([node('tag', 'groceries_run', { tag: true, rows: 2 }), node(GROCERIES, 'Groceries', { rows: 3 })])
    await settle()
    expect(keys()).toEqual(['n:link:tag', `n:link:${GROCERIES}`])
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    assist.key('ArrowDown', false)
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    expect(previewed).toHaveLength(0)
    assist.key('Enter', false)
    expect(serializeEditorDOM(el)).toBe(`=COUNTA(REFS(${formatOrgLink(GROCERIES, 'Groceries')}`)
    // A `#` there lists the tags alone, and a node pointed at goes in as its link.
    type('=REFS(#gro')
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    expect(asked[1]).toMatchObject({ query: 'gro', tags: true, slot: { shape: 'node', takes: 'any' } })
    type('=LINKS(')
    assist.point(GROCERIES, 'Groceries', 'link')
    expect(serializeEditorDOM(el)).toBe(`=LINKS(${formatOrgLink(GROCERIES, 'Groceries')}`)
    expect(assist.getSnapshot().slot).toBeNull()
  })

  it('lists every property in the brackets of a property’s name, after REFS(x; and a pick writes its link with no @', async () => {
    type('=REFS(THIS;[')
    expect(fieldsAsked.map((a) => [a.of, a.own, a.query])).toEqual([['all', false, '']])
    expect(asked).toHaveLength(0)
    expect(picker()).toMatchObject({ field: true, every: true, query: '', rows: [], answered: false })
    fieldsAsked[0]?.answer.resolve([
      { id: PRICE, name: 'Price', type: 'number' },
      { id: QTY, name: 'Qty', type: 'number' },
    ])
    await settle()
    expect(keys()).toEqual([`p:${PRICE}`, `p:${QTY}`])
    type('=REFS(THIS;[Qt')
    expect(fieldsAsked[1]).toMatchObject({ of: 'all', own: false, query: 'Qt' })
    fieldsAsked[1]?.answer.resolve([{ id: QTY, name: 'Qty', type: 'number' }])
    await settle()
    expect(assist.key('Enter', false)).toBe(true)
    expect(serializeEditorDOM(el)).toBe(`=REFS(THIS;[${formatOrgLink(QTY, 'Qty')}]`)
    expect(getCursorOffset(el)).toBe(el.textContent.length)
    expect(picker()).toBeNull()
    // A `]` typed on a name the list holds picks it, as in any brackets.
    type('=REFS(PARENT;[price')
    fieldsAsked[2]?.answer.resolve([{ id: PRICE, name: 'Price', type: 'number' }])
    await settle()
    expect(assist.key(']', false)).toBe(true)
    expect(serializeEditorDOM(el)).toBe(`=REFS(PARENT;[${formatOrgLink(PRICE, 'Price')}]`)
  })

  it('lists every property in the brackets after a list worked out as the formula runs, and a pick or a ] on a name writes its link with no @', async () => {
    // The plan's examples: a property across who links here, across the rows beside, across what is under.
    type('=SUM(SIBLINGS[')
    expect(fieldsAsked.map((a) => [a.of, a.own, a.query])).toEqual([['all', false, '']])
    expect(asked).toHaveLength(0)
    expect(picker()).toMatchObject({ field: true, every: true, query: '', rows: [], answered: false })
    fieldsAsked[0]?.answer.resolve([
      { id: PRICE, name: 'Price', type: 'number' },
      { id: QTY, name: 'Qty', type: 'number' },
    ])
    await settle()
    expect(keys()).toEqual([`p:${PRICE}`, `p:${QTY}`])
    assist.key('ArrowDown', false)
    expect(assist.key('Enter', false)).toBe(true)
    expect(serializeEditorDOM(el)).toBe(`=SUM(SIBLINGS[${formatOrgLink(QTY, 'Qty')}]`)
    expect(getCursorOffset(el)).toBe(el.textContent.length)
    expect(picker()).toBeNull()
    // After a call that gives a list, in a place that takes one value too.
    type('=1+SUM(REFS(THIS)[Pr')
    expect(fieldsAsked[1]).toMatchObject({ of: 'all', own: false, query: 'Pr' })
    fieldsAsked[1]?.answer.resolve([{ id: PRICE, name: 'Price', type: 'number' }])
    await settle()
    expect(assist.key('Tab', false)).toBe(true)
    expect(serializeEditorDOM(el)).toBe(`=1+SUM(REFS(THIS)[${formatOrgLink(PRICE, 'Price')}]`)
    // A `]` typed on a name the list holds picks it, so a name typed whole is linked.
    type('=SUM(DESCENDANTS(THIS)[price')
    expect(fieldsAsked[2]).toMatchObject({ of: 'all', own: false, query: 'price' })
    fieldsAsked[2]?.answer.resolve([{ id: PRICE, name: 'Price', type: 'number' }])
    await settle()
    expect(assist.key(']', false)).toBe(true)
    expect(serializeEditorDOM(el)).toBe(`=SUM(DESCENDANTS(THIS)[${formatOrgLink(PRICE, 'Price')}]`)
    // A `[@` there asks for one node's own, which a list has none of: nothing opens, and nothing is asked.
    const before = fieldsAsked.length
    type('=SUM(SIBLINGS[@')
    expect(picker()).toBeNull()
    type('=FILTER(CHILDREN; CHILDREN>1)[@Pr')
    expect(picker()).toBeNull()
    expect(fieldsAsked).toHaveLength(before)
  })

  it('lists the properties of what a name LET binds stands for: every one and no @ for a list, a node’s own with it (#1709)', async () => {
    type('=LET(r; REFS(THIS); SUM(r[Pr')
    expect(fieldsAsked[0]).toMatchObject({ of: 'all', own: false, query: 'Pr' })
    fieldsAsked[0]?.answer.resolve([{ id: PRICE, name: 'Price', type: 'number' }])
    await settle()
    expect(assist.key('Enter', false)).toBe(true)
    expect(serializeEditorDOM(el)).toBe(`=LET(r; REFS(THIS); SUM(r[${formatOrgLink(PRICE, 'Price')}]`)
    type('=LET(n; PARENT; n[Pr')
    expect(fieldsAsked[1]).toMatchObject({ of: 'parent', own: true, query: 'Pr' })
    fieldsAsked[1]?.answer.resolve([{ id: PRICE, name: 'Price', type: 'number' }])
    await settle()
    expect(assist.key('Enter', false)).toBe(true)
    expect(serializeEditorDOM(el)).toBe(`=LET(n; PARENT; n[@${formatOrgLink(PRICE, 'Price')}]`)
  })

  it('tells the empty list of every property from a node’s, and opens none for [@ where a name goes or for a word typed there', async () => {
    type('=REFS(THIS;[')
    fieldsAsked[0]?.answer.resolve([])
    await settle()
    expect(picker()).toMatchObject({ field: true, every: true, rows: [], answered: true })
    type('=[@')
    expect(picker()).toMatchObject({ field: true, every: false })
    const before = fieldsAsked.length
    type('=REFS(THIS;[@')
    expect(picker()).toBeNull()
    expect(fieldsAsked).toHaveLength(before)
    type('=REFS(THIS;Pr')
    expect(picker()).toBeNull()
  })
})

describe('a tag ranked first (backlog #1567)', () => {
  it('leads the list, highlighted, its nodes after it', async () => {
    type('=SUM(invoice')
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    asked[0]?.answer.resolve([node('tag', 'invoice', { tag: true, rows: 2 }), node('list', 'Invoices', { rows: 2 }), node('near', 'Inventory', { near: true })])
    await settle()
    expect(keys()).toEqual(['n:link:tag', 'n:link:list', 'n:link:near'])
    assist.key('Enter', false)
    expect(serializeEditorDOM(el)).toBe(`=SUM(${formatOrgLink('tag', 'invoice')}`)
  })
})

describe('a property in a property’s own formula (backlog #1556)', () => {
  const PRICE = 'def-price'
  const QTY = 'def-qty'

  it('lists the properties the main process offers first, and a pick writes [@…] over the @ and its query, with no sum asked', async () => {
    type('=[@price]*@qu')
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    asked[0]?.answer.resolve([node('row', 'Quarterly'), node(QTY, 'quantity', { as: 'field' })])
    await settle()
    expect(keys()).toEqual([`n:field:${QTY}`, 'n:link:row'])
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    expect(previewed).toEqual([])
    assist.key('Enter', false)
    expect(serializeEditorDOM(el)).toBe(`=[@price]*[@${formatOrgLink(QTY, 'quantity')}]`)
    expect(getCursorOffset(el)).toBe(el.textContent.length)
  })

  it('puts a property pointed at in as [@…], over a word typed at the caret', () => {
    type('=')
    assist.point(PRICE, 'price', 'field')
    expect(serializeEditorDOM(el)).toBe(`=[@${formatOrgLink(PRICE, 'price')}]`)
    type(`=[@${formatOrgLink(PRICE, 'price')}]*qu`)
    assist.point(QTY, 'quantity', 'field')
    expect(serializeEditorDOM(el)).toBe(`=[@${formatOrgLink(PRICE, 'price')}]*[@${formatOrgLink(QTY, 'quantity')}]`)
    expect(assist.getSnapshot().slot).toBeNull()
  })
})

describe('a formula in a sentence (FX5 2.24)', () => {
  // The store reads the open chip's body after the `=` it lacks, and writes into the row's editor, `el`, at its offsets.
  let inline: FormulaAssist

  /** The row's editor showing `content` (canonical) with its last chip open, the caret at its body's end, read as typed. */
  function sentence(content: string): HTMLElement {
    inline.dispose()
    setEditorContent(el, content)
    const chips = el.querySelectorAll<HTMLElement>('.inline-formula')
    const chip = chips[chips.length - 1]
    const body = chip?.querySelector<HTMLElement>('.formula-body')
    if (chip === undefined || body == null) throw new Error('no chip')
    openChip(el, chip, 'end')
    inline = new FormulaAssist(body, SELF, calls, OPTIONS, { host: el, lead: '=' })
    inline.read(true)
    return body
  }
  const shown = () => inline.getSnapshot()

  beforeEach(() => {
    inline = new FormulaAssist(el, SELF, calls, OPTIONS)
  })
  afterEach(() => {
    inline.dispose()
  })

  it('replaces the whole word under the caret in a sentence’s formula (backlog #1506)', () => {
    sentence('we have {=SUM} left')
    setCursorAt(el, 12)
    inline.read(false)
    // The caret is after "SU": SUBSTITUTE comes first, then SUM.
    inline.key('ArrowDown', false)
    inline.key('Enter', false)
    expect(serializeEditorDOM(el)).toBe('we have {=SUM(} left')
  })

  it('lists the functions for a word at the body’s start, anchored at the row’s offset, and a pick goes in there', () => {
    sentence('we have {=S} left')
    expect(shown().picker?.rows.map((r) => r.key)).toEqual(['f:SEARCH', 'f:SORT', 'f:SORTBY', 'f:SUBSTITUTE', 'f:SUM', 'f:SUMIF', 'w:SIBLINGS'])
    // "we have " and `{=` stand before the body.
    expect(shown().picker?.anchor).toBe(10)
    // SUM is the fifth row.
    for (let down = 0; down < 4; down++) inline.key('ArrowDown', false)
    expect(inline.key('Enter', false)).toBe(true)
    expect(inserts).toEqual([{ content: 'SUM(', from: 10, to: 11 }])
    expect(serializeEditorDOM(el)).toBe('we have {=SUM(} left')
    expect(getCursorOffset(el)).toBe(14)
    inline.read(false)
    expect(shown().signature?.anchor).toBe(10)
    expect(
      shown()
        .signature?.parts.map((p) => p.text)
        .join(''),
    ).toBe('SUM(number; …)')
    expect(shown().slot).toEqual({ shape: 'either', takes: 'number' })
  })

  it('maps a word past a pill in the row and a closed formula before it, and past a pill in its own body', async () => {
    const pear = formatOrgLink('p', 'Pear')
    sentence(`${pear} costs {=2} and {=${formatOrgLink('a', 'Apples')}*Gro} so`)
    // The row's text: the pill, the closed chip's text, then the open body, its zero-width space before its pill.
    const word = el.textContent.lastIndexOf('Gro')
    await vi.advanceTimersByTimeAsync(FORMULA_ASSIST_PAUSE_MS)
    expect(asked.map((a) => [a.query, a.slot])).toEqual([['Gro', { shape: 'value', takes: 'number' }]])
    asked[0]?.answer.resolve([node(GROCERIES, 'Groceries', { as: 'sum', rows: 3 })])
    await settle()
    expect(shown().picker?.anchor).toBe(word)
    inline.key('Enter', false)
    expect(inserts.at(-1)).toEqual({ content: `SUM(${formatOrgLink(GROCERIES, 'Groceries')})`, from: word, to: word + 3 })
    // The writer's escapes aside (a zero-width space after the first `{=`, FX5 2.5).
    expect(serializeEditorDOM(el).replaceAll('\u200B', '')).toBe(
      `${pear} costs {=2} and {=${formatOrgLink('a', 'Apples')}*SUM(${formatOrgLink(GROCERIES, 'Groceries')})} so`,
    )
  })

  it('opens on @ for nodes alone, and a pointed node goes in at the caret, in the body', async () => {
    sentence('a {=1+@Gro} b')
    expect(shown().picker).toMatchObject({ at: true, anchor: 6 })
    inline.point('n3', '23.00', 'link')
    expect(inserts.at(-1)).toEqual({ content: formatOrgLink('n3', '23.00'), from: 6, to: 10 })
    expect(serializeEditorDOM(el)).toBe(`a {=1+${formatOrgLink('n3', '23.00')}} b`)
    expect(shown().slot).toBeNull()
    await settle()
  })
})
