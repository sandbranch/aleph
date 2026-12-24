// Canonical link targets — the guard against a clone of a clone.
//
// A block whose entire content is one `[[id:X][label]]` link is not an
// identity. It is a WRAPPER: a local rendering of X that owns its own
// children, so adding a child under one appearance of X doesn't propagate to
// every appearance. `reifyPlacementToWrapper` mints them, `convertToClone`
// collapses them back.
//
// Nothing may point AT a wrapper. The reason it happens is that mention
// search matches on `blocks.content` through FTS5, and a wrapper's content
// carries the canonical's label verbatim — so `@lara` lists the canonical
// block and every wrapper of it as rows that render identically. Picking the
// wrong one writes a link to a rendering.
//
// Three shapes came out of that, all of them live in ACME.org before this
// module existed: a wrapper of a wrapper (`e4b7a66b` -> `836033f4` ->
// `87ef6c69`, "Bruno Dutra"); a self-link (`aed2287f`, "rafael"); and the
// degenerate case, a two-block cycle with no canonical at either end
// (`aa4c3652` <-> `63743d8c`, both labelled "lara" — the string "lara" exists
// nowhere but inside the two links).
//
// Every write that persists a link target runs it through here first. See
// docs/plans/canonical-link-targets.md.

import type { Database } from 'better-sqlite3'
import { CODE_KIND, present } from '@aleph/shared'
import { labelAsText, parseSolePlacementHeading, walkLink } from '@aleph/org'
import { statement } from '../db/statements.js'

const enc = new TextEncoder()
const dec = new TextDecoder()

const OPEN_BRACKET = 0x5b // '['

/**
 * The uuid a block's content points at when the content is exactly one link
 * and nothing else — i.e. when the block is a wrapper. Trailing prose means
 * the block is content that mentions another block, which is an identity of
 * its own, so that returns null.
 *
 * Both `[[id:…]]` and `[[ref:…]]` count: the second is the heading-level form
 * that persists `is_reference` across an org reload, and a block carrying it
 * is just as much a rendering as one carrying the first.
 */
export function soleLinkTarget(content: string | null | undefined): string | null {
  if (content === null || content === undefined || content === '') return null
  const sole = parseSolePlacementHeading(content)
  return sole === null ? null : sole.uuid
}

/**
 * Follow the wrapper chain from `id` to the first block that is not a
 * wrapper. That block is the identity the caller actually means.
 *
 * Returns `id` unchanged when the chain closes on itself. A cycle has no
 * canonical block to resolve to, and answering with some arbitrary member of
 * the loop would rewrite one broken node into the other half of its own loop.
 * Leaving it alone keeps a damaged node exactly as damaged as it was.
 *
 * A trashed or missing target also ends the walk — the last live block wins.
 */
export function resolveCanonicalTarget(db: Database, id: string): string {
  // A code block's code is no link (C3): it is never a wrapper, whatever it holds.
  const read = statement(
    db,
    `SELECT CASE WHEN kind = '${CODE_KIND}' THEN '' ELSE content END FROM blocks ` +
      'WHERE id = ? AND id NOT IN (SELECT block_id FROM trash)',
    { pluck: true },
  )
  const liveContent = (blockId: string) => read.get(blockId) as string | undefined

  const seen = new Set<string>([id])
  let current = id
  for (;;) {
    const next = soleLinkTarget(liveContent(current))
    if (next === null) return current
    if (seen.has(next)) return id
    if (liveContent(next) === undefined) return current
    seen.add(next)
    current = next
  }
}

/**
 * Rewrite every `[[id:UUID][label]]` in `content` so its target is a
 * canonical block, and degrade a link that resolves back to `selfId` to its
 * plain label — a block cannot link to a rendering of itself, and the label
 * is what the user meant by typing the name in the first place. The label
 * becomes text that reads as the label did (`labelAsText`, backlog #1850).
 *
 * A no-op for content with no link in it, which is nearly all content.
 *
 * Byte-walks with `walkLink` for the same reason `@aleph/org`'s scanners do:
 * the offsets it returns are byte offsets, and the labels in this workspace
 * are not ASCII ("Reunião sobre coisas", "Bruno"). Slicing a JS string at a
 * byte offset would corrupt them.
 *
 * Nested links inside a label are display text, not targets, and are left
 * alone — `walkLink` depth-counts them so the outer link still matches whole.
 */
export function canonicalizeContentLinks(
  db: Database,
  content: string,
  selfId: string,
): string {
  if (!content.includes('[[id:')) return content

  const bytes = enc.encode(content)
  const out: number[] = []
  let i = 0
  let textStart = 0

  while (i < bytes.length) {
    if (bytes[i] === OPEN_BRACKET) {
      const hit = walkLink(bytes, i)
      if (hit !== null) {
        const [idStart, labelStart, labelEnd] = hit
        const uuid = dec.decode(bytes.subarray(idStart, labelStart - 2))
        const label = dec.decode(bytes.subarray(labelStart, labelEnd))
        const target = resolveCanonicalTarget(db, uuid)
        const replacement =
          target === selfId ? labelAsText(label) : `[[id:${target}][${label}]]`
        for (let k = textStart; k < i; k++) out.push(present(bytes[k]))
        for (const b of enc.encode(replacement)) out.push(b)
        i = labelEnd + 2
        textStart = i
        continue
      }
    }
    i += 1
  }

  if (textStart === 0) return content
  for (let k = textStart; k < bytes.length; k++) out.push(present(bytes[k]))
  return dec.decode(new Uint8Array(out))
}
