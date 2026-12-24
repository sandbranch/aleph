// A heading's line after its stars, as the writer writes it and a load
// reads it (`serialize.ts`, `parse.ts`): its task keyword, its text on one
// line, and its tags after exactly two spaces. A text the line can't hold
// as it is (its first spaces, a leading keyword, a closing colon run) reads
// back otherwise: `headingAsLoaded` says how, for a copy made at the key
// (docs/plans/every-paste-at-the-key.md).

import type { TaskState } from '@aleph/shared'
import { parseHeadingTags } from './heading-tags.js'
import { parseSolePlacementHeading } from './links.js'
import { parseTaskKeyword, taskKeywordPrefix } from './task-keyword.js'

/** The line after the stars, as the writer writes it, without its line break. */
export function headingLine(text: string, task: TaskState | null | undefined, tags: readonly string[] | undefined): string {
  // EXACTLY two spaces before the tags; the reader takes any number, as Org
  // does. The single space after the stars is unconditional: empty content
  // emits a trailing space.
  const tagSuffix = tags !== undefined && tags.length > 0 ? `  :${tags.join(':')}:` : ''
  // A load drops the spaces that start a line's text, so the writer drops
  // them too: a row's text starting with a space (a split at a space leaves
  // one) is the same row in the file as it is after a load (#1690). After a
  // task keyword they stay, as the reader keeps them there. The spaces that
  // end it go too, wherever it stands: no text ends in one (#1739).
  const prefix = taskKeywordPrefix(task)
  const ended = text.trimEnd()
  return ` ${prefix}${prefix === '' ? ended.trimStart() : ended}${tagSuffix}`
}

/** The text, keyword and tags a load reads from the line after a heading's stars. */
export function readHeadingLine(afterStars: string): { content: string; task: TaskState | null; tags: string[] } {
  // The tags come off before the space after the stars does: on a heading
  // with no text (`***   :tag:`, a tagged code block's), that space is the
  // first of the two before the tags.
  const { content: tagless, tags } = parseHeadingTags(afterStars)
  // The task keyword comes first on the heading, before its text (O8). It is
  // read before the text's end is trimmed: a keyword and its space alone are an empty task.
  const { task, content } = parseTaskKeyword(tagless.replace(/^\s+/u, ''))
  // The text ends at its last character, as Org reads a title and as a save
  // stores it (`updateBlock`): Emacs puts a heading's tags at a column with
  // spaces whenever it touches the heading (#1739). A heading that is one
  // link loses the spaces before it too, which a keyword leaves.
  const text = content.trimEnd()
  return { content: parseSolePlacementHeading(text) !== null ? text.trim() : text, task, tags }
}

/** A row's text, box and tags as a load of the line the writer writes for them reads them back. */
export function headingAsLoaded(content: string, task: TaskState | null, tags: readonly string[]): { content: string; task: TaskState | null; tags: string[] } {
  return readHeadingLine(headingLine(content.replaceAll('\n', ' '), task, tags))
}
