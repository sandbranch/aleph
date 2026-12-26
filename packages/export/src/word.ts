import { AlignmentType, Document, ExternalHyperlink, HeadingLevel, Packer, Paragraph, TextRun, type IRunOptions, type ParagraphChild } from 'docx'
import type { DocBlock, ExportDocument, InlineRun } from './types.js'

const HEADINGS = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
] as const

/** A word-processor's own monospace face for code. */
const MONO = 'Courier New'

/**
 * A document as a Word file (.docx): the title in the Title style, headings
 * by depth in Heading 1 to 6 (deeper rows keep Heading 6), paragraphs, a
 * task's box as a ballot box before its text, a numbered row's number first, code in a monospace face, a quote
 * indented in italics, a figure as its label. Returns the file's bytes.
 */
export async function toDocx(doc: ExportDocument): Promise<Uint8Array> {
  const children = [new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun(doc.title)] }), ...doc.blocks.flatMap(paragraphs)]
  const file = new Document({
    creator: 'Aleph',
    title: doc.title,
    sections: [{ children }],
  })
  return new Uint8Array(await Packer.toBuffer(file))
}

function paragraphs(b: DocBlock): Paragraph[] {
  switch (b.type) {
    case 'heading':
      return [
        new Paragraph({
          heading: HEADINGS[Math.min(b.level, HEADINGS.length) - 1] ?? HeadingLevel.HEADING_6,
          children: [...number(b.number), ...box(b.task), ...runs(b.runs)],
        }),
      ]
    case 'paragraph':
      return [new Paragraph({ children: [...number(b.number), ...box(b.task), ...runs(b.runs)] })]
    case 'quote':
      return [
        new Paragraph({
          indent: { left: 720 },
          children: [...number(b.number), ...runs(b.runs.map((r) => ({ ...r, marks: [...(r.marks ?? []), 'italic' as const] })))],
        }),
      ]
    case 'code':
      // One paragraph a line, so the lines survive whatever reads the file.
      return [
        ...(b.number === undefined ? [] : [new Paragraph({ children: [new TextRun(b.number)] })]),
        ...b.text.split('\n').map((line) => new Paragraph({ alignment: AlignmentType.LEFT, children: [new TextRun({ text: line, font: MONO })] })),
      ]
    case 'figure':
      return [new Paragraph({ children: [...number(b.number), new TextRun(runOptions({ text: b.label === '' ? b.path : b.label, marks: ['italic'] }))] })]
  }
}

/** A numbered row's number, as text before the row's own: Word's numbering would follow its own rules. */
function number(text: string | undefined): ParagraphChild[] {
  return text === undefined ? [] : [new TextRun(`${text} `)]
}

function box(task: 'open' | 'done' | undefined): ParagraphChild[] {
  return task === undefined ? [] : [new TextRun(task === 'done' ? '☑ ' : '☐ ')]
}

/**
 * A run's options, typed on their own: handed to `TextRun` in a literal, a
 * property's name resolves against `string`'s legacy methods (`bold`).
 */
function runOptions(r: InlineRun): IRunOptions {
  const marks = r.marks ?? []
  return {
    text: r.text,
    bold: marks.includes('bold'),
    italics: marks.includes('italic'),
    strike: marks.includes('strike'),
    ...(marks.includes('underline') || r.href !== undefined ? { underline: {} } : {}),
    ...(marks.includes('highlight') ? { highlight: 'yellow' as const } : {}),
    ...(r.code === true ? { font: MONO } : {}),
  }
}

function runs(list: readonly InlineRun[]): ParagraphChild[] {
  return list
    .filter((r) => r.text !== '')
    .map((r): ParagraphChild => {
      const text = new TextRun(runOptions(r))
      return r.href === undefined ? text : new ExternalHyperlink({ link: r.href, children: [text] })
    })
}
