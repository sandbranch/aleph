// A copy of rows: the selection as the clipboard's flavours
// (docs/plans/rows-on-the-clipboard.md, §2 and §3).
//
// The rows travel as the org file would write them. A row that shows as a
// clone goes in as its placement line; any other row in full, with its
// subtree. Inside a row copied in full, a node that also lives elsewhere (a
// tagged node, which the Library files, or a node placed twice) goes in as a
// placement line, so a paste keeps it the same node; the rest is copied.

import { hostTimeZone, newBlockId, present, now } from '@aleph/shared'
import {
  CODE_KIND,
  CONTAINER_KINDS,
  DAYS_BLOCK_ID,
  FAVORITES_BLOCK_ID,
  LIBRARY_BLOCK_ID,
  PROPERTIES_BLOCK_ID,
  ROWS_CLIPBOARD_VERSION,
  TAGS_BLOCK_ID,
  calendarLabel,
  formatOrgLink,
  labelOf,
  readWebLinkAt,
  LinkScan,
  type ClipboardSourceRow,
  type CopiedRows,
  type CopyRowsRequest,
  type RowsClipboardPayload,
} from '@aleph/shared'
import {
  ANCHOR_IDS,
  flattenOrgLabel,
  serializeSubtree,
  type SerializeData,
  type SubtreeRoot,
} from '@aleph/org'
import type { Database } from 'better-sqlite3'
import { SerializeModel } from '../org-sync/serialize-data.js'
import { type Ctx } from './context.js'
import { isClonePlacement } from './complete-rows.js'

const ANCHORS = new Set<string>(ANCHOR_IDS)

/** One copied row: written in full or as a link, or a calendar day written as its date link. */
type CopiedRoot =
  | { kind: 'subtree'; root: SubtreeRoot; placementId: string | null }
  | { kind: 'day'; dayId: string; label: string; placementId: string }

interface PlacementFacts {
  block_id: string
  parent_id: string | null
}

/** The rows as Aleph's flavour, the plain flavour and HTML. */
export function copyRows(ctx: Ctx, request: CopyRowsRequest): CopiedRows {
  const copied = request.rows.map(row => copiedRoot(ctx, row, false)).filter((r): r is CopiedRoot => r !== null)
  return flavours(ctx, copied, request.mode)
}

/**
 * Duplicate's text for one run of sibling rows: the rows in full, a clone row
 * included, since a node sits under a parent once.
 */
export function duplicateText(ctx: Ctx, rows: ClipboardSourceRow[]): RowsClipboardPayload {
  const copied = rows.map(row => copiedRoot(ctx, row, true)).filter((r): r is CopiedRoot => r !== null)
  return flavours(ctx, copied, 'copy').payload
}

/**
 * A node with no place of its own as a copy writes it whole, with its drawer
 * and its rows: what a paste copies when a row it makes holds the node as a
 * value (backlog #1481).
 */
export function nodeText(ctx: Ctx, blockId: string): string {
  const childAsLink = livesElsewhere(ctx.db)
  const data = { ...SerializeModel.loadRows(ctx.db, [{ id: blockId, whole: true }], childAsLink).data, zone: hostTimeZone() }
  return serializeSubtree(data, [{ blockId, parentId: '', asLink: false }], { drawers: true, childAsLink })
}

/** What a selected row copies as, or null for a row that doesn't copy. */
function copiedRoot(ctx: Ctx, row: ClipboardSourceRow, whole: boolean): CopiedRoot | null {
  const { db } = ctx
  if (ANCHORS.has(row.blockId) || isSchemaRow(db, row.blockId)) return null
  // A References entry or a search result stands for its node: a clone.
  if (row.listed === true || row.placementId === null) {
    if (whole || !blockLive(db, row.blockId)) return null
    return { kind: 'subtree', root: { blockId: row.blockId, parentId: '', asLink: true }, placementId: null }
  }
  const p = db.prepare('SELECT block_id, parent_id FROM placements WHERE id = ?').get(row.placementId) as
    | PlacementFacts
    | undefined
  if (p === undefined || p.parent_id === null) return null
  const depth = calendarDepth(db, row.blockId)
  if (depth === 1 || depth === 2) return null
  if (depth === 3) {
    if (whole) return null
    return { kind: 'day', dayId: row.blockId, label: dayLabel(db, row.blockId), placementId: row.placementId }
  }
  // A Library entry is the node's filing: what it stands for is the node.
  const asLink = !whole && (p.parent_id === LIBRARY_BLOCK_ID || isClonePlacement(ctx, row.placementId))
  return { kind: 'subtree', root: { blockId: row.blockId, parentId: p.parent_id, asLink }, placementId: row.placementId }
}

function flavours(ctx: Ctx, copied: CopiedRoot[], mode: 'copy' | 'cut'): CopiedRows {
  const { db } = ctx
  const elsewhere = livesElsewhere(db)
  const childAsLink = (blockId: string, parentId: string) => elsewhere(blockId, parentId)
  // The copied rows alone, read from the index (EA12b), their times in the
  // Mac's zone: the clipboard is this Mac's (docs/plans/home-time-zone.md).
  const data = {
    ...SerializeModel.loadRows(
      db,
      copied.map(c => (c.kind === 'day' ? { id: c.dayId, whole: true } : { id: c.root.blockId, whole: !c.root.asLink })),
      childAsLink,
    ).data,
    zone: hostTimeZone(),
  }
  const placementOf = db.prepare('SELECT id FROM placements WHERE block_id = ? AND parent_id = ?').pluck()

  const org: string[] = []
  const plain: string[] = []
  const html: string[] = []
  const placements: Array<string | null> = []
  const rows: RowsClipboardPayload['rows'] = []
  for (const c of copied) {
    if (c.kind === 'day') {
      // A day copies as a row holding its date link, the shape a load gives
      // a day's clone, with its rows under it.
      const link = formatOrgLink(c.dayId, c.label)
      org.push(`* ${link}\n:PROPERTIES:\n:ID: ${newBlockId(now())}\n:END:\n`)
      plain.push(`* ${link}\n`)
      placements.push(null)
      rows.push({ placementId: c.placementId, blockId: c.dayId, clone: false })
      const children = (data.children.get(c.dayId) ?? []).map(id => ({
        blockId: id,
        parentId: c.dayId,
        asLink: childAsLink(id, c.dayId),
      }))
      const headings: Array<{ blockId: string; parentId: string }> = []
      org.push(serializeSubtree(data, children, { drawers: true, childAsLink, headings, level: 2 }))
      plain.push(serializeSubtree(data, children, { drawers: false, childAsLink, level: 2 }))
      for (const h of headings) placements.push((placementOf.get(h.blockId, h.parentId) as string | undefined) ?? null)
      html.push(`<li>${escapeHtml(c.label)}${listHtml(data, children, childAsLink)}</li>`)
      continue
    }
    const headings: Array<{ blockId: string; parentId: string }> = []
    org.push(serializeSubtree(data, [c.root], { drawers: true, childAsLink, headings }))
    plain.push(serializeSubtree(data, [c.root], { drawers: false, childAsLink }))
    headings.forEach((h, i) => {
      if (i === 0) placements.push(c.placementId)
      else placements.push((placementOf.get(h.blockId, h.parentId) as string | undefined) ?? null)
    })
    rows.push({ placementId: c.placementId, blockId: c.root.blockId, clone: c.root.asLink })
    html.push(itemHtml(data, c.root.blockId, c.root.asLink, childAsLink, new Set()))
  }

  const payload: RowsClipboardPayload = {
    version: ROWS_CLIPBOARD_VERSION,
    workspace: ctx.workspace ?? '',
    mode,
    org: org.join(''),
    rows,
    placements,
  }
  return {
    payload,
    plain: plain.join(''),
    html: html.length === 0 ? '' : `<meta charset="utf-8"><ul>${html.join('')}</ul>`,
    count: rows.length,
  }
}

/**
 * Whether a node lives somewhere besides under `parentId`: a placement under
 * any other live parent, the Library included (it files every tagged node).
 * A pin is a bookmark, not a place.
 */
function livesElsewhere(db: Database): (blockId: string, parentId: string) => boolean {
  const others = db
    .prepare(
      `SELECT COUNT(*) FROM placements
        WHERE block_id = ? AND parent_id IS NOT ? AND parent_id IS NOT ?
          AND parent_id NOT IN (SELECT block_id FROM trash)`,
    )
    .pluck()
  return (blockId, parentId) => Number(others.get(blockId, parentId, FAVORITES_BLOCK_ID) ?? 0) > 0
}

function blockLive(db: Database, blockId: string): boolean {
  return (
    db.prepare('SELECT 1 FROM blocks WHERE id = ? AND id NOT IN (SELECT block_id FROM trash)').get(blockId) !==
    undefined
  )
}

/** A tag, a definition, or a tag's Fields, Template or Options container: schema, which no copy takes. */
function isSchemaRow(db: Database, blockId: string): boolean {
  const row = db
    .prepare(
      `SELECT b.kind,
              EXISTS (SELECT 1 FROM property_definitions d WHERE d.id = b.id) AS def,
              EXISTS (SELECT 1 FROM placements p WHERE p.block_id = b.id AND p.parent_id IN (?, ?)) AS anchored
         FROM blocks b WHERE b.id = ?`,
    )
    .get(TAGS_BLOCK_ID, PROPERTIES_BLOCK_ID, blockId) as { kind: string | null; def: number; anchored: number } | undefined
  if (row === undefined) return true
  return row.def === 1 || row.anchored === 1 || (CONTAINER_KINDS as readonly string[]).includes(row.kind ?? '')
}

/** 1 for a year, 2 for a month, 3 for a day; null outside the calendar. */
export function calendarDepth(db: Database, blockId: string): number | null {
  const parentsOf = db.prepare('SELECT parent_id FROM placements WHERE block_id = ? AND parent_id IS NOT NULL').pluck()
  let frontier = [blockId]
  for (let depth = 1; depth <= 3; depth++) {
    const next: string[] = []
    for (const id of frontier) {
      for (const parent of parentsOf.all(id) as string[]) {
        if (parent === DAYS_BLOCK_ID) return depth
        next.push(parent)
      }
    }
    frontier = next
  }
  return null
}

/** A day's label, as a mention of it reads ("Wednesday, 7 October"), from its heading. */
function dayLabel(db: Database, dayId: string): string {
  const heading = (db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(dayId) as string | undefined) ?? ''
  return calendarLabel('day', heading) ?? heading
}

// --- HTML, for Mail, Notion, Docs and Slack ----------------------------------

function escapeHtml(text: string): string {
  return text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;')
}

/**
 * A row's text as HTML: its links' labels, and each web link a real link to
 * its address. Each web link stands in the text as a placeholder while the
 * rest is read, so emphasis around one reads as it does in the file.
 */
export function textHtml(content: string): string {
  const links: Array<{ href: string; label: string }> = []
  let text = ''
  let at = 0
  const scan = new LinkScan(content)
  for (let i = content.indexOf('[[http'); i >= 0; i = content.indexOf('[[http', i + 1)) {
    const web = i < at ? null : readWebLinkAt(content, i, scan)
    if (web === null) continue
    text += content.slice(at, i) + `\uE000${links.length}\uE001`
    links.push({ href: web.href, label: web.label ?? web.href })
    at = web.end
  }
  text += content.slice(at)
  return escapeHtml(flattenOrgLabel(text)).replace(/\uE000(\d+)\uE001/gu, (_, n: string) => {
    const link = present(links[Number(n)])
    return `<a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a>`
  })
}

function rowText(data: SerializeData, blockId: string): string {
  const content = data.blocks.get(blockId)?.[0] ?? ''
  return labelOf(content, data.blockKinds.get(blockId), flattenOrgLabel)
}

function itemHtml(
  data: SerializeData,
  blockId: string,
  asLink: boolean,
  childAsLink: (blockId: string, parentId: string) => boolean,
  path: Set<string>,
): string {
  if (asLink) return `<li>${escapeHtml(rowText(data, blockId))}</li>`
  const content = data.blocks.get(blockId)?.[0] ?? ''
  const isCode = data.blockKinds.get(blockId) === CODE_KIND
  const text = isCode ? `<pre><code>${escapeHtml(content)}</code></pre>` : textHtml(content)
  const tags = (data.tags.get(blockId) ?? []).map(t => ` #${escapeHtml(t)}`).join('')
  const note = data.notes.get(blockId)
  const noteHtml = note !== undefined && note !== '' ? `<br><span>${escapeHtml(note)}</span>` : ''
  path.add(blockId)
  const children = (data.children.get(blockId) ?? []).map(id => ({
    blockId: id,
    parentId: blockId,
    asLink: path.has(id) || childAsLink(id, blockId),
  }))
  const inner = listHtml(data, children, childAsLink, path)
  path.delete(blockId)
  return `<li>${text}${tags}${noteHtml}${inner}</li>`
}

function listHtml(
  data: SerializeData,
  children: SubtreeRoot[],
  childAsLink: (blockId: string, parentId: string) => boolean,
  path = new Set<string>(),
): string {
  if (children.length === 0) return ''
  return `<ul>${children.map(c => itemHtml(data, c.blockId, c.asLink, childAsLink, path)).join('')}</ul>`
}
