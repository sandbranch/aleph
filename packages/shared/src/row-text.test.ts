import { describe, expect, it } from 'vitest'
import { FILE_FORMULA_OPTIONS, formulaOptionsFor } from './formula/canonical.js'
import { inlineFormulaSamples } from './formula/inline-samples.js'
import { formulaStoredText } from './formula/stored.js'
import { ZWSP } from './org-code.js'
import { writeInline } from './org-inline.js'
import { blockTitleText, contentPieces, contentToPlainText, labelOf, linkPieces, shownPlainText, storedInlineText, typedPieces } from './row-text.js'

// A row's text as every surface reads it (E1), the phone's snapshot among
// them (M2): the desktop reads it once, and the phone draws the pieces.

const ANA = 'fd000000-0000-4000-a000-000000000004'

/** Formula names whose characters would form Org's markup, the shapes of `org-label.test.ts`, and some that form none. */
const FORMULA_NAMES = [
  'a *starred* word',
  'C++ vs +C+',
  '+C+',
  'a `b` c',
  '*a*\\b',
  'Q1 *[draft]*',
  '*a* [b]',
  '/usr/bin notes',
  'snake_case_name',
  '~/projects/ list',
  'a*b*c',
]
/** The shapes holding an `=`, which ends a name: each the text after the `=` of a formula with no name. */
const FORMULA_BODIES = ['2 *3* 4', '=IF(x="203";1;0)', '==x==', 'x = y = z']

describe('a row’s text, read', () => {
  it('as links, code, web links and attachments, each with its emphasis', () => {
    expect(linkPieces(`See *[[id:${ANA}][Ana]]* run ~pnpm backlog~, /here/ on [[https://example.com][the site]] [[file:assets/a.png][a.png]]`)).toEqual([
      { kind: 'text', text: 'See ', em: [] },
      { kind: 'link', id: ANA, label: 'Ana', em: ['bold'] },
      { kind: 'text', text: ' run ', em: [] },
      { kind: 'code', text: 'pnpm backlog', mark: '~', em: [] },
      { kind: 'text', text: ', ', em: [] },
      { kind: 'text', text: 'here', em: ['italic'] },
      { kind: 'text', text: ' on ', em: [] },
      { kind: 'web', href: 'https://example.com', label: 'the site', em: [] },
      { kind: 'text', text: ' ', em: [] },
      { kind: 'file', path: 'assets/a.png', label: 'a.png', em: [] },
    ])
  })

  it('with a link inside a label read flat, so the outer link is the one pill', () => {
    const inner = `[[id:${ANA}][Ana]]`
    expect(linkPieces(`[[id:fd000000-0000-4000-a000-000000000005][Lunch with ${inner}]]`)).toEqual([
      { kind: 'link', id: 'fd000000-0000-4000-a000-000000000005', label: 'Lunch with Ana', em: [] },
    ])
    expect(contentToPlainText(`Lunch with ${inner}`)).toBe('Lunch with Ana')
  })

  // A formula's text (FX5 2.20; backlog #1569): `=2 *3* 4` keeps the stars of its multiplication.
  it('as typed, each link whole, with no emphasis, code or bare address read', () => {
    expect(typedPieces(`=2 *3* 4 /[[id:${ANA}][Ana]]/ ~b~ [[https://example.com][site]] www.example.com [[nope`)).toEqual([
      { kind: 'text', text: '=2 *3* 4 /', em: [] },
      { kind: 'link', id: ANA, label: 'Ana', em: [] },
      { kind: 'text', text: '/ ~b~ ', em: [] },
      { kind: 'web', href: 'https://example.com', label: 'site', em: [] },
      { kind: 'text', text: ' www.example.com [[nope', em: [] },
    ])
    expect(typedPieces('')).toEqual([])
  })

  it('as the pieces a writer puts back, each link as written', () => {
    expect(contentPieces(`a [[id:${ANA}][Ana]] ~b~`)).toEqual([
      { kind: 'text', text: 'a ', em: [] },
      { kind: 'raw', text: `[[id:${ANA}][Ana]]`, em: [] },
      { kind: 'text', text: ' ', em: [] },
      { kind: 'code', text: 'b', mark: '~', em: [] },
    ])
  })

  it('as a title: a code block by its first line, a date as its cell shows it, an empty search by its kind', () => {
    expect(blockTitleText({ content: 'echo one\necho two', kind: 'code' })).toBe('echo one')
    expect(blockTitleText({ content: '<2026-10-08 Thu>', kind: null })).toBe('Thursday, 8 October')
    expect(blockTitleText({ content: '', kind: 'search' })).toBe('Untitled search')
    expect(blockTitleText({ content: `With *[[id:${ANA}][Ana]]*`, kind: null })).toBe('With Ana')
  })

  it('with a formula in a sentence as one piece, its body without the escapes (FX5)', () => {
    expect(linkPieces(`we have *{=${ZWSP}[[id:${ANA}][Left]]*2}* left, a=.`)).toEqual([
      { kind: 'text', text: 'we have ', em: [] },
      { kind: 'formula', body: `[[id:${ANA}][Left]]*2`, em: ['bold'] },
      { kind: 'text', text: ' left, a=.', em: [] },
    ])
    expect(contentPieces('a {=1+2} b {=} c')).toEqual([
      { kind: 'text', text: 'a ', em: [] },
      { kind: 'formula', body: '1+2', em: [] },
      { kind: 'text', text: ' b ', em: [] },
      { kind: 'formula', body: '', em: [] },
      { kind: 'text', text: ' c', em: [] },
    ])
  })

  it('with a {= as text where no } closes it, where a zero-width space parts it, and where formulas are off', () => {
    expect(linkPieces('a {=1+2 b')).toEqual([{ kind: 'text', text: 'a {=1+2 b', em: [] }])
    expect(linkPieces(`a {${ZWSP}=1+2} b`)).toEqual([{ kind: 'text', text: 'a {=1+2} b', em: [] }])
    expect(linkPieces('a {=1+2} b', { formulas: false })).toEqual([{ kind: 'text', text: 'a {=1+2} b', em: [] }])
    expect(contentPieces('=SUM({1;2})', { formulas: false })).toEqual([{ kind: 'text', text: '=SUM({1;2})', em: [] }])
  })

  it('with the leftmost winning: a link whose label holds {=x} stays one link, and a formula holds its links', () => {
    expect(linkPieces(`[[id:${ANA}][we have {=[[id:b][Left]]*2} left]]`)).toEqual([{ kind: 'link', id: ANA, label: 'we have {=Left*2} left', em: [] }])
    expect(linkPieces(`{=[[id:${ANA}][odd {=x} name]]+1}`)).toEqual([{ kind: 'formula', body: `[[id:${ANA}][odd {=x} name]]+1`, em: [] }])
  })

  it('as plain text: a formula as its text with each link by its label, and never a value (FX5 2.8)', () => {
    expect(contentToPlainText(`Trip: {=${ZWSP}[[id:${ANA}][Flights]]+[[id:b][Hotel]]} so far`)).toBe('Trip: {=Flights+Hotel} so far')
    expect(blockTitleText({ content: `*Left* {=[[id:${ANA}][Left]]}`, kind: null })).toBe('Left {=Left}')
    expect(contentToPlainText('~{=1}~ and `{=2}`')).toBe('~{=1}~ and `{=2}`')
  })

  it('as a surface naming the row shows it: each formula by the value given for its body, its text where none is (#1641)', () => {
    const values: Record<string, string> = { [`[[id:${ANA}][Left]]*2`]: '24' }
    const shown = (content: string) => shownPlainText(content, (body) => values[body] ?? null)
    expect(shown(`we have {=${ZWSP}[[id:${ANA}][Left]]*2} left`)).toBe('we have 24 left')
    expect(shown('a share {=1/0} of 30 and {=2}')).toBe('a share {=1/0} of 30 and {=2}')
    expect(shown(`*Left* [[id:${ANA}][Ana]] and ~{=1}~`)).toBe(contentToPlainText(`*Left* [[id:${ANA}][Ana]] and ~{=1}~`))
    const asked: string[] = []
    shownPlainText('no formula here', (body) => {
      asked.push(body)
      return null
    })
    expect(asked).toEqual([])
  })

  it('as a label: a formula by its name, or by its text after the = when it has none', () => {
    const upper = (t: string) => t.toUpperCase()
    // A formula's text is read as typed, whatever the caller's plain form (#1849).
    expect(labelOf('Rent =800', 'formula', upper)).toBe('Rent')
    expect(labelOf(`*Total* =${ZWSP}SUM(ABOVE)`, 'formula', (t) => t)).toBe('*Total*')
    expect(labelOf('=sum(above)', 'formula', upper)).toBe('sum(above)')
    expect(labelOf('=SUM(12;12)', 'formula', (t) => t)).toBe('SUM(12;12)')
    expect(labelOf('= 1+2', 'formula', (t) => t)).toBe('1+2')
    // A formula with nothing after its = yet keeps its text.
    expect(labelOf('=', 'formula', (t) => t)).toBe('=')
    expect(labelOf('Rent =800', null, upper)).toBe('RENT =800')
    expect(labelOf('=800', null, (t) => t)).toBe('=800')
    expect(labelOf('echo one\necho two', 'code', upper)).toBe('echo one')
    expect(blockTitleText({ content: `Yearly =[[id:${ANA}][Monthly]]*12`, kind: 'formula' })).toBe('Yearly')
    expect(blockTitleText({ content: `=${ZWSP}IF([[id:${ANA}][Status]]="done";1;0)`, kind: 'formula' })).toBe('IF(Status="done";1;0)')
    expect(blockTitleText({ content: `=SUM([[id:${ANA}][Groceries]])`, kind: 'formula' })).toBe('SUM(Groceries)')
  })

  // Backlog #1849: a formula's text is drawn as typed (FX5 2.20), its name
  // too, so its label keeps every character that would form Org's markup:
  // `C++` and `+C+` are two labels, where Org's reading gave `C++` and `C`.
  // An `=` ends a name, so a shape holding one is the text of a formula with
  // no name.
  it('as a label: a formula’s name or text holding markup’s characters, as typed', () => {
    const options = FILE_FORMULA_OPTIONS
    const label = (typed: string) => blockTitleText({ content: formulaStoredText(typed, options), kind: 'formula' })
    for (const name of FORMULA_NAMES) expect(label(`${name} =1`), name).toBe(name)
    for (const body of FORMULA_BODIES) expect(label(`=${body}`), body).toBe(body)
    expect(blockTitleText({ content: `*Rent* for [[id:${ANA}][*Ana*]] =1`, kind: 'formula' })).toBe('*Rent* for Ana')
    expect(labelOf(formulaStoredText('+C+ =1', options), 'formula', (t) => t)).toBe('+C+')
  })
})

describe('a row’s text, stored (FX5 2.10)', () => {
  const POINT = formulaOptionsFor('.')
  const COMMA = formulaOptionsFor(',')

  it('keeps each formula in a sentence in its stored form, with the escapes the writer gives', () => {
    expect(storedInlineText(`we have {=sum([[id:${ANA}][A]] , 2)} left`, POINT)).toBe(`we have {=SUM([[id:${ANA}][A]] ; 2)} left`)
    expect(storedInlineText(`we have {=sum([[id:${ANA}][A]],2)*2} left, a=.`, POINT)).toBe(`we have {=${ZWSP}SUM([[id:${ANA}][A]];2)*2} left, a=.`)
    expect(storedInlineText('tax {=round(0,23*[[id:a][Net]]; 2)} due', COMMA)).toBe('tax {=ROUND(0.23*[[id:a][Net]]; 2)} due')
    // Stored already, and escaped: the same text, the same escapes.
    const stored = `*Negated: {=[[id:${ANA}][Rent]]${ZWSP}*-1} as booked*`
    expect(storedInlineText(stored, POINT)).toBe(stored)
    expect(storedInlineText(stored, COMMA)).toBe(stored)
  })

  it('gives a text that holds no formula back as it is, byte for byte', () => {
    for (const text of ['plain  text', 'x `code` ~y~ and *b*', `a {${ZWSP}=1} b`, 'a {=1 b', `odd ${ZWSP} spaces =a= `, '']) {
      expect(storedInlineText(text, POINT)).toBe(text)
      expect(storedInlineText(text, COMMA)).toBe(text)
    }
  })

  it('writes the rest of a row that holds a formula as its next edit would', () => {
    expect(storedInlineText('x `code` and {=1}', POINT)).toBe('x ~code~ and {=1}')
    expect(storedInlineText(`lit {${ZWSP}=1} and {=2}`, POINT)).toBe(`lit {${ZWSP}=1} and {=2}`)
  })

  it('applied twice is applied once, and leaves what the writer wrote as it is, at both decimal marks', () => {
    let formulas = 0
    for (const pieces of inlineFormulaSamples(200)) {
      const written = writeInline(pieces)
      formulas += contentPieces(written).filter((p) => p.kind === 'formula').length
      // As typed outside Aleph: the same text with no escape at all.
      const bare = written.replaceAll(ZWSP, '')
      for (const options of [POINT, COMMA]) {
        expect(storedInlineText(written, options), JSON.stringify(pieces)).toBe(written)
        const once = storedInlineText(bare, options)
        expect(storedInlineText(once, options), JSON.stringify(bare)).toBe(once)
      }
    }
    expect(formulas).toBeGreaterThan(150)
  })
})
