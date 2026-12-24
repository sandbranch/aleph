// What a window shows of every live block, read through the services the
// window calls, and what a window would show wrongly after a change set
// (EA6, docs/plans/ea6-every-write-says-what-it-changed.md): the check
// `change-sets.test.ts` runs after each step of its cases and its walks.

import { expect } from 'vitest'
import { present, TAGS_BLOCK_ID, type BlockWithPlacement, type ChangeSet } from '@aleph/shared'
import type { Check } from './writer-workspace.js'
import type { ChangeSets, ChangeSetBody } from '../electron/main/change-sets.js'
import type { Ctx } from '../electron/main/services/context.js'
import { getBlockProperties } from '../electron/main/services/block-properties.js'
import { getPropertyDefinitions } from '../electron/main/services/property-definitions.js'
import { readTaggedWindow } from '../electron/main/services/tagged-window.js'
import { getBlockReferences, getInverseRelations } from '../electron/main/services/references.js'
import { getChildrenOf } from '../electron/main/services/child-rows.js'
import { readTrashWindows } from '../electron/main/services/trash-view.js'
import { listTagColors } from '../electron/main/services/tag-colors.js'
import { getTagExtends } from '../electron/main/services/tag-extends.js'
import { canTick, getTagTask } from '../electron/main/services/tag-tasks.js'
import { listFileNodes } from '../electron/main/services/asset-links.js'
import { listClippingIds } from '../electron/main/services/clippings.js'
import { listCalendarDays } from '../electron/main/services/calendar-blocks.js'
import { getClippingsTag } from '../electron/main/services/tag-clippings.js'
import { getTagChildTag } from '../electron/main/services/tag-children.js'

interface Shown {
  live: Set<string>
  /** Each live parent's rows, in order. */
  lists: Map<string, string[]>
  /**
   * Each row by its placement: the block's but its edited time, the time, its tags, its counts and marks, its view
   * place. The time is held apart: a write that moves it alone names the block in `edited` (#1910).
   */
  rows: Map<string, { parent: string; id: string; block: string; edited: number; tags: string; facts: string; view: string }>
  /** Each block's parents. */
  parents: Map<string, Set<string>>
  fields: Map<string, string>
  ticks: Map<string, boolean>
  /** Lists of entries, each a block shown by one of its places: References, inverse relations, a tag's page. */
  references: Map<string, Entries & { clips: string }>
  inverse: Map<string, Entries>
  /** Each tag's page, by name. */
  tagged: Map<string, Entries>
  /** The trash's entries, and each entry's row: its block's, and its counts. */
  trash: { shown: string; rows: Map<string, { block: string; facts: string }> }
  definitions: string
  tagSettings: string
  /** Each tag's task setting, and the fields and options it shows. */
  tagTasks: Map<string, { shown: string; ids: string[] }>
  /** The whole lists the links draw from (file chips, quote marks, day years). */
  fileNodes: { shown: string; ids: string[] }
  clippings: { shown: string; ids: string[] }
  days: { shown: string; ids: string[] }
}

/**
 * A list of entries as shown, the blocks it shows, and each entry's row by
 * its block: the block's, its tags, its counts, marks and facts.
 */
interface Entries {
  shown: string
  blocks: string[]
  rows: Map<string, string>
}

const ids = (entries: ReadonlyArray<{ placement: { id: string } }>) => entries.map((e) => e.placement.id)
/** A block as a row shows it, its edited time left out: the time is checked apart (#1910). */
const untimed = (block: { updatedAt: number }) => JSON.stringify({ ...block, updatedAt: null })
const blocksOf = (entries: ReadonlyArray<{ block: { id: string } }>) => entries.map((e) => e.block.id)
/** Each entry's row as it shows, by its place and block (EA6: an entry is a row its list brought). */
const entryRows = (entries: readonly BlockWithPlacement[]) =>
  new Map(
    entries.map((e) => [
      `${e.placement.id} ${e.block.id}`,
      JSON.stringify([untimed(e.block), e.tags ?? [], e.placementCount, e.propValueRefCount, e.referenceCount, e.isClone ?? null, e.facts ?? null]),
    ]),
  )

export function shown(ctx: Ctx): Shown {
  const live = new Set(ctx.db.prepare('SELECT id FROM blocks WHERE id NOT IN (SELECT block_id FROM trash) ORDER BY rowid').pluck().all() as string[])
  const parents = [...live]
  const lists = new Map<string, string[]>()
  const rows: Shown['rows'] = new Map()
  const parentsOf = new Map<string, Set<string>>()
  getChildrenOf(ctx, parents).forEach((children: BlockWithPlacement[], i) => {
    const parent = present(parents[i])
    lists.set(
      parent,
      children.map((c) => c.placement.id),
    )
    for (const c of children) {
      let into = parentsOf.get(c.block.id)
      if (into === undefined) parentsOf.set(c.block.id, (into = new Set()))
      into.add(parent)
      rows.set(c.placement.id, {
        parent,
        id: c.block.id,
        block: untimed(c.block),
        edited: c.block.updatedAt,
        tags: JSON.stringify(c.tags ?? []),
        facts: JSON.stringify([c.placementCount, c.propValueRefCount, c.referenceCount, c.isClone ?? null, c.orphan ?? null, c.facts ?? null]),
        view: JSON.stringify(c.view ?? null),
      })
    }
  })
  const fields = new Map<string, string>()
  const ticks = new Map<string, boolean>()
  const references = new Map<string, Entries & { clips: string }>()
  const inverse = new Map<string, Entries>()
  for (const id of live) {
    fields.set(id, JSON.stringify(getBlockProperties(ctx, id)))
    ticks.set(id, canTick(ctx.db, id))
    const r = getBlockReferences(ctx, id, 1000, 0, 1000, 0, 1000, 0, null)
    references.set(id, {
      shown: JSON.stringify([
        ids(r.mentionedIn),
        r.mentionedInTotal,
        r.clonedIn.map((c) => [c.parent.placement.id, c.clonedBlockId]),
        r.clonedInTotal,
        r.appearsAsProperty.map((g) => [g.propertyId, ids(g.entries), g.total]),
        ids(r.usedByTags),
        ids(r.extendedBy),
        ids(r.clippings),
      ]),
      clips: JSON.stringify([r.clipDocument, ids(r.clippedFrom), ids(r.otherClippings)]),
      blocks: [
        ...blocksOf(r.mentionedIn),
        ...r.clonedIn.map((c) => c.parent.block.id),
        ...r.appearsAsProperty.flatMap((g) => blocksOf(g.entries)),
        ...blocksOf(r.usedByTags),
        ...blocksOf(r.extendedBy),
        ...blocksOf(r.clippings),
        ...blocksOf(r.clippedFrom),
        ...blocksOf(r.otherClippings),
      ],
      rows: entryRows([
        ...r.mentionedIn,
        ...r.clonedIn.map((c) => c.parent),
        ...r.appearsAsProperty.flatMap((g) => g.entries),
        ...r.usedByTags,
        ...r.extendedBy,
        ...r.clippings,
        ...r.clippedFrom,
        ...r.otherClippings,
      ]),
    })
    const relations = getInverseRelations(ctx, id)
    inverse.set(id, {
      shown: JSON.stringify(relations.map((rel) => [rel.name, rel.propertyIds, ids(rel.entries)])),
      blocks: relations.flatMap((rel) => blocksOf(rel.entries)),
      rows: entryRows(relations.flatMap((rel) => rel.entries)),
    })
  }
  const tagBlocks = ctx.db
    .prepare(`SELECT b.id, b.content FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = ? AND b.id NOT IN (SELECT block_id FROM trash)`)
    .all(TAGS_BLOCK_ID) as Array<{ id: string; content: string }>
  const names = new Set([...(ctx.db.prepare('SELECT DISTINCT tag FROM block_tags').pluck().all() as string[]), ...tagBlocks.map((t) => t.content)])
  const tagged = new Map(
    [...names].map((name) => {
      const page = readTaggedWindow(ctx, name, 0, 200).rows
      return [name, { shown: JSON.stringify(ids(page)), blocks: blocksOf(page), rows: entryRows(page) }]
    }),
  )
  return {
    live,
    lists,
    rows,
    parents: parentsOf,
    fields,
    ticks,
    references,
    inverse,
    tagged,
    trash: trashShown(ctx),
    definitions: JSON.stringify(getPropertyDefinitions(ctx)),
    tagSettings: JSON.stringify([listTagColors(ctx), tagBlocks.map((t) => [getTagExtends(ctx, t.id), getTagChildTag(ctx, t.id)]), getClippingsTag(ctx)]),
    tagTasks: new Map(
      tagBlocks.map((t) => {
        const task = getTagTask(ctx, t.id)
        return [t.id, { shown: JSON.stringify(task), ids: task.fields.flatMap((f) => [f.id, ...f.options.map((o) => o.id)]) }]
      }),
    ),
    fileNodes: (() => {
      const nodes = listFileNodes(ctx)
      return { shown: JSON.stringify(nodes), ids: nodes.map((n) => n.id) }
    })(),
    clippings: (() => {
      const ids = listClippingIds(ctx)
      return { shown: JSON.stringify(ids), ids }
    })(),
    days: (() => {
      const days = listCalendarDays(ctx.db)
      return { shown: JSON.stringify(days), ids: days.map((d) => d.blockId) }
    })(),
  }
}

function trashShown(ctx: Ctx): Shown['trash'] {
  const entries = present(readTrashWindows(ctx, [[0, Number.MAX_SAFE_INTEGER]])[0]).rows
  return {
    shown: JSON.stringify(entries.map((e) => [e.ids, e.trashedAt, e.entry.placement.id])),
    rows: new Map(
      entries.map((e) => [e.entry.block.id, { block: untimed(e.entry.block), facts: JSON.stringify([e.entry.placementCount, e.entry.referenceCount]) }]),
    ),
  }
}

/**
 * What a window would show wrongly after landing `changes`: each difference
 * between `before` and `after` that the change set doesn't name, by the
 * kinds that land it (docs/plans/ea6-every-write-says-what-it-changed.md,
 * The window lands change sets).
 */
export function unnamed(before: Shown, after: Shown, changes: ChangeSetBody | null): string[] {
  if (changes?.all === true) return []
  const c = changes ?? { blocks: [], lists: [], places: [], tags: [], tagNames: [], fields: [], refs: [], queries: [], results: [], related: [], globals: [] }
  const has = (xs: ReadonlyArray<string | null>, id: string | null) => xs.includes(id)
  // A block whose edited time alone moved, and the lists whose view reads the time (#1910).
  const edited = new Set((c.edited ?? []).map(([id]) => id))
  const editedLists = c.editedLists ?? []
  const global = (g: ChangeSet['globals'][number]) => c.globals.includes(g)
  // A row's counts and marks are read again for a block named in any of these.
  // A tag block's count is its carriers': a tag whose carriers changed names
  // its tag block in refs, and the tags it extends theirs.
  // A row's own list counts its rows and its tasks (`RowFacts`): a list named is its row's facts too.
  const facts = (id: string) => has(c.blocks, id) || has(c.places, id) || has(c.refs, id) || has(c.fields, id) || has(c.tags, id) || has(c.lists, id)
  // A row's links draw their targets' tags (`RowFacts.links`): a window reads
  // a list again whose rows link to a node whose tags changed, or one that
  // went to the trash or came back, as it knows from the rows it shows.
  const relinked = new Set([...c.tags, ...(global('trash') ? c.blocks : [])])
  const linksNamed = (...shown: string[]) =>
    shown.some((row) => {
      const links = (JSON.parse(row) as unknown[])
        .flat()
        .find((x): x is { links: Record<string, unknown> } => typeof x === 'object' && x !== null && 'links' in x)
      return links !== undefined && Object.keys(links.links).some((id) => relinked.has(id))
    })
  // A tag's page, for a tag whose carriers changed: the drain names the tags
  // it extends too, so a window needs no lineage.
  const carriers = (name: string) => c.tagNames.includes(name)
  // An entry shows its block by one of its places, which the block's row
  // brings, and a tag's page keeps its entries newest first: a list of
  // entries changed with an entry's places or its row is named so.
  // An entry whose edited time alone moved may move in a list kept newest first: its list is read again (#1910).
  const entryMoved = (was: Entries, is: Entries) => [...was.blocks, ...is.blocks].some((id) => has(c.places, id) || has(c.blocks, id) || edited.has(id))
  const out: string[] = []
  // An entry is a row its list brought (EA6): its block, tags, counts and
  // facts change only where a kind that lands a row names its block.
  const entryRowsNamed = (label: string, was: Entries, is: Entries) => {
    for (const [key, row] of is.rows) {
      const before = was.rows.get(key)
      const block = present(key.split(' ')[1])
      if (before !== undefined && before !== row && !facts(block) && !linksNamed(before, row)) out.push(`the entry of ${block} in ${label}: ${before} → ${row}`)
    }
  }
  const both = [...after.live].filter((id) => before.live.has(id))

  for (const parent of both) {
    const was = before.lists.get(parent) ?? []
    const is = after.lists.get(parent) ?? []
    if (JSON.stringify(was) !== JSON.stringify(is) && !has(c.lists, parent) && !has(editedLists, parent)) out.push(`the rows under ${parent}`)
  }
  const rowsOf = (parent: string) => [before, after].flatMap((s) => (s.lists.get(parent) ?? []).map((placement) => present(s.rows.get(placement)).id))
  for (const [placement, is] of after.rows) {
    const was = before.rows.get(placement)
    if (was?.parent !== is.parent || !before.live.has(is.parent)) continue
    const block = is.id
    if (was.block !== is.block && !has(c.blocks, block)) out.push(`the row of ${block}: ${was.block} → ${is.block}`)
    if (was.edited !== is.edited && !has(c.blocks, block) && !edited.has(block)) out.push(`the edited time of ${block}: ${was.edited} → ${is.edited}`)
    if (was.tags !== is.tags && !has(c.tags, block)) out.push(`the tags of ${block}`)
    if (was.facts !== is.facts && !facts(block) && !linksNamed(was.facts, is.facts)) out.push(`the counts and marks of ${block}: ${was.facts} → ${is.facts}`)
    // A list whose view sorts, filters or groups is read whole when one of
    // its rows changes, since the row may move in it.
    if (
      was.view !== is.view &&
      !has(c.lists, is.parent) &&
      !has(editedLists, is.parent) &&
      !rowsOf(is.parent).some((id) => has(c.blocks, id) || has(c.fields, id) || has(c.tags, id))
    ) {
      out.push(`the view place of ${block} under ${is.parent}`)
    }
  }
  const fieldsNamed = (id: string) => has(c.fields, id) || has(c.tags, id) || global('definitions') || global('tag-settings')
  // A list landing brings its open rows' lists, a level at a time: what a
  // row has from where it is (the Calendar's years, months and days) comes
  // with a list named above it.
  const listAbove = (id: string): boolean => {
    let level = new Set([id])
    for (let depth = 0; depth < 4 && level.size > 0; depth++) {
      const up = new Set<string>()
      for (const at of level) for (const s of [before, after]) for (const p of s.parents.get(at) ?? []) up.add(p)
      if ([...up].some((p) => has(c.lists, p) || has(c.places, p))) return true
      level = up
    }
    return false
  }
  for (const id of both) {
    if (before.fields.get(id) !== after.fields.get(id) && !fieldsNamed(id))
      out.push(`the fields of ${id}: ${String(before.fields.get(id))} → ${String(after.fields.get(id))}`)
    if (before.ticks.get(id) !== after.ticks.get(id) && !fieldsNamed(id) && !facts(id) && !listAbove(id)) out.push(`whether ${id} can be ticked`)
    const references = [present(before.references.get(id)), present(after.references.get(id))] as const
    entryRowsNamed(`the References of ${id}`, ...references)
    if (references[0].shown !== references[1].shown) {
      // A field's heading or part-of switch, its own or a tag's, moves its
      // holders between References and a named section: the definitions.
      const named = has(c.refs, id) || has(c.places, id) || has(c.lists, id) || global('definitions') || entryMoved(...references)
      if (!named) out.push(`the References of ${id}: ${references[0].shown} → ${references[1].shown}`)
    }
    // A clipping's lists (its PDF's rows, the other clippings; 2026-11-13):
    // its page reads them again on the clippings, a file link and the trash
    // besides its own topic (useBlockReferences).
    if (references[0].clips !== references[1].clips) {
      const named =
        has(c.refs, id) ||
        has(c.places, id) ||
        has(c.lists, id) ||
        global('clippings') ||
        global('trash') ||
        c.refs.some((r) => !/^[0-9a-z]{8}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{12}$/.test(r)) ||
        entryMoved(...references)
      if (!named) out.push(`the clippings on the page of ${id}: ${references[0].clips} → ${references[1].clips}`)
    }
    const inverse = [present(before.inverse.get(id)), present(after.inverse.get(id))] as const
    entryRowsNamed(`the inverse relations of ${id}`, ...inverse)
    if (inverse[0].shown !== inverse[1].shown && !has(c.refs, id) && !global('definitions') && !entryMoved(...inverse)) {
      out.push(`the inverse relations of ${id}`)
    }
  }
  for (const [name, is] of after.tagged) {
    const was = before.tagged.get(name)
    if (was !== undefined) entryRowsNamed(`the page of #${name}`, was, is)
    if (was !== undefined && was.shown !== is.shown && !carriers(name) && !entryMoved(was, is)) out.push(`the page of #${name}`)
  }
  if (before.trash.shown !== after.trash.shown && !global('trash')) out.push('the trash')
  for (const [id, is] of after.trash.rows) {
    const was = before.trash.rows.get(id)
    if (was === undefined) continue
    if (was.block !== is.block && !has(c.blocks, id)) out.push(`the trash's row of ${id}`)
    if (was.facts !== is.facts && !facts(id)) out.push(`the counts of the trash's row of ${id}`)
  }
  if (before.definitions !== after.definitions && !global('definitions')) out.push('the definitions')
  // The whole lists the links draw from, as a window lands them, which knows
  // only what it read before: the file nodes by a file link, or a change to
  // one; the clippings by their own kind, or one of them; the days by their
  // own global alone (E110): a day's note, times and mentions change nothing
  // the list shows.
  const touched = (ids: readonly string[]) =>
    ids.some((id) => has(c.blocks, id) || has(c.places, id) || has(c.refs, id) || has(c.tags, id) || has(c.fields, id))
  if (before.fileNodes.shown !== after.fileNodes.shown && !c.refs.some((r) => !/^[0-9a-z]{8}-/.test(r)) && !touched(before.fileNodes.ids)) {
    out.push('the file nodes')
  }
  if (before.clippings.shown !== after.clippings.shown && !global('clippings') && !touched(before.clippings.ids)) out.push('the clippings')
  if (before.days.shown !== after.days.shown && !global('days')) out.push('the calendar days')
  if (before.tagSettings !== after.tagSettings && !global('tag-settings')) out.push("the tags' settings")
  // A tag's task setting shows its fields' definitions and their options.
  for (const [id, is] of after.tagTasks) {
    const was = before.tagTasks.get(id)
    if (was === undefined || was.shown === is.shown || global('tag-settings') || global('definitions')) continue
    const named = (shown: string) => has(c.blocks, shown) || has(c.lists, shown) || has(c.places, shown)
    if (![...was.ids, ...is.ids].some(named)) out.push(`the task setting of ${id}`)
  }
  return out
}

/** A `check` that drains after each step, and holds both checks; and what the steps' change sets were. */
export function checking(ctx: Ctx, changes: ChangeSets, misses: () => string): { check: Check; sent: ChangeSetBody[] } {
  let before = shown(ctx)
  const sent: ChangeSetBody[] = []
  const check = (label: string) => {
    const body = changes.drain()
    if (body !== null) sent.push(body)
    const missed = misses()
    if (missed !== '') expect.fail(`${label}: the change set missed rows the step wrote\n${missed}`)
    const after = shown(ctx)
    const wrong = unnamed(before, after, body)
    if (wrong.length > 0) expect.fail(`${label}: a window would show wrongly\n  ${wrong.join('\n  ')}\nchange set: ${JSON.stringify(body)}`)
    before = after
  }
  return { check, sent }
}
