import { useRowList } from '../contexts/RowsModelContext.js'
import { RANK } from '../lib/visible-rows.js'
import { createContext, useCallback, useContext, useMemo } from 'react'
import { useRememberedState } from '../hooks/useRememberedState.js'
import { motion } from 'motion/react'
import type { ClonedInEntry, EntriesList, ReferenceEntry } from '@aleph/shared'
import { formatPropertyName, TAGS_BLOCK_ID, present } from '@aleph/shared'
import { useBlock } from '../hooks/useBlock.js'
import { useBlocksByTag } from '../hooks/useBlocksByTag.js'
import { useBlockReferences } from '../hooks/useBlockReferences.js'
import { useListWindow } from '../hooks/useListWindow.js'
import { linkTargetsOf, useDataVersion, useShowBlocks } from '../contexts/DataVersion.js'
import { useRowTravel } from '../contexts/RowTravel.js'
import { GRAPH_SETTLED_TOPIC } from '../services/data-version-bridge.js'
import { READ_PAST_VIEW } from '../lib/row-window.js'
import { RowWindow } from './outliner/RowWindow.js'
import { CollapseProvider } from '../contexts/CollapseContext.js'
import { InsidePortal } from '../contexts/PortalContext.js'
import { ExpansionDepthBoundary } from '../contexts/ExpansionDepthContext.js'
import { ListedBlockEntry, type EntryAction } from './ListedBlockEntry.js'
import { ClonedBlockEntry } from './ClonedBlockEntry.js'
import { DisclosureToggle } from './DisclosureToggle.js'
import { CollapsibleBody } from './CollapsibleBody.js'
import { localDataService } from '../services/local-data-service.js'
import { SPRING } from '../lib/motion.js'
import { Button } from './buttons/Button.js'
import { showToast } from '../lib/toast.js'

// ---------------------------------------------------------------------------
// ReferencesSection — master container
// ---------------------------------------------------------------------------

/** What the section's groups remember their open state under: its block's. */
export const RememberUnder = createContext<string | null>(null)

interface ReferencesSectionProps {
  /**
   * Where the section sits among its parent's sections (`RANK`): under a
   * row by default; a page's foot passes `referencesAtRoot`.
   */
  rank?: number | undefined
  blockId: string
  // Parent of the current placement of `blockId` in the hoist context.
  // Used to exclude that placement from the "Cloned in" list — the
  // hoisted view already shows it.
  currentParentId: string | null
  onHoist: (blockId: string, ancestorIds: string[], fullPath?: string[]) => void
  onNavigateAbsolute: (blockId: string, fullPath: string[]) => void
}

export function ReferencesSection({ blockId, currentParentId, onHoist, onNavigateAbsolute, rank = RANK.references }: ReferencesSectionProps) {
  // A tag block lists what carries it. This used to be `TagView`'s "Tagged
  // blocks" panel — the one thing the bespoke tag page had that the outliner
  // did not, and therefore the only reason the two pages could not be one.
  // It is a references subsection like any other: `useBlocksByTag` already
  // returns `ReferenceEntry[]`, the same shape every other subsection takes.
  const isTagBlock = currentParentId === TAGS_BLOCK_ID
  const { block: tagBlock } = useBlock(isTagBlock ? blockId : '')
  const tagName = isTagBlock ? (tagBlock?.content ?? '') : ''
  const { blocks: taggedBlocks, total: taggedTotal, loadMore: loadMoreTagged } = useBlocksByTag(tagName)
  // At a page's foot each long list scrolls through all its entries (EA10,
  // §5); under a row, "Show more…" reads the next page.
  const atPage = rank === RANK.referencesAtRoot
  const refsTopic = `references:${blockId}`
  const travel = useRowTravel()
  const {
    references,
    unlinkedMentions,
    loading,
    propertyPages,
    loadMoreMentions,
    loadMoreClones,
    loadMoreProperty,
    loadMoreUnlinked,
  } = useBlockReferences(blockId, currentParentId)
  const { bump } = useDataVersion()

  // Convert one unlinked text mention into a real `[[id:...]]` link in
  // the source block. The main process finds which of the node's names the
  // row holds (docs/plans/other-names.md).
  const handleLinkMention = useCallback(
    async (sourceBlockId: string) => {
      try {
        await localDataService.linkUnlinkedMention(sourceBlockId, blockId)
        // Its change set lands the source block's text and the panel, so
        // the entry moves out of "Unlinked mentions" into "Mentioned in".
        bump()
      } catch (err) {
        console.error('linkUnlinkedMention failed:', err)
        // The row changed since the list was read: say so, and read the list again.
        showToast('That row no longer names this node, so it wasn’t linked.', [], { failed: true })
        bump()
      }
    },
    [blockId, bump],
  )
  const linkMention = useMemo<EntryAction>(
    () => ({ label: 'Link this', title: 'Turn this mention into a link', run: (id) => void handleLinkMention(id) }),
    [handleLinkMention],
  )

  const hasTagged = isTagBlock && tagName !== ''

  if (loading || !references) return null

  const hasMentions = references.mentionedInTotal > 0
  const hasClones = references.clonedInTotal > 0
  const hasProperties = references.appearsAsProperty.some((g) => g.total > 0)
  const hasUsedByTags = references.usedByTags.length > 0
  const hasHeldBy = references.heldBy.length > 0
  const hasExtendedBy = references.extendedBy.length > 0
  // The clippings of the PDF this block holds (MD2b), wherever they are.
  const hasClippings = references.clippings.length > 0
  // A clipping's own page (your answer of 2026-11-13): the rows holding its
  // PDF, then the other clippings of the PDF.
  const hasClippedFrom = references.clippedFrom.length > 0
  const hasOtherClippings = references.otherClippings.length > 0
  // Drive visibility off the loaded entries — see useBlockReferences for
  // why we no longer trust `total` in isolation.
  const showUnlinked = (unlinkedMentions?.entries.length ?? 0) > 0

  if (
    !hasMentions && !hasClones && !hasProperties && !hasUsedByTags && !hasHeldBy && !hasExtendedBy &&
    !hasClippings && !hasClippedFrom && !hasOtherClippings && !showUnlinked && !hasTagged
  ) {
    return null
  }

  // Give the references panel its own collapse state — blocks listed here
  // default collapsed, user toggles don't leak into the main outliner's state.
  // Kept for the session by the block, with which groups are open
  // (`useRememberedState`): the page comes back with them as left.
  return (
    <RememberUnder.Provider value={`references:${blockId}`}>
    <CollapseProvider key={blockId} storageKey={null} rememberAs={`references:${blockId}`} defaultCollapsed>
      <ExpansionDepthBoundary>
      {/* One piece with the rows above it: in the commit of an edit that
          moves it, the heading and its rows travel together. Left out, the
          rows travelled on their own springs while the heading jumped. */}
      <motion.div className="references-section" layout="position" layoutDependency={travel} transition={SPRING.row}>
        <div className="references-heading">References</div>

        {hasTagged && (
          <ReferenceSubsection
            rank={rank}
            index={0}
            title="Tagged with this"
            entries={taggedBlocks}
            total={taggedTotal}
            defaultExpanded
            onLoadMore={loadMoreTagged}
            windowed={atPage ? { list: { kind: 'tagged', tag: tagName }, topics: [`blocks-by-tag:${tagName}`] } : undefined}
            onHoist={onHoist}
            onNavigateAbsolute={onNavigateAbsolute}
          />
        )}

        {hasMentions && (
          <ReferenceSubsection
            rank={rank}
            index={1}
            title="Mentioned in"
            entries={references.mentionedIn}
            total={references.mentionedInTotal}
            defaultExpanded
            onLoadMore={loadMoreMentions}
            windowed={atPage ? { list: { kind: 'mentions', blockId }, topics: [refsTopic] } : undefined}
            onHoist={onHoist}
            onNavigateAbsolute={onNavigateAbsolute}
          />
        )}

        {hasClones && (
          <ClonedInSubsection
            rank={rank}
            index={2}
            entries={references.clonedIn}
            total={references.clonedInTotal}
            onLoadMore={loadMoreClones}
            onHoist={onHoist}
            onNavigateAbsolute={onNavigateAbsolute}
          />
        )}

        {references.appearsAsProperty.map((group, i) => {
          const page = propertyPages.get(group.propertyId)
          if (!page || page.total === 0) return null
          return (
            <ReferenceSubsection
              key={group.propertyId}
              rank={rank}
              index={3 + i}
              title={`Appears as ${formatPropertyName(group.propertyName)}`}
              entries={page.entries}
              total={page.total}
              defaultExpanded
              onLoadMore={() => loadMoreProperty(group.propertyId)}
              windowed={atPage ? { list: { kind: 'field', blockId, name: group.propertyName }, topics: [refsTopic] } : undefined}
              onHoist={onHoist}
              onNavigateAbsolute={onNavigateAbsolute}
            />
          )
        })}

        {hasClippedFrom && (
          <ReferenceSubsection
            rank={rank}
            index={997}
            title="Clipped from"
            entries={references.clippedFrom}
            total={references.clippedFrom.length}
            defaultExpanded
            onHoist={onHoist}
            onNavigateAbsolute={onNavigateAbsolute}
          />
        )}

        {hasOtherClippings && (
          <ReferenceSubsection
            rank={rank}
            index={998}
            title="Other clippings"
            entries={references.otherClippings}
            total={references.otherClippings.length}
            defaultExpanded
            onHoist={onHoist}
            onNavigateAbsolute={onNavigateAbsolute}
          />
        )}

        {hasClippings && (
          // Every clipping of the PDF this block holds (MD2b), wherever it
          // is, each as its row: its mark opens the PDF at its place.
          <ReferenceSubsection
            rank={rank}
            index={999}
            title="Clippings"
            entries={references.clippings}
            total={references.clippings.length}
            defaultExpanded
            onHoist={onHoist}
            onNavigateAbsolute={onNavigateAbsolute}
          />
        )}

        {hasUsedByTags && (
          <ReferenceSubsection
            rank={rank}
            index={1000}
            title="Used by tags"
            entries={references.usedByTags}
            total={references.usedByTags.length}
            defaultExpanded
            onHoist={onHoist}
            onNavigateAbsolute={onNavigateAbsolute}
          />
        )}

        {hasHeldBy && (
          // The nodes holding this property with no tag giving it (docs/plans/ad-hoc-keys.md, step 4).
          <ReferenceSubsection
            rank={rank}
            index={1000.5}
            title="Held by"
            entries={references.heldBy}
            total={references.heldBy.length}
            defaultExpanded
            onHoist={onHoist}
            onNavigateAbsolute={onNavigateAbsolute}
          />
        )}

        {hasExtendedBy && (
          // The tags that extend this one (T7).
          <ReferenceSubsection
            rank={rank}
            index={1001}
            title="Extended by"
            entries={references.extendedBy}
            total={references.extendedBy.length}
            defaultExpanded
            onHoist={onHoist}
            onNavigateAbsolute={onNavigateAbsolute}
          />
        )}

        {showUnlinked && unlinkedMentions && (
          <ReferenceSubsection
            rank={rank}
            index={1002}
            title="Unlinked mentions"
            entries={unlinkedMentions.entries}
            total={unlinkedMentions.total}
            defaultExpanded={false}
            onLoadMore={loadMoreUnlinked}
            windowed={atPage ? { list: { kind: 'unlinked', blockId }, topics: [refsTopic, GRAPH_SETTLED_TOPIC] } : undefined}
            onHoist={onHoist}
            onNavigateAbsolute={onNavigateAbsolute}
            action={linkMention}
          />
        )}
      </motion.div>
      </ExpansionDepthBoundary>
    </CollapseProvider>
    </RememberUnder.Provider>
  )
}

// ---------------------------------------------------------------------------
// ReferenceSubsection — collapsible group
// ---------------------------------------------------------------------------

interface ReferenceSubsectionProps {
  /** The section's rank and this subsection's place in it, for the visible-rows model. */
  rank: number
  index: number
  title: string
  entries: ReferenceEntry[]
  total: number
  defaultExpanded: boolean
  /** Absent when the subsection has no paging — the tagged list loads whole. */
  onLoadMore?: (() => void | Promise<void>) | undefined
  onHoist: (blockId: string, ancestorIds: string[], fullPath?: string[]) => void
  onNavigateAbsolute: (blockId: string, fullPath: string[]) => void
  onToggle?: (expanded: boolean) => void
  /** A button after each entry's row: Unlinked mentions' "Link this", Related's "Link". */
  action?: EntryAction | undefined
  /**
   * The list the subsection shows, and the topics that change it: given at
   * a page's level, where a list longer than its first page scrolls
   * through every entry by window (EA10, §5) and "Show more…" goes.
   */
  windowed?: { list: EntriesList; topics: readonly string[] } | undefined
}

export function ReferenceSubsection({
  rank,
  index,
  title,
  entries,
  total,
  defaultExpanded,
  onLoadMore,
  onHoist,
  onNavigateAbsolute,
  onToggle,
  action,
  windowed,
}: ReferenceSubsectionProps) {
  const under = useContext(RememberUnder)
  // Inside a portal every group starts closed, a click opening it, and a
  // portal remembers its groups apart: the page's own stay as they were left.
  const inPortal = useContext(InsidePortal)
  const [expanded, setExpanded] = useRememberedState(
    under === null ? null : `${inPortal ? 'portal:' : ''}${under}:${title}`,
    defaultExpanded && !inPortal,
  )
  const scrolls = windowed !== undefined && total > entries.length
  // The entries' rows while open, for the visible-rows model; a window
  // registers the rows it holds.
  useRowList([rank, index], expanded && !scrolls ? entries.map((e) => e.placement.id) : [])

  const handleToggle = useCallback(() => {
    const next = !expanded
    setExpanded(next)
    onToggle?.(next)
  }, [expanded, onToggle, setExpanded])

  const showLoadMore = expanded && total > 0 && entries.length < total && !scrolls

  return (
    <div className="references-subsection">
      <DisclosureToggle
        expanded={expanded}
        onToggle={handleToggle}
        label={title}
        count={total >= 0 ? total : undefined}
      />

      <CollapsibleBody open={expanded} className="references-subsection-body">
          {scrolls ? (
            <EntriesWindow
              rank={rank}
              index={index}
              list={windowed.list}
              topics={windowed.topics}
              first={entries}
              total={total}
              onHoist={onHoist}
              onNavigateAbsolute={onNavigateAbsolute}
              action={action}
            />
          ) : entries.map((entry, index) => (
            <ListedBlockEntry
              key={`${entry.block.id}-${entry.placement.id}`}
              entry={entry}
              siblings={entries}
              selfIndex={index}
              onHoist={onHoist}
              onNavigateAbsolute={onNavigateAbsolute}
              action={action}
            />
          ))}
          {showLoadMore && (
            <Button
              variant="text"
              className="references-load-more"
              onClick={() => {
                void onLoadMore?.()
              }}
            >
              Show more…
            </Button>
          )}
      </CollapsibleBody>
    </div>
  )
}

// ---------------------------------------------------------------------------
// EntriesWindow — a long list of entries at a page's level, by window
// ---------------------------------------------------------------------------

/** The key a list's entry goes by in the window and the rows model: its place. */
const entryKey = (entry: ReferenceEntry) => entry.placement.id

/** The list's windows read in one call. */
function readWindows(list: EntriesList) {
  return (windows: ReadonlyArray<readonly [number, number]>) => localDataService.readEntriesWindows(windows.map(([start, count]) => ({ list, start, count })))
}

/**
 * A list of entries longer than its section's first page, at a page's level
 * (EA10, docs/plans/ea10-long-lists-by-window.md, §5): its length the
 * window's, the entries around the view read as it reaches them, each the
 * row its section draws (`ListedBlockEntry`, rule §10). An entry not yet
 * read stands at a row's height, empty, until it lands, in place with no
 * motion (D45, rule 2).
 */
function EntriesWindow({
  rank,
  index,
  list,
  topics,
  first,
  total,
  onHoist,
  onNavigateAbsolute,
  action,
}: {
  rank: number
  index: number
  list: EntriesList
  topics: readonly string[]
  first: ReferenceEntry[]
  total: number
  onHoist: (blockId: string, ancestorIds: string[], fullPath?: string[]) => void
  onNavigateAbsolute: (blockId: string, fullPath: string[]) => void
  action?: EntryAction | undefined
}) {
  const key = JSON.stringify(list)
  const read = useMemo(() => readWindows(list), [key])
  const held = useListWindow(key, read, topics, { entries: first, total }, `the window of ${key}`)
  const entries = useMemo(() => held.held.map(([, entry]) => entry), [held.held])
  useRowList([rank, index], entries.map(entryKey))
  // What it holds lands its topic as a section's entries do (EA6).
  useShowBlocks(present(topics[0]), entries.map((e) => e.block.id), [], linkTargetsOf(entries))
  const indexOf = useCallback((match: (entry: ReferenceEntry) => boolean) => held.held.find(([, entry]) => match(entry))?.[0] ?? -1, [held.held])
  return (
    <RowWindow
      count={held.length}
      keyAt={(i) => {
        const entry = held.at(i)
        return entry === undefined ? `gap:${i}` : entryKey(entry)
      }}
      indexOfKey={(k) => indexOf((entry) => entryKey(entry) === k)}
      indexOfBlock={(blockId) => indexOf((entry) => entry.block.id === blockId)}
      render={(i) => {
        const chunk = held.chunkOf(i)
        const entry = chunk?.entries[i - chunk.start]
        if (chunk === undefined || entry === undefined) return <div className="outline-window-gap" />
        return (
          <ListedBlockEntry
            key={`${entry.block.id}-${entry.placement.id}`}
            entry={entry}
            siblings={chunk.entries as ReferenceEntry[]}
            selfIndex={i - chunk.start}
            onHoist={onHoist}
            onNavigateAbsolute={onNavigateAbsolute}
            action={action}
          />
        )
      }}
      onShown={(lo, hi) => { held.want(lo - READ_PAST_VIEW, hi + READ_PAST_VIEW) }}
    />
  )
}

// ---------------------------------------------------------------------------
// ClonedInSubsection — same shape as ReferenceSubsection but renders
// ClonedInEntry items (parent block as OutlineItem, breadcrumbs to
// grandparent).
// ---------------------------------------------------------------------------

interface ClonedInSubsectionProps {
  rank: number
  index: number
  entries: ClonedInEntry[]
  total: number
  onLoadMore: () => void | Promise<void>
  onHoist: (blockId: string, ancestorIds: string[], fullPath?: string[]) => void
  onNavigateAbsolute: (blockId: string, fullPath: string[]) => void
}

function ClonedInSubsection({
  rank,
  index,
  entries,
  total,
  onLoadMore,
  onHoist,
  onNavigateAbsolute,
}: ClonedInSubsectionProps) {
  const under = useContext(RememberUnder)
  const [expanded, setExpanded] = useRememberedState(under === null ? null : `${under}:cloned`, true)
  // The parents' rows while open, for the visible-rows model.
  useRowList([rank, index], expanded ? entries.map((e) => e.parent.placement.id) : [])
  const handleToggle = useCallback(() => { setExpanded((e) => !e) }, [setExpanded])
  const showLoadMore = expanded && total > 0 && entries.length < total

  return (
    <div className="references-subsection">
      <DisclosureToggle
        expanded={expanded}
        onToggle={handleToggle}
        label="Cloned in"
        count={total >= 0 ? total : undefined}
      />

      <CollapsibleBody open={expanded} className="references-subsection-body">
          {entries.map((entry, index) => (
            <ClonedBlockEntry
              key={`${entry.parent.block.id}-${entry.parent.placement.id}`}
              entry={entry}
              siblings={entries}
              selfIndex={index}
              onHoist={onHoist}
              onNavigateAbsolute={onNavigateAbsolute}
            />
          ))}
          {showLoadMore && (
            <Button
              variant="text"
              className="references-load-more"
              onClick={() => {
                void onLoadMore()
              }}
            >
              Show more…
            </Button>
          )}
      </CollapsibleBody>
    </div>
  )
}

