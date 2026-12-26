// What a connection you turn on can do (docs/plans/mcp-and-api.md,
// docs/plans/mcp-guide.md): the MCP's guide and tools, which the local API
// offers too. Reads go through Aleph's own reads; writes through the
// workspace's ops (`workspace-ops.ts`), with the app as the actor, so a node
// it makes says so (F6). Each write answers with the step a window keeps in
// its undo, named for the app: the ops that undo it and the ops that make it
// again. The words an app reads are Aleph's (docs/voice-and-words.md): a
// model repeats them to the person.

import { bareKeyDefinition, calendarLabel,
  DAYS_BLOCK_ID,
  dayHeading,
  monthHeading,
  newBlockId,
  readDayHeading,
  ROOT_BLOCK_ID,
  TAGS_BLOCK_ID,
  unescapeOrgLabel,
  type AncestorEntry, type BlockProperty,
  type ConnectionStep,
  type FieldValue,
  type FilterNode,
  type PropertyDefinition,
  type SearchQuery,
  type WorkspaceOp, present } from '@aleph/shared'
import { slugifyPropertyName } from '@aleph/org'
import type { Ctx } from './context.js'
import { AppError } from './context.js'
import { getBlock } from './block-reads.js'
import { getOrCreateDate } from './calendar-dates.js'
import { getTagFieldIds } from './tag-schema.js'
import { getBlockTags } from './tag-blocks.js'
import { getBlockProperties } from './block-properties.js'
import { getPropertyDefinitions } from './property-definitions.js'
import { readTaggedWindow } from './tagged-window.js'
import { findCalendarChild } from './calendar-blocks.js'
import { batchPlaceCounts } from './clone-rule.js'
import { holdersReady } from './holders-kept.js'
import { dayRef, idFromApp, noProperty, optionsOf, propertyNamed, queryForApp, queryFromApp, tagFromApp } from './connection-query.js'
import { searchAll } from './global-search.js'
import { tagCarrierCounts } from './kept-counts.js'
import { getBlockReferences } from './references.js'
import { bareKeys } from './adhoc-properties.js'
import { makingDrawnCopies, rowsWithDrawn, type Called } from './connection-drawn.js'
import { fieldWriteStep } from './connection-field-step.js'
import { buildAncestorPaths, pathParentId } from './ancestor-paths.js'
import { stripOrgLinks } from './org-links.js'
import { executeSearchQuery, getPropertyValueCounts } from './search.js'
import { getSearchQuery } from './search-queries.js'
import { getTagExtends } from './tag-extends.js'
import { getTagTask } from './tag-tasks.js'
import { applyOp, placementOf } from './workspace-ops.js'
import { placedLine, placeLinkRow } from './link-row-places.js'
import { computedForApp, formulaOf, formulaValueForApp, inlineFormulasOf, propertyFormulaText, setByFormulaWords } from './connection-formulas.js'

/** A tool as the MCP lists it: its name, its title, what it does, its arguments' schema, and what it touches. */
export interface ToolDef {
  name: string
  title: string
  description: string
  inputSchema: Record<string, unknown>
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean; openWorldHint: false }
}

/** What an app reads first, at the connection: how a workspace is organised, and how to work in it. */
export const GUIDE = `Aleph is an outliner. Everything a person writes in it is a node: a line of text, a book, a person, a day. A node has an id and its text, and may hold a note, tags, properties, a checkbox and child nodes. Every node opens as a page.

How a workspace is organised:
- The Calendar holds one day for each date. A day holds what the person wrote that day. A new node with no other home goes on today's day: give the parent "today", or a date as YYYY-MM-DD for another day. In the Calendar, only days hold nodes: a year or a month refuses them. A day whose tag has a Template shows that Template's nodes until the person writes in them: today and read_node list each one, marked drawn, and a write that names it makes it the day's own. Use such a node before adding one of the same name.
- Home is the person's own outline: the projects, areas and lists they built. Put a node there under the node they name.
- The Library is kept by Aleph. It lists every tagged node, every node in two or more places, and nodes that only a link names. Never add or move a node into it. A tagged node made on a day stays on that day, and the Library lists it too: leave it where it is.
- A tag, such as #book or #task, says what kind of thing a node is, and gives its nodes properties. A property is a named slot holding a value on one node: Author is “George Eliot”, Status is Active, Project is the node “Greenhouse rebuild”. A value is text, a number, a date, one of the property's options, or another node. tags_and_properties lists the workspace's tags and properties. Use the ones it has, spelt as it spells them. Any node can hold any property, whether or not one of its tags gives it. A node can also hold a key no property defines, written outside Aleph: read_node shows it, a search finds it by its name, and tags_and_properties lists it under keys. A tag named in a write that no node carries yet is made new; make one only when the person asks.
- A node can appear in several places. Each place shows the same node, so an edit shows in all of them. references lists a node's places, the nodes whose text mentions it, and the properties holding it as a value. To mention a node in text, write its link: [[id:<id>][<its text>]]. A node whose whole text is one link shows the linked node in that place.
- A task is a node with a checkbox, open or done. tick marks it done; untick opens it again. add_nodes makes one with "task": "open". A tag can make every node carrying it a task.
- A search node lists every node that matches its search, and keeps the list current. add_search_node makes one; read_search_node reads what it lists.
- A formula is a node whose text starts with =, as in Total =SUM(ABOVE). read_node gives its value; the file holds the formula alone. A formula whose value is a list gives its items in read_node: nodes by id and text, values as text, the first 200.
- A sentence can hold a formula between {= and }, as in We have {=[[Left]]*2} left. read_node lists each with its value; the file holds the formula alone.
- A property set by a formula works out its value for each node that has it. read_node shows the value; set_property and clear_property can’t write it. A tag can build the text of each node carrying it from the node’s properties: read_node gives such a node’s text as the tag builds it, and typed, the text written in it, which is what edit_node writes.

How to work:
- Follow the workspace's own pattern. Before adding a node of a kind it already holds (a task, a book, a person), read one or two of them with tagged and read_node, and add yours the same way: the same tag, the same properties, the same kind of parent.
- Find a node with search, by its words, or with search_by_meaning when the person describes it in other words. Read it before changing it.
- When the person tells you something about a node in their workspace without asking you to change it, such as a project paused or a book's author, offer to record it: name the node, the property and the value, and write it once they say yes.
- An id can be given by its first 8 characters.
- Each write reaches the workspace at once, as one step the person can undo in Aleph, named for this app.
- Speak of the workspace in Aleph's words: node, place, page, tag, property, value, task (open or done), search node, the Calendar, the Library, Home, the Trash.`

const ID = { type: 'string', description: "A node's id or its first 8 characters; 'today' or YYYY-MM-DD for a day." }
const AT = { type: 'string', enum: ['first', 'last'], description: "Where among the parent's child nodes: 'last' by default." }
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false })
const NODE_VALUE = { anyOf: [{ type: 'string' }, { type: 'number' }, object({ node: ID }, ['node'])] }
const NODE = object(
  {
    text: { type: 'string', description: 'One line. A link [[id:<id>][<text>]] mentions a node.' },
    note: { type: 'string', description: 'One line, with no links.' },
    tags: { type: 'array', items: { type: 'string' }, description: 'Tag names, without #.' },
    properties: {
      type: 'object',
      additionalProperties: { anyOf: [...NODE_VALUE.anyOf, { type: 'array', items: NODE_VALUE }] },
      description: 'Property name to value: text, a number, an option by its name, a date as YYYY-MM-DD, or {"node": id}. A list for several values.',
    },
    task: { type: 'string', enum: ['open', 'done'], description: 'Gives the node a checkbox.' },
    children: { type: 'array', items: { type: 'object' }, description: 'Child nodes, each written as this node is.' },
  },
  ['text'],
)
const LIMIT_20 = { type: 'number', description: '20 by default, 100 at most.' }
const LIMIT_50 = { type: 'number', description: '50 by default, 200 at most.' }
const TAG = { type: 'string', description: 'Without #.' }
const QUERY = {
  type: 'object',
  description: `What the search node finds: one condition, or several joined, as Aleph keeps it in the file.
- {"kind":"all","children":[…]}: every condition holds. "any": at least one. {"kind":"not","child":{…}}: the condition fails.
- {"kind":"tag","tags":["book"],"op":"has-any"}: by tag. op: has-any (the default), has-all, exists (any tag), not-exists (no tag). A tag includes the tags that extend it.
- {"kind":"property","key":"Status","op":"eq","values":["Active"]}: by a property's value. "key" names a property, or a key nodes hold that no property defines. op: eq (is), neq (is not, or empty), has-any (is one of), has-all, exists (holds a value), not-exists (empty), lt, lte, gt, gte (numbers and dates). A value: text, a number, an option's name, a date as YYYY-MM-DD or YYYY-MM-DDTHH:MM, "today" or "now" (they move with the clock), "this-day" (the date of the day the search node sits on), or {"node": id}.
- {"kind":"relation","relation":"child-of","target":id}: by where a node sits or what it links. relation: child-of, parent-of, descendant-of, ancestor-of, links-to, linked-from, references (links, places and values naming the target), part-of (along part-of properties; "depth" for how many steps, left out for the whole chain), made-at (written at a location, or one inside it). target: an id; "this" for the node the search node sits under; "this-parent" for that node's parent.
- {"kind":"text","text":"seed trays"}: every word, each the start of a word, in the text, other names or note. "exact": true for the words in that order.
- {"kind":"meaning","text":"winter planting","count":25}: the count nodes closest in meaning among what the other conditions allow. Never inside not.
- {"kind":"task","state":"open"}: open, done, or any.
- {"kind":"time","field":"created","op":"within","days":7}: "field": created, edited, or done (when a task was ticked). op: on, before or after a "date" (YYYY-MM-DD; YYYY-MM-DDTHH:MM with before and after; "today" with on; "this-day" with on, before and after), or within the last "days".
- {"kind":"shape","shape":"multi-placed"}: in two or more places. "children": has child nodes.
- {"kind":"block-kind","is":"search"}: search, code, quote, trail, link, number, date or formula.
- {"kind":"origin","from":"app"}: written outside Aleph's own typing: elsewhere, pasted, phone or app. "edited": "yes" or "no", whether the person edited it since.
Example, the open tasks of a project held in a Project property: {"kind":"all","children":[{"kind":"task","state":"open"},{"kind":"property","key":"Project","op":"eq","values":[{"node":"0196f3a2"}]}]}`,
}

const READ = { readOnlyHint: true, openWorldHint: false } as const
const WRITE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false } as const
const ADD = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const

export const TOOLS: ToolDef[] = [
  {
    // A client may keep the connection's instructions from the model: Claude
    // Desktop does (the Desktop run of 2026-11-26), and shows it each tool's
    // name and description alone. The guide is one call away there.
    name: 'workspace_guide',
    title: 'Workspace guide',
    description:
      "Read this once in a chat, before the first write: how the person's Aleph workspace is organised and how to work in it. Skip it when Aleph's guide is already in your instructions.",
    inputSchema: object({}),
    annotations: READ,
  },
  {
    name: 'search',
    title: 'Search',
    description:
      "Finds nodes by their words, as Aleph's search box does: nodes named by the words first, then nodes whose text or note holds every word (each word the start of a word, accents and case aside), then, once search by meaning is ready, nodes close in meaning. Answers each node's id, text, tags, task state and the nodes it mentions. Use it to find a node before reading or changing it.",
    inputSchema: object({ query: { type: 'string' }, limit: LIMIT_20 }, ['query']),
    annotations: READ,
  },
  {
    name: 'search_by_meaning',
    title: 'Search by meaning',
    description:
      'Finds the nodes closest in meaning to a text, whatever words or language they use, closest first. Use it when search finds nothing, or the person describes a node in their own words. Finds nothing while Aleph is still getting search by meaning ready.',
    inputSchema: object({ text: { type: 'string' }, limit: LIMIT_20 }, ['text']),
    annotations: READ,
  },
  {
    name: 'read_node',
    title: 'Read a node',
    description:
      "A node's page: its text, note, tags, task state, every property its tags give it with the values it holds, how many places it appears in, and its child nodes to a depth, each with its id, text, tags, task state and the nodes it mentions. A day by 'today' or its date; a day with nothing on it reads as empty, but for the nodes its tag's Template gives it. A day lists those it holds no copy of yet, each marked drawn, from before anything is on it, and a node copied from them lists those drawn under it: a write that names one makes it the day's own first. For a search node, its search and how many nodes it lists: read_search_node reads them. For a formula, its value next to its text, or its error, or that it is still being worked out. For a sentence that holds formulas, each with its value.",
    inputSchema: object({ id: ID, depth: { type: 'number', description: 'Levels of child nodes, 1 to 4; 2 by default.' } }, ['id']),
    annotations: READ,
  },
  {
    name: 'references',
    title: 'Places and references',
    description:
      "Where a node appears and what names it: its places (each parent it sits under, with that parent's path), the nodes whose text mentions it, and the properties holding it as a value, with the nodes holding them; for a property, the nodes holding it that none of their tags gives it to. Use it to find a node's other places. Up to 50 of each.",
    inputSchema: object({ id: ID }, ['id']),
    annotations: READ,
  },
  {
    name: 'today',
    title: 'Today',
    description:
      "Today's day in the Calendar: its date and its child nodes, with the nodes its tag's Template gives it that it holds no copy of yet, marked drawn. The same as read_node with 'today'.",
    inputSchema: object({}),
    annotations: READ,
  },
  {
    name: 'tagged',
    title: 'Nodes with a tag',
    description: 'The nodes carrying a tag. Read one or two before adding a node of that kind, and add yours the same way.',
    inputSchema: object({ tag: TAG, limit: LIMIT_50 }, ['tag']),
    annotations: READ,
  },
  {
    name: 'tags_and_properties',
    title: 'Tags and properties',
    description:
      "The workspace's tags, each with how many nodes carry it, the properties it gives them, the tags it extends, and whether it makes its nodes tasks; and its properties, each with what its values are (text, number, date, yes or no, or a node), whether a node holds one value or several, and its options when it has a fixed list; and the keys nodes hold that no property defines, which a search finds by name. Read it before tagging a node or setting a property.",
    inputSchema: object({}),
    annotations: READ,
  },
  {
    name: 'property_values',
    title: 'Values of a property',
    description: 'Every value a property holds across the workspace, with how many nodes hold each. Use it to match the values already in use.',
    inputSchema: object({ property: { type: 'string' } }, ['property']),
    annotations: READ,
  },
  {
    name: 'read_search_node',
    title: 'Read a search node',
    description:
      'What a search node lists, in the order it shows them: each node\'s id, text, tags, task state, the nodes it mentions, and the path to where it lives. Also its search, in the form add_search_node takes. A search node lists 200 nodes at most; "total" counts them, and "more" says whether more nodes lie past this page.',
    inputSchema: object({ id: ID, offset: { type: 'number', description: '0 by default.' }, limit: LIMIT_50 }, ['id']),
    annotations: READ,
  },
  {
    name: 'add_nodes',
    title: 'Add nodes',
    description:
      "Makes new nodes under a parent, in the order given: 'today' or a date (YYYY-MM-DD) for a day in the Calendar, or a node's id. A node with no other home the person named goes on today's day. Each new node takes its text, and may take a note, tags, properties, a checkbox and child nodes. Answers each new node's id.",
    inputSchema: object({ parent: ID, nodes: { type: 'array', items: NODE }, at: AT }, ['parent', 'nodes']),
    annotations: ADD,
  },
  {
    name: 'edit_node',
    title: 'Edit a node',
    description: "Changes a node's text, its note, or both. It changes the node in every place it appears.",
    inputSchema: object({ id: ID, text: { type: 'string', description: 'One line.' }, note: { type: 'string', description: 'One line, with no links; empty takes the note away.' } }, ['id']),
    annotations: WRITE,
  },
  {
    name: 'move_node',
    title: 'Move a node',
    description: 'Moves a node from one place to under another parent. For a node in several places, from names the parent it leaves. Never into the Library, the Calendar, a year or a month.',
    inputSchema: object({ id: ID, to: ID, from: ID, at: AT }, ['id', 'to']),
    annotations: WRITE,
  },
  {
    name: 'delete_node',
    title: 'Delete a node',
    description: 'Deletes a node: it leaves every place it appears in and goes to the Trash, with the child nodes only it holds. An empty node, with no text and nothing on it or under it, skips the Trash and is gone for good. Undo in Aleph brings either back.',
    inputSchema: object({ id: ID }, ['id']),
    annotations: WRITE,
  },
  {
    name: 'set_property',
    title: 'Set a property',
    description:
      "Gives a node a property's value: text, a number, a date as YYYY-MM-DD, one of its options by name (value), or another node by its id (node). A property holding one value has it replaced; one holding several gains it. Any node can take any property, whether or not its tags give it. A name no property has makes a new Text property holding several values, as Aleph makes one; nodes holding a key that name slugs to take it too. tags_and_properties lists the properties: use one when it fits.",
    inputSchema: object({ id: ID, property: { type: 'string' }, value: { type: ['string', 'number'] }, node: ID }, ['id', 'property']),
    annotations: WRITE,
  },
  {
    name: 'clear_property',
    title: 'Clear a property',
    description: 'Takes every value of a property off a node.',
    inputSchema: object({ id: ID, property: { type: 'string' } }, ['id', 'property']),
    annotations: WRITE,
  },
  {
    name: 'tag',
    title: 'Add a tag',
    description: "Adds a tag to a node, which gives it the tag's properties and, for some tags, a checkbox. A tag no node carries yet is made new.",
    inputSchema: object({ id: ID, tag: TAG }, ['id', 'tag']),
    annotations: WRITE,
  },
  {
    name: 'untag',
    title: 'Remove a tag',
    description: 'Takes a tag off a node. The values its properties hold stay.',
    inputSchema: object({ id: ID, tag: TAG }, ['id', 'tag']),
    annotations: WRITE,
  },
  {
    name: 'tick',
    title: 'Mark done',
    description: 'Marks a task done. A node with no checkbox gains one, ticked.',
    inputSchema: object({ id: ID }, ['id']),
    annotations: WRITE,
  },
  {
    name: 'untick',
    title: 'Mark open',
    description: 'Marks a task open again. A node with no checkbox gains one, open.',
    inputSchema: object({ id: ID }, ['id']),
    annotations: WRITE,
  },
  {
    name: 'add_search_node',
    title: 'Add a search node',
    description:
      "Makes a search node under a parent: 'today' or a date for a day, or a node's id. With no place named, it goes on today's day. Answers its id, how many nodes it lists, and the first 20. A search that names a property, a tag or a node the workspace lacks is refused, with each problem named.",
    inputSchema: object({ parent: ID, title: { type: 'string', description: 'Its text; left out, it reads “Untitled search”.' }, query: QUERY, at: AT }, ['parent', 'query']),
    annotations: ADD,
  },
  {
    name: 'edit_search_node',
    title: 'Edit a search',
    description: "Replaces a search node's search, whole. Answers how many nodes it lists now, and the first 20. Its title changes with edit_node.",
    inputSchema: object({ id: ID, query: { type: 'object', description: 'As add_search_node takes it.' } }, ['id', 'query']),
    annotations: WRITE,
  },
]

/** What a tool answers: its text for the app, and for a write the step a window keeps. */
export interface ToolAnswer {
  text: string
  step?: ConnectionStep
}

type Args = Record<string, unknown>

const str = (x: Args, key: string): string => {
  const v = x[key]
  if (typeof v !== 'string' || v.trim() === '') throw AppError.invalidInput(`${key} is needed.`)
  return v
}
const opt = (x: Args, key: string): string | undefined => (typeof x[key] === 'string' ? (x[key]) : undefined)
const num = (x: Args, key: string, fallback: number, most: number, least = 1): number => {
  const v = x[key]
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(least, Math.min(most, Math.floor(v))) : fallback
}
const json = (value: unknown) => JSON.stringify(value, null, 2)
const contentOf = (ctx: Ctx, id: string) => (ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string | undefined) ?? ''

// --- refs -----------------------------------------------------------------------------

/** A day's block, found and never made: null while nothing is on that day. */
function findDay(ctx: Ctx, day: { y: number; m: number; d: number }): string | null {
  const year = findCalendarChild(ctx.db, DAYS_BLOCK_ID, 1, String(day.y))
  const month = year === null ? null : findCalendarChild(ctx.db, year, 2, monthHeading(day.y, day.m))
  return month === null ? null : findCalendarChild(ctx.db, month, 3, dayHeading(day.y, day.m, day.d))
}

/** An id or its start, as the app gives it. */
function idRef(ctx: Ctx, ref: string): string {
  const found = idFromApp(ctx.db, ref)
  if ('problem' in found) throw AppError.invalidInput(found.problem)
  return found.id
}

/** A ref to write under: a day by 'today' or its date, made when it isn't there; or a node's id. */
function nodeRef(ctx: Ctx, ref: string): string {
  const day = dayRef(ref)
  return day === null ? idRef(ctx, ref) : getOrCreateDate(ctx, day.y, day.m, day.d).dayId
}

/** A ref to read: a day not there yet reads as its date alone. */
function readRef(ctx: Ctx, ref: string): { id: string } | { id: null; date: string } {
  const day = dayRef(ref)
  if (day === null) return { id: idRef(ctx, ref) }
  const id = findDay(ctx, day)
  return id === null ? { id: null, date: day.iso } : { id }
}

/** A day's date, when the node is a day in the Calendar. */
function dayDate(ctx: Ctx, id: string): string | null {
  const date = readDayHeading(contentOf(ctx, id))
  if (date === null) return null
  const up = ctx.db.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck()
  const month = up.get(id) as string | undefined
  const year = month === undefined ? undefined : (up.get(month) as string | undefined)
  if (year === undefined || up.get(year) !== DAYS_BLOCK_ID) return null
  return `${date.y}-${String(date.m).padStart(2, '0')}-${String(date.d).padStart(2, '0')}`
}

const dayText = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number]
  return calendarLabel('day', dayHeading(y, m, d)) ?? iso
}

// --- what an app reads ----------------------------------------------------------------

const LINK = /\[\[id:([0-9a-f-]+)\]\[((?:(?!\]\]).)*)\]\]/gu

/** The nodes a text links to, each once, by id and label. */
function mentionsOf(content: string): Array<{ id: string; text: string }> {
  const out = new Map<string, string>()
  for (const m of content.matchAll(LINK)) if (!out.has(present(m[1]))) out.set(present(m[1]), unescapeOrgLabel(present(m[2])))
  return [...out].map(([id, text]) => ({ id, text }))
}

/** A node as an app reads it: its id, its text with links as their labels, its tags, its task, the nodes it mentions. */
function rowOf(ctx: Ctx, row: { block: { id: string; content: string; task?: string | null } }) {
  const tags = getBlockTags(ctx, row.block.id).map((t) => t.tag)
  const mentions = mentionsOf(row.block.content)
  return {
    id: row.block.id,
    text: shownText(ctx, row.block.id, row.block.content),
    ...formulaOf(ctx, row.block.id),
    ...(tags.length > 0 ? { tags } : {}),
    ...(row.block.task ? { task: row.block.task === 'todo' ? 'open' : row.block.task } : {}),
    ...(mentions.length > 0 ? { mentions } : {}),
  }
}

/** The child nodes to a depth, a day's drawn nodes among them, and a day not made yet as it will draw them (#1737). */
const rowsUnder = (ctx: Ctx, at: string | { date: string }, depth: number) => rowsWithDrawn(ctx, at, depth, (row) => rowOf(ctx, row))

const CALENDAR_LEVELS = ['year', 'month', 'day'] as const

/**
 * A path as an app reads it: each node's text above, from the top, Root left
 * out. The Calendar's years, months and days read as Aleph shows them
 * ("Friday, 20 November"), as read_node names a day.
 */
const pathOf = (ancestors: readonly AncestorEntry[]) => {
  const calendar = ancestors.findIndex((a) => a.blockId === DAYS_BLOCK_ID)
  return ancestors
    .flatMap((a, i) => {
      if (a.blockId === ROOT_BLOCK_ID) return []
      const level = calendar < 0 || i <= calendar ? undefined : CALENDAR_LEVELS[i - calendar - 1]
      return [(level === undefined ? null : calendarLabel(level, a.content)) ?? stripOrgLinks(a.content)]
    })
    .join(' › ')
}

/** A node's text as Aleph shows it: a day of the Calendar by its label, as read_node names it. */
function shownText(ctx: Ctx, id: string, content: string): string {
  const date = dayDate(ctx, id)
  return date === null ? stripOrgLinks(content) : dayText(date)
}

/**
 * Every property a node's tags give it and every one it holds, an empty one
 * as []. A value naming a node reads as {node, text}; text, a date or an
 * option as its text. A value's own block is unplaced, an option sits under
 * its Options, and a node sits where it lives. A property set by a formula
 * reads as the value worked out for the node, a value that is a formula as
 * its result (FX4 2.16).
 */
function propertiesOf(ctx: Ctx, id: string): Record<string, unknown[]> {
  const fixed = new Set(getPropertyDefinitions(ctx).filter((d) => d.valuesMode === 'fixed').map((d) => d.id))
  const placed = ctx.db.prepare('SELECT 1 FROM placements WHERE block_id = ? LIMIT 1').pluck()
  const out: Record<string, unknown[]> = {}
  for (const p of getBlockProperties(ctx, id)) {
    if (p.hidden === true) continue
    if (p.propertySetBy === 'formula' && p.propertyId !== null) {
      out[p.key] = computedForApp(ctx, id, p.propertyId)
      continue
    }
    out[p.key] = p.values.map((v) => {
      if (v.refBlockId === null || v.refBlockId === '') return stripOrgLinks(v.value)
      const result = formulaValueForApp(ctx, v.refBlockId)
      if (result !== undefined) return result
      const text = stripOrgLinks(v.value !== '' ? v.value : contentOf(ctx, v.refBlockId))
      return fixed.has(p.propertyId ?? '') || placed.get(v.refBlockId) === undefined ? text : { node: v.refBlockId, text: stripOrgLinks(contentOf(ctx, v.refBlockId)) }
    })
  }
  return out
}

/** What a search node lists, a page of it. */
async function searchPage(ctx: Ctx, id: string, offset: number, limit: number) {
  const query = getSearchQuery(ctx, id) ?? { filter: null }
  const rows = await executeSearchQuery(ctx, id, query)
  const page = rows.slice(offset, offset + limit)
  const starts = page.map((r) => pathParentId(ctx, r.block.id, r.placement.parentId))
  const paths = buildAncestorPaths(ctx, starts)
  return {
    id,
    text: stripOrgLinks(contentOf(ctx, id)),
    search: queryForApp(query.filter),
    total: rows.length,
    offset,
    more: offset + page.length < rows.length,
    rows: page.map((r, i) => ({ ...rowOf(ctx, r), path: pathOf(starts[i] === null ? [] : (paths.get(present(starts[i])) ?? [])) })),
  }
}

/** A parent as an app reads it: a day by its date. */
function parentOf(ctx: Ctx, id: string): { id: string; text: string } {
  const date = dayDate(ctx, id)
  return { id, text: date !== null ? dayText(date) : stripOrgLinks(contentOf(ctx, id)) }
}

const isSearchNode = (ctx: Ctx, id: string) => ctx.db.prepare('SELECT kind FROM blocks WHERE id = ?').pluck().get(id) === 'search'
const noSearchNode = (id: string) => AppError.invalidInput(`${id} is no search node: add_search_node makes one.`)

/** The workspace's tags and properties, as tags_and_properties answers them. */
function tagsAndProperties(ctx: Ctx) {
  const defs = getPropertyDefinitions(ctx)
  const nameOf = new Map(defs.map((d) => [d.id, d.name]))
  const tags = ctx.db
    .prepare('SELECT b.id, b.content AS name FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? AND b.id NOT IN (SELECT block_id FROM trash) ORDER BY p.position')
    .all(TAGS_BLOCK_ID) as Array<{ id: string; name: string }>
  const counts = tagCarrierCounts(ctx.db, tags.map((t) => t.name))
  const listed = tags
    .map((t) => {
      const properties = getTagFieldIds(ctx, t.name).flatMap((id) => (nameOf.has(id) ? [present(nameOf.get(id))] : []))
      const extend = getTagExtends(ctx, t.id).parents
      const tasks = getTagTask(ctx, t.id).effective?.mode === 'on'
      return {
        name: t.name,
        nodes: counts.get(t.name) ?? 0,
        ...(properties.length > 0 ? { properties } : {}),
        ...(extend.length > 0 ? { extends: extend } : {}),
        ...(tasks ? { tasks: true } : {}),
      }
    })
    .sort((a, b) => b.nodes - a.nodes)
    .slice(0, 200)
  const properties = defs.slice(0, 200).map((d) => {
    const options = d.valuesMode === 'fixed' ? optionsOf(ctx, d.id) : []
    const formula = d.setBy === 'formula' ? propertyFormulaText(ctx, d.id) : null
    return {
      name: d.name,
      values: valuesOf(d),
      several: d.multi,
      ...(formula !== null ? { formula } : {}),
      ...(d.valuesMode === 'fixed' ? { options: options.length > 30 ? [...options.slice(0, 30), `and ${options.length - 30} more`] : options } : {}),
    }
  })
  return { tags: listed, properties, ...keysOf(ctx) }
}

/** The keys nodes hold that no property defines (docs/plans/ad-hoc-keys.md): a search finds them by name. */
function keysOf(ctx: Ctx): { keys?: string[] } {
  const keys = bareKeys(ctx).slice(0, 200)
  return keys.length > 0 ? { keys } : {}
}

const valuesOf = (d: PropertyDefinition): string => {
  if (d.valuesMode === 'nodes') return 'node'
  switch (d.type) {
    case 'free':
      return 'text'
    case 'number':
      return 'number'
    case 'date':
      return 'date'
    case 'boolean':
      return 'yes or no'
    default:
      return 'node'
  }
}

// --- what an app writes ---------------------------------------------------------------

/** The text of a node, for a step's name. */
const labelOf = (ctx: Ctx, id: string) => {
  const date = dayDate(ctx, id)
  const text = date !== null ? dayText(date) : stripOrgLinks(contentOf(ctx, id)).trim()
  return text.length > 40 ? `${text.slice(0, 40)}…` : text || 'a node'
}

/** The definition an app names; refused when the workspace has none. */
function definitionOf(ctx: Ctx, name: string): PropertyDefinition {
  const def = propertyNamed(ctx, name)
  if (def === undefined) throw AppError.invalidInput(noProperty(name))
  return def
}

/** A value an app gives a property, as the ops take it: an option checked against the list. */
function valueFor(ctx: Ctx, def: PropertyDefinition, given: unknown): FieldValue {
  if (given !== null && typeof given === 'object' && !Array.isArray(given)) {
    const ref = (given as Args)['node']
    if (typeof ref !== 'string' || ref === '') throw AppError.invalidInput('node is needed.')
    return { ref: idRef(ctx, ref) }
  }
  if (typeof given !== 'string' && typeof given !== 'number') throw AppError.invalidInput('a value is text, a number or {"node": id}.')
  const text = String(given)
  if (def.valuesMode === 'fixed') {
    const options = optionsOf(ctx, def.id)
    const option = options.find((o) => o === text) ?? options.find((o) => o.toLowerCase() === text.trim().toLowerCase())
    if (option === undefined) throw AppError.invalidInput(`“${text}” is none of ${def.name}’s options: ${options.slice(0, 10).join(', ')}.`)
    return option
  }
  return text
}

/** A property's values on a node, as the ops give them back. */
function fieldValues(ctx: Ctx, id: string, field: string, holds: (p: BlockProperty) => boolean = (p) => p.key === field): WorkspaceOp[] {
  return getBlockProperties(ctx, id).filter(holds).flatMap((prop) => prop.values.map((v): WorkspaceOp => (typeof v.refBlockId === 'string' && v.refBlockId !== '' ? { op: 'field', id, field, ref: v.refBlockId } : { op: 'field', id, field, value: v.value })))
}

/** Runs a write's ops as the app, in one transaction; its step back and forth. */
function write(ctx: Ctx, app: string, label: string, ops: { redo: WorkspaceOp[]; undo: WorkspaceOp[]; first?: WorkspaceOp[] }): { text: string; step: ConnectionStep } {
  const { redo, undo } = ops
  const first = ops.first ?? redo
  const as: Ctx = { ...ctx, actor: app }
  const done = ctx.db.transaction(() => {
    const named = new Map<string, string>()
    return first.map((op) => applyOp(as, op, named))
  })()
  return { text: done.join('\n'), step: { app, label: `${app}: ${label}`, undo, redo } }
}

/**
 * Runs a step's ops, an undo's as you, a redo's as its app
 * (`apply_connection_ops`). A node one adds back whose whole text is one
 * link to a node in another place, with nothing under it, is made a place
 * of that node, as the step's first write made it and a load makes it: the
 * redo of a place `add_nodes` made (#83, docs/plans/redo-of-a-place.md).
 */
export function applyStepOps(ctx: Ctx, ops: WorkspaceOp[], app: string | null): string[] {
  const as: Ctx = app === null ? ctx : { ...ctx, actor: app }
  return ctx.db.transaction(() => {
    const named = new Map<string, string>()
    const done = ops.map((op) => applyOp(as, op, named))
    for (const op of ops) if (op.op === 'add' && op.id !== undefined && !op.parent.startsWith('$')) placeLinkRow(as, op.id)
    return done
  })()
}

const DEEPEST = 4

/** A node's properties as the fields an add writes. */
function fieldsOf(ctx: Ctx, props: unknown): Record<string, FieldValue | FieldValue[]> {
  const fields: Record<string, FieldValue | FieldValue[]> = {}
  if (props !== null && typeof props === 'object' && !Array.isArray(props)) {
    for (const [name, value] of Object.entries(props as Args)) {
      const def = definitionOf(ctx, name)
      fields[def.name] = Array.isArray(value) ? value.map((v) => valueFor(ctx, def, v)) : valueFor(ctx, def, value)
    }
  }
  return fields
}

/** add_nodes' nodes as ops, each child under its parent, in order; every name checked before anything is written. */
function nodesAsOps(ctx: Ctx, given: unknown[], where: { parent: string; at: 'first' | 'last'; depth: number }, out: { ops: WorkspaceOp[]; made: Array<{ id: string; text: string }> }): string[] {
  const { parent, at, depth } = where
  const { ops, made } = out
  if (depth > DEEPEST) throw AppError.invalidInput(`children go ${DEEPEST} levels deep at most.`)
  const ids: string[] = []
  given.forEach((raw, i) => {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw AppError.invalidInput('text is needed.')
    const n = raw as Args
    const text = str(n, 'text')
    const id = newBlockId()
    const fields = fieldsOf(ctx, n['properties'])
    const tags = Array.isArray(n['tags']) ? (n['tags'] as unknown[]).flatMap((t) => (typeof t === 'string' && tagFromApp(t) !== '' ? [tagFromApp(t)] : [])) : []
    ops.push({
      op: 'add',
      parent,
      text,
      id,
      at: i === 0 ? at : { after: present(ids[i - 1]) },
      ...(typeof n['note'] === 'string' ? { note: n['note'] } : {}),
      ...(tags.length > 0 ? { tags } : {}),
      ...(Object.keys(fields).length > 0 ? { fields } : {}),
    })
    const task = n['task']
    if (task !== undefined) {
      if (task !== 'open' && task !== 'done') throw AppError.invalidInput('task takes one of: open, done.')
      ops.push({ op: 'task', id, state: task === 'open' ? 'todo' : 'done' })
    }
    made.push({ id, text: stripOrgLinks(text) })
    ids.push(id)
    if (Array.isArray(n['children']) && n['children'].length > 0) nodesAsOps(ctx, n['children'], { parent: id, at: 'last', depth: depth + 1 }, out)
  })
  return ids
}

type Handler = (ctx: Ctx, app: string, x: Args) => Called<ToolAnswer>

const pageOfDay = (ctx: Ctx, date: string, depth = 2): ToolAnswer => ({ text: json({ date, text: dayText(date), rows: rowsUnder(ctx, { date }, depth) }) })

function readToday(ctx: Ctx): ToolAnswer {
  const found = readRef(ctx, 'today')
  if (found.id === null) return pageOfDay(ctx, found.date)
  const id = found.id
  getBlock(ctx, id)
  const date = dayDate(ctx, id)
  return { text: json({ id, date, text: dayText(present(date)), rows: rowsUnder(ctx, id, 2) }) }
}

async function readNode(ctx: Ctx, x: Args): Promise<ToolAnswer> {
  const found = readRef(ctx, str(x, 'id'))
  if (found.id === null) return pageOfDay(ctx, found.date, num(x, 'depth', 2, 4))
  const id = found.id
  const block = getBlock(ctx, id)
  const date = dayDate(ctx, id)
  const tags = getBlockTags(ctx, id).map((t) => t.tag)
  const search = isSearchNode(ctx, id) ? (getSearchQuery(ctx, id) ?? { filter: null }) : null
  const formulas = inlineFormulasOf(ctx, block)
  return {
    text: json({
      id,
      ...(date !== null ? { date } : {}),
      text: date !== null ? dayText(date) : stripOrgLinks(block.content),
      ...formulaOf(ctx, id, (node) => shownText(ctx, node, contentOf(ctx, node))),
      ...(formulas.length > 0 ? { formulas } : {}),
      ...(block.note ? { note: block.note } : {}),
      ...(tags.length > 0 ? { tags } : {}),
      ...(block.task ? { task: block.task === 'todo' ? 'open' : block.task } : {}),
      properties: propertiesOf(ctx, id),
      places: batchPlaceCounts(ctx, [id]).get(id)?.places ?? 0,
      ...(search !== null ? { search: queryForApp(search.filter), lists: (await executeSearchQuery(ctx, id, search)).length } : {}),
      rows: rowsUnder(ctx, id, num(x, 'depth', 2, 4)),
    }),
  }
}

async function readReferences(ctx: Ctx, x: Args): Promise<ToolAnswer> {
  const id = idRefOrDay(ctx, str(x, 'id'))
  // A node many values name has its holders kept first (EA15b part 9).
  await holdersReady(ctx, [id])
  const refs = getBlockReferences(ctx, id, 50, 0, 50, 0, 50, 0, null)
  return {
    text: json({
      places: refs.clonedIn.map((e) => ({ parent: { id: e.parent.block.id, text: shownText(ctx, e.parent.block.id, e.parent.block.content) }, path: pathOf(e.ancestors) })),
      mentions: refs.mentionedIn.map((e) => ({ ...rowOf(ctx, e), path: pathOf(e.ancestors) })),
      values: refs.appearsAsProperty.flatMap((g) => g.entries.map((e) => ({ property: g.propertyName, holder: rowOf(ctx, e), path: pathOf(e.ancestors) }))),
      ...(refs.heldBy.length > 0 ? { held: refs.heldBy.map((e) => ({ ...rowOf(ctx, e), path: pathOf(e.ancestors) })) } : {}),
    }),
  }
}

async function readSearchNode(ctx: Ctx, x: Args): Promise<ToolAnswer> {
  const id = idRef(ctx, str(x, 'id'))
  if (!isSearchNode(ctx, id)) throw noSearchNode(id)
  return { text: json(await searchPage(ctx, id, num(x, 'offset', 0, Number.MAX_SAFE_INTEGER, 0), num(x, 'limit', 50, 200))) }
}

/** The ops that undo add_nodes' new nodes (each new place taken out of its parent), and that make them again. */
function addNodesStep(ctx: Ctx, top: string[], ops: WorkspaceOp[], placed: Map<string, string>, where: { parent: string; at: 'first' | 'last' }): { undo: WorkspaceOp[]; redo: WorkspaceOp[] } {
  const { parent, at } = where
  const adds = ops.filter((op): op is Extract<WorkspaceOp, { op: 'add' }> => op.op === 'add')
  // A child made a place of another node (#82), with the child before it under the same parent.
  const inner = adds.flatMap((op, i) => {
    const id = op.id
    if (id === undefined || !placed.has(id) || top.includes(id)) return []
    let before: string | undefined
    for (const other of adds.slice(0, i)) if (other.parent === op.parent) before = other.id
    return [{ id, parent: op.parent, text: op.text, before }]
  })
  // Its undo takes each new place inside away first, so each new node at
  // the top goes whole, then each node and each new place at the top; its
  // redo makes them again, a place as the link it was made from, which
  // `applyStepOps` makes a place again (#83).
  const undo: WorkspaceOp[] = [
    ...[...inner].reverse().map((c): WorkspaceOp => ({ op: 'remove', id: present(placed.get(c.id)), from: c.parent })),
    ...[...top].reverse().map((id): WorkspaceOp => (placed.has(id) ? { op: 'remove', id: present(placed.get(id)), from: parent } : { op: 'take-away', id })),
  ]
  const redo: WorkspaceOp[] = top.map((id, i) => {
    if (!placed.has(id)) return { op: 'bring-back', id }
    const add = present(adds.find((op) => op.id === id))
    return { op: 'add', parent, text: add.text, id, at: i === 0 ? at : { after: present(top[i - 1]) } }
  })
  for (const c of inner) redo.push({ op: 'add', parent: c.parent, text: c.text, id: c.id, at: c.before === undefined ? 'first' : { after: c.before } })
  return { undo, redo }
}

function addNodes(ctx: Ctx, app: string, x: Args): ToolAnswer {
  const given = Array.isArray(x['nodes']) ? (x['nodes'] as unknown[]) : []
  if (given.length === 0) throw AppError.invalidInput('nodes is needed.')
  const at = x['at'] === 'first' ? 'first' : 'last'
  // Every name is checked before the day is made or anything is written.
  const ops: WorkspaceOp[] = []
  const made: Array<{ id: string; text: string }> = []
  const parentRef = str(x, 'parent')
  if (dayRef(parentRef) === null) idRef(ctx, parentRef)
  const placeholder = '$parent'
  const top = nodesAsOps(ctx, given, { parent: placeholder, at, depth: 1 }, { ops, made })
  const parent = nodeRef(ctx, parentRef)
  for (const op of ops) if (op.op === 'add' && op.parent === placeholder) op.parent = parent
  const label = `${top.length === 1 ? 'a node' : `${top.length} nodes`} under ${labelOf(ctx, parent)}`
  // In one transaction: the nodes, then each new node whose whole text is
  // one link to a node in another place, at the top or among the children
  // (#82), made a place of that node, as the blur and the load make it (the
  // clone rule, docs/plans/exact-clones.md).
  const as: Ctx = { ...ctx, actor: app }
  const placed = ctx.db.transaction(() => {
    const named = new Map<string, string>()
    for (const op of ops) applyOp(as, op, named)
    const out = new Map<string, string>()
    for (const op of ops) {
      if (op.op !== 'add' || op.id === undefined) continue
      const placed = placeLinkRow(as, op.id)
      if (placed !== null) out.set(op.id, placed.node)
    }
    return out
  })()
  const { undo, redo } = addNodesStep(ctx, top, ops, placed, { parent, at })
  const answer = made.map((m) => (placed.has(m.id) ? { id: present(placed.get(m.id)), text: stripOrgLinks(contentOf(ctx, present(placed.get(m.id)))), newPlace: true } : m))
  return { text: json({ parent: parentOf(ctx, parent), made: answer }), step: { app, label: `${app}: ${label}`, undo, redo } }
}

function editNode(ctx: Ctx, app: string, x: Args): ToolAnswer {
  const id = idRefOrDay(ctx, str(x, 'id'))
  const block = getBlock(ctx, id)
  const redo: WorkspaceOp[] = []
  const undo: WorkspaceOp[] = []
  const text = opt(x, 'text')
  const note = opt(x, 'note')
  if (text !== undefined) {
    redo.push({ op: 'text', id, text })
    undo.push({ op: 'text', id, text: block.content })
  }
  if (note !== undefined) {
    redo.push({ op: 'note', id, note })
    undo.push({ op: 'note', id, note: block.note ?? '' })
  }
  if (redo.length === 0) throw AppError.invalidInput('text or note is needed.')
  const label = `${app}: edited ${labelOf(ctx, id)}`
  // A text of one link to a node in another place puts a place of that
  // node where the edited node stood, as the blur does (backlog #1914).
  // Its undo takes the place away and brings the edited node back, and its
  // redo makes the place again.
  const as: Ctx = { ...ctx, actor: app }
  const { done, placed } = ctx.db.transaction(() => {
    const named = new Map<string, string>()
    const lines = redo.map((op) => applyOp(as, op, named))
    return { done: lines, placed: text === undefined ? null : placeLinkRow(as, id) }
  })()
  if (placed === null) return { text: done.join('\n'), step: { app, label, undo, redo } }
  return {
    text: [...done, placedLine(id, placed)].join('\n'),
    step: { app, label, undo: [{ op: 'remove', id: placed.node, from: placed.parent }, { op: 'bring-back', id }, ...undo], redo: [...redo, { op: 'clone', id }] },
  }
}

function moveNode(ctx: Ctx, app: string, x: Args): ToolAnswer {
  const db = ctx.db
  const id = idRef(ctx, str(x, 'id'))
  const to = nodeRef(ctx, str(x, 'to'))
  const from = opt(x, 'from')
  const place = placementOf(db, id, from === undefined ? null : idRefOrDay(ctx, from))
  const was = db.prepare('SELECT parent_id, position FROM placements WHERE id = ?').get(place) as { parent_id: string; position: string }
  const before = db
    .prepare('SELECT block_id FROM placements WHERE parent_id = ? AND position < ? ORDER BY position DESC LIMIT 1')
    .pluck()
    .get(was.parent_id, was.position) as string | undefined
  const at = x['at'] === 'first' ? 'first' : 'last'
  const redo: WorkspaceOp[] = [{ op: 'move', id, from: was.parent_id, to, at }]
  const undo: WorkspaceOp[] = [{ op: 'move', id, from: to, to: was.parent_id, at: before === undefined ? 'first' : { after: before } }]
  return write(ctx, app, `moved ${labelOf(ctx, id)} under ${labelOf(ctx, to)}`, { redo, undo })
}

function deleteNode(ctx: Ctx, app: string, x: Args): ToolAnswer {
  const id = idRef(ctx, str(x, 'id'))
  return write(ctx, app, `${labelOf(ctx, id)} to the Trash`, { redo: [{ op: 'trash', id }], undo: [{ op: 'bring-back', id }] })
}

/** What set_property writes: the value a person gave, or the node they named. */
function propertyRedo(ctx: Ctx, x: Args, id: string, def: PropertyDefinition): WorkspaceOp[] {
  const node = opt(x, 'node')
  const given = typeof x['value'] === 'number' ? x['value'] : opt(x, 'value')
  if (node === undefined && given === undefined) throw AppError.invalidInput('value or node is needed.')
  const value = valueFor(ctx, def, node !== undefined ? { node } : given)
  const field = def.name
  return [typeof value === 'string' ? { op: 'field', id, field, value } : { op: 'field', id, field, ref: value.ref }]
}

/** The property set_property names; a name no property has is a new Text one, as the picker makes it (backlog #3). */
function propertyToSet(ctx: Ctx, name: string): { def: PropertyDefinition; made: boolean } {
  const def = propertyNamed(ctx, name)
  if (def !== undefined) return { def, made: false }
  if (name.trim() === '') throw AppError.invalidInput('property is needed.')
  return { def: bareKeyDefinition(name.trim()), made: true }
}

const propertyTool =
  (clear: boolean): Handler =>
  (ctx, app, x) => {
    const id = idRefOrDay(ctx, str(x, 'id'))
    const { def, made } = clear ? { def: definitionOf(ctx, str(x, 'property')), made: false } : propertyToSet(ctx, str(x, 'property'))
    if (def.setBy === 'formula') throw AppError.invalidInput(setByFormulaWords(def.name))
    const field = def.name
    // A key the new property takes in is its value from then on: the undo puts it back as one.
    const slug = made ? slugifyPropertyName(field) : null
    const before = fieldValues(ctx, id, field, (p) => p.key === field || (p.propertyId === null && p.key === slug))
    const redo: WorkspaceOp[] = clear ? [{ op: 'unfield', id, field }] : propertyRedo(ctx, x, id, def)
    const first: WorkspaceOp[] = made ? [{ op: 'define', field, type: 'free', multi: true }, ...redo] : redo
    // Its undo and redo follow the nodes the write made and put in the Trash (backlog #1852).
    return fieldWriteStep(ctx.db, id, field, before, () => write(ctx, app, `${field} of ${labelOf(ctx, id)}`, { redo, undo: [], first }))
  }

const tagTool =
  (name: 'tag' | 'untag'): Handler =>
  (ctx, app, x) => {
    const id = idRefOrDay(ctx, str(x, 'id'))
    const tag = tagFromApp(str(x, 'tag'))
    if (tag === '') throw AppError.invalidInput('tag is needed.')
    const other = name === 'tag' ? 'untag' : 'tag'
    return write(ctx, app, `${name === 'tag' ? 'tagged' : 'untagged'} ${labelOf(ctx, id)} #${tag}`, { redo: [{ op: name, id, tag }], undo: [{ op: other, id, tag }] })
  }

const tickTool =
  (name: 'tick' | 'untick'): Handler =>
  (ctx, app, x) => {
    const id = idRef(ctx, str(x, 'id'))
    const state = (ctx.db.prepare('SELECT task_state FROM blocks WHERE id = ?').pluck().get(id) as 'todo' | 'done' | null | undefined) ?? null
    const next = name === 'tick' ? 'done' : 'todo'
    return write(ctx, app, `${name === 'tick' ? 'ticked' : 'unticked'} ${labelOf(ctx, id)}`, { redo: [{ op: 'task', id, state: next }], undo: [{ op: 'task', id, state }] })
  }

function addSearchNode(ctx: Ctx, app: string, x: Args): () => Promise<ToolAnswer> {
  // The search is read first: a refused one writes nothing, the day included.
  const filter = queryFromApp(ctx, x['query'])
  const parentRef = str(x, 'parent')
  if (dayRef(parentRef) === null) idRef(ctx, parentRef)
  const parent = nodeRef(ctx, parentRef)
  const title = opt(x, 'title')?.trim() ?? ''
  const id = newBlockId()
  const at = x['at'] === 'first' ? 'first' : 'last'
  const query: SearchQuery = { filter }
  const made: WorkspaceOp[] = [{ op: 'add', parent, text: title, id, at, query }]
  const label = `search node “${title === '' ? 'Untitled search' : title}” under ${labelOf(ctx, parent)}`
  const step = write(ctx, app, label, { redo: [{ op: 'bring-back', id }], undo: [{ op: 'take-away', id }], first: made }).step
  return async () => ({ text: json({ parent: parentOf(ctx, parent), ...(await searchPage(ctx, id, 0, 20)) }), step })
}

function editSearchNode(ctx: Ctx, app: string, x: Args): () => Promise<ToolAnswer> {
  const id = idRef(ctx, str(x, 'id'))
  if (!isSearchNode(ctx, id)) throw noSearchNode(id)
  const filter = queryFromApp(ctx, x['query'])
  const before = getSearchQuery(ctx, id) ?? { filter: null }
  const step = write(ctx, app, `the search of ${labelOf(ctx, id)}`, { redo: [{ op: 'query', id, query: { filter } }], undo: [{ op: 'query', id, query: before }] }).step
  return async () => ({ text: json(await searchPage(ctx, id, 0, 20)), step })
}

/** One handler for each tool a connection can call. */
const HANDLERS: Record<string, Handler> = {
  workspace_guide: () => ({ text: GUIDE }),
  search: async (ctx, _app, x) => ({ text: json((await searchAll(ctx, str(x, 'query'), num(x, 'limit', 20, 100))).map((r) => rowOf(ctx, r))) }),
  search_by_meaning: async (ctx, _app, x) => {
    const filter: FilterNode = { kind: 'meaning', text: str(x, 'text'), count: num(x, 'limit', 20, 100) }
    return { text: json((await executeSearchQuery(ctx, 'connection', { filter })).map((r) => rowOf(ctx, r))) }
  },
  read_node: (ctx, _app, x) => readNode(ctx, x),
  today: (ctx) => readToday(ctx),
  references: (ctx, _app, x) => readReferences(ctx, x),
  property_values: (ctx, _app, x) => ({ text: json(getPropertyValueCounts(ctx, definitionOf(ctx, str(x, 'property')).id)) }),
  tagged: (ctx, _app, x) => ({ text: json(readTaggedWindow(ctx, tagFromApp(str(x, 'tag')), 0, num(x, 'limit', 50, 200)).rows.map((e) => rowOf(ctx, e))) }),
  tags_and_properties: (ctx) => ({ text: json(tagsAndProperties(ctx)) }),
  read_search_node: (ctx, _app, x) => readSearchNode(ctx, x),
  add_nodes: addNodes,
  edit_node: editNode,
  move_node: moveNode,
  delete_node: deleteNode,
  set_property: propertyTool(false),
  clear_property: propertyTool(true),
  tag: tagTool('tag'),
  untag: tagTool('untag'),
  tick: tickTool('tick'),
  untick: tickTool('untick'),
  add_search_node: addSearchNode,
  edit_search_node: editSearchNode,
}

/** Tools renamed since an app may have read the list (docs/plans/mcp-guide.md, the renames, a6a7ecd1); each answers with its replacement, and none is an alias. */
export const FORMER_TOOL_NAMES: Record<string, string> = {
  add_rows: 'add_nodes',
  edit_row: 'edit_node',
  move_row: 'move_node',
  trash_row: 'delete_node',
  set_field: 'set_property',
  clear_field: 'clear_property',
  field_values: 'property_values',
}

/** The error for a name no tool has: the tools there are now, and for a former name the tool that replaced it. */
function unknownToolError(name: string): AppError {
  const replacement = Object.hasOwn(FORMER_TOOL_NAMES, name) ? FORMER_TOOL_NAMES[name] : undefined
  const now = replacement === undefined ? '' : ` ${replacement} replaced it.`
  return AppError.invalidInput(`no tool named “${name}”.${now} The tools are ${TOOLS.map((t) => t.name).join(', ')}.`)
}

/** Runs a tool for an app. */
export async function runTool(ctx: Ctx, app: string, name: string, x: Args): Promise<ToolAnswer> {
  const handler = Object.hasOwn(HANDLERS, name) ? HANDLERS[name] : undefined
  if (handler === undefined) throw unknownToolError(name)
  return makingDrawnCopies(ctx, TOOLS.find((t) => t.name === name), x, () => handler(ctx, app, x))
}

/** An id, or a day there already: a write to a day not made yet has nothing to change. */
function idRefOrDay(ctx: Ctx, ref: string): string {
  const found = readRef(ctx, ref)
  if (found.id === null) throw AppError.invalidInput(`nothing is on ${found.date} yet.`)
  return found.id
}
