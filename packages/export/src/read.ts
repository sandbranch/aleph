import type { DocBlock, ExportDocument, ExportNode, ExportRow, Numbered } from './types.js'

/**
 * The one reading of rows as a document, which the document view draws and
 * both writers follow (docs/plans/document-view.md): a row with rows under it
 * is a heading at its depth, 1 for the node's own rows, 2 under them, and so
 * on without end; a row with none is a paragraph. A task keeps its box, a
 * code row, a quote and a figure keep their own block, and a row's note is a
 * paragraph after it. A numbered row keeps its number, and one in an
 * outline's list is an item of it (docs/plans/numbered-rows.md).
 */
export function readDocument(node: ExportNode): ExportDocument {
  const blocks: DocBlock[] = []
  readRows(node.rows, 1, 0, blocks)
  return { title: node.title, blocks }
}

/** `listed` counts the list items above the rows. */
function readRows(rows: readonly ExportRow[], depth: number, listed: number, out: DocBlock[]): void {
  for (const row of rows) {
    out.push({ ...blockOf(row, depth), ...numbered(row, listed) })
    const inside = row.listed === true ? listed + 1 : listed
    if (row.note !== undefined && row.note !== '') out.push({ type: 'paragraph', runs: [{ text: row.note }], ...under(inside) })
    readRows(row.children, depth + 1, inside, out)
  }
}

const under = (listed: number): { under?: number } => (listed === 0 ? {} : { under: listed })

function numbered(row: ExportRow, listed: number): Numbered {
  if (row.number === undefined) return under(listed)
  if (row.listed !== true) return { number: row.number, ...under(listed) }
  return { number: row.number, item: { depth: listed, place: row.number.slice(row.number.lastIndexOf('.') + 1) } }
}

function blockOf(row: ExportRow, depth: number): DocBlock {
  if (row.kind === 'code') {
    const text = row.runs.map((r) => r.text).join('')
    return row.language === undefined ? { type: 'code', text } : { type: 'code', text, language: row.language }
  }
  if (row.kind === 'quote') return { type: 'quote', runs: row.runs }
  if (row.kind === 'figure') return { type: 'figure', label: row.runs.map((r) => r.text).join(''), path: row.path ?? '' }
  const task = row.task === undefined ? {} : { task: row.task }
  return row.children.length > 0 ? { type: 'heading', level: depth, runs: row.runs, ...task } : { type: 'paragraph', runs: row.runs, ...task }
}
