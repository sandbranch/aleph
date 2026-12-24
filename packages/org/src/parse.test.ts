// The parser (docs/plans/a1-org-spec/read-path.md): a heading's drawer keys and times, the places where Aleph reads
// Org otherwise than uniorg does (a drawer's place, the text before the first heading, empty headings, a note and its
// comma-escaped lines, CRLF), inline code in a heading, and parseInChunks giving one parse's blocks over the corpus.
// The first two cases were ported from the Rust app's tests, which went on 2026-09-22 (cac1e970), and hold the
// TypeScript as it is (O12, docs/test-audit.md).

import { describe, it, expect } from 'vitest'
import { hostTimeZone, present } from '@aleph/shared'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parse as parseIn, parseInChunks, parsePreamble, propertiesHeadingAsWritten } from './parse.js'
import { scanHeadings } from './cut.js'
import { isPropertiesNode } from './properties-outline.js'

/** The Mac's zone: the times these tests write and read are its. */
const ZONE = hostTimeZone()
const parse = (text: string) => parseIn(text, ZONE)

describe('parser formats (ported from Rust)', () => {
  it('parses_v4_named_keys_and_org_timestamp', () => {
    const content =
      '* Root\n' +
      ':PROPERTIES:\n' +
      ':ID: 00000000-0000-0000-0000-000000000001\n' +
      ':CREATED: [2025-06-01 Sun 12:00]\n' +
      ':END:\n' +
      '** Library\n' +
      ':PROPERTIES:\n' +
      ':ID: 00000000-0000-0000-0000-000000000002\n' +
      ':CREATED: [2025-06-01 Sun 12:00]\n' +
      ':END:\n' +
      '*** Marta Chen  :person:\n' +
      ':PROPERTIES:\n' +
      ':ID: b1000000-0000-4000-a000-000100000001\n' +
      ':CREATED: [2025-06-01 Sun 12:00]\n' +
      ':role: [[id:9a000000-0000-4000-a000-100000000101][Software Engineer]]\n' +
      ':company: [[id:c2000000-0000-4000-a000-000000000001][Acme Corp]]\n' +
      ':END:\n'

    const blocks = parse(content)
    const marta = blocks.find(b => b.content === 'Marta Chen')
    expect(marta).toBeDefined()
    expect(present(marta).tags).toEqual(['person'])
    // Keys are parsed verbatim; resolution to property definitions happens
    // later, in the SQLite fold.
    expect(present(marta).properties.map(([k]) => k)).toEqual(['role', 'company'])
    // Local time, as Emacs writes it (docs/plans/row-ids-and-times.md).
    expect(present(marta).createdAt).toBe(new Date(2025, 5, 1, 12, 0).getTime())
  })

  it('ignores_reserved_keys_in_user_properties', () => {
    const content =
      '* X\n:PROPERTIES:\n:ID: aaa\n:CREATED: 1\n:TYPE: free\n:MULTI: true\n:role: bar\n:END:\n'
    const blocks = parse(content)
    expect(present(blocks[0]).properties.map(([k]) => k)).toEqual(['role'])
  })
})

describe('scanner semantics that uniorg does not share', () => {
  // Emacs indents the drawers it adds under `org-adapt-indentation`. One
  // right under the heading, or under its planning line, is the drawer; one
  // anywhere else is note text, as it always was.
  it('an indented drawer right under the heading is the drawer', () => {
    const [a] = parse('* A\n  :PROPERTIES:\n  :ID: x\n  :role: r\n  :END:\n  the note\n')
    expect(a).toMatchObject({ id: 'x', properties: [['role', 'r']], note: '  the note' })
    const [, b] = parse('* Root\n** DONE B\n   CLOSED: [2026-09-26 Sat 14:05]\n   :PROPERTIES:\n   :ID: y\n   :END:\n')
    expect(b).toMatchObject({ id: 'y', closedAt: new Date(2026, 8, 26, 14, 5).getTime(), note: '' })
  })

  it('an indented drawer anywhere else is not a drawer', () => {
    const [a] = parse('* A\nfirst\n  :PROPERTIES:\n  :ID: x\n  :END:\n')
    expect(present(a).id).toBeNull()
    expect(present(a).note).toBe('first\n  :PROPERTIES:\n  :ID: x\n  :END:')
  })

  it("`:END:` closes only the property drawer, so a LOGBOOK stays whole", () => {
    const [a] = parse('* A\n:PROPERTIES:\n:ID: x\n:END:\n:LOGBOOK:\nCLOCK: [2026-09-28 Mon 09:00]--[2026-09-28 Mon 10:00] =>  1:00\n:END:\nafter\n')
    expect(present(a).id).toBe('x')
    expect(present(a).note).toBe(':LOGBOOK:\nCLOCK: [2026-09-28 Mon 09:00]--[2026-09-28 Mon 10:00] =>  1:00\n:END:\nafter')
  })

  it('reads the preamble: the lines before the first heading', () => {
    expect(parsePreamble('#+title: Notes\n#+startup: overview\n\n* Root\n** A\n')).toBe('#+title: Notes\n#+startup: overview\n\n')
    expect(parsePreamble('* Root\n')).toBe('')
    expect(parsePreamble('\n\n* Root\n')).toBe('')
    expect(parsePreamble('# -*- mode: org -*-\r\n* Root\r\n')).toBe('# -*- mode: org -*-\n')
  })

  it('a drawer before the first heading is discarded, not adopted', () => {
    const blocks = parse(':PROPERTIES:\n:ID: zz\n:END:\n* A\n')
    expect(blocks).toHaveLength(1)
    expect(present(blocks[0]).content).toBe('A')
    // Adopting it would give A an :ID: that is not its own.
    expect(present(blocks[0]).id).toBeNull()
  })

  it('a stars-only heading is a real, empty heading', () => {
    const blocks = parse('* A\n***\n** B\n')
    expect(blocks.map(b => [b.level, b.content])).toEqual([[1, 'A'], [3, ''], [2, 'B']])
  })

  it('stars plus a trailing space is also an empty heading', () => {
    const blocks = parse('* A\n*** \n')
    expect(blocks.map(b => [b.level, b.content])).toEqual([[1, 'A'], [3, '']])
  })

  it('an unterminated drawer stays open until the next heading', () => {
    const blocks = parse('* A\n:PROPERTIES:\n:ID: x\n* B\n')
    expect(blocks.map(b => [b.content, b.id])).toEqual([['A', 'x'], ['B', null]])
  })

  it('a line with no space after the stars is not a heading', () => {
    const blocks = parse('* A\n*bold*\n** B\n')
    expect(blocks.map(b => b.content)).toEqual(['A', 'B'])
  })

  // O6: body text under a heading is the block's note. It used to be dropped.
  it('body text is the block\'s note', () => {
    const blocks = parse('* A\nsome body text\n** B\n')
    expect(blocks.map(b => b.content)).toEqual(['A', 'B'])
    expect(blocks.map(b => b.note)).toEqual(['some body text', ''])
  })

  it('a note keeps its inner blank lines and loses the outer ones', () => {
    const [a] = parse('* A\n\nfirst\n\n  indented second\n\n* B\n')
    expect(present(a).note).toBe('first\n\n  indented second')
  })

  it('a note after the drawer leaves the drawer whole', () => {
    const [a] = parse('* A\n:PROPERTIES:\n:ID: x\n:END:\nthe note\n')
    expect(present(a).id).toBe('x')
    expect(present(a).note).toBe('the note')
  })

  it('a note written before the drawer still loads, drawer and all', () => {
    const [a] = parse('* A\nthe note\n:PROPERTIES:\n:ID: x\n:END:\n')
    expect(present(a).id).toBe('x')
    expect(present(a).note).toBe('the note')
  })

  it('comma-escaped structure reads back as the note\'s text', () => {
    const blocks = parse('* A\n,* not a heading\n,:PROPERTIES:\n,,** kept one comma\n')
    expect(blocks).toHaveLength(1)
    expect(present(blocks[0]).note).toBe('* not a heading\n:PROPERTIES:\n,** kept one comma')
  })

  it('CRLF line endings leave no carriage returns in a note', () => {
    const [a] = parse('* A\r\nline one\r\nline two\r\n')
    expect(present(a).note).toBe('line one\nline two')
  })

  it('text before the first heading belongs to no block', () => {
    const blocks = parse('preamble\n* A\n')
    expect(blocks.map(b => b.note)).toEqual([''])
  })
})

describe('scanner details', () => {
  it('repeated drawer keys are preserved in order, not collapsed', () => {
    const blocks = parse('* X\n:PROPERTIES:\n:role: a\n:role: b\n:role: c\n:END:\n')
    // Repeated keys are the multi-value encoding; a Record would keep only "c".
    expect(present(blocks[0]).properties).toEqual([['role', 'a'], ['role', 'b'], ['role', 'c']])
  })

  it('a key with no closing colon is dropped', () => {
    const blocks = parse('* X\n:PROPERTIES:\n:broken\n:ok: 1\n:END:\n')
    expect(present(blocks[0]).properties).toEqual([['ok', '1']])
  })

  it('a CRLF file parses the same as LF', () => {
    const lf = parse('* A\n:PROPERTIES:\n:ID: x\n:END:\n')
    const crlf = parse('* A\r\n:PROPERTIES:\r\n:ID: x\r\n:END:\r\n')
    expect(crlf).toEqual(lf)
  })

  it('no trailing empty block is produced for a file ending in a newline', () => {
    expect(parse('* A\n')).toHaveLength(1)
    expect(parse('* A')).toHaveLength(1)
  })

  it('an empty file yields no blocks', () => {
    expect(parse('')).toEqual([])
    expect(parse('\n\n')).toEqual([])
  })
})

// Xavier's trailing space (TASKS.md, 2026-10-02): a drawer-carrying heading
// whose text is a sole link plus whitespace loads trimmed, so no layer can
// disagree about whether it is one link.
it('trims whitespace around a sole-link heading, and at the end of any other', () => {
  const content =
    '* Root\n:PROPERTIES:\n:ID: 00000000-0000-0000-0000-000000000001\n:CREATED: [2026-10-02 Fri 09:00]\n:END:\n' +
    '** [[id:aa000000-0000-4000-a000-000000000001][Alpha]] \n' +
    ':PROPERTIES:\n:ID: bb000000-0000-4000-a000-000000000001\n:CREATED: [2026-10-02 Fri 09:00]\n:END:\n' +
    '** mentions [[id:aa000000-0000-4000-a000-000000000001][Alpha]] \n' +
    ':PROPERTIES:\n:ID: bb000000-0000-4000-a000-000000000002\n:CREATED: [2026-10-02 Fri 09:00]\n:END:\n'
  const blocks = parse(content)
  const sole = blocks.find(b => b.id === 'bb000000-0000-4000-a000-000000000001')
  const mixed = blocks.find(b => b.id === 'bb000000-0000-4000-a000-000000000002')
  expect(present(sole).content).toBe('[[id:aa000000-0000-4000-a000-000000000001][Alpha]]')
  expect(present(mixed).content).toBe('mentions [[id:aa000000-0000-4000-a000-000000000001][Alpha]]')
})

// Emacs puts a heading's tags at a column, with spaces or tabs before them,
// whenever it touches the heading, and Org reads the title without them (#1739).
it('reads a heading without the spaces its text ends in, its tags at a column or not', () => {
  const blocks = parse(`* as you can imagine. \n* two  \n* TODO task \n* Daily sync${' '.repeat(47)}:standup:  \n* tabs\t\t:a:\n* \n* TODO \n* TODO${' '.repeat(60)}:a:\n`)
  expect(blocks.map(b => b.content)).toEqual(['as you can imagine.', 'two', 'task', 'Daily sync', 'tabs', '', '', ''])
  expect(blocks.map(b => b.task)).toEqual([null, null, 'todo', null, null, null, 'todo', 'todo'])
  expect(blocks.map(b => b.tags)).toEqual([[], [], [], ['standup'], ['a'], [], [], ['a']])
})

// Inline code (C2, docs/plans/code-and-type.md) is heading text: the markers
// and the writer's zero-width escapes come back as written, before the tags.
describe('inline code in a heading', () => {
  it('reads the text as written', () => {
    const text = 'run ~npm install~ and foo​~bar~​s, =v=, ~a​~ b~'
    const [block] = parse(`* TODO ${text}  :tag:\n`)
    expect(present(block).content).toBe(text)
    expect(present(block).tags).toEqual(['tag'])
  })
})

// EA15b part 4b, step 7b: a reload's read runs in pieces between its turns.
describe('parseInChunks', () => {
  /** Drives the generator to its end; returns its blocks and how many pieces it parsed. */
  const drive = (text: string, chars: number) => {
    const it = parseInChunks(text, ZONE, chars)
    let pieces = 0
    for (;;) {
      const r = it.next()
      if (r.done === true) return { blocks: r.value, pieces }
      pieces++
    }
  }

  it("gives parse's blocks over every file of the corpus and their join", () => {
    const corpus = resolve(import.meta.dirname, '../../desktop/electron/main/org-sync/corpus/workspace')
    const files = (readdirSync(corpus, { recursive: true }) as string[]).filter(path => path.endsWith('.org')).sort()
    expect(files.length).toBeGreaterThanOrEqual(8)
    const texts = files.map(path => readFileSync(join(corpus, path), 'utf8'))
    for (const [n, text] of texts.entries()) expect(drive(text, 2000).blocks, files[n]).toEqual(parse(text))
    const join_ = texts.join('')
    const whole = drive(join_, 2000)
    expect(whole.blocks).toEqual(parse(join_))
    expect(whole.pieces).toBeGreaterThanOrEqual(2)
  })

  it('keeps the text before the first heading in the first piece', () => {
    const text = '#+title: Inbox\nloose words\n* One\n:PROPERTIES:\n:ID: a1\n:END:\n* Two\n'
    expect(drive(text, 1).blocks).toEqual(parse(text))
  })

  // An outline cut between two pieces still folds into its holder's values
  // (docs/plans/fields-as-rows.md): a piece per heading cuts it everywhere.
  it('folds a Properties outline that straddles pieces', () => {
    const text = [
      '* A film', ':PROPERTIES:', ':ID: f1', ':END:',
      '** Properties', ':PROPERTIES:', ':KIND: properties', ':END:',
      '*** rating', ':PROPERTIES:', ':PROPERTY: d1', ':END:',
      '**** 4', ':PROPERTIES:', ':ID: v1', ':END:',
      '*** director', ':PROPERTIES:', ':PROPERTY: d2', ':END:',
      '**** [[id:p1][Lena Varga]]',
      '** A row of notes', ':PROPERTIES:', ':ID: r1', ':END:', '',
    ].join('\n')
    const pieces = drive(text, 1)
    expect(pieces.pieces).toBeGreaterThanOrEqual(6)
    expect(pieces.blocks).toEqual(parse(text))
    expect(pieces.blocks.map(b => b.content)).not.toContain('Properties')
  })
})

// The read in part knows a Properties outline written as Aleph writes it by
// its drawer, and asks the parser of any other shape (backlog #1974). Where
// it answers, it answers as the parser does.
describe('a Properties outline known by its drawer', () => {
  const parsed = (text: string) => {
    const b = parseIn(text, 'UTC')[0]
    return b !== undefined && isPropertiesNode(b)
  }
  const shapes: Record<string, { text: string; known: boolean }> = {
    'as Aleph writes it': { text: '** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n', known: true },
    'with its time': { text: '** Properties\n:PROPERTIES:\n:KIND: properties\n:CREATED: [2026-01-02 Fri 10:00]\n:END:\n', known: true },
    'at the end of the file': { text: '** Properties\n:PROPERTIES:\n:KIND: properties\n:END:', known: true },
    'with CRLF line ends': { text: '** Properties\r\n:PROPERTIES:\r\n:KIND: properties\r\n:END:\r\n', known: true },
    'with spaces after its lines': { text: '** Properties \n:PROPERTIES:  \n:KIND: properties \n:END: \n', known: true },
    'with an id': { text: '** Properties\n:PROPERTIES:\n:KIND: properties\n:ID: n1\n:END:\n', known: true },
    'with an empty id': { text: '** Properties\n:PROPERTIES:\n:ID:\n:KIND: properties\n:END:\n', known: true },
    'with another kind': { text: '** A search\n:PROPERTIES:\n:KIND: search\n:END:\n', known: true },
    'with its kind given twice': { text: '** Properties\n:PROPERTIES:\n:KIND: properties\n:KIND: quote\n:END:\n', known: true },
    'with an empty kind': { text: '** Properties\n:PROPERTIES:\n:KIND:\n:END:\n', known: true },
    'with a key added to': { text: '** Properties\n:PROPERTIES:\n:KIND+: properties\n:END:\n', known: true },
    'a heading of stars alone': { text: '**\n:PROPERTIES:\n:KIND: properties\n:END:\n', known: true },
    'a line above the drawer': { text: '** Properties\na line typed above\n:PROPERTIES:\n:KIND: properties\n:END:\n', known: false },
    'its END moved below': { text: '** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\na note\n', known: false },
    'a second drawer': { text: '** Properties\n:PROPERTIES:\n:END:\n:PROPERTIES:\n:KIND: properties\n:END:\n', known: false },
    'an indented key': { text: '** Properties\n:PROPERTIES:\n  :KIND: properties\n:END:\n', known: false },
    'an indented drawer': { text: '** Properties\n  :PROPERTIES:\n  :KIND: properties\n  :END:\n', known: false },
    'a drawer with no end': { text: '** Properties\n:PROPERTIES:\n:KIND: properties\n', known: false },
    'a blank line in the drawer': { text: '** Properties\n:PROPERTIES:\n\n:KIND: properties\n:END:\n', known: false },
    'a planning line first': { text: '** Properties\nSCHEDULED: <2026-01-02 Fri>\n:PROPERTIES:\n:KIND: properties\n:END:\n', known: false },
  }
  for (const [name, { text, known }] of Object.entries(shapes)) {
    it(`answers ${known ? 'as the parser does' : 'nothing'}: ${name}`, () => {
      expect(propertiesHeadingAsWritten(text)).toBe(known ? parsed(text) : null)
    })
  }

  it('answers as the parser does for every heading of the corpus', () => {
    const corpus = resolve(import.meta.dirname, '../../desktop/electron/main/org-sync/corpus/workspace')
    const files = (readdirSync(corpus, { recursive: true }) as string[]).filter(path => path.endsWith('.org'))
    let known = 0
    let outlines = 0
    for (const path of files) {
      const text = readFileSync(join(corpus, path), 'utf8')
      const { starts } = scanHeadings(text)
      starts.forEach((at, i) => {
        const own = text.slice(at, starts[i + 1] ?? text.length)
        const answer = propertiesHeadingAsWritten(own)
        if (answer === null) return
        known += 1
        if (answer) outlines += 1
        expect(answer, `${path} at ${at}`).toBe(parsed(own))
      })
    }
    expect(known).toBeGreaterThan(50)
    expect(outlines).toBeGreaterThan(0)
  })
})
