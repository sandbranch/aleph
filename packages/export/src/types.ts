// What the writers read: a plain tree of rows, free of Aleph's data model, so
// the desktop's reader, X1's export and any later caller hand over the same
// shape. Nothing here knows a block, a placement or a database.

/** An inline mark a run carries. */
export type RunMark = 'bold' | 'italic' | 'underline' | 'strike' | 'highlight'

/** A stretch of a row's text with the same look: marks, inline code, or a link. */
export interface InlineRun {
  text: string
  marks?: readonly RunMark[]
  /** Inline code. */
  code?: boolean
  /** The address a link points to; absent for text. */
  href?: string
}

/** What a row holds besides text: a code block, a quote, a figure. */
export type RowKind = 'code' | 'quote' | 'figure'

/**
 * One row of the tree. A row with rows under it reads as a heading at its
 * depth, a row with none as a paragraph (`readDocument`). A `code` row's text
 * is its one run, as written, over as many lines as it has.
 */
export interface ExportRow {
  runs: readonly InlineRun[]
  kind?: RowKind
  /** A code row's language, when it names one. */
  language?: string
  /** A figure's address, as the row's link holds it. */
  path?: string
  /** A task's box: open or done. */
  task?: 'open' | 'done'
  /** The row's note, one line, read as a paragraph after the row. */
  note?: string
  /** The row's number in a numbered list, as the page shows it: `2.1`. */
  number?: string
  /** The number makes the row a list item (an outline's), where a document's heading carries it in its text. */
  listed?: true
  children: readonly ExportRow[]
}

/** A node as a document: its title, and its rows in order. */
export interface ExportNode {
  title: string
  rows: readonly ExportRow[]
}

/** Where a block stands in a numbered list. */
export interface Numbered {
  /** The number its row shows. */
  number?: string
  /** The row is a list item: `depth` numbered rows stand above it, and `place` is its own in its list. */
  item?: { depth: number; place: string }
  /** The block stands under `under` list items, as their text does: a note, a row no list numbers. */
  under?: number
}

/** One block of the document as written, in reading order. */
export type DocBlock = Numbered &
  (
    | { type: 'heading'; level: number; runs: readonly InlineRun[]; task?: 'open' | 'done' }
    | { type: 'paragraph'; runs: readonly InlineRun[]; task?: 'open' | 'done' }
    | { type: 'code'; text: string; language?: string }
    | { type: 'quote'; runs: readonly InlineRun[] }
    | { type: 'figure'; label: string; path: string }
  )

/** The document a node reads as: the title and its blocks. */
export interface ExportDocument {
  title: string
  blocks: readonly DocBlock[]
}
