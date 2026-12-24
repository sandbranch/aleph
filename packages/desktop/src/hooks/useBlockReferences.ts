import { useCallback, useEffect, useRef, useState } from 'react'
import { ENTRIES_PAGE, type BlockReferences, type BlockWithPlacement, type ReferenceEntry, type UnlinkedMentions, present } from '@aleph/shared'
import { localDataService } from '../services/local-data-service.js'
import { trackNamed } from '../services/graph-changes.js'
import { linkTargetsOf, useShowBlocks, useTopicVersion, useTopicVersions } from '../contexts/DataVersion.js'
import { useTravelLanding } from '../contexts/RowTravel.js'
import { FILE_LINKS_TOPIC, GRAPH_SETTLED_TOPIC } from '../services/data-version-bridge.js'
import { CLIPPINGS_TOPIC } from '../lib/land-changes.js'
import { useShownCheck } from '../lib/shown-check.js'
import { keepUnchangedReferences, keepUnchangedRows, samePlaces } from '../lib/keep-rows.js'

// A page of each group's entries under a row (`ENTRIES_PAGE`), "Show more…" reading the next.
const PAGE_SIZE = ENTRIES_PAGE

/**
 * How long the lists wait for Unlinked mentions once the others have come.
 * A page whose names many rows say reads them on the search thread first
 * (EA15b part 10, `unlinked-kept.ts`), about 0.15 s at 500k blocks: past
 * this the other lists show, and Unlinked mentions land when they come. At
 * a few thousand rows both come together, as one landing. 100 ms is where
 * a wait starts to feel slow.
 */
const UNLINKED_GRACE_MS = 100

/** `read`'s answer, or null when it hasn't come `ms` after the call. */
function within<T>(read: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => { resolve(null) }, ms)
  })
  return Promise.race([read, late]).finally(() => { clearTimeout(timer) })
}

interface PropertyPagination {
  offset: number
  entries: ReferenceEntry[]
  total: number
}

/** The node and the place it is shown from: what a read is for. */
function targetOf(blockId: string, currentParentId: string | null): string {
  return `${blockId}\u0000${currentParentId ?? ''}`
}

function pagesOf(refs: BlockReferences, offset: number): Map<string, PropertyPagination> {
  const pages = new Map<string, PropertyPagination>()
  for (const group of refs.appearsAsProperty) {
    pages.set(group.propertyId, { offset, entries: group.entries, total: group.total })
  }
  return pages
}

/** `next`, or `prev` when every page is as it was: the same entries' objects, offset and total. */
function keepPages(prev: Map<string, PropertyPagination>, next: Map<string, PropertyPagination>): Map<string, PropertyPagination> {
  if (prev.size !== next.size) return next
  for (const [id, page] of next) {
    const old = prev.get(id)
    if (old?.entries !== page.entries || old.offset !== page.offset || old.total !== page.total) return next
  }
  return prev
}

/** Each list's rows, in the panel's order: what moves when an entry comes, goes or moves. */
function rowsOf(refs: BlockReferences | null, unlinked: UnlinkedMentions | null, pages: Map<string, PropertyPagination>): BlockWithPlacement[][] {
  return [
    ...(refs === null
      ? []
      : [refs.mentionedIn, refs.clonedIn.map((e) => e.parent), refs.usedByTags, refs.heldBy, refs.extendedBy, refs.clippings]),
    unlinked?.entries ?? [],
    ...[...pages.values()].map((page) => page.entries),
  ]
}

/** Whether an entry came, went or moved between two reads of the panel. */
function entriesMoved(was: BlockWithPlacement[][], is: BlockWithPlacement[][]): boolean {
  return was.length !== is.length || was.some((rows, i) => !samePlaces(rows, present(is[i])))
}

/** Unlinked mentions with every entry as it was kept, or `prev` when nothing changed. */
function keepUnchangedUnlinked(prev: UnlinkedMentions | null, next: UnlinkedMentions): UnlinkedMentions {
  if (prev === null) return next
  const entries = keepUnchangedRows(prev.entries, next.entries)
  return entries === prev.entries && prev.total === next.total ? prev : { ...next, entries }
}

// A node's references read ahead of its section's mount (the continuous
// calendar's days, `useDayPreload`), so the section shows in the first
// frame. Read by the next mount while its topic hasn't moved; dropped once
// a fresh read arrives, or after a while unread.
const PRIME_TTL_MS = 30_000
const primed = new Map<string, { references: BlockReferences; unlinked: UnlinkedMentions; at: number; version: number }>()

function primedFor(target: string, version: number) {
  const p = primed.get(target)
  if (p === undefined) return null
  if (performance.now() - p.at > PRIME_TTL_MS || p.version !== version) {
    primed.delete(target)
    return null
  }
  return p
}

/** The first page of every list, as a mount reads it, primed if no edit moved them meanwhile. */
export async function preloadBlockReferences(
  blockId: string,
  currentParentId: string | null,
  versionOf: (topic: string) => number,
): Promise<void> {
  const topic = `references:${blockId}`
  const at = versionOf(topic)
  const [references, unlinked] = await Promise.all([
    localDataService.getBlockReferences(blockId, PAGE_SIZE, 0, PAGE_SIZE, 0, PAGE_SIZE, 0, currentParentId),
    localDataService.getUnlinkedMentions(blockId, PAGE_SIZE, 0),
  ])
  if (versionOf(topic) === at) primed.set(targetOf(blockId, currentParentId), { references, unlinked, at: performance.now(), version: at })
}

/** What a clipping's page watches besides its own topic: the clippings, file links, and the trash. */
const CLIPPING_TOPICS = [CLIPPINGS_TOPIC, FILE_LINKS_TOPIC, 'trash'] as const
const NO_TOPICS: readonly string[] = []

export function useBlockReferences(blockId: string, currentParentId: string | null) {
  // "references:<blockId>": what a change set names lands it (a link to the
  // block, a place of it, an entry's block changed; `lib/land-changes.ts`),
  // and callers (the "Link this" button on unlinked mentions) bump it.
  const refsVersion = useTopicVersion(`references:${blockId}`)
  // Unlinked mentions are a search of every text: read again when the
  // writes pause, as Related is.
  const settled = useTopicVersion(GRAPH_SETTLED_TOPIC)
  const land = useTravelLanding()

  // Read ahead, the lists show from the first render, and the mount's own
  // read replaces them quietly.
  const [start] = useState(() => primedFor(targetOf(blockId, currentParentId), refsVersion))
  const [references, setReferences] = useState<BlockReferences | null>(start?.references ?? null)
  const [unlinkedMentions, setUnlinkedMentions] = useState<UnlinkedMentions | null>(start?.unlinked ?? null)
  const [loading, setLoading] = useState(start === null)
  // A clipping's lists, its PDF's rows and the other clippings of the PDF,
  // change with a clipping made or trashed, a link to a file written, or a
  // row trashed or restored: watched on a clipping's page alone.
  const clipping = (references?.clipDocument ?? null) !== null
  const clipsVersion = useTopicVersions(clipping ? CLIPPING_TOPICS : NO_TOPICS)

  // Pagination offsets for mentions and clones
  const [mentionsOffset, setMentionsOffset] = useState(PAGE_SIZE)
  const [clonesOffset, setClonesOffset] = useState(PAGE_SIZE)
  const [unlinkedOffset, setUnlinkedOffset] = useState(PAGE_SIZE)

  // Per-property pagination: propertyId → { offset, entries, total }
  const [propertyPages, setPropertyPages] = useState<Map<string, PropertyPagination>>(() => (start === null ? new Map() : pagesOf(start.references, PAGE_SIZE)))

  // How far each list has been paged, read by a refresh without making the
  // fetch depend on it.
  const loaded = useRef({ mentions: PAGE_SIZE, clones: PAGE_SIZE, unlinked: PAGE_SIZE, property: PAGE_SIZE })
  loaded.current = {
    mentions: mentionsOffset,
    clones: clonesOffset,
    unlinked: unlinkedOffset,
    property: Math.max(PAGE_SIZE, ...[...propertyPages.values()].map((p) => p.offset)),
  }
  const shownTarget = useRef<string | null>(start === null ? null : targetOf(blockId, currentParentId))
  // The read after a prime lands as a load, not as an edit's refresh.
  const quiet = useRef(start !== null)
  // What the lists show, read by a refresh to tell whether it changed them.
  const shown = useRef({ references, unlinkedMentions, propertyPages })
  shown.current = { references, unlinkedMentions, propertyPages }

  // A new block (or placement) starts from the first page with nothing
  // shown. A refresh of the same one keeps what's on screen and swaps the
  // lists when they land, with the pages already loaded: blanking it
  // unmounted the section, its collapse state with it, so any edit
  // anywhere (a property value refreshed everything then) folded every row
  // a user had opened in the panel.
  useEffect(() => {
    const target = targetOf(blockId, currentParentId)
    const refresh = shownTarget.current === target
    shownTarget.current = target
    const travels = refresh && !quiet.current
    const limits = refresh
      ? loaded.current
      : { mentions: PAGE_SIZE, clones: PAGE_SIZE, unlinked: PAGE_SIZE, property: PAGE_SIZE }
    if (!refresh) {
      setLoading(true)
      setReferences(null)
      setUnlinkedMentions(null)
      setMentionsOffset(PAGE_SIZE)
      setClonesOffset(PAGE_SIZE)
      setUnlinkedOffset(PAGE_SIZE)
      setPropertyPages(new Map())
    }

    let stale = false
    // Load the first page of unlinked entries up front rather than just
    // the count — the previous "count first, entries on expand" split could
    // surface a header with stale total>0 from one query while the entries
    // query later returned nothing, leaving an empty section that
    // collapsed itself on expand. Entries and count still come in one
    // answer; the other lists wait for it a moment at most
    // (`UNLINKED_GRACE_MS`), and it lands alone when it comes later.
    const unlinkedRead = localDataService.getUnlinkedMentions(blockId, limits.unlinked, 0)
    unlinkedRead.catch(() => { /* why: the landing below meets this failure when it waits on the read. */ })
    localDataService
      .getBlockReferences(blockId, limits.mentions, 0, limits.clones, 0, limits.property, 0, currentParentId)
      .then(async (refs) => [refs, await within(unlinkedRead, UNLINKED_GRACE_MS)] as const)
      .then(([refs, unlinked]) => {
        if (stale) return
        primed.delete(target)
        quiet.current = false
        if (unlinked === null) {
          // Unlinked mentions come later: they land on what is shown then.
          unlinkedRead.then((late) => {
            if (stale) return
            const was = shown.current.unlinkedMentions
            const next = refresh || was !== null ? keepUnchangedUnlinked(was, late) : late
            if (next === was) return
            const show = () => { setUnlinkedMentions(next) }
            if (travels && entriesMoved(rowsOf(null, was, new Map()), rowsOf(null, next, new Map()))) land(show)
            else show()
          }, () => {})
        }
        // A write under the node reads its lists again (they leave out what
        // sits under it), and mostly finds them as they were: then nothing
        // renders, and no row travels. An entry as it was keeps its object,
        // so only the entries that changed render again (EA6).
        const now = shown.current
        const kept = refresh && now.references !== null ? keepUnchangedReferences(now.references, refs) : refs
        const keptUnlinked = unlinked === null ? now.unlinkedMentions : refresh ? keepUnchangedUnlinked(now.unlinkedMentions, unlinked) : unlinked
        const pages = keepPages(refresh ? now.propertyPages : new Map<string, PropertyPagination>(), pagesOf(kept, limits.property))
        if (refresh && kept === now.references && keptUnlinked === now.unlinkedMentions && pages === now.propertyPages) return
        const update = () => {
          setReferences(kept)
          setUnlinkedMentions(keptUnlinked)
          setPropertyPages(pages)
        }
        // A refresh of the lists on screen lets their rows travel, when an
        // entry came, went or moved. An entry changed in place (its facts, its
        // text) lands with no travel: a second travel after the edit's own
        // had every row measure and spring again (EA6's probe, Tab).
        if (travels && entriesMoved(rowsOf(now.references, now.unlinkedMentions, now.propertyPages), rowsOf(kept, keptUnlinked, pages))) land(update)
        else update()
      })
      .catch(() => {
        // A failed refresh leaves the panel as it was.
        if (!stale && !refresh) setReferences(null)
      })
      .finally(() => {
        if (!stale) setLoading(false)
      })
    return () => { stale = true }
  }, [blockId, currentParentId, refsVersion, clipsVersion, land])

  // What the change sets named since unlinked mentions were last read (EA9).
  const named = useRef<ReturnType<typeof trackNamed> | null>(null)
  useEffect(() => {
    const tracker = trackNamed()
    named.current = tracker
    return () => { tracker.stop() }
  }, [blockId])

  // First page of unlinked entries is loaded with the initial fetch above —
  // no separate fetch on expand needed. A pause in the writes reads them
  // again, as far as they were paged, when what the writes named could be
  // in them (EA9, docs/plans/ea9-semantic-index-by-change.md, §4): a block
  // listed, or one whose text now holds one of the page's names. A list
  // paged past what it shows reads again at every pause: the window can't
  // see the entries past its page.
  const settledAt = useRef(settled)
  useEffect(() => {
    if (settledAt.current === settled) return
    settledAt.current = settled
    const since = named.current?.take() ?? { ids: [], all: true }
    if (!since.all && since.ids.length === 0) return
    let stale = false
    const read = () =>
      localDataService.getUnlinkedMentions(blockId, loaded.current.unlinked, 0).then((unlinked) => {
        if (!stale) setUnlinkedMentions((prev) => keepUnchangedUnlinked(prev, unlinked))
      }, () => {})
    const listed = shown.current.unlinkedMentions
    const whole = listed !== null && listed.total <= listed.entries.length
    if (since.all || !whole || since.ids.some((id) => listed.entries.some((e) => e.block.id === id))) void read()
    else {
      localDataService.mentionsUnlinked(blockId, since.ids).then((could) => {
        if (could && !stale) void read()
      }, () => {})
    }
    return () => { stale = true }
  }, [blockId, settled])

  // The rows the lists show, by their entries: one changed or moved, or a
  // node one links to retagged, trashed or restored, and the lists read
  // again (EA6).
  const shownRows = references === null
    ? []
    : [
        ...references.mentionedIn,
        ...references.clonedIn.map((e) => e.parent),
        ...references.appearsAsProperty.flatMap((g) => g.entries),
        ...[...propertyPages.values()].flatMap((p) => p.entries),
        ...references.usedByTags,
        ...references.heldBy,
        ...references.extendedBy,
        ...references.clippings,
      ]
  useShowBlocks(`references:${blockId}`, [...new Set(shownRows.map((e) => e.block.id))].sort(), [], linkTargetsOf(shownRows))
  const firstPages =
    mentionsOffset === PAGE_SIZE && clonesOffset === PAGE_SIZE && [...propertyPages.values()].every((p) => p.offset === PAGE_SIZE)
  useShownCheck(
    references !== null && !loading && firstPages && shownTarget.current === targetOf(blockId, currentParentId)
      ? `the References of ${blockId}`
      : null,
    () => localDataService.getBlockReferences(blockId, PAGE_SIZE, 0, PAGE_SIZE, 0, PAGE_SIZE, 0, currentParentId),
    references,
  )

  const loadMoreMentions = useCallback(async () => {
    if (!references) return
    const result = await localDataService.getBlockReferences(
      blockId, PAGE_SIZE, mentionsOffset, 0, 0, 0, 0, currentParentId,
    )
    setReferences((prev) =>
      prev
        ? { ...prev, mentionedIn: [...prev.mentionedIn, ...result.mentionedIn] }
        : prev,
    )
    setMentionsOffset((o) => o + PAGE_SIZE)
  }, [blockId, mentionsOffset, references, currentParentId])

  const loadMoreClones = useCallback(async () => {
    if (!references) return
    const result = await localDataService.getBlockReferences(
      blockId, 0, 0, PAGE_SIZE, clonesOffset, 0, 0, currentParentId,
    )
    setReferences((prev) =>
      prev
        ? { ...prev, clonedIn: [...prev.clonedIn, ...result.clonedIn] }
        : prev,
    )
    setClonesOffset((o) => o + PAGE_SIZE)
  }, [blockId, clonesOffset, references, currentParentId])

  const loadMoreProperty = useCallback(async (propertyId: string) => {
    const page = propertyPages.get(propertyId)
    if (!page) return
    const result = await localDataService.getBlockReferences(
      blockId, 0, 0, 0, 0, PAGE_SIZE, page.offset, currentParentId,
    )
    // Find the matching property group in the result
    const group = result.appearsAsProperty.find((g) => g.propertyId === propertyId)
    if (!group) return
    setPropertyPages((prev) => {
      const next = new Map(prev)
      const existing = present(next.get(propertyId))
      next.set(propertyId, {
        offset: existing.offset + PAGE_SIZE,
        entries: [...existing.entries, ...group.entries],
        total: existing.total,
      })
      return next
    })
  }, [blockId, propertyPages, currentParentId])

  const loadMoreUnlinked = useCallback(async () => {
    if (!unlinkedMentions) return
    const result = await localDataService.getUnlinkedMentions(blockId, PAGE_SIZE, unlinkedOffset)
    setUnlinkedMentions((prev) =>
      prev
        ? { entries: [...prev.entries, ...result.entries], total: prev.total }
        : prev,
    )
    setUnlinkedOffset((o) => o + PAGE_SIZE)
  }, [blockId, unlinkedOffset, unlinkedMentions])

  return {
    references,
    unlinkedMentions,
    loading,
    propertyPages,
    loadMoreMentions,
    loadMoreClones,
    loadMoreProperty,
    loadMoreUnlinked,
  }
}
