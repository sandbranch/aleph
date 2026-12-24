import { describe, expect, it } from 'vitest'
import { contentToPlainText, escapeOrgLabel, formatOrgLink, hostTimeZone, linkPieces } from '@aleph/shared'
import { unified } from 'unified'
import uniorgParse from 'uniorg-parse'
import { flattenOrgLabel, labelAsText, parseOrgLink, parsePlacementLine, parseSolePlacementHeading } from './links.js'
import { parse } from './parse.js'
import { parsePropertyValues } from './property-values.js'
import { serialize } from './serialize.js'
import { emptySerializeData } from './serialize-types.js'
import { ROOT_BLOCK_ID } from './types.js'

// docs/plans/link-label-escaping.md: a label holding `]` is written the way
// Org writes one, and every reader here gives back the label whole.
describe('a link label that holds a ]', () => {
  it('parses back to the label it was written with', () => {
    expect(parseOrgLink(formatOrgLink('W', 'Q1 [draft]'))).toEqual({ uuid: 'W', label: 'Q1 [draft]' })
    expect(parseOrgLink(formatOrgLink('W', 'a]]b'))).toEqual({ uuid: 'W', label: 'a]]b' })
  })

  it('reads as a reference heading, label whole', () => {
    expect(parseSolePlacementHeading(formatOrgLink('W', 'Q1 [draft]', 'ref'))).toEqual({
      uuid: 'W',
      label: 'Q1 [draft]',
      isReference: true,
    })
  })

  it('flattens to plain text, inner labels whole', () => {
    expect(flattenOrgLabel(`Read ${formatOrgLink('W', 'Q1 [draft]')} now`)).toBe('Read Q1 [draft] now')
  })
})

// A row whose text shows Org's link syntax in code (`~[[id:…][X]]~`, its
// `[[` broken as the writer breaks it in code) has it in its label as text:
// the label's `[[` is escaped too, so a scanner counting nested links
// doesn't take it for one and run past the link.
describe('a link label that holds [[', () => {
  const label = 'the mention ~[\u200b[id:…][X]]~ writes'

  it('parses back whole, as a link and as a placement heading', () => {
    const flat = flattenOrgLabel(label)
    expect(flat).toBe('the mention [[id:…][X]] writes')
    expect(parseOrgLink(formatOrgLink('W', flat))).toEqual({ uuid: 'W', label: flat })
    expect(parseSolePlacementHeading(formatOrgLink('W', flat, 'ref'))).toEqual({ uuid: 'W', label: flat, isReference: true })
  })
})

// Attachments (A1, docs/plans/attachments.md): a `[[file:…]]` link is
// content, never a placement. A heading whose whole text is one file link
// must load as an ordinary block — the placement rule keys on `id:` and
// `ref:` alone — and the link text passes through parsing verbatim.
describe('file links stay content', () => {
  it('flattens to its label, beside id links', () => {
    expect(flattenOrgLabel('see [[file:assets/shot.png][shot.png]] here')).toBe('see shot.png here')
    expect(
      flattenOrgLabel('[[id:00000000-0000-0000-0000-000000000001][a]] and [[file:assets/b.pdf][b]]'),
    ).toBe('a and b')
  })


  it('a sole [[file:…]] heading is no placement', () => {
    expect(parseSolePlacementHeading('[[file:assets/shot.png][shot.png]]')).toBeNull()
  })

  it('a sole id link still is one', () => {
    expect(
      parseSolePlacementHeading('[[id:00000000-0000-0000-0000-000000000001][x]]'),
    ).not.toBeNull()
  })
})

// Inline code (C2, docs/plans/code-and-type.md): a label, a breadcrumb and
// search read code as its text, with no markers.
describe('inline code in a label', () => {
  it('flattens to its text', () => {
    expect(flattenOrgLabel('Run ~npm install~ then =x=.')).toBe('Run npm install then x.')
    expect(flattenOrgLabel('foo\u200b~bar~\u200bs')).toBe('foobars')
    // After a link's `]` a marker opens nothing, as in Org and in the editor.
    expect(flattenOrgLabel('[[id:00000000-0000-0000-0000-000000000001][a]]~b~')).toBe('a~b~')
    expect(flattenOrgLabel('[[id:00000000-0000-0000-0000-000000000001][~a~]] ~b~')).toBe('a b')
  })
})

// A web link with a label (`[[https://…][label]]`, Org's own form): search,
// labels and the clipboard read it as its label, or its address with none.
describe('web links', () => {
  it('flatten to their label, or their address', () => {
    expect(flattenOrgLabel('see [[https://x.com/a][the site]] now')).toBe('see the site now')
    expect(flattenOrgLabel('see [[https://x.com/a]] now')).toBe('see https://x.com/a now')
    expect(flattenOrgLabel(`[[https://x.com/?a\\[0\\]=1][Q1 [draft]\u200b]] and *[[https://y.org][Ação]]*`)).toBe('Q1 [draft] and Ação')
    expect(flattenOrgLabel('[[https://x.com][open')).toBe('[[https://x.com][open')
  })
})

// A link with no label, typed alone on a heading in Emacs (2026-11-26): a
// heading with no drawer reads it as a placement line, as it reads one with
// its label (CLAUDE.md, rule 2). A row's text still needs the label.
describe('a placement line with no label', () => {
  const X = '0d000000-0000-4000-a000-0000000000aa'

  it('places its node, its label empty', () => {
    expect(parsePlacementLine(`[[id:${X}]]`)).toEqual({ uuid: X, label: '', isReference: false })
    expect(parsePlacementLine(`  [[ref:${X}]]  `)).toEqual({ uuid: X, label: '', isReference: true })
  })

  it('reads a labelled line as parseSolePlacementHeading does', () => {
    expect(parsePlacementLine(`[[id:${X}][A name]]`)).toEqual({ uuid: X, label: 'A name', isReference: false })
    expect(parsePlacementLine(`[[ref:${X}][A name]]`)).toEqual({ uuid: X, label: 'A name', isReference: true })
  })

  it('is no line with words beside it, nor a file link', () => {
    expect(parsePlacementLine(`[[id:${X}]] and more`)).toBeNull()
    expect(parsePlacementLine(`See [[id:${X}]]`)).toBeNull()
    expect(parsePlacementLine(`[[id:${X}]][[id:${X}]]`)).toBeNull()
    expect(parsePlacementLine('[[file:assets/shot.png]]')).toBeNull()
    expect(parsePlacementLine('[[id:]]')).toBeNull()
  })

  it('leaves a row’s text alone: parseSolePlacementHeading still needs the label', () => {
    expect(parseSolePlacementHeading(`[[id:${X}]]`)).toBeNull()
  })
})

// A formula in a sentence (FX5, docs/plans/fx5-formulas-in-a-sentence.md 2.3
// and 2.8): the file's reader of a label finds it with the windows' scanner.
describe('a formula in a sentence', () => {
  const RENT = '[[id:01a1f600-0000-7a00-a000-000000000051][Rent]]'
  const Z = '\u200b'
  // The corpus's three headings, as the writer writes them: one formula with
  // a link, two in one heading, one inside bold.
  const HEADINGS = [
    `Left after rent: {=1200-${RENT}} this month`,
    `Twice {=${Z}${RENT}*2} and half {=${Z}${RENT}/2}, about=.`,
    `*Negated for the ledger: {=${RENT}${Z}*-1} as booked*`,
  ]

  it('flattens to its text with each link by its label, whatever markers it holds', () => {
    expect(HEADINGS.map(flattenOrgLabel)).toEqual([
      'Left after rent: {=1200-Rent} this month',
      'Twice {=Rent*2} and half {=Rent/2}, about=.',
      'Negated for the ledger: {=Rent*-1} as booked',
    ])
    // Its markers open no span: without the formula the same text reads a bold.
    expect(flattenOrgLabel('{=2 *3* 4}')).toBe('{=2 *3* 4}')
    expect(flattenOrgLabel('2 *3* 4')).toBe('2 3 4')
    // A label that holds brackets comes out whole.
    expect(flattenOrgLabel(`{=${formatOrgLink('W', 'Q1 [draft]')}+1}`)).toBe('{=Q1 [draft]+1}')
    // No `}` closes it, or a zero-width space parts its `{` and `=`: plain text.
    expect(flattenOrgLabel('{=2 *3* 4')).toBe('{=2 3 4')
    expect(flattenOrgLabel(`{${Z}=2 *3* 4}`)).toBe('{=2 3 4}')
  })

  it('stays one link when a link starts first, and keeps its links when it does', () => {
    expect(parseOrgLink(`[[id:W][we have {=${RENT}*2} left]]`)).toEqual({ uuid: 'W', label: 'we have {=Rent*2} left' })
    expect(flattenOrgLabel(`{=[[id:W][odd {=x} name]]+1}`)).toBe('{=odd {=x} name+1}')
  })

  it('goes through a save and a load byte for byte', () => {
    const zone = hostTimeZone()
    const write = (contents: readonly string[]): string => {
      const data = emptySerializeData(zone)
      data.blocks.set(ROOT_BLOCK_ID, ['Root', 0])
      contents.forEach((content, k) => data.blocks.set(`h${String(k)}`, [content, 0]))
      data.children.set(ROOT_BLOCK_ID, contents.map((_, k) => `h${String(k)}`))
      return serialize(data)
    }
    const text = write(HEADINGS)
    for (const heading of HEADINGS) expect(text).toContain(`\n** ${heading}\n`)
    const read = parse(text, zone).filter(b => b.id?.startsWith('h') === true).map(b => b.content)
    expect(read).toEqual(HEADINGS)
    expect(write(read)).toBe(text)
  })
})

// Backlog #1836: a label Aleph writes is plain text, and some plain text
// forms Org's emphasis or code (`a *starred* word`, a formula's
// `=IF(x="203";1;0)`). The writer breaks each marker Org would open with a
// zero-width space, every reader drops it, and Org reads the label as text.
describe('a link label whose characters form Org markup', () => {
  const V = '0d000000-0000-4000-a000-0000000000b1'
  const H = '0d000000-0000-4000-a000-0000000000b2'
  const LABELS = [
    'a *starred* word',
    '=IF(x="203";1;0)',
    'C++ vs +C+',
    '*bold* at the start',
    'at the end, /italic/',
    '_under_ and +struck+ in the middle',
    'run ~npm install~ now',
    '=verbatim= and ==highlight==',
    'a `tick` pair',
    '**a** and */both/*',
    '(*in parens*) and "/quoted/"',
    '[*next to*] brackets',
    'Q1 [*draft*]',
    '*a*]]b',
    '[[=x=]]',
    '*a*\\b',
    'a {=2 *3* 4} formula',
  ]
  // No marker here opens a span, so these are written as they are.
  const PLAIN = ['/usr/bin notes', 'snake_case_name', 'x = y = z', '~/projects/ list', 'a*b*c', 'C++ and C#']

  /** The emphasis and code Org reads in a heading's link label, through `uniorg-parse`. */
  const MARKUP = new Set(['bold', 'italic', 'underline', 'strike-through', 'code', 'verbatim'])
  interface OrgNode { type: string; children?: readonly unknown[] }
  const orgReads = (heading: string, anywhere = false): string[] => {
    const types: string[] = []
    const walk = (node: OrgNode, inLink: boolean) => {
      if (inLink && MARKUP.has(node.type)) types.push(node.type)
      for (const child of node.children ?? []) walk(child as OrgNode, inLink || node.type === 'link')
    }
    walk(unified().use(uniorgParse).parse(`* ${heading}\n`), anywhere)
    return types
  }

  it('reads back whole through a placement line, as plain text in Org', () => {
    for (const label of [...LABELS, ...PLAIN]) {
      const line = formatOrgLink(V, label)
      expect(parsePlacementLine(line), label).toEqual({ uuid: V, label, isReference: false })
      expect(parseSolePlacementHeading(formatOrgLink(V, label, 'ref'))?.label, label).toBe(label)
      expect(orgReads(line), label).toEqual([])
    }
    for (const label of PLAIN) expect(formatOrgLink(V, label)).toBe(`[[id:${V}][${label}]]`)
  })

  it('reads back whole through a Properties outline’s value line', () => {
    const zone = hostTimeZone()
    const data = emptySerializeData(zone)
    data.blocks.set(ROOT_BLOCK_ID, ['Root', 0])
    data.blocks.set(H, ['A holder', 0])
    data.children.set(ROOT_BLOCK_ID, [H])
    data.propertyValues.set(H, [{ property: null, name: 'named', values: [...LABELS, ...PLAIN].map(l => [formatOrgLink(V, l), V] as const) }])
    const holder = parse(serialize(data), zone).find(b => b.id === H)
    const lines = (holder?.properties ?? []).map(([, line]) => line)
    expect(lines.map(line => parsePropertyValues(line))).toEqual([...LABELS, ...PLAIN].map(l => [[l, V]]))
    expect(lines.map(line => parseOrgLink(line)?.label)).toEqual([...LABELS, ...PLAIN])
  })

  it('reads back any plain label whole, whatever its markers and brackets', () => {
    const ALPHABET = Array.from('ab *-/_+=~`()"[]{}\\.')
    let seed = 1836
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    for (let n = 0; n < 3000; n++) {
      const label = Array.from({ length: 1 + Math.floor(next() * 12) }, () => ALPHABET[Math.floor(next() * ALPHABET.length)]).join('')
      if (label.trim() !== label) continue
      expect(parsePlacementLine(formatOrgLink(V, label))?.label, JSON.stringify(label)).toBe(label)
    }
  })

  // Backlog #1850: a link that turns into its label as a row's text (one
  // naming its own row, or a node gone or deleted) reads as the label did,
  // in the window and in Org, its markers as written.
  it('turns into a row’s text that reads as the label, as plain text in Org', () => {
    for (const label of [...LABELS, ...PLAIN]) {
      const heading = `see ${labelAsText(escapeOrgLabel(label))} now`
      expect(contentToPlainText(heading), label).toBe(`see ${label} now`)
      const formula = label.includes('{=') ? [{ kind: 'formula', body: '2 *3* 4', em: [] }] : []
      expect(linkPieces(heading).filter(p => p.kind !== 'text' || p.em.length > 0), label).toEqual(formula)
      expect(orgReads(heading, true), label).toEqual([])
    }
    // Markup typed in Emacs, and a link inside the label, read as the label's words.
    expect(labelAsText('a *bold* word')).toBe('a bold word')
    expect(labelAsText(`with [[id:${V}][*Ana*]] today`)).toBe('with Ana today')
  })

  it('still reads markup typed in Emacs as its text, with no markers (C2, E1)', () => {
    expect(parsePlacementLine(`[[id:${V}][a *bold* word and =code=]]`)?.label).toBe('a bold word and code')
    expect(orgReads(`[[id:${V}][a *bold* word and =code=]]`)).toEqual(['bold', 'verbatim'])
  })
})
