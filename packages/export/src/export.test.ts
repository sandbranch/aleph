import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { readDocument, toDocx, toMarkdown, type ExportNode, type ExportRow } from './index.js'

const t = (text: string, extra: Partial<ExportRow['runs'][number]> = {}) => ({ text, ...extra })
const row = (text: string, children: ExportRow[] = [], extra: Partial<ExportRow> = {}): ExportRow => ({ runs: [t(text)], children, ...extra })

const deep = (n: number): ExportRow => (n === 0 ? row('Leaf') : row(`Level ${n}`, [deep(n - 1)]))

const NODE: ExportNode = {
  title: 'Essay',
  rows: [
    row('Intro'),
    row('Part one', [row('First point'), row('Details', [row('Deep')])]),
    row('Plan the launch', [row('Book the hall', [], { task: 'done' })], { task: 'open' }),
    row('const a = 1\nconst b = 2', [], { kind: 'code', language: 'ts' }),
    row('A quoted passage', [], { kind: 'quote' }),
    row('Noted', [], { note: 'A note under it' }),
  ],
}

describe('readDocument', () => {
  it('reads a row with rows as a heading at its depth and one with none as a paragraph', () => {
    const { blocks } = readDocument(NODE)
    expect(blocks.map((b) => (b.type === 'heading' ? `h${b.level}` : b.type))).toEqual([
      'paragraph',
      'h1',
      'paragraph',
      'h2',
      'paragraph',
      'h1',
      'paragraph',
      'code',
      'quote',
      'paragraph',
      'paragraph',
    ])
  })

  it('keeps a heading a heading however deep it goes', () => {
    const levels = readDocument({ title: 'T', rows: [deep(8)] }).blocks.flatMap((b) => (b.type === 'heading' ? [b.level] : []))
    expect(levels).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  })
})

describe('toMarkdown', () => {
  const md = toMarkdown(readDocument(NODE))

  it('writes the title, headings by depth, paragraphs, tasks, code, quotes and notes', () => {
    expect(md).toBe(
      [
        '# Essay',
        'Intro',
        '## Part one',
        'First point',
        '### Details',
        'Deep',
        '## [ ] Plan the launch',
        '- [x] Book the hall',
        '```ts\nconst a = 1\nconst b = 2\n```',
        '> A quoted passage',
        'Noted',
        'A note under it',
      ].join('\n\n') + '\n',
    )
  })

  it('stops at six #s for headings deeper than five levels', () => {
    const text = toMarkdown(readDocument({ title: 'T', rows: [deep(8)] }))
    expect(text).toContain('###### Level 4')
    expect(text).not.toContain('#######')
  })

  it('writes marks and links, escaping what Markdown would read as structure', () => {
    const text = toMarkdown(
      readDocument({
        title: 'T',
        rows: [
          {
            runs: [t('a '), t('bold', { marks: ['bold'] }), t(' and '), t('site', { href: 'https://x.test/a b' }), t(' 2*3 '), t('x`y', { code: true })],
            children: [],
          },
          row('# not a heading'),
          row('1. not a list'),
        ],
      }),
    )
    expect(text).toContain('a **bold** and [site](https://x.test/a%20b) 2\\*3 ``x`y``')
    expect(text).toContain('\\# not a heading')
    expect(text).toContain('1\\. not a list')
  })

  it('fences code with more backticks than the code holds', () => {
    const text = toMarkdown(readDocument({ title: 'T', rows: [row('```\ninner\n```', [], { kind: 'code' })] }))
    expect(text).toContain('````\n```\ninner\n```\n````')
  })

  it('writes a figure as an image link to its address', () => {
    const text = toMarkdown(readDocument({ title: 'T', rows: [row('A chart', [], { kind: 'figure', path: 'assets/a chart.png' })] }))
    expect(text).toContain('![A chart](assets/a%20chart.png)')
  })
})

describe('toDocx', () => {
  async function documentXml(node: ExportNode): Promise<string> {
    const zip = await JSZip.loadAsync(await toDocx(readDocument(node)))
    const file = zip.file('word/document.xml')
    if (file === null) throw new Error('no document.xml in the file')
    return file.async('string')
  }
  const paragraphsOf = (xml: string) =>
    [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map((m) => ({
      style: /<w:pStyle w:val="([^"]+)"/.exec(m[0])?.[1] ?? null,
      text: [...m[0].matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((x) => x[1]).join(''),
    }))

  it('writes the title, headings by depth and paragraphs as styled paragraphs', async () => {
    const paragraphs = paragraphsOf(await documentXml(NODE))
    expect(paragraphs.slice(0, 7)).toEqual([
      { style: 'Title', text: 'Essay' },
      { style: null, text: 'Intro' },
      { style: 'Heading1', text: 'Part one' },
      { style: null, text: 'First point' },
      { style: 'Heading2', text: 'Details' },
      { style: null, text: 'Deep' },
      { style: 'Heading1', text: '☐ Plan the launch' },
    ])
  })

  it('keeps tasks, code lines, quotes and notes', async () => {
    const texts = paragraphsOf(await documentXml(NODE)).map((p) => p.text)
    expect(texts).toEqual(expect.arrayContaining(['☑ Book the hall', 'const a = 1', 'const b = 2', 'A quoted passage', 'A note under it']))
  })

  it('gives a heading past six levels the sixth style', async () => {
    const styles = paragraphsOf(await documentXml({ title: 'T', rows: [deep(8)] })).map((p) => p.style)
    expect(styles.filter((s) => s === 'Heading6').length).toBeGreaterThan(1)
  })
})

// Numbered rows (docs/plans/numbered-rows.md): the reader of Aleph's rows marks each with its number.
describe('a numbered node', () => {
  const item = (text: string, number: string, children: ExportRow[] = [], extra: Partial<ExportRow> = {}) =>
    row(text, children, { number, listed: true, ...extra })
  const OUTLINE: ExportNode = {
    title: 'Trip',
    rows: [
      item('Pack the tent', '1'),
      item('Food', '2', [item('Bread', '2.1', [], { note: 'Two loaves' }), item('Oranges', '2.2', [], { task: 'done' })]),
      item('echo hi', '3', [], { kind: 'code', language: 'sh' }),
    ],
  }
  const DOCUMENT: ExportNode = {
    title: 'Report',
    rows: [
      row('Findings', [row('A paragraph'), row('Costs', [row('Another')], { number: '1.1', task: 'open' })], { number: '1' }),
      row('A quoted passage', [row('Under it')], { kind: 'quote', number: '2' }),
    ],
  }

  it('writes an outline as an ordered list in Markdown, what stands under an item indented to it', () => {
    expect(toMarkdown(readDocument(OUTLINE))).toBe(
      [
        '# Trip',
        '',
        '1. Pack the tent',
        '2. Food',
        '   1. Bread',
        '',
        '      Two loaves',
        '',
        '   2. [x] Oranges',
        '3. ```sh',
        '   echo hi',
        '   ```',
        '',
      ].join('\n'),
    )
  })

  it('writes a document’s numbers in its headings in Markdown', () => {
    expect(toMarkdown(readDocument(DOCUMENT))).toBe(
      ['# Report', '## 1 Findings', 'A paragraph', '### 1.1 [ ] Costs', 'Another', '> 2 A quoted passage', 'Under it'].join('\n\n') + '\n',
    )
  })

  it('writes the numbers as text in Word', async () => {
    for (const [node, expected] of [
      [OUTLINE, ['1 Pack the tent', '2.1 Bread', '2.2 ☑ Oranges']],
      [DOCUMENT, ['1 Findings', '1.1 ☐ Costs', '2 A quoted passage']],
    ] as const) {
      const zip = await JSZip.loadAsync(await toDocx(readDocument(node)))
      const xml = (await zip.file('word/document.xml')?.async('string')) ?? ''
      const paragraphs = xml.split('</w:p>').map((p) => [...p.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(''))
      expect(paragraphs).toEqual(expect.arrayContaining([...expected]))
    }
  })
})
