// A node's Properties outline (docs/plans/fields-as-rows.md, Part 1): its
// property values written as an outline under it, read here into the shapes
// a load already reads.
//
//   * A film
//   ** Properties                 :KIND: properties, no id
//   *** [[id:…][due]]             one link to its definition, no drawer
//   **** <2026-11-26 Thu>         a value: its node, with its id and times
//   *** director                  a key no definition names, its title
//   **** [[id:…][Lena Varga]]     a value whose node has its home elsewhere
//
// Each value joins its holder's drawer values, `[key, text]`, as a drawer
// line does: the key `prop@<id>` for a property heading that names its
// definition (by its title's one `id:` link, docs/plans/leaner-files.md, or
// by `:PROPERTY:` in older files), else its title as a drawer key. A value heading with an id, or
// with rows under it, is also the value's node: it is read as a value heading
// of FD5 (`:KIND: value`, under the holder), which carries the node's id,
// times, note and rows; its line in the drawer links to it, labelled with
// its `:VALUE_LABEL:` when the value has a label of its own. A bare value line
// or a value heading with no id and nothing under it is its text alone.
// The Properties node and the property headings are no blocks: a heading
// with an `:ID:` is a row, whatever its drawer says.

import { CODE_KIND, FORMULA_KIND, labelOf, newBlockId, present, now } from '@aleph/shared'
import { escapeOrgLabel, flattenOrgLabel, parsePlacementLine } from './links.js'
import { PROPERTIES_KIND, VALUE_HEADING_KIND, type OrgBlock } from './types.js'

/**
 * The key a property heading's values take among its holder's drawer values:
 * its definition's, by `:PROPERTY:` (older files), else by a title that is
 * one `id:` link (docs/plans/leaner-files.md: the label never decides, so a
 * label renamed in Emacs changes nothing); with neither, its title as written,
 * as a drawer line's key is read (`:Energy level:` stays `Energy level`). A
 * key no definition names, which Aleph writes as the title, comes back as it was;
 * one typed by hand resolves as a hand-typed drawer key does.
 */
function keyOf(p: OrgBlock): string | null {
  if (p.propertyOf !== null) return `prop@${p.propertyOf}`
  const title = p.content.trim()
  const link = parsePlacementLine(title)
  if (link !== null && !link.isReference) return `prop@${link.uuid}`
  return title === '' ? null : title
}

/**
 * A bare value line as its holder's drawer would hold it. One link with no
 * label, typed in Emacs (`[[id:X]]`), names its node as a labelled one does,
 * its label empty, which follows the node's name, as a load stores a label
 * that is the name (the user's answer, 2026-11-26).
 */
function valueLine(content: string): string {
  const link = parsePlacementLine(content)
  return link !== null && !link.isReference && link.label === '' ? `[[id:${link.uuid}][]]` : content
}

/**
 * Whether a heading read alone is a Properties node: its marker, and no id of
 * its own, since a heading with an id is a row, whatever its drawer says. It
 * is an outline under the nearest heading above it at a lower level, and a
 * row with none. The read in part (`part.ts`) goes by the same rule.
 */
export function isPropertiesNode(b: OrgBlock): boolean {
  return b.kind === PROPERTIES_KIND && b.id === null
}

/**
 * `blocks` with every Properties outline read into its holder's values. A
 * value's own outline (a node held as a value holds values too) is read by
 * the next pass, once the value stands under its holder. A Properties node
 * with no heading above it is a row.
 */
export function foldPropertiesOutlines(blocks: OrgBlock[]): OrgBlock[] {
  let at = blocks
  for (;;) {
    const pass = foldOnce(at)
    if (pass.folded === 0) return at
    at = pass.out
  }
}

/** A value under a property: a drawer line when it is bare, else a block of its own with its rows. */
function foldValue(holder: OrgBlock, key: string, x: OrgBlock, rows: OrgBlock[], out: OrgBlock[]): void {
  if (x.id === null && rows.length === 0) {
    const line = valueLine(x.content)
    // A bare link, which the drawer form can't tell from a written empty label: kept on the holder (#1830).
    if (line !== x.content) holder.bareValueIds = [...(holder.bareValueIds ?? []), present(parsePlacementLine(x.content)).uuid]
    holder.properties.push([key, line])
    return
  }
  const id = x.id ?? newBlockId(now())
  // The title whole, as a drawer line held the value: a file or web
  // link's address, and a mention beside words, stay in the value's
  // text, which its label alone would lose. Escaped as the writer
  // escapes a label, so one ending in `]` reads back whole. A value that
  // shows the node under a label of its own keeps it on the node's drawer
  // (`:VALUE_LABEL:`, backlog #1862).
  // A formula's or a code block's text is no label: the label that follows it is its name (#1930).
  const label = x.kind === FORMULA_KIND || x.kind === CODE_KIND ? labelOf(x.content, x.kind, flattenOrgLabel) : x.content
  holder.properties.push([key, `[[id:${id}][${escapeOrgLabel(x.valueLabel ?? label)}]]`])
  const shift = x.level - (holder.level + 1)
  // The node's own kind is kept beside the marker: a formula value stays a formula through a load.
  const value: OrgBlock = { ...x, id, kind: VALUE_HEADING_KIND, valueKind: x.kind === VALUE_HEADING_KIND ? null : x.kind, level: holder.level + 1 }
  out.push(value)
  for (const r of rows) out.push({ ...r, level: r.level - shift })
}

function foldOnce(blocks: OrgBlock[]): { out: OrgBlock[]; folded: number } {
  if (!blocks.some(isPropertiesNode)) return { out: blocks, folded: 0 }
  let folded = 0
  const out: OrgBlock[] = []
  /** The blocks written, by level, the last at each: a Properties node's holder is the nearest above it. */
  const above: OrgBlock[] = []
  let i = 0
  while (i < blocks.length) {
    const b = present(blocks[i])
    while (above.length > 0 && present(above[above.length - 1]).level >= b.level) above.pop()
    const holder = above.length > 0 ? present(above[above.length - 1]) : null
    if (!isPropertiesNode(b) || holder === null) {
      out.push(b)
      above.push(b)
      i++
      continue
    }
    folded++
    // The Properties node's subtree: its properties, their values, and the values' rows.
    let end = i + 1
    while (end < blocks.length && present(blocks[end]).level > b.level) end++
    let key: string | null = null
    let j = i + 1
    while (j < end) {
      const x = present(blocks[j])
      if (x.level === b.level + 1) {
        key = keyOf(x)
        j++
        continue
      }
      // A value, with the rows under it.
      let last = j + 1
      while (last < end && present(blocks[last]).level > x.level) last++
      if (key !== null) foldValue(holder, key, x, blocks.slice(j + 1, last), out)
      j = last
    }
    i = end
  }
  return { out, folded }
}
