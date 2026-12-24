// Linking a mention: a node made from an @-mention, and an unlinked mention
// of a node made a link where its name stands as a whole word
// (docs/plans/split-blocks.md, seam 4).

import { pluckGet, rawAll } from './sql-rows.js'
import { newBlockId, formatOrgLink, blankLinkSpans, searchWords, wordsAt, type BlockWithPlacement, type Block, present, now as clockNow } from '@aleph/shared'
import { nodeNames } from './node-names.js'
import { AppError, blockOfColumns, type Ctx } from './context.js'
import { resolveCanonicalTarget } from './canonical.js'
import { fileInLibrary } from './library-filing.js'

/**
 * A node made from an @-mention ("Create …"): a link target with no place of
 * its own, filed in the Library, where the rule keeps it while something
 * links to it (./library-filing.ts).
 */
export function createLinkTarget(ctx: Ctx, content: string): BlockWithPlacement {
  const { db } = ctx
  const now = clockNow()
  const id = newBlockId(now)
  db.prepare('INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)').run(id, content, now, now)
  const placement = fileInLibrary(db, id)
  ctx.requestOrgSync()
  return {
    block: { id, content, type: null, kind: null, createdAt: now, updatedAt: now },
    placement,
    placementCount: 1,
    propValueRefCount: 0,
    referenceCount: 1,
    tags: [],
    ancestors: [],
  }
}

/**
 * Link the first whole-word, case-insensitive occurrence of any of the
 * target's names in `sourceBlockId`'s content: its text, or one of its
 * other names (docs/plans/other-names.md), the longer where two start at one
 * place. The link is labelled with the words as written. Spans inside a
 * link or an address (`linkSpans`) are skipped, so the operation is
 * idempotent against repeat clicks and never breaks an address. Returns the updated block.
 */
export function linkUnlinkedMention(ctx: Ctx, sourceBlockId: string, targetBlockId: string): Block {
  const { db } = ctx
  const now = clockNow()

  const content = pluckGet<string>(db, 'SELECT content FROM blocks WHERE id = ?', sourceBlockId)
  if (content === undefined) {
    throw AppError.notFound(sourceBlockId)
  }

  // The reference section lists a rendering per row, so the id arriving here
  // can be a wrapper. Link the identity behind it.
  const target = resolveCanonicalTarget(db, targetBlockId)
  if (target === sourceBlockId) {
    throw AppError.invalidInput('a block cannot link to itself')
  }

  let first: { start: number; end: number } | null = null
  for (const name of nodeNames(db, target)) {
    const at = findFirstWholeWord(content, name)
    if (at === null) continue
    if (first === null || at.start < first.start || (at.start === first.start && at.end > first.end)) first = at
  }
  if (first === null) {
    throw AppError.invalidInput('no unlinked mention found in source block')
  }
  const newContent = spliceLink(content, first, target)

  db.prepare('UPDATE blocks SET content = ?, updated_at = ? WHERE id = ?').run(newContent, now, sourceBlockId)

  const row = rawAll(db, 'SELECT id, content, type, created_at, updated_at, kind FROM blocks WHERE id = ?', sourceBlockId)[0]
  if (row === undefined) {
    throw AppError.notFound(sourceBlockId)
  }
  const block = blockOfColumns(row)

  ctx.requestOrgSync()
  return block
}

/**
 * Find the first run of words that are the label's (`findFirstWholeWord`) and
 * replace it with `[[id:<targetId>][<matched>]]`, the words as written, so
 * the visible text doesn't shift. Returns null if no unlinked occurrence exists.
 */
export function spliceFirstWholeWord(content: string, label: string, targetId: string): string | null {
  const at = findFirstWholeWord(content, label)
  return at === null ? null : spliceLink(content, at, targetId)
}

/** `content` with the span `at` made a link to `targetId`, labelled as written. */
function spliceLink(content: string, at: { start: number; end: number }, targetId: string): string {
  return `${content.slice(0, at.start)}${formatOrgLink(targetId, content.slice(at.start, at.end))}${content.slice(at.end)}`
}

/**
 * Where `spliceFirstWholeWord` would link `label` in `content`, or null: the
 * first run of words that are the label's, in order, as the search rule cuts
 * them (`wordsAt`: case, accents and the marks between words off), outside
 * every link and address. It is the rule "Unlinked mentions" lists a row by
 * (`namesOutsideLinks`), so a row listed under a name can always be linked:
 * "Acme - Website" is listed under "Acme Website", and links as a whole.
 */
function findFirstWholeWord(content: string, label: string): { start: number; end: number } | null {
  const typed = searchWords(label)
  if (typed.length === 0) return null
  const words = wordsAt(blankLinkSpans(content))
  for (let i = 0; i + typed.length <= words.length; i++) {
    if (!typed.every((t, k) => words[i + k]?.word === t)) continue
    return { start: present(words[i]).start, end: present(words[i + typed.length - 1]).end }
  }
  return null
}
