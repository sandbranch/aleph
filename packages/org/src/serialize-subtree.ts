// Rows as the file would write them, for a copy to the clipboard
// (docs/plans/rows-on-the-clipboard.md), moved out of serialize.ts as they were.

import { outlineAsLines, renderBlock, renderLinkLine, starsFor } from './serialize.js'
import type { SerializeData } from './serialize-types.js'

/** A copied row at the top of a subtree (docs/plans/rows-on-the-clipboard.md). */
export interface SubtreeRoot {
  blockId: string
  /** The parent it was copied under: a placement line's scheme reads it. */
  parentId: string
  /** Written as a placement line, a clone of its node, with nothing under it. */
  asLink: boolean
}

export interface SubtreeOptions {
  /** With drawers (Aleph's own flavour), or without (the plain one, for other apps). */
  drawers: boolean
  /** Whether a child goes in as a placement line: its node lives elsewhere too. */
  childAsLink: (blockId: string, parentId: string) => boolean
  /** Filled with each heading's block and parent, in the order written. */
  headings?: Array<{ blockId: string; parentId: string }>
  /** The roots' level; 1 unless the caller wrote a heading above them. */
  level?: number
}

/**
 * Rows as the file would write them, the roots at level 1: a block in full,
 * its children under it, and a clone as a bare placement line. The rules of
 * the walk are the caller's (`childAsLink`): unlike `serialize`, nothing here
 * knows anchors, Tags, Properties or the calendar, which a copy never takes.
 */
export function serializeSubtree(data: SerializeData, roots: SubtreeRoot[], options: SubtreeOptions): string {
  const out: string[] = []
  const path = new Set<string>()
  const walk = (blockId: string, parentId: string, level: number, asLink: boolean): void => {
    options.headings?.push({ blockId, parentId })
    out.push(starsFor(level))
    if (asLink) {
      out.push(renderLinkLine(blockId, parentId, data))
      return
    }
    out.push(renderBlock(blockId, data, options.drawers))
    // Its values as Aleph reads them back; the plain flavour, for other
    // apps, writes none, as it writes no drawer.
    if (options.drawers) out.push(outlineAsLines(data, blockId, level))
    path.add(blockId)
    for (const child of data.children.get(blockId) ?? []) {
      // A child that is one of its own ancestors can only be a link: in full
      // it would be written for ever.
      walk(child, blockId, level + 1, path.has(child) || options.childAsLink(child, blockId))
    }
    path.delete(blockId)
  }
  for (const root of roots) walk(root.blockId, root.parentId, options.level ?? 1, root.asLink)
  return out.join('')
}
