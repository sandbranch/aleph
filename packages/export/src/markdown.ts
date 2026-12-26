import type { DocBlock, ExportDocument, InlineRun, RunMark } from './types.js'

/** Markdown has six heading levels; the title takes the first, so the rows' depth 1 is `##` and depth 5 and deeper `######`. */
const MAX_HEADING = 6

/**
 * A document as Markdown: the title as `#`, `#` headings by depth, paragraphs,
 * `- [ ]` tasks, fenced code, `>` quotes. A figure is an image link to the
 * address its row holds; no file is copied. Blocks are separated by a blank line.
 *
 * A numbered outline is an ordered list, its items on lines of their own and
 * what stands under one indented to its text; a numbered document's headings
 * carry their numbers in their text (docs/plans/numbered-rows.md).
 */
export function toMarkdown(doc: ExportDocument): string {
  let out = `# ${inline([{ text: doc.title }])}`
  /** The columns each depth of list item indents what stands under it. */
  const widths: number[] = []
  let item = false
  for (const b of doc.blocks) {
    const tight = item && b.item !== undefined
    out += `${tight ? '\n' : '\n\n'}${placed(b, widths)}`
    item = b.item !== undefined
  }
  return `${out}\n`
}

/** A block where it stands: a list item behind its marker, or indented under the items above it. */
function placed(b: DocBlock, widths: number[]): string {
  const depth = b.item?.depth ?? b.under ?? 0
  const pad = ' '.repeat(widths.slice(0, depth).reduce((sum, width) => sum + width, 0))
  if (b.item === undefined) return indented(block(b), pad, pad)
  const marker = `${b.item.place}. `
  widths.length = depth
  widths.push(marker.length)
  return indented(itemText(b), `${pad}${marker}`, `${pad}${' '.repeat(marker.length)}`)
}

/** A list item's own text: a heading or a paragraph without its marks, a task's box first. */
function itemText(b: DocBlock): string {
  if (b.type === 'heading' || b.type === 'paragraph') return `${box(b.task)}${inline(b.runs)}`
  return block(unnumbered(b))
}

function indented(text: string, first: string, rest: string): string {
  return text
    .split('\n')
    .map((line, i) => (i === 0 ? `${first}${line}` : line === '' ? '' : `${rest}${line}`))
    .join('\n')
}

/** The block without its number, for a list item, whose marker stands for it. */
function unnumbered(b: DocBlock): DocBlock {
  const { number: _number, ...rest } = b
  return rest
}

/** A number before a block's text; a code block and a figure take it on a line of its own. */
const numberLead = (number: string | undefined): string => (number === undefined ? '' : `${number} `)

function block(b: DocBlock): string {
  if ((b.type === 'code' || b.type === 'figure') && b.number !== undefined) return `${b.number}\n\n${block(unnumbered(b))}`
  switch (b.type) {
    case 'heading':
      return `${'#'.repeat(Math.min(b.level + 1, MAX_HEADING))} ${numberLead(b.number)}${box(b.task)}${inline(b.runs)}`
    case 'paragraph':
      if (b.number !== undefined) return `${numberLead(b.number)}${box(b.task)}${inline(b.runs)}`
      return b.task === undefined ? atLineStart(inline(b.runs)) : `- ${box(b.task)}${inline(b.runs)}`
    case 'quote':
      return `${numberLead(b.number)}${inline(b.runs)}`
        .split('\n')
        .map((line) => `> ${line}`.trimEnd())
        .join('\n')
    case 'code': {
      const fence = '`'.repeat(Math.max(3, longestRun(b.text, '`') + 1))
      return `${fence}${b.language ?? ''}\n${b.text}\n${fence}`
    }
    case 'figure':
      return `![${escapeText(b.label)}](${b.path.replace(/ /g, '%20').replace(/\)/g, '%29')})`
  }
}

const box = (task: 'open' | 'done' | undefined): string => (task === undefined ? '' : task === 'done' ? '[x] ' : '[ ] ')

function longestRun(text: string, char: string): number {
  let best = 0
  let run = 0
  for (const c of text) {
    run = c === char ? run + 1 : 0
    best = Math.max(best, run)
  }
  return best
}

/** A paragraph whose first characters Markdown would read as structure gets a backslash before them. */
function atLineStart(text: string): string {
  return text.replace(/^(\s*)([#>+-])(\s|$)/, '$1\\$2$3').replace(/^(\s*\d+)([.)])(\s|$)/, '$1\\$2$3')
}

function escapeText(text: string): string {
  return text.replace(/[\\`*_[\]<>~|]/g, '\\$&')
}

const WRAP: Record<RunMark, [string, string]> = {
  bold: ['**', '**'],
  italic: ['*', '*'],
  strike: ['~~', '~~'],
  underline: ['<u>', '</u>'],
  highlight: ['<mark>', '</mark>'],
}

function inline(runs: readonly InlineRun[]): string {
  return runs.map(run).join('')
}

function run(r: InlineRun): string {
  if (r.text === '') return ''
  // A mark's delimiters hug the text: the spaces around stay outside them.
  const lead = /^\s*/.exec(r.text)?.[0] ?? ''
  const trail = r.text.trim() === '' ? '' : (/\s*$/.exec(r.text)?.[0] ?? '')
  const text = r.text.slice(lead.length, r.text.length - trail.length)
  if (text === '') return r.text
  let wrapped: string
  if (r.code === true) {
    const ticks = '`'.repeat(longestRun(text, '`') + 1)
    wrapped = `${ticks}${text.startsWith('`') || text.endsWith('`') ? ` ${text} ` : text}${ticks}`
  } else wrapped = escapeText(text)
  for (const mark of r.marks ?? []) wrapped = `${WRAP[mark][0]}${wrapped}${WRAP[mark][1]}`
  if (r.href !== undefined) wrapped = `[${wrapped}](${r.href.replace(/ /g, '%20').replace(/\)/g, '%29')})`
  return `${lead}${wrapped}${trail}`
}
