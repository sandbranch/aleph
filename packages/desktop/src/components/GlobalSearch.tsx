import { useCallback, useEffect, useRef, useState } from 'react'
import type { BlockWithPlacement } from '@aleph/shared'
import { TAGS_BLOCK_ID, present } from '@aleph/shared'
import { useSearchAll } from '../hooks/useSearchAll.js'
import { TextInput } from './buttons/TextInput.js'
import { useSemanticStatus } from '../hooks/useSemanticSearch.js'
import { gettingReadyLine } from '../lib/meaning-status.js'
import { useEscapeLayer } from '../hooks/useEscapeLayer.js'
import { useOverlayLeave } from '../hooks/useOverlayLeave.js'
import { useNavigationContext } from '../contexts/NavigationContext.js'
import { useSidePane } from '../contexts/SidePaneContext.js'
import { useOpenElsewhere, type OpenKeys } from '../hooks/useOpenElsewhere.js'
import { formatKeys } from '../lib/actions.js'
import { contentToPlainText } from '../lib/render-links.js'
import { formatBlockLabel } from '../lib/calendar.js'
import { isModKey } from '../lib/keys.js'
import { insertLinkAt, releaseInsertTarget, type InsertTarget } from '../lib/insert-link.js'
import { readRecentSearches, rememberSearch } from '../lib/recent-searches.js'
import { workspaceService } from '../services/workspace-service.js'
import { SuggestionRow } from './SuggestionRow.js'
import { Icon } from './Icon.js'
import { EmptyState } from './EmptyState.js'
import { pointerMoved } from '../lib/pointer-moved.js'

interface GlobalSearchProps {
  onClose: () => void
  /** The row being edited when the box opened, for Cmd+Enter to link into. */
  insertTarget?: InsertTarget | null
  /** What the box opens searching for: a selection's text (docs/plans/selection-toolbar.md). */
  initialQuery?: string
  /** Opened for a new tab (lib/new-tab.ts): a result opens in one. */
  inNewTab?: boolean
}

const isTagBlock = (r: BlockWithPlacement) => r.placement.parentId === TAGS_BLOCK_ID

const PLAIN: OpenKeys = { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }

/**
 * Cmd+F (docs/plans/s3-search-box.md): one list under the box, what the text
 * holds and what the meaning index finds, merged and ranked in the main
 * process (your word, 2026-10-14). While the index fills, a line at the
 * panel's foot says how far it has got, where it can't move a result. A result opens here (Enter, a click), to the side
 * (Shift+Enter, a Shift+click) or in a new tab (Cmd+Shift+Enter, a
 * Cmd+click), and Cmd+Enter links it into the row being edited; the bottom
 * of the panel lists those keys (your answer, 2026-11-18).
 */
export function GlobalSearch({ onClose, insertTarget = null, initialQuery = '', inNewTab = false }: GlobalSearchProps) {
  const [query, setQuery] = useState(initialQuery)
  const [selectedIndex, setSelectedIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  // The scrim, and the field on it, fade out together.
  const backdropRef = useRef<HTMLDivElement>(null)
  useOverlayLeave(backdropRef)
  const { jumpToBlock, navigateToTag, openInNewTab } = useNavigationContext()
  const openElsewhere = useOpenElsewhere()
  const sidePane = useSidePane()

  const { results, pending } = useSearchAll(query)
  const status = useSemanticStatus()

  // The workspace's recent searches, newest first, and the one ↑ brought
  // back into the field: null once you type (your Inbox, 2026-10-27).
  const workspace = useRef<string | null>(null)
  const recent = useRef<string[]>([])
  const [recalled, setRecalled] = useState<number | null>(null)

  useEffect(() => {
    inputRef.current?.focus()
    let gone = false
    workspaceService.getStatus().then((s) => {
      if (gone || s.dir === null) return
      workspace.current = s.dir
      recent.current = readRecentSearches(s.dir)
    }).catch(() => { /* why: no workspace folder means no recent searches; the box opens empty. */ })
    return () => { gone = true }
  }, [])

  /** The search a result opened or linked: the newest of the recent ones. */
  const remember = useCallback(() => {
    if (workspace.current !== null) rememberSearch(workspace.current, query)
  }, [query])

  // The row the box holds goes back to its blur when the box closes by any
  // way not below (lib/insert-link.ts); a release already made is a no-op.
  // A link on its way (Cmd+Enter) lands in the row after the box is gone.
  const linking = useRef(false)
  useEffect(() => () => {
    if (insertTarget !== null && !linking.current) releaseInsertTarget(insertTarget, false)
  }, [insertTarget])

  /** Close with no link: back to the row (Escape), or let its blur run. */
  const leave = useCallback(
    (back: boolean) => {
      if (insertTarget !== null) releaseInsertTarget(insertTarget, back)
      onClose()
    },
    [insertTarget, onClose],
  )

  // Escape goes to the topmost overlay alone, through the stack.
  useEscapeLayer(() => { leave(true) })

  useEffect(() => {
    setSelectedIndex(0)
  }, [query])

  useEffect(() => {
    itemRefs.current[selectedIndex]?.scrollIntoView({ block: 'nearest' })
  }, [selectedIndex])

  const openResult = useCallback(
    async (result: BlockWithPlacement, keys: OpenKeys = PLAIN) => {
      const id = result.block.id
      remember()
      // The row the box holds settles before the view it sits in goes.
      if (insertTarget !== null) releaseInsertTarget(insertTarget, false)
      // Shift to the side, Cmd to a new tab, as a link's press does; a
      // result is a jump, so the side or the tab opens on the node alone,
      // a tag's page as a tag's row opens it.
      if (openElsewhere(id, keys)) {
        onClose()
        return
      }
      // For a new tab, the result opens in one, a tag's page too.
      if (inNewTab) {
        await openInNewTab(id)
        onClose()
        return
      }
      // Tag-anchor blocks (children of the Tags section) represent tags,
      // not user content. Hoisting into one yields an empty page rooted
      // at the Tags container — the breadcrumb collapses to "Home" and
      // the sidebar highlights Library by default. Route to the tag's
      // dedicated view instead so search-for-tag-name works as the user
      // expects.
      if (isTagBlock(result)) {
        const tagName = contentToPlainText(result.block.content || '').trim()
        if (tagName.length > 0) {
          navigateToTag(tagName)
          onClose()
          return
        }
      }
      // A result is a jump: the node where it lives, with no path
      // (docs/plans/library-out-of-paths.md, §1).
      await jumpToBlock(id, 'search')
      onClose()
    },
    [jumpToBlock, navigateToTag, openInNewTab, openElsewhere, onClose, insertTarget, inNewTab, remember],
  )

  // Cmd+Enter: a link to the result, at the caret of the row being edited.
  // A tag is no node to link to.
  const insertResult = useCallback(
    (result: BlockWithPlacement) => {
      if (insertTarget === null || isTagBlock(result)) return
      remember()
      // A day's link names no year: the link draws it (lib/day-years.ts).
      const label = formatBlockLabel(result.block.content, result.ancestors, 'never') || result.block.id.slice(0, 8)
      linking.current = true
      onClose()
      requestAnimationFrame(() => { insertLinkAt(insertTarget, result.block.id, label) })
    },
    [insertTarget, onClose, remember],
  )

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      // In an empty field, or on a search ↑ brought back, the arrows step
      // through the recent searches: ↑ an older one, ↓ a newer one, and
      // past the newest the field empties. Once you type, they move
      // through the results.
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.metaKey && !e.altKey && (recalled !== null || query === '')) {
        e.preventDefault()
        const at = e.key === 'ArrowUp' ? (recalled ?? -1) + 1 : (recalled ?? 0) - 1
        if (at < 0) {
          setRecalled(null)
          setQuery('')
        } else if (at < recent.current.length) {
          setRecalled(at)
          setQuery(present(recent.current[at]))
        }
        return
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSelectedIndex(i => Math.min(i + 1, Math.max(results.length - 1, 0)))
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSelectedIndex(i => Math.max(i - 1, 0))
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        const r = results[selectedIndex]
        if (!r) return
        // Cmd+Enter links; with Shift it opens a new tab.
        if (isModKey(e.nativeEvent) && !e.shiftKey) insertResult(r)
        else void openResult(r, e)
        return
      }
    },
    [results, selectedIndex, openResult, insertResult, recalled, query],
  )

  const row = (r: BlockWithPlacement, i: number) => {
    const text = formatBlockLabel(r.block.content || '', r.ancestors).trim()
    return (
      <button
        key={r.block.id}
        ref={el => { itemRefs.current[i] = el }}
        className={`global-search-item${i === selectedIndex ? ' global-search-item--selected' : ''}`}
        // The pointer selects a row by moving over it. A row the results
        // bring under a resting pointer gets a mouseenter too, and took the
        // selection from the best match, so Enter opened that row instead.
        onMouseMove={(e) => { if (pointerMoved(e)) setSelectedIndex(i) }}
        // A click with Shift or Cmd opens as it does everywhere.
        onMouseDown={e => {
          e.preventDefault()
          void openResult(r, e)
        }}
      >
        <SuggestionRow title={text} id={r.block.id} content={r.block.content} tags={r.tags} ancestors={r.ancestors} heldIn={r.heldIn} highlight={query} near={r.near} />
      </button>
    )
  }

  const typed = query.trim()
  const filling = status !== null && status.model !== null && status.total > 0 && status.indexed < status.total
  const nothing = results.length === 0 && !pending

  return (
    <div
      ref={backdropRef}
      className="global-search-backdrop"
      onMouseDown={e => {
        if (e.target === e.currentTarget) leave(false)
      }}
    >
      <div className="global-search-modal overlay-surface" role="dialog" aria-label="Search">
        <div className="global-search-input-row">
          <Icon name="search" size={20} className="global-search-icon" />
          <TextInput
            ref={inputRef}
            look="bare"
            clearable
            className="global-search-input"
            type="text"
            placeholder="Search blocks…"
            value={query}
            onChange={e => {
              setRecalled(null)
              setQuery(e.target.value)
            }}
            onKeyDown={handleKeyDown}
            // Search queries are often partial words, names, or block ids
            // — auto-correction and friends mangle them and surface the
            // wrong results.
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
          />
        </div>
        {typed !== '' && (
          <div className="global-search-results">
            {nothing ? <EmptyState size="list" className="global-search-empty">No results</EmptyState> : results.map((r, i) => row(r, i))}
          </div>
        )}
        {typed !== '' && results.length > 0 && (
          <div className="global-search-footer">
            <span><kbd>{formatKeys('Enter')}</kbd> {inNewTab ? 'Open in new tab' : 'Open'}</span>
            {sidePane.available && <span><kbd>{formatKeys('Shift+Enter')}</kbd> Open to the side</span>}
            {!inNewTab && <span><kbd>{formatKeys('Mod+Shift+Enter')}</kbd> Open in new tab</span>}
            {insertTarget !== null && <span><kbd>{formatKeys('Mod+Enter')}</kbd> Insert a link</span>}
          </div>
        )}
        {typed !== '' && filling && <div className="global-search-status">{gettingReadyLine(status)}</div>}
      </div>
    </div>
  )
}
