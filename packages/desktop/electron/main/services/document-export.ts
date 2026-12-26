// A node's rows as the plain tree the export package writes (docs/plans/
// document-view.md, parts 3 and 4): its rows in the view's order and
// sort, a clone as its node's text with its rows, a search node's results as
// the view reads them (one paragraph a result, a group's head over the
// results it heads). The reading itself, headings by depth and paragraphs,
// and the files are the export package's.

import { toDocx, toMarkdown, readDocument, type ExportNode, type ExportRow, type InlineRun, type RunMark } from '@aleph/export'
import {
  blockTitleText,
  hasFigure,
  linkPieces,
  headerLanguage,
  inlineFormulaText,
  CODE_KIND,
  FORMULA_KIND,
  QUOTE_KIND,
  numberRule,
  viewLayout,
  type Block,
  type BlockWithPlacement,
  type LinkPiece,
  type NumberRule,
} from '@aleph/shared'
import { getBlock } from './block-reads.js'
import { getChildren } from './child-rows.js'
import { getSearchQuery } from './search-queries.js'
import { readSearchResults } from './search.js'
import { getBlockView } from './views.js'
import type { Ctx } from './context.js'

/** The formats a node exports to. */
export type ExportFormat = 'markdown' | 'word'

/** How deep a tree is read: a clone of a row under itself would run without end. */
const MAX_DEPTH = 40

export interface ExportedFile {
  /** The name the file is offered under, with its extension. */
  fileName: string
  bytes: Uint8Array | string
}

/** The node as an export node: its title and every row under it. */
export async function readExportNode(ctx: Ctx, blockId: string): Promise<ExportNode> {
  const read = getBlock(ctx, blockId)
  const view = getBlockView(ctx.db, blockId)
  const block = view === null ? read : { ...read, view }
  const list = listUnder(block, null, null)
  const rows = block.kind === 'search' ? await searchRows(ctx, blockId, list) : rowsOf(ctx, getChildren(ctx, blockId), list, [blockId])
  return { title: blockTitleText(block), rows }
}

/** A node written as a file of `format`, held in memory. */
export async function exportNode(ctx: Ctx, blockId: string, format: ExportFormat): Promise<ExportedFile> {
  const node = await readExportNode(ctx, blockId)
  const doc = readDocument(node)
  const base = fileSafe(node.title)
  return format === 'markdown' ? { fileName: `${base}.md`, bytes: toMarkdown(doc) } : { fileName: `${base}.docx`, bytes: await toDocx(doc) }
}

/** A title as a file's name: no character a file system refuses, never empty. */
export function fileSafe(title: string): string {
  const name = title
    .replace(/[\\/:*?"<>|]|\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
    .trim()
  return name === '' ? 'Untitled' : name
}

/** A search node's results as the document view reads them: a head for each group, a paragraph for each result, its rows left closed. */
async function searchRows(ctx: Ctx, blockId: string, list: ExportList): Promise<ExportRow[]> {
  const query = getSearchQuery(ctx, blockId)
  if (query === null) return []
  const results = await readSearchResults(ctx, blockId, query)
  const out: ExportRow[] = []
  let rows = out
  let place = 0
  for (const result of results) {
    const group = result.view?.group
    const headed = group != null && (result.view?.headed === true || rows === out)
    if (group == null) {
      rows = out
    } else if (headed) {
      const under: ExportRow[] = []
      out.push({ runs: [{ text: group.label }], children: under })
      rows = under
      place = 0
    }
    rows.push({ ...rowOf(ctx, result, { list, path: [], kids: [] }), ...numberOf(list, ++place) })
  }
  return out
}

/** A node's rows as they are listed: their numbering (docs/plans/numbered-rows.md) and the document they stand in. */
interface ExportList {
  rule: NumberRule | null
  /** The number of the row the list is under, which its rows carry on from. */
  under: string | null
  document: { search: boolean } | null
}

/** The list of the rows under `block`, itself listed in `above` under the number `number`. */
function listUnder(block: Pick<Block, 'kind' | 'view'>, above: ExportList | null, number: string | null): ExportList {
  const document = viewLayout(block.view) === 'document' ? { search: block.kind === 'search' } : (above?.document ?? null)
  const rule = numberRule(block, document)
  return { rule, under: rule?.inherit === true ? number : null, document }
}

/** The row's number at `place` in `list`, when the list shows one. */
function numberOf(list: ExportList, place: number): Pick<ExportRow, 'number' | 'listed'> {
  const { rule, under } = list
  if (rule === null || (under === null && !rule.own)) return {}
  return { number: under === null ? String(place) : `${under}.${place}`, ...(rule.headings ? {} : { listed: true as const }) }
}

/**
 * The rows of a list. A list that numbers its rows is written in the order it
 * shows them, each group under its head, its count again from 1; a document
 * numbers its headings alone.
 */
function rowsOf(ctx: Ctx, items: readonly BlockWithPlacement[], list: ExportList, path: readonly string[]): ExportRow[] {
  const numbers = list.rule !== null && (list.under !== null || list.rule.own)
  const shown = numbers ? [...items].sort((a, b) => (a.view?.rank ?? 0) - (b.view?.rank ?? 0)) : items
  const rows: ExportRow[] = []
  let place = 0
  for (const item of shown) {
    const group = item.view?.group
    if (numbers && group != null && item.view?.headed === true) {
      rows.push({ runs: [{ text: group.label, marks: ['bold'] }], children: [] })
      place = 0
    }
    const own = [...path, item.block.id]
    const canOpen = own.length <= MAX_DEPTH && !path.includes(item.block.id) && item.block.kind !== 'search'
    const kids = canOpen ? getChildren(ctx, item.block.id) : []
    const counted = list.rule?.headings !== true || kids.length > 0
    rows.push(rowOf(ctx, item, { list, path: own, kids }, counted ? ++place : null))
  }
  return rows
}

/** A row and, under it, `kids`; `place` is its place in a numbered list, null for a row that takes no number. */
function rowOf(
  ctx: Ctx,
  item: BlockWithPlacement,
  at: { list: ExportList; path: readonly string[]; kids: readonly BlockWithPlacement[] },
  place: number | null = null,
): ExportRow {
  const { block } = item
  const { list, path, kids } = at
  const number = place === null ? {} : numberOf(list, place)
  const children = kids.length === 0 ? [] : rowsOf(ctx, kids, listUnder(block, list, number.number ?? null), path)
  const base: Pick<ExportRow, 'children'> & Partial<ExportRow> = {
    children,
    ...number,
    ...(block.task === undefined ? {} : { task: block.task === 'done' ? ('done' as const) : ('open' as const) }),
    ...(block.note === undefined || block.note === '' ? {} : { note: block.note }),
  }
  if (block.kind === CODE_KIND) {
    const language = headerLanguage(block.codeHeader)
    return { ...base, runs: [{ text: block.content }], kind: 'code', ...(language === null ? {} : { language }) }
  }
  if (block.kind === QUOTE_KIND) return { ...base, runs: runsOf(block.content), kind: 'quote' }
  if (block.kind === FORMULA_KIND) return { ...base, runs: [{ text: blockTitleText(block) }] }
  const pieces = linkPieces(block.content)
  const only = pieces.length === 1 ? pieces[0] : undefined
  if (only?.kind === 'file' && hasFigure(only.path)) return { ...base, runs: [{ text: only.label }], kind: 'figure', path: only.path }
  return { ...base, runs: runsOf(block.content) }
}

/** A row's text as runs: its marks, its inline code, and its links by label, a web link with its address. */
function runsOf(content: string): InlineRun[] {
  return linkPieces(content).map((piece) => run(piece))
}

function run(piece: LinkPiece): InlineRun {
  const marks: RunMark[] = piece.em
  const withMarks = marks.length === 0 ? {} : { marks }
  switch (piece.kind) {
    case 'text':
      return { text: piece.text, ...withMarks }
    case 'code':
      return { text: piece.text, code: true, ...withMarks }
    case 'web':
      return { text: piece.label, href: piece.href, ...withMarks }
    case 'formula':
      return { text: inlineFormulaText(piece.body), ...withMarks }
    case 'link':
    case 'file':
      return { text: piece.label, ...withMarks }
  }
}
