// SerializeData -> org text.
//
// A faithful port of the Rust `serialize` / `write_block_mem`
// (src-tauri/src/org/mod.rs:1082, :1120). Byte-identity is the acceptance
// criterion, so this file follows docs/plans/a1-org-spec/write-path.md rule by
// rule. Every deviation is a whole-file diff on the user's source of truth.
//
// Shape of the output: the file's preamble as it was read (`#+title:` and
// the like, often none), then the tree, with no footer and no indentation.
// Without a preamble the first byte is the `*` of the Root heading; the last
// is the newline of the final line.
// Blank lines appear only inside a block's note (O6), written as body lines
// after its drawer.
//
// Two jobs, kept apart (P2, docs/plans/p2-saves-write-what-changed.md): the
// renderers below write one placement's own lines, everything after its
// stars, and `writeBlock` walks the tree, prefixing the stars. A save by
// heading (EA15b) runs the same walk and takes every subtree its writes
// didn't reach from the text the last save wrote (`SubtreeCache`), so the
// two can't disagree on a byte.

import { formatInverseFor, formatPartOfFor } from './tag-field-settings.js'
import { CODE_KIND, calendarOrder, present, QUOTE_KIND, dateOfId, fnv1a32, formatCoverLink, formatOrgLink, labelOf, readDayHeading, readMonthHeading, readYearHeading, yearOfId } from '@aleph/shared'
import { formatAliases } from './aliases.js'
import { ANCHOR_FILE, HOME_FILE, isQuietNode, libraryFile, monthFile, ownLinesAsTop, quietTop, yearFile } from './folder.js'
import { escapeOrgLabel, flattenOrgLabel } from './links.js'
import { noteBodyLines } from './note.js'
import { srcBlockLines } from './src-block.js'
import { quoteBlockLines } from './quote-block.js'
import { headingLine } from './heading-line.js'
import { formatOrgTimestamp } from './timestamp.js'
import {
  ANCHOR_IDS,
  DAYS_BLOCK_ID,
  HOME_BLOCK_ID,
  LIBRARY_BLOCK_ID,
  PROPERTIES_BLOCK_ID,
  PROPERTIES_KIND,
  ROOT_BLOCK_ID,
  TAGS_BLOCK_ID,
} from './types.js'
import {
  placementKey,
  type BuiltRowKeys,
  type PropertyDef,
  type PropertyValues,
  type SerializeData,
  type SubtreeCache,
  type TrashNode,
  type WriteTrace,
} from './serialize-types.js'

const ANCHORS = new Set(ANCHOR_IDS)

/**
 * Calendar pruning. Returns true when the subtree carries nothing worth
 * keeping, in which case the writer emits nothing at all — not even a heading.
 *
 * Without this, merely browsing the calendar writes a year/month/day skeleton
 * into the file forever. The linked/cloned/tag/prop escapes run at EVERY
 * depth, before the depth branch: a day that a pill points at must survive, or
 * the resurrect pass rebuilds it in the Library and the day silently migrates
 * out of the calendar.
 */
function isEmptyCalendarSubtree(
  blockId: string,
  depth: number,
  data: SerializeData,
  subtrees: SubtreeCache | undefined,
): boolean {
  // Words that name no date at their depth, which only an edit outside Aleph
  // puts there, are a row (backlog #1970).
  const content = data.blocks.get(blockId)?.[0] ?? ''
  if (content.trim() !== '' && calendarOrder(depth, content) === null) return false
  if (data.linkedIds.has(blockId)) return false
  if (data.notes.has(blockId)) return false
  if (data.clonedCanonical.has(blockId)) return false
  if ((data.tags.get(blockId)?.length ?? 0) > 0) return false
  if (holdsValues(data, blockId)) return false
  if (data.hiddenFields.has(blockId)) return false
  if (data.templateDeleted.has(blockId)) return false
  if (data.views.has(blockId)) return false

  const kids = data.children.get(blockId)
  if (kids === undefined) return true
  if (depth >= 3) return kids.length === 0
  // A subtree the last save wrote is no empty date, and its facts aren't read.
  return kids.every(c => subtrees?.holds(c, blockId) !== true && isEmptyCalendarSubtree(c, depth + 1, data, subtrees))
}

/** A year named elsewhere (a link, a placement) with no month that writes a file. */
function keepsQuietFile(nodeId: string, data: SerializeData, subtrees: SubtreeCache | undefined): boolean {
  if (yearOfId(nodeId) === null) return false
  if (!data.linkedIds.has(nodeId) && !data.clonedCanonical.has(nodeId)) return false
  return (data.children.get(nodeId) ?? []).every(c => subtrees?.holds(c, nodeId) !== true && isEmptyCalendarSubtree(c, 2, data, subtrees))
}

/** Stars by depth, made once: the walk asks for them at every heading. */
const STARS: string[] = []
function starsFor(level: number): string {
  return (STARS[level] ??= '*'.repeat(level))
}

/**
 * The one line of a placement that isn't the block's home. Rendering full
 * content at every placement is the bloat regression this exists to
 * prevent: each save duplicated the subtree, and the next load turned the
 * copies into independent blocks.
 */
function renderLinkLine(blockId: string, parentId: string, data: SerializeData): string {
  const content = data.blocks.get(blockId)?.[0] ?? ''
  const scheme = data.referencePlacements.has(placementKey(blockId, parentId)) ? 'ref' : 'id'
  // A code block goes by its first line (C3), a formula by its name (FX2).
  const label = labelOf(content, data.blockKinds.get(blockId), flattenOrgLabel)
  return ` ${formatOrgLink(blockId, label, scheme)}\n`
}

/**
 * A drawer's times: `:CREATED:` always, and `:UPDATED:` only when its minute
 * is not the creation's (EA12c, docs/plans/ea12-the-folder-of-org-files.md,
 * The drawer trimmed). Since 2026-11-21 `:CREATED:` is written whatever the
 * id holds, at the user's answer of 2026-11-20: a time held only in a
 * UUIDv7 id is lost to plain Emacs and every other Org tool. A load reads
 * a missing `:UPDATED:` as the creation. Minutes are compared as moments,
 * and the lines are formatted in `zone`.
 */
/**
 * A node's icon and cover, after its times and other names
 * (docs/plans/page-icons-and-covers.md): written on whatever heading holds
 * them, a tag's and a field's too, so one written there by hand outlives a
 * save, though the app draws it nowhere.
 */
function lookLines(id: string, data: SerializeData): string {
  const look = data.looks?.get(id)
  if (look === undefined) return ''
  return (look.icon !== null ? `:ICON: ${look.icon}\n` : '') + (look.cover !== null ? `:COVER: ${formatCoverLink(look.cover)}\n` : '')
}

function timeLines(createdAt: number, updatedAt: number, zone: string): string {
  const minute = (ms: number) => Math.floor(ms / 60_000)
  const created = `:CREATED: ${formatOrgTimestamp(createdAt, zone)}\n`
  return minute(updatedAt) === minute(createdAt) ? created : `${created}:UPDATED: ${formatOrgTimestamp(updatedAt, zone)}\n`
}

/**
 * A built row's drawer lines (docs/plans/built-text.md, D5), for the heading
 * `heading`: `:TEXT_BY:` when building stopped (`typed`) or another tag with
 * a formula is on the row (the building tag); `:TEXT:` when the typed text
 * differs from the heading, and beside it, while the row is built, `:BUILT:`,
 * the heading's hash, by which a load tells a heading edited outside Aleph
 * (D6).
 */
function builtLines(built: BuiltRowKeys, heading: string): string {
  const by = built.stopped ? 'typed' : built.by === null ? null : `#${built.by}`
  const lines = by === null ? '' : `:TEXT_BY: ${by}\n`
  if (built.typed === heading) return lines
  const text = built.typed === '' ? ':TEXT:\n' : `:TEXT: ${built.typed}\n`
  return built.stopped ? `${lines}${text}` : `${lines}${text}:BUILT: ${headingHash(heading)}\n`
}

/**
 * The hash `:BUILT:` holds: eight hex digits of the heading's FNV-1a (D5),
 * without the spaces it ends in, as the line holds it and Org reads a title
 * (`headingLine`): a formula's text can end in one, and a hash of it would
 * read the file's own line as an edit and stop building (D6).
 */
export function headingHash(heading: string): string {
  return (fnv1a32(heading.replace(/\s+$/u, '')) >>> 0).toString(16).padStart(8, '0')
}

/**
 * A block's heading, planning line, drawer and note, after the stars. The
 * clipboard's plain flavour asks for it with no drawer
 * (docs/plans/rows-on-the-clipboard.md); the file always has one.
 */
function renderBlock(blockId: string, data: SerializeData, drawer = true, marks: readonly string[] = [], dated = false): string {
  const out: string[] = []
  // A missing block degrades to empty content and epoch 0 rather than
  // throwing. The Rust does the same, and a save that fails outright is worse
  // than a save that writes one odd line.
  const entry = data.blocks.get(blockId)
  const content = entry?.[0] ?? ''
  const createdAt = entry?.[1] ?? 0
  const updatedAt = entry?.[2] ?? createdAt

  const tags = data.tags.get(blockId)
  // Stripping the space after the stars on an empty heading breaks byte
  // identity on every empty block, and Aleph creates empty blocks routinely
  // (a fresh bullet has empty content). A task's keyword goes between the
  // stars and the text (O8), and the tags after two spaces (`headingLine`).
  const task = data.taskStates.get(blockId)
  // A code block's heading has no text (C3): its code is the source block
  // after the drawer. Any other heading is one line, whatever reached it: a
  // line break there would end the heading and start a note.
  const kind = data.blockKinds.get(blockId)
  const isCode = kind === CODE_KIND
  // A quote block's heading has no text either (MD2): its passage is the
  // quote block after the drawer.
  const isQuote = kind === QUOTE_KIND
  const text = isCode || isQuote ? '' : content.replaceAll('\n', ' ')
  out.push(`${headingLine(text, task, tags)}\n`)
  // When it was done (O8b), and when it is scheduled or due: Org's planning
  // line, directly under the heading and before the drawer, as Emacs writes
  // it.
  const closedAt = data.closedAt.get(blockId)
  const planning = data.planning.get(blockId)
  const planningLine = [
    closedAt !== undefined ? `CLOSED: ${formatOrgTimestamp(closedAt, data.zone)}` : null,
    planning ?? null,
  ].filter(p => p !== null).join(' ')
  if (planningLine !== '') out.push(`${planningLine}\n`)

  const templateTag = data.templateTags.get(blockId)
  const templateSource = data.templateSources.get(blockId)
  const note = data.notes.get(blockId) ?? ''

  if (!drawer) {
    pushBody(out, data, blockId, content, note)
    return out.join('')
  }

  // Every block heading carries a drawer: its :ID:, when it was made, and
  // when it was last edited where that's a later minute
  // (docs/plans/row-ids-and-times.md, EA12c). The placement lines stay bare, because a bare heading that is
  // only a link is how the file marks a placement.
  // Fixed key order. Alphabetising is invisible to the parser but fails
  // byte comparison on every drawer in the file.
  out.push(':PROPERTIES:\n')
  out.push(`:ID: ${blockId}\n`)
  // The Calendar's, the Library's and a year's times say nothing (EA12c), and
  // nor do a month's and a day's: their date is their time
  // (docs/plans/leaner-files.md). So is a block whose id is a date's, wherever it stands.
  if (!isQuietNode(blockId) && dateOfId(blockId) === null && !dated) out.push(timeLines(createdAt, updatedAt, data.zone))
  // A built row's keys, right after its times (docs/plans/built-text.md, D5).
  const built = data.builtRows.get(blockId)
  if (built !== undefined) out.push(builtLines(built, text))
  // Its other names, after its times (docs/plans/other-names.md).
  const aliases = data.aliases.get(blockId)
  if (aliases !== undefined && aliases.length > 0) out.push(`:ALIASES: ${formatAliases(aliases)}\n`)
  out.push(lookLines(blockId, data))
  // Where it came from, when not typed in Aleph, and the app that changed it
  // last (docs/plans/mcp-and-api.md): written only then.
  const origin = data.origins?.get(blockId)
  if (origin?.origin != null) out.push(`:ORIGIN: ${origin.origin}\n`)
  if (origin?.changedBy != null) out.push(`:CHANGED_BY: ${origin.changedBy}\n`)
  // Where it was made, as a link its place, and a place's own lines
  // (docs/plans/where-made.md): written only when set.
  const place = data.places?.get(blockId)
  if (place?.madeAt != null) out.push(`:MADE_AT: [[id:${place.madeAt}]]\n`)
  if (place?.geo != null) out.push(`:GEO: ${place.geo}\n`)
  if (place?.radius != null) out.push(`:RADIUS: ${place.radius}\n`)
  if (place?.quiet === true) out.push(':QUIET: t\n')
  // What Aleph uses it for (rule 12): on a tag or a field, by their own
  // writers; kept here too, so one written on any heading outlives a save.
  const role = data.roles?.get(blockId)
  if (role !== undefined) out.push(`:ALEPH_ROLE: ${role}\n`)
  if (kind !== undefined && kind !== '') {
    out.push(`:KIND: ${kind}\n`)
    if (kind === 'search') {
      const q = data.blockSearchQueries.get(blockId)
      if (q !== undefined) out.push(`:QUERY: ${q}\n`)
    }
    // A trail's question (TQ3): X and Y, each a link Emacs follows.
    if (kind === 'trail') {
      const t = data.trails.get(blockId)
      if (t !== undefined) out.push(`:FROM: ${t.from}\n`, `:TO: ${t.to}\n`)
    }
    // A clipping's place (MD2), as org-noter keeps a note's location.
    if (isQuote) {
      const place = data.clipPlaces.get(blockId)
      if (place !== undefined) out.push(`:NOTER_PAGE: ${place}\n`)
    }
  }
  // The PDF a clipping came from (MD2b), or the document a heading names
  // (an org-noter root; the row a clipping was made under takes its PDF's
  // path then), so `M-x org-noter` on the row in Emacs opens the PDF beside
  // the notes and follows each clipping to its page.
  const document = data.clipDocuments.get(blockId)
  if (document !== undefined) out.push(`:NOTER_DOCUMENT: ${document}\n`)
  // How the list under it shows (V1), after what a search node lists.
  // The Library's view is kept in `.aleph/settings.json` (EA12c): the files
  // hold its pages in the order they were made, whatever it shows.
  const view = blockId === LIBRARY_BLOCK_ID ? undefined : data.views.get(blockId)
  if (view !== undefined) {
    if (view.sort !== null) out.push(`:SORT: ${view.sort}\n`)
    if (view.group !== null) out.push(`:GROUP: ${view.group}\n`)
    if (view.filter !== null) out.push(`:FILTER: ${view.filter}\n`)
    // A list's filter (docs/plans/view-filter.md): its query's JSON, as a
    // search node's `:QUERY:` holds one; Emacs keeps it as any key.
    if (view.where != null) out.push(`:FILTER_QUERY: ${view.where}\n`)
    if (view.show !== null) out.push(`:SHOW: ${view.show}\n`)
    // How the rows lay out (docs/plans/document-view.md); the outline writes nothing.
    if (view.layout != null) out.push(`:LAYOUT: ${view.layout}\n`)
    // A card's picture (docs/plans/page-icons-and-covers.md); the cover, cropped, writes nothing.
    if (view.picture != null) out.push(`:CARD_PICTURE: ${view.picture}\n`)
  }
  if (templateTag !== undefined && templateTag !== '') {
    out.push(`:TEMPLATE_TAG: ${templateTag}\n`)
  }
  if (templateSource !== undefined && templateSource !== '') {
    out.push(`:TEMPLATE_SOURCE: ${templateSource}\n`)
  }
  // `required` is per-(tag, property), so it belongs to the Fields
  // container rather than to either end of the binding. It cannot go on
  // the binding row itself: that row is a drawer-less sole-link heading,
  // and the absent drawer is exactly what marks it a placement of the
  // definition instead of a block of its own.
  const required = data.requiredByContainer.get(blockId)
  if (required !== undefined && required.length > 0) {
    out.push(`:REQUIRED: ${required.join(' ')}\n`)
  }
  // The tag fields × took off this block, by their drawer keys, before the
  // values (docs/plans/p3-tag-changes-without-a-row-per-block.md).
  const hidden = data.hiddenFields.get(blockId)
  if (hidden !== undefined && hidden.length > 0) out.push(`:HIDDEN: ${hidden.join(' ')}\n`)
  // The Template rows taken out of this block, as links to them
  // (docs/plans/template-rows-you-delete.md).
  const deleted = data.templateDeleted.get(blockId)
  if (deleted !== undefined && deleted.length > 0) out.push(`:TEMPLATE_DELETED: ${deleted.join(' ')}\n`)
  // Its values are no drawer lines: its Properties outline writes them, first
  // under its heading (`writeOutline`, docs/plans/fields-as-rows.md).
  // Last, where Emacs appends it (DT3).
  const lastRepeat = data.lastRepeat.get(blockId)
  if (lastRepeat !== undefined) out.push(`:LAST_REPEAT: ${formatOrgTimestamp(lastRepeat, data.zone)}\n`)
  // The trash file's own lines, last (EA4).
  for (const line of marks) out.push(`${line}\n`)
  out.push(':END:\n')
  pushBody(out, data, blockId, content, note)
  return out.join('')
}

/**
 * What goes under a block's heading, after its drawer or with none, before
 * its children: a code block's code, as Org's source block, or a quote
 * block's passage, as Org's quote block (MD2), then the note's lines.
 */
function pushBody(out: string[], data: SerializeData, blockId: string, content: string, note: string): void {
  const kind = data.blockKinds.get(blockId)
  if (kind === CODE_KIND) for (const line of srcBlockLines(content, data.codeHeaders.get(blockId))) out.push(`${line}\n`)
  if (kind === QUOTE_KIND) for (const line of quoteBlockLines(content)) out.push(`${line}\n`)
  for (const line of noteBodyLines(note)) out.push(`${line}\n`)
}

/**
 * A definition's heading and drawer, synthesised from property_definitions:
 * walking the block alone loses :TYPE: and :MULTI: on every save.
 */
function renderDefinition(def: PropertyDef, data: SerializeData, marks: readonly string[] = []): string {
  const out: string[] = []
  out.push(` ${def.name}\n`)
  out.push(':PROPERTIES:\n')
  out.push(`:ID: ${def.id}\n`)
  out.push(timeLines(def.createdAt, def.updatedAt ?? def.createdAt, data.zone))
  out.push(lookLines(def.id, data))
  // Written only when they differ from the default the reader applies, a
  // Free field that holds many (docs/plans/leaner-files.md).
  if (def.type !== 'free') out.push(`:TYPE: ${def.type}\n`)
  if (!def.multi) out.push(':MULTI: false\n')
  // The system variable it shows live (docs/plans/system-variables.md).
  if (def.setBy != null && def.setBy !== '') out.push(`:SET_BY: ${def.setBy}\n`)
  // These, like :TYPE: and :MULTI:, are written only when they differ
  // from the default the reader applies: writing them always would add
  // lines to every definition in the file for no gain, and CLAUDE.md's
  // serialization rules keep the org file free of drawer noise.
  if (def.valuesMode === 'fixed') out.push(`:VALUES: fixed\n`)
  else if (def.valuesMode === 'nodes') out.push(':VALUES: nodes\n')
  if (!def.suggestSaved) out.push(':SUGGEST: false\n')
  if (def.defaultValue != null && def.defaultValue !== '') out.push(`:DEFAULT: ${def.defaultValue}\n`)
  // Inverse relations (docs/plans/part-of-and-inverse.md): last in the drawer.
  if (def.inverseName != null && def.inverseName !== '') out.push(`:INVERSE: ${def.inverseName}\n`)
  if (def.partOf === true) out.push(':PART_OF: t\n')
  // Filled from the row above (docs/plans/field-from-parent.md).
  if (def.fromParent === true) out.push(':FROM_PARENT: t\n')
  // What a Date field's cell shows (docs/plans/date-display.md).
  if (def.dateShow === 'day' || def.dateShow === 'time') out.push(`:DATE_SHOW: ${def.dateShow}\n`)
  // Per tag where it differs (docs/plans/inverse-by-tag.md).
  if (def.inverseFor !== undefined && def.inverseFor.length > 0) out.push(`:INVERSE_FOR: ${formatInverseFor(def.inverseFor)}\n`)
  if (def.partOfFor !== undefined && def.partOfFor.length > 0) out.push(`:PART_OF_FOR: ${formatPartOfFor(def.partOfFor)}\n`)
  // What Aleph uses it for (CLAUDE.md, rule 12): last, written only when set.
  const role = data.roles?.get(def.id)
  if (role !== undefined) out.push(`:ALEPH_ROLE: ${role}\n`)
  for (const line of marks) out.push(`${line}\n`)
  out.push(':END:\n')
  for (const line of noteBodyLines(data.notes.get(def.id) ?? '')) out.push(`${line}\n`)
  return out.join('')
}

/** A tag block's heading and drawer. A tag's identity is its name. */
function renderTag(tagBlockId: string, data: SerializeData, marks: readonly string[] = []): string {
  const entry = data.blocks.get(tagBlockId)
  const tagName = entry?.[0] ?? ''
  const out: string[] = []
  // Its drawer, like every row's, keeps a link to the tag alive across a
  // reload, and its times.
  const tagCreated = entry?.[1] ?? 0
  out.push(` ${tagName}\n`)
  out.push(':PROPERTIES:\n')
  out.push(`:ID: ${tagBlockId}\n`)
  out.push(timeLines(tagCreated, entry?.[2] ?? tagCreated, data.zone))
  out.push(lookLines(tagBlockId, data))
  // The tag's colour, after its times (docs/plans/tag-colours.md). Only
  // a tag block carries one: a `:COLOR:` read on any other heading is
  // never written back.
  const color = data.tagColors.get(tagBlockId)
  if (color !== undefined && color !== '') out.push(`:COLOR: ${color}\n`)
  // The tags it extends, after its colour, by their names at this save
  // (docs/plans/t7-tag-inheritance.md).
  const parents = data.tagExtends.get(tagBlockId) ?? []
  if (parents.length > 0) out.push(`:EXTENDS: ${parents.join(' ')}\n`)
  // The tag its blocks' new children take, after the tags it extends.
  const children = data.tagChildren.get(tagBlockId)
  if (children !== undefined && children !== '') out.push(`:CHILDREN: ${children}\n`)
  // Its task setting, after the tags it extends
  // (docs/plans/t9-tag-driven-tasks.md).
  const task = data.tagTasks.get(tagBlockId)
  if (task !== undefined) {
    out.push(`:TASK: ${task.mode}\n`)
    if (task.field !== null) out.push(`:TASK_FIELD: ${task.field}\n`)
    if (task.done !== null) out.push(`:TASK_DONE: ${task.done}\n`)
    if (task.todo !== null) out.push(`:TASK_TODO: ${task.todo}\n`)
  }
  // Whether it joins every new clipping, after its task setting, written
  // only when on (Settings › PDFs).
  if (data.tagClippings.has(tagBlockId)) out.push(':CLIPPINGS: on\n')
  // Whether a formula builds its rows' text, after its clippings, written
  // only when one does (docs/plans/built-text.md, D1).
  if (data.tagTextFormulas.has(tagBlockId)) out.push(':TEXT_BY: formula\n')
  // What Aleph uses it for (CLAUDE.md, rule 12): last, written only when set.
  const role = data.roles?.get(tagBlockId)
  if (role !== undefined) out.push(`:ALEPH_ROLE: ${role}\n`)
  for (const line of marks) out.push(`${line}\n`)
  out.push(':END:\n')
  for (const line of noteBodyLines(data.notes.get(tagBlockId) ?? '')) out.push(`${line}\n`)
  return out.join('')
}

// --- a holder's Properties outline (docs/plans/fields-as-rows.md) ---------------
//
//   ** Properties              :KIND: properties, no id: no block
//   *** [[id:…][due]]          one link to its definition, no drawer: no block
//   **** <2026-11-26 Thu>      a value its holder writes in full: its node
//   *** director               a key no definition names, its title
//   **** [[id:…][Lena Varga]]  a value's line: its node lives elsewhere

/** The Properties node's title: Aleph's word, whatever a hand wrote (decision 6). */
const PROPERTIES_TITLE = 'Properties'

/** Whether `holderId` holds a value, so writes a Properties outline. */
function holdsValues(data: SerializeData, holderId: string): boolean {
  return data.propertyValues.get(holderId)?.some(p => p.values.length > 0) === true
}

/** The Properties node's own lines: its marker alone, no id (decision 3). */
function renderPropertiesNode(): string {
  return `${headingLine(PROPERTIES_TITLE, null, undefined)}\n:PROPERTIES:\n:KIND: ${PROPERTIES_KIND}\n:END:\n`
}

/**
 * A property heading's own line: one link to its definition, labelled with
 * its name, with no drawer (docs/plans/leaner-files.md); a key no definition
 * names, its title verbatim. A name that flattens to nothing keeps the older
 * shape, its title and a `:PROPERTY:` drawer, since a link with an empty
 * label reads back as nothing.
 */
function renderPropertyHeading(p: PropertyValues): string {
  const name = p.name.replaceAll('\n', ' ')
  const label = p.property === null ? '' : flattenOrgLabel(name)
  if (p.property === null || label === '') {
    const title = `${headingLine(name, null, undefined)}\n`
    return p.property === null ? title : `${title}:PROPERTIES:\n:PROPERTY: ${p.property}\n:END:\n`
  }
  return `${headingLine(formatOrgLink(p.property, label), null, undefined)}\n`
}

/** Whether a property heading writes a drawer: one naming a definition whose name flattens to nothing (`renderPropertyHeading`). */
function propertyDrawer(p: PropertyValues): boolean {
  return p.property !== null && flattenOrgLabel(p.name.replaceAll('\n', ' ')) === ''
}

/** A value's line, its text as a heading's. */
function renderValueLine(line: string): string {
  return `${headingLine(line.replaceAll('\n', ' '), null, undefined)}\n`
}

/** The drawer line keeping a value's own label on the node its holder writes in full, whose heading holds the node's text (#1862). */
function valueLabelLines(own: string | undefined): string[] {
  return own === undefined ? [] : [`:VALUE_LABEL: ${escapeOrgLabel(own).replaceAll('\n', ' ')}`]
}

/**
 * `holderId`'s Properties outline, first under its heading at `level`: the
 * Properties node, a heading per property that holds values, and under each
 * its values in order. A value the holder writes in full (`valueHeadings`)
 * is its node's heading, with the node's own outline and rows under it, the
 * first time it comes; every other is its line. The node, the property
 * headings and a value's line are no blocks and key none, as a scan reads
 * them (`scanHeadings`): the trace hears each so.
 */
function writeOutline(holderId: string, level: number, out: string[], w: Walk): void {
  if (!holdsValues(w.data, holderId)) return
  pushHeading(out, w, null, level + 1, true, renderPropertiesNode())
  const homes = w.data.valueHeadings.get(holderId)
  const done = new Set<string>()
  for (const p of present(w.data.propertyValues.get(holderId))) {
    if (p.values.length === 0) continue
    pushHeading(out, w, null, level + 2, propertyDrawer(p), renderPropertyHeading(p))
    for (const [line, ref, own] of p.values) {
      if (ref !== null && ref !== holderId && homes?.includes(ref) === true && !done.has(ref)) {
        done.add(ref)
        pushHeading(out, w, ref, level + 3, true, renderBlock(ref, w.data, true, valueLabelLines(own)))
        w.written.add(ref)
        writeChildren(ref, level + 3, out, null, w)
      } else {
        pushHeading(out, w, null, level + 3, false, renderValueLine(line))
      }
    }
  }
}

/**
 * A holder's Properties outline with every value as its line: what a copy
 * writes (`serializeSubtree`), where a value's node is no row of the copy.
 */
function outlineAsLines(data: SerializeData, holderId: string, level: number): string {
  if (!holdsValues(data, holderId)) return ''
  const out = [starsFor(level + 1), renderPropertiesNode()]
  for (const p of present(data.propertyValues.get(holderId))) {
    if (p.values.length === 0) continue
    out.push(starsFor(level + 2), renderPropertyHeading(p))
    for (const [line] of p.values) out.push(starsFor(level + 3), renderValueLine(line))
  }
  return out.join('')
}

/**
 * Where the walk writes when it cuts the tree into the folder's files (EA12,
 * ./folder.ts): each file's parts, by its path.
 */
interface FolderSink {
  files: Map<string, string[]>
  /** The years written in a file of their own, by id: their months are written so too. */
  years: Map<string, number>
}

/**
 * What a walk reads and fills: its input, the blocks it writes, the
 * subtrees a save by heading takes whole (`SubtreeCache`), the files it
 * cuts the tree into, and the trace of what it writes into one of them.
 */
interface Walk {
  data: SerializeData
  written: Set<string>
  subtrees: SubtreeCache | undefined
  folder: FolderSink | null
  trace: WriteTrace | undefined
  /** The parts of the file the trace follows. */
  traced: string[] | null
  /** The years, months and days written so far that read as their dates under the Calendar (`isDated`). */
  dated: Set<string>
}

/** Whether `blockId`, at `depth` under the Calendar, reads as its date there, as the load's `calendarDateOf` reads it; marks it. */
function isDated(blockId: string, parentId: string, depth: number, w: Walk): boolean {
  const content = w.data.blocks.get(blockId)?.[0] ?? ''
  const reads =
    depth === 1 ? parentId === DAYS_BLOCK_ID && readYearHeading(content) !== null
    : depth === 2 ? w.dated.has(parentId) && readMonthHeading(content) !== null
    : depth === 3 ? w.dated.has(parentId) && readDayHeading(content) !== null
    : false
  if (reads) w.dated.add(blockId)
  return reads
}

/**
 * A heading's stars and own lines into `out`, told to the trace when it
 * follows `out`. `blockId` is the block a scan of the heading reads: null for
 * one that is no block and no link line (`scanHeadings`).
 */
function pushHeading(out: string[], w: Walk, blockId: string | null, level: number, full: boolean, own: string): void {
  if (out === w.traced) present(w.trace).heading(out.length, blockId, level, full)
  out.push(starsFor(level))
  out.push(own)
}

/** A subtree taken whole into `out`, told to the trace when it follows `out`. */
function pushHeld(out: string[], w: Walk, blockId: string, parentId: string, level: number, text: string): void {
  if (out === w.traced) present(w.trace).held(out.length, blockId, parentId, level)
  out.push(text)
}

function writeBlock(blockId: string, level: number, out: string[], parentId: string, calendarDepth: number | null, w: Walk): void {
  // A subtree the last save wrote, which no write since reached, goes in
  // whole: what it holds says whether it is an empty date, or a placement
  // line, so nothing of its blocks is read.
  const held = w.subtrees?.get(blockId, parentId, level)
  if (held !== undefined) {
    pushHeld(out, w, blockId, parentId, level, held)
    return
  }
  const data = w.data
  if (calendarDepth !== null && calendarDepth >= 1 && calendarDepth <= 3) {
    if (isEmptyCalendarSubtree(blockId, calendarDepth, data, w.subtrees)) return
  }

  const isAnchor = ANCHORS.has(blockId)

  // A non-canonical placement of a multi-placed block emits ONE link line and
  // stops.
  const canonical = data.clonedCanonical.get(blockId)
  if (canonical !== undefined && canonical !== parentId && !isAnchor) {
    pushHeading(out, w, blockId, level, false, renderLinkLine(blockId, parentId, data))
    w.written.add(blockId)
    return
  }

  const dated = calendarDepth !== null && calendarDepth >= 1 && calendarDepth <= 3 && isDated(blockId, parentId, calendarDepth, w)
  pushHeading(out, w, blockId, level, true, renderBlock(blockId, data, true, [], dated))
  w.written.add(blockId)
  writeChildren(blockId, level, out, calendarDepth, w)
}

/** What goes under a block's heading: its Properties outline, then its children, a level down. */
function writeChildren(blockId: string, level: number, out: string[], calendarDepth: number | null, w: Walk): void {
  const { data, written, subtrees } = w
  const kids = data.children.get(blockId)

  writeOutline(blockId, level, out, w)

  if (blockId === PROPERTIES_BLOCK_ID) {
    // A definition's heading and drawer are synthesised from
    // property_definitions (`renderDefinition`). The ORDER, and the rows
    // with no definition behind them, come from the anchor's real
    // placements. Synthesising from the table alone dropped every row that
    // had no definition yet, which is how a property added with + vanished
    // on the next save.
    const defsById = new Map(data.propDefs.map(d => [d.id, d]))
    const defsWritten = new Set<string>()
    const writeDef = (def: PropertyDef): void => {
      defsWritten.add(def.id)
      written.add(def.id)
      const held = subtrees?.get(def.id, PROPERTIES_BLOCK_ID, level + 1)
      if (held !== undefined) {
        pushHeld(out, w, def.id, PROPERTIES_BLOCK_ID, level + 1, held)
        return
      }
      pushHeading(out, w, def.id, level + 1, true, renderDefinition(def, data))
      // The subtree below a definition is ordinary user content — its
      // `Options` container, and anything else the user nested there. Only
      // the heading and the drawer are synthesised.
      for (const child of data.children.get(def.id) ?? []) {
        writeBlock(child, level + 2, out, def.id, null, w)
      }
    }
    for (const childId of data.children.get(PROPERTIES_BLOCK_ID) ?? []) {
      const def = defsById.get(childId)
      if (def !== undefined) {
        if (!defsWritten.has(def.id)) writeDef(def)
        continue
      }
      // Held whole, before its row is asked whether it is blank: a held
      // row's isn't read.
      const held = subtrees?.get(childId, PROPERTIES_BLOCK_ID, level + 1)
      if (held !== undefined) {
        pushHeld(out, w, childId, PROPERTIES_BLOCK_ID, level + 1, held)
        continue
      }
      // A row with no definition behind it is written as an ordinary
      // heading. The loader makes every direct child of Properties a
      // definition, so it comes back as one — except a blank row with
      // nothing under it, which would come back as a nameless property.
      // That includes a new definition the user has not named yet: the
      // data layer leaves those out of `propDefs` for the same reason.
      const blank = (data.blocks.get(childId)?.[0] ?? '').trim() === ''
      if (blank && (data.children.get(childId)?.length ?? 0) === 0) continue
      writeBlock(childId, level + 1, out, PROPERTIES_BLOCK_ID, null, w)
    }
    // A definition whose Properties placement is gone (its row was removed
    // while a tag still bound it) is still a definition, and this is the
    // only place it can be written.
    for (const def of data.propDefs) {
      if (!defsWritten.has(def.id)) writeDef(def)
    }
    return
  }

  if (blockId === TAGS_BLOCK_ID) {
    for (const tagBlockId of data.children.get(TAGS_BLOCK_ID) ?? []) {
      const held = subtrees?.get(tagBlockId, TAGS_BLOCK_ID, level + 1)
      if (held !== undefined) {
        pushHeld(out, w, tagBlockId, TAGS_BLOCK_ID, level + 1, held)
        continue
      }
      // An unnamed tag block drops itself AND its entire subtree.
      if ((data.blocks.get(tagBlockId)?.[0] ?? '') === '') continue
      written.add(tagBlockId)
      pushHeading(out, w, tagBlockId, level + 1, true, renderTag(tagBlockId, data))
      // A tag's children are its `Fields` and `Template` containers, which
      // are ordinary blocks and recurse like any other. The `:SCHEMA:` drawer
      // this replaced held a bare uuid list: invisible to a human reading the
      // file, unverifiable by the parser, and silent when it lost entries —
      // which is how every tag lost its bindings, twice.
      for (const child of data.children.get(tagBlockId) ?? []) {
        writeBlock(child, level + 2, out, tagBlockId, null, w)
      }
    }
    return
  }

  // Calendar depth accounting: children of the Days anchor are years (1),
  // then months (2), then days (3). A day's own children are ordinary content.
  let childDepth: number | null
  if (blockId === DAYS_BLOCK_ID) childDepth = 1
  else if (calendarDepth !== null && calendarDepth < 3) childDepth = calendarDepth + 1
  else childDepth = null

  // Cut into files (EA12): the Library's pages each into its month's file,
  // and the Calendar's years and months each into a file of its own.
  const folder = w.folder
  if (folder !== null && blockId === LIBRARY_BLOCK_ID) {
    for (const child of kids ?? []) {
      writeBlock(child, 1, folderFile(folder, libraryFile(data.blocks.get(child)?.[1] ?? 0, data.zone)), blockId, null, w)
    }
    return
  }
  for (const child of kids ?? []) {
    if (folder !== null && (childDepth === 1 || childDepth === 2) && writeCalendarFile(child, blockId, childDepth, w, folder)) continue
    writeBlock(child, level + 1, out, blockId, childDepth, w)
  }
}

/** The parts of the file at `path`, started empty when the walk first reaches it. */
function folderFile(folder: FolderSink, path: string): string[] {
  let parts = folder.files.get(path)
  if (parts === undefined) folder.files.set(path, (parts = []))
  return parts
}

/**
 * A node that starts a file of its own: its own lines at the file's top
 * (`ownLinesAsTop`), its children at level 1. `folder` is the walk's.
 */
function writeNodeFile(nodeId: string, parentId: string, path: string, calendarDepth: number | null, w: Walk, folder: FolderSink): void {
  const parts = folderFile(folder, path)
  const dated = calendarDepth !== null && isDated(nodeId, parentId, calendarDepth, w)
  parts.push(ownLinesAsTop(renderBlock(nodeId, w.data, true, [], dated)))
  w.written.add(nodeId)
  writeChildren(nodeId, 0, parts, calendarDepth, w)
  // A quiet node's file that says nothing isn't written (EA12c), and the
  // join makes the node. A year with no month's file under it the join
  // can't make: one a link or a placement elsewhere names keeps its file,
  // so a load finds it where the link points, as the text whole has it.
  if (parts.length === 1 && parts[0] === quietTop(nodeId) && !keepsQuietFile(nodeId, w.data, w.subtrees)) folder.files.delete(path)
}

/**
 * A year or a month written in its file, when it is one: its heading reads
 * as its date (a month's in its year's), it lives here, and no node took
 * the file first. True when it was written, or left out as empty. `folder`
 * is the walk's.
 */
function writeCalendarFile(blockId: string, parentId: string, depth: 1 | 2, w: Walk, folder: FolderSink): boolean {
  const data = w.data
  const canonical = data.clonedCanonical.get(blockId)
  if (canonical !== undefined && canonical !== parentId) return false
  const content = data.blocks.get(blockId)?.[0] ?? ''
  let path: string | null = null
  let year: number | null = null
  if (depth === 1) {
    year = readYearHeading(content)
    if (year !== null) path = yearFile(year)
  } else {
    const y = folder.years.get(parentId)
    const month = y === undefined ? null : readMonthHeading(content)
    if (month !== null && month.y === y) path = monthFile(month.y, month.m)
  }
  if (path === null || folder.files.has(path)) return false
  if (isEmptyCalendarSubtree(blockId, depth, data, w.subtrees)) return true
  if (year !== null) folder.years.set(blockId, year)
  writeNodeFile(blockId, parentId, path, depth, w, folder)
  return true
}

/**
 * Render the whole tree, reachable from Root only. A placement subtree not
 * reachable from Root is silently dropped, matching the Rust.
 *
 * `written`, when given, collects the id of every block the text carries as
 * a heading or a placement line. What it leaves out (a trashed block and
 * whatever hung only under it, an empty calendar day, an unnamed tag) is
 * what the next load of this text will not have, which is how an index kept
 * across launches knows what to drop (docs/plans/p1-index-outlives-launch.md).
 *
 */
export function serialize(data: SerializeData, written = new Set<string>()): string {
  const out: string[] = []
  if (data.preamble !== '') out.push(data.preamble)
  writeBlock(ROOT_BLOCK_ID, 1, out, '', null, { data, written, subtrees: undefined, folder: null, trace: undefined, traced: null, dated: new Set() })
  return out.join('')
}

/**
 * The tree cut into the folder's files (EA12, ./folder.ts), by their paths
 * inside it: each anchor, year and month in a file of its own, the
 * Library's pages in their months'. The same walk as `serialize`, so
 * `joinFolder` of its files is `serialize`'s text, Root's own lines aside:
 * the folder holds none, and the join makes Root with Home's creation time.
 *
 * A child of Root that is no anchor, which no file names, is written at the
 * end of Home's file: a load reads it under Home, where it can be seen.
 */
export function serializeFolder(data: SerializeData, written = new Set<string>()): Map<string, string> {
  const folder: FolderSink = { files: new Map(), years: new Map() }
  const w: Walk = { data, written, subtrees: undefined, folder, trace: undefined, traced: null, dated: new Set() }
  written.add(ROOT_BLOCK_ID)
  const strays: string[] = []
  for (const child of data.children.get(ROOT_BLOCK_ID) ?? []) {
    const path = ANCHOR_FILE.get(child)
    if (path === undefined || folder.files.has(path)) strays.push(child)
    else writeNodeFile(child, ROOT_BLOCK_ID, path, null, w, folder)
  }
  const home = folderFile(folder, HOME_FILE)
  if (data.preamble !== '') home.unshift(data.preamble)
  for (const child of strays) writeBlock(child, 1, home, ROOT_BLOCK_ID, null, w)
  return new Map([...folder.files].map(([path, parts]) => [path, parts.join('')]))
}

/**
 * One of the folder's files to render alone (`serializeFiles`): an anchor's,
 * a year's or a month's, by the node it is named for, or a Library month's,
 * by its pages in the Library's order.
 */
export type FileRequest =
  | { path: string; kind: 'anchor'; nodeId: string }
  | { path: string; kind: 'year'; nodeId: string; year: number }
  | { path: string; kind: 'month'; nodeId: string; yearId: string }
  | { path: string; kind: 'library'; pages: readonly string[] }

/**
 * Files of the folder, each rendered alone as `serializeFolder` writes it,
 * or null when it writes none: the idle check's (EA12a), from a model that
 * holds the files' blocks and little else. The walk is `serializeFolder`'s;
 * a node that starts another file is left to that file, and what lands in
 * files not asked for is dropped.
 *
 * `subtrees`, by path, holds a file's text as its last save wrote it, cut
 * by heading (EA15b): each subtree it holds goes in whole, and the model
 * holds only the blocks of the headings the writes since reached, with the
 * lists they write. The node a file is named for is always rendered.
 * `traces`, by path, hear what each file's render writes (`WriteTrace`).
 */
export function serializeFiles(
  data: SerializeData,
  requests: readonly FileRequest[],
  subtrees?: ReadonlyMap<string, SubtreeCache>,
  traces?: ReadonlyMap<string, WriteTrace>,
): Map<string, string | null> {
  const out = new Map<string, string | null>()
  const written = new Set<string>()
  for (const request of requests) {
    const folder: FolderSink = { files: new Map(), years: new Map() }
    const parts = folderFile(folder, request.path)
    const trace = traces?.get(request.path)
    const w: Walk = { data, written, subtrees: subtrees?.get(request.path), folder, trace, traced: trace === undefined ? null : parts, dated: new Set() }
    if (request.kind === 'library') {
      if (request.pages.length === 0) {
        out.set(request.path, null)
        continue
      }
      for (const page of request.pages) writeBlock(page, 1, parts, LIBRARY_BLOCK_ID, null, w)
    } else if (request.kind === 'anchor') {
      // The preamble first, as `serializeFolder` places it: before Home's own lines.
      if (request.nodeId === HOME_BLOCK_ID && data.preamble !== '') parts.push(data.preamble)
      writeNodeFile(request.nodeId, ROOT_BLOCK_ID, request.path, null, w, folder)
      if (request.nodeId === HOME_BLOCK_ID) {
        // What Root holds beside its anchors, as `serializeFolder` places them.
        const anchors = new Set<string>()
        for (const child of data.children.get(ROOT_BLOCK_ID) ?? []) {
          const path = ANCHOR_FILE.get(child)
          if (path !== undefined && !anchors.has(path)) anchors.add(path)
          else writeBlock(child, 1, parts, ROOT_BLOCK_ID, null, w)
        }
      }
    } else if (request.kind === 'year') {
      if (isEmptyCalendarSubtree(request.nodeId, 1, data, w.subtrees)) {
        out.set(request.path, null)
        continue
      }
      folder.years.set(request.nodeId, request.year)
      writeNodeFile(request.nodeId, DAYS_BLOCK_ID, request.path, 1, w, folder)
    } else {
      if (isEmptyCalendarSubtree(request.nodeId, 2, data, w.subtrees)) {
        out.set(request.path, null)
        continue
      }
      // A month's file stands only under a year read as one (`writeCalendarFile`).
      w.dated.add(request.yearId)
      writeNodeFile(request.nodeId, request.yearId, request.path, 2, w, folder)
    }
    const file = folder.files.get(request.path)
    out.set(request.path, file?.join('') ?? null)
    if (file !== undefined) trace?.parts(file)
  }
  return out
}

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

/**
 * The trash file (EA4, docs/plans/ea4-trash-from-the-index.md): each entry
 * at level 1, newest first, written as the org file writes the block where
 * it stood, with the trash's own lines closing its drawer.
 */
export function serializeTrash(data: SerializeData, entries: readonly TrashNode[]): string {
  const out: string[] = []
  const walk = (node: TrashNode, level: number, label: string[] = []): void => {
    out.push(starsFor(level))
    if (node.asLink) {
      out.push(renderLinkLine(node.blockId, node.parentId, data))
      return
    }
    if (node.as === 'tag') out.push(renderTag(node.blockId, data, node.marks))
    else if (node.as === 'definition' && node.definition !== undefined) out.push(renderDefinition(node.definition, data, node.marks))
    else out.push(renderBlock(node.blockId, data, true, [...label, ...node.marks]))
    // Its Properties outline, as the org file writes it: a value it writes in
    // full (a child `as: 'value'`) is that value's node in place of its line.
    const values = new Map(node.children.filter(c => c.as === 'value' && !c.asLink).map(c => [c.blockId, c]))
    if (holdsValues(data, node.blockId)) {
      out.push(starsFor(level + 1), renderPropertiesNode())
      for (const p of present(data.propertyValues.get(node.blockId))) {
        if (p.values.length === 0) continue
        out.push(starsFor(level + 2), renderPropertyHeading(p))
        for (const [line, ref, own] of p.values) {
          const value = ref === null ? undefined : values.get(ref)
          if (ref !== null && value !== undefined) {
            values.delete(ref)
            walk(value, level + 3, valueLabelLines(own))
          } else out.push(starsFor(level + 3), renderValueLine(line))
        }
      }
    }
    for (const child of node.children) if (child.as !== 'value' || child.asLink) walk(child, level + 1)
  }
  for (const entry of entries) walk(entry, 1)
  return out.join('')
}
