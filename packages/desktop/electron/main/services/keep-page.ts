// The kept page (docs/plans/keep-page.md): a web page's article as a page of
// its own, tagged #page, its fields Address, Kept, Archived at, Local copy and
// Picture (each found by its role, whatever you name it: CLAUDE.md, rule 12,
// `own-roles.ts`), the copy and the picture each a file chip in its field; its
// rows the article's blocks alone (a heading holds the paragraphs after it).
// It stands in the Library alone: it is its link's, found by its Address
// (`keptPagesOf`), and any link to that address shows it in a portal
// (docs/plans/keep-page.md, The kept page is its link's, your answer of
// 2026-11-17; until then it was placed under the row it was kept from, and
// stayed there whatever was typed around the link). Through Aleph's own
// services, one transaction; the window keeps it as one undo step. What
// reads the web is `../keep-page.ts`.

import { MONTH_NAMES, OWN_FIELDS, type ArticleBlock, type KeptPageRef, type OwnFieldRole, present, nowDate } from '@aleph/shared'
import type { Ctx } from './context.js'
import { createBlock } from './block-edits.js'
import { addTagProperty, getTagSchema } from './tag-schema.js'
import { addOwnTag, ownField } from './own-roles.js'
import { ownFieldId } from './own-role-reads.js'
import { positionAfterLast } from './positions.js'
import { fieldRowId } from './tag-fields.js'
import { addValueBlock } from './value-blocks.js'

/** The page's fields, by their roles. */
const FIELDS: readonly OwnFieldRole[] = [
  'kept-page-address',
  'kept-page-date',
  'kept-page-archived-at',
  'kept-page-copy',
  'kept-page-picture',
]

/** The fields' definitions by role, bound to the kept pages' tag `tag`, made where missing. */
function pageFields(ctx: Ctx, tag: string): Map<OwnFieldRole, string> {
  const bound = new Set(getTagSchema(ctx, tag).map((p) => p.propertyId))
  const out = new Map<OwnFieldRole, string>()
  for (const role of FIELDS) {
    const id = ownField(ctx, role)
    if (!bound.has(id)) addTagProperty(ctx, tag, id)
    out.set(role, id)
  }
  return out
}

const today = () => {
  const d = nowDate()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Today in the words a day's name uses: "17 November 2026". */
const todayInWords = () => {
  const d = nowDate()
  return `${d.getDate()} ${String(MONTH_NAMES[d.getMonth()])} ${d.getFullYear()}`
}

/**
 * The kept pages of `url`, the newest first: the nodes whose Address, the
 * field found by its role, is it, out of the trash. A link's toolbar reads
 * it on a click, so nothing is read per row on screen; the Address field's
 * values are the kept pages', one each.
 */
export function keptPagesOf(ctx: Ctx, url: string): KeptPageRef[] {
  const address = ownFieldId(ctx, 'kept-page-address')
  if (address === null) return []
  return ctx.db
    .prepare(
      `SELECT b.id AS id, b.content AS title FROM block_properties bp
       JOIN block_property_values v ON v.property_id = bp.id
       JOIN blocks b ON b.id = bp.block_id
       LEFT JOIN blocks vb ON vb.id = v.ref_block_id
       WHERE bp.property_id = ? AND COALESCE(NULLIF(v.value, ''), aleph_value_label(vb.content, vb.kind)) = ?
         AND b.id NOT IN (SELECT block_id FROM trash)
       ORDER BY b.created_at DESC, b.id DESC`,
    )
    .all(address, url) as KeptPageRef[]
}

/** An article's text as a heading's label: plain, its brackets kept out of links. */
const plain = (text: string) => text.replace(/\[\[|\]\]/g, '').trim()

export interface KeepInput {
  url: string
  title: string
  /** The article's blocks, or null when the article wasn't asked for or failed. */
  blocks: ArticleBlock[] | null
  /** The local copy's path in the folder (`assets/…`), when one was saved. */
  copy: string | null
  /** The picture of the whole page (`assets/…`, WebP), when one was taken. */
  picture?: string | null
  /** Each archive's address for it. */
  archived: string[]
}

/** Makes the kept page, in the Library, in one transaction: its id and its title. */
export function makeKeptPage(ctx: Ctx, input: KeepInput): { pageId: string; title: string } {
  const { db } = ctx
  return db.transaction(() => {
    // Today's version beside one kept before carries its date, so the
    // Library and the pickers tell them apart (your answer, 2026-11-17).
    const named = plain(input.title) || input.url
    const title = keptPagesOf(ctx, input.url).length > 0 ? `${named} (${todayInWords()})` : named
    // In the Library, as every tagged page files there.
    const page = createBlock(ctx, title, null, null, 'a0').block.id
    const fields = pageFields(ctx, addOwnTag(ctx, page, 'kept-pages'))
    // Each value with its own block, as the field's editor makes it, so the page's fields show it at once.
    const value = (role: OwnFieldRole, text: string) => {
      const def = present(fields.get(role))
      addValueBlock(ctx, { id: fieldRowId(page, def), blockId: page, propertyId: def }, text, OWN_FIELDS[role].type)
    }
    value('kept-page-address', input.url)
    value('kept-page-date', today())
    for (const at of input.archived) if (at.trim() !== '') value('kept-page-archived-at', at)
    // The copy and the picture in their own fields, each a file chip named by
    // the page (your word, 2026-11-17): the rows are the article alone. The
    // picture's figure starts closed, as every file chip's does.
    if (input.copy !== null) value('kept-page-copy', `[[file:${input.copy}][${title}]]`)
    if (input.picture != null) value('kept-page-picture', `[[file:${input.picture}][${title}]]`)
    // The article: a heading holds what follows it, up to one of its level or higher.
    const stack: Array<{ level: number; id: string }> = []
    for (const block of input.blocks ?? []) {
      if (block.level > 0) while (stack.length > 0 && present(stack[stack.length - 1]).level >= block.level) stack.pop()
      const parent = stack[stack.length - 1]?.id ?? page
      const id = createBlock(ctx, plain(block.text), null, parent, positionAfterLast(db, parent)).block.id
      if (block.level > 0) stack.push({ level: block.level, id })
    }
    return { pageId: page, title }
  })()
}
