import { canonicalTagName } from '@aleph/shared'
import { TagName } from './TagName.js'
import { TextInput } from './buttons/TextInput.js'
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MouseEvent, ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { Block, BlockWithPlacement } from '@aleph/shared'
import { contentToPlainText } from '../lib/render-links.js'
import { float, type FloatBoundary, type FloatOptions, type PlacedBox } from '../lib/floating.js'
import { useSelectedInView } from '../hooks/useSelectedInView.js'
import { useOverlayLeave } from '../hooks/useOverlayLeave.js'
import { useDismiss } from '../hooks/useDismiss.js'
import { getVisibleOffsetRect } from '../lib/editor-dom.js'
import { formatKeys, type PaletteAction } from '../lib/actions.js'
import { isModKey, stepSelection } from '../lib/keys.js'
import { formatBlockLabel } from '../lib/calendar.js'
import { SuggestionRow } from './SuggestionRow.js'
import type { MentionRow } from '../lib/mention-rows.js'
import { NEAR_LABEL } from '../lib/near-rows.js'
import { PROPERTY_TYPE_LABELS } from '../lib/property-type-labels.js'
import { entryKey, type FieldEntry } from '../hooks/useFieldNamePicker.js'
import { Button } from './buttons/Button.js'
import { EmptyState } from './EmptyState.js'
import { pointerMoved } from '../lib/pointer-moved.js'

/** The class a picked row of a popup takes. */
const SELECTED = ' mention-autocomplete-item--selected'

// Anchor to the trigger character (the `@` or `#` that opened the popup)
// rather than to the editor's left edge. floating-ui accepts a "virtual
// element" — anything exposing getBoundingClientRect — so a caret-derived
// rect can stand in for a real DOM node.
//
// Anchoring at the trigger, not at the live caret, is what Notion, Google
// Docs, Linear and VS Code all do: the popup belongs to the token being
// edited, so it holds still while the query narrows instead of drifting a
// character to the right on every keystroke.
//
// `anchorOffset` is the editor's own recorded trigger index, in the same
// coordinate space as setCursorAt / deleteVisibleRange. Falls back to the
// live selection, then to the row itself, so a stale offset after a
// concurrent edit degrades rather than pinning the popup to 0,0.
//
// Only used for contentEditable surfaces. Callers that pass an explicit
// `anchorEl` (the search-clause inputs) keep anchoring to that element:
// `<input>` selections don't participate in the document selection, so a
// caret rect would be meaningless there.
function editorReference(target: Element, anchorOffset?: number | null) {
  return {
    getBoundingClientRect: (): DOMRect => {
      if (anchorOffset != null && target instanceof HTMLElement) {
        const rect = getVisibleOffsetRect(target, anchorOffset)
        if (rect) return rect
      }
      const selection = window.getSelection()
      if (selection && selection.rangeCount > 0) {
        const range = selection.getRangeAt(0)
        if (target.contains(range.startContainer)) {
          const rect = range.getBoundingClientRect()
          if (rect.width || rect.height) return rect
        }
      }
      return target.getBoundingClientRect()
    },
  }
}

// Autocomplete popups inside a property cell (or anywhere a parent has
// `overflow: hidden` for collapse-height animation, e.g. BlockRowShell's
// motion wrapper) get clipped at the cell boundary if they're rendered
// inline. Portal them to <body> with `position: fixed` driven by the
// host editor's bounding rect, so they always float freely above
// everything else.
//
// Anchoring strategy: the popup walks up from its in-place anchor to
// find the nearest `.block-editor-input` (active contentEditable) or
// `.outline-item-row` (the row's positioning context). The popup
// renders at that element's left edge / just below its bottom — the
// same visual anchor the inline CSS used to provide via
// `top: 100%; left: 56px`.
//
// Positioning is delegated to floating-ui rather than hand-rolled. This was
// four iterations of subtly wrong arithmetic before: the last failure was
// measuring the popup while its async results were still empty, so it decided
// it fit below, then overflowed the window once content arrived. `autoUpdate`
// observes both elements with a ResizeObserver, so a popup that changes size
// after placement re-places itself; `flip` handles the bottom edge, `shift`
// the side edges, and `size` clamps the height to what is actually available.
export function PortaledAutocomplete({
  children,
  className = 'mention-autocomplete',
  onBlur,
  anchorEl,
  anchorOffset,
  surfaceRef,
  boundary,
  caretIn,
  gap,
  placement,
  onPlaced,
}: {
  children: ReactNode
  /** Appended to the `overlay-surface` base; never replaces it. */
  className?: string
  onBlur?: (e: React.FocusEvent<HTMLDivElement>) => void
  // Explicit anchor. Callers outside the outline row structure (e.g. the
  // search-setup panel, which lives in the row's `below` slot) have none
  // of the classes the closest() walk below looks for, so they hand the
  // element to align under directly.
  anchorEl?: HTMLElement | null
  // Visible-text offset of the trigger character that opened this popup, as
  // recorded by the editor. Anchors the popup to the `@` / `#` rather than
  // to the moving caret.
  anchorOffset?: number | null | undefined
  // The popup's element, for a caller that closes by the popover rule
  // (`useDismiss`): a press on the surface's padding or its scrollbar is
  // inside it.
  surfaceRef?: RefObject<HTMLDivElement>
  /** What the popup stays inside, besides the window, read at each placement (`float`'s `boundary`). */
  boundary?: FloatBoundary | undefined
  /** The editor `anchorOffset` counts in, for a popup drawn beside its editor (a formula's picker, FX3). */
  caretIn?: HTMLElement | null | undefined
  /** Space between the anchor and the popup (`float`'s `gap`). */
  gap?: number | undefined
  /** Where the popup opens against its anchor (`float`'s `placement`): below by default. */
  placement?: FloatOptions['placement'] | undefined
  /** After each placement, with the box as placed. */
  onPlaced?: ((box: PlacedBox) => void) | undefined
}) {
  const anchorRef = useRef<HTMLSpanElement>(null)
  const ownRef = useRef<HTMLDivElement>(null)
  const popupRef = surfaceRef ?? ownRef
  useOverlayLeave(popupRef)
  const updateRef = useRef<(() => void) | null>(null)
  const onPlacedRef = useRef(onPlaced)
  onPlacedRef.current = onPlaced

  useLayoutEffect(() => {
    const popup = popupRef.current
    if (!popup) return

    const findTarget = (): Element | null => {
      if (anchorEl) return anchorEl
      if (caretIn) return caretIn
      const el = anchorRef.current
      if (!el) return null
      // Prefer the field being typed into for alignment with the typed text:
      // the tag input (it sits inside a row, so it has to be asked for
      // before the row), then the editor. Fall back to the row.
      return (
        el.closest('.block-tag-input-wrapper') ??
        el.closest('.block-editor-input') ??
        el.closest('.outline-item-row') ??
        el.closest('.hoist-title-wrapper')
      )
    }
    const target = findTarget()
    if (!target) return
    // Explicit anchors position against the element itself; contentEditable
    // surfaces position against the caret inside them.
    const reference = anchorEl ?? editorReference(target, anchorOffset)

    // Watches scroll ancestors, resizes of *both* elements, and layout
    // shifts — which is what makes the async-results case correct without
    // any measurement of our own.
    const placedRef = onPlacedRef
    const { update, stop } = float(reference, popup, {
      boundary,
      ...(gap === undefined ? {} : { gap }),
      ...(placement === undefined ? {} : { placement }),
      onPlaced: (box) => placedRef.current?.(box),
    })
    updateRef.current = update
    return () => {
      updateRef.current = null
      stop()
    }
  }, [anchorEl, anchorOffset, boundary, popupRef, caretIn, gap, placement])

  // The caret moves on every keystroke, but that's a parent re-render rather
  // than a scroll or a resize, so autoUpdate never hears about it. Re-position
  // on each render to follow it. Writes styles directly and sets no state, so
  // this can't feed back into rendering.
  useLayoutEffect(() => {
    updateRef.current?.()
  })

  return (
    <>
      <span ref={anchorRef} style={{ display: 'none' }} aria-hidden />
      {createPortal(
        <div
          ref={popupRef}
          // Same guarantee as `ContextMenu`: the portal primitive paints and
          // stacks its own surface, so a caller class can never leave the
          // popup as bare geometry. It worked here only by luck — every
          // caller happens to pass a class that is in the shared paint list,
          // and one that was not would have rendered see-through, which is
          // exactly what happened to the settings popover.
          className={className ? `overlay-surface ${className}` : 'overlay-surface'}
          // Starts hidden; floating-ui reveals it once positioned, so it never
          // paints at 0,0 first. The object is structurally identical on every
          // render, so React's style diff is a no-op and never clobbers the
          // left/top/maxHeight that floating-ui writes to the node.
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            // Above the dialog it was opened from (a tag delete's Replace
            // with…, the dialog's backdrop at 1200), else the popups' layer.
            zIndex: anchorEl?.closest('.confirm-backdrop') ? 1250 : 1000,
            visibility: 'hidden',
          }}
          onBlur={onBlur}
        >
          {children}
        </div>,
        document.body,
      )}
    </>
  )
}

/**
 * A row of a typing menu: picked on the press, which keeps the caret in the
 * editor, and kept in view by its menu while selected. A listbox's row says
 * so with `optionId` (its `role="option"`, its id, `aria-selected`); `onHover`
 * hears the pointer move over it.
 */
export function PopupRow({
  selected,
  rowRef,
  onPick,
  children,
  optionId,
  onHover,
}: {
  selected: boolean
  rowRef: (el: HTMLButtonElement | null) => void
  onPick: () => void
  children: ReactNode
  optionId?: string | undefined
  onHover?: (() => void) | undefined
}) {
  return (
    <button
      ref={rowRef}
      className={`mention-autocomplete-item${selected ? SELECTED : ''}`}
      onMouseDown={(e) => { e.preventDefault(); onPick() }}
      {...(optionId === undefined ? {} : { id: optionId, role: 'option', 'aria-selected': selected, tabIndex: -1 })}
      {...(onHover === undefined ? {} : { onMouseMove: (e: MouseEvent<HTMLButtonElement>) => { if (pointerMoved(e)) onHover() } })}
    >
      {children}
    </button>
  )
}

/**
 * The Link picker on a selection (`@`, or Link in the selection toolbar): a
 * node to link the text to, or a web address typed or pasted in its search,
 * which makes the text a web link to it. On a selection inside a web link it
 * opens on the link's address, with Remove link.
 */
export function SelectionMentionAutocomplete({
  label,
  address,
  linkedHref,
  onLinkAddress,
  onRemoveLink,
  searchQuery,
  setSearchQuery,
  results,
  selectedIndex,
  setSelectedIndex,
  onSelect,
  onCreate,
  onClose,
}: {
  label: string
  /** The search as a web address, when it is one. */
  address: string | null
  /** The address of the web link the selection is in. */
  linkedHref: string | null
  onLinkAddress: (href: string) => void
  onRemoveLink: () => void
  searchQuery: string
  setSearchQuery: (s: string) => void
  results: BlockWithPlacement[]
  selectedIndex: number
  setSelectedIndex: (updater: number | ((prev: number) => number)) => void
  onSelect: (id: string) => void
  onCreate: () => void | Promise<void>
  onClose: () => void
}) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const { createRef, itemRefs } = useSelectedInView(selectedIndex)
  // The popover rule (D49): a press anywhere outside closes it, a row that
  // keeps the focus from a press included, and so does Escape.
  const surfaceRef = useRef<HTMLDivElement>(null)
  useDismiss(surfaceRef, onClose)

  // The search takes the keys. The popup is hidden until it is placed, a
  // frame or so after it mounts, and a hidden input takes no focus: so the
  // focus is asked for again each frame until it holds. On a link, its
  // address arrives selected, so what is typed replaces it.
  const linkedRef = useRef(linkedHref)
  linkedRef.current = linkedHref
  useEffect(() => {
    let frame = 0
    let tries = 0
    const take = () => {
      const input = inputRef.current
      if (!input) return
      input.focus()
      if (document.activeElement === input) {
        if (linkedRef.current !== null && input.value === linkedRef.current) input.select()
      } else if (++tries < 30) {
        frame = requestAnimationFrame(take)
      }
    }
    take()
    return () => { cancelAnimationFrame(frame) }
  }, [])
  const addressSelected = useRef(false)
  useEffect(() => {
    if (addressSelected.current || linkedHref === null || searchQuery !== linkedHref) return
    addressSelected.current = true
    inputRef.current?.select()
  }, [linkedHref, searchQuery])

  // With an address, the choices are Link to it and, on a link, Remove link.
  const [removePicked, setRemovePicked] = useState(false)
  useEffect(() => { setRemovePicked(false) }, [address])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (address !== null) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        if (linkedHref !== null) setRemovePicked(e.key === 'ArrowDown')
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        if (removePicked) onRemoveLink()
        else onLinkAddress(address)
        return
      }
    }
    if (stepSelection(e, setSelectedIndex, results.length)) return
    if (e.key === 'Enter') {
      e.preventDefault()
      if (isModKey(e) || selectedIndex === -1) {
        void onCreate()
      } else {
        const r = results[selectedIndex]
        if (r) onSelect(r.block.id)
      }
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    }
  }

  return (
    <PortaledAutocomplete
      className="mention-autocomplete mention-autocomplete--with-search"
      surfaceRef={surfaceRef}
      onBlur={(e) => {
        // Close when focus leaves the popup entirely.
        if (!e.currentTarget.contains(e.relatedTarget)) onClose()
      }}
    >
      <div className="mention-autocomplete-header">
        <TextInput
          ref={inputRef}
          search
          clearable
          boxClassName="mention-autocomplete-search-box"
          className="mention-autocomplete-search"
          type="text"
          placeholder="Search, or paste a web address…"
          value={searchQuery}
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          onChange={(e) => { setSearchQuery(e.target.value) }}
          onKeyDown={handleKeyDown}
        />
        {address !== null ? (
          <button
            className={`mention-autocomplete-create${removePicked ? '' : SELECTED}`}
            title={address}
            onMouseDown={(e) => { e.preventDefault(); onLinkAddress(address) }}
          >
            Link to {address}
          </button>
        ) : (
          <button
            ref={createRef}
            className={`mention-autocomplete-create${selectedIndex === -1 ? SELECTED : ''}`}
            onMouseDown={(e) => { e.preventDefault(); void onCreate() }}
          >
            + Create "{label}"
          </button>
        )}
      </div>
      {linkedHref !== null && (
        <button
          className={`mention-autocomplete-item${address !== null && removePicked ? SELECTED : ''}`}
          onMouseDown={(e) => { e.preventDefault(); onRemoveLink() }}
        >
          Remove link
        </button>
      )}
      {address === null && results.length === 0 && (
        <EmptyState size="list" className="mention-autocomplete-empty">No nodes match.</EmptyState>
      )}
      {address === null && results.map((r, i) => {
        const text = formatBlockLabel(r.block.content, r.ancestors)
        // Found by what was typed may have meant (S5): under a label, after the rest.
        const nearStart = r.near !== undefined && results[i - 1]?.near === undefined
        return (
          <Fragment key={r.block.id}>
            {nearStart && <div className="global-search-group-label mention-near-label">{NEAR_LABEL}</div>}
            <PopupRow selected={i === selectedIndex} rowRef={el => { itemRefs.current[i] = el }} onPick={() => { onSelect(r.block.id) }}>
              <SuggestionRow title={text} id={r.block.id} content={r.block.content} tags={r.tags} ancestors={r.ancestors} heldIn={r.heldIn} />
            </PopupRow>
          </Fragment>
        )
      })}
    </PortaledAutocomplete>
  )
}

export function MentionAutocomplete({
  results,
  selectedIndex,
  query,
  onPick,
  onCreateBlock,
  onIgnore,
  anchorOffset,
}: {
  results: MentionRow[]
  selectedIndex: number
  query: string
  onPick: (row: MentionRow) => void
  onCreateBlock: () => void | Promise<void>
  /** The `@` stays text, and no key after it opens this menu again (Escape does the same). */
  onIgnore?: (() => void) | undefined
  anchorOffset?: number | null
}) {
  const { createRef, itemRefs } = useSelectedInView(selectedIndex)

  const createLabel = query ? `Create "${query}"` : 'Create new block'

  return (
    // The list scrolls inside the popup, and the Ignore row sits after it,
    // outside the scroll, in view from the start (Miguel's look, 2026-10-10).
    <PortaledAutocomplete anchorOffset={anchorOffset} className="mention-autocomplete mention-autocomplete--footed">
      <div className="mention-autocomplete-scroll">
      <button
        ref={createRef}
        className={`mention-autocomplete-create${selectedIndex === -1 ? SELECTED : ''}`}
        onMouseDown={(e) => {
          e.preventDefault()
          void onCreateBlock()
        }}
      >
        + {createLabel}
      </button>
      {results.length === 0 && query !== '' && (
        <EmptyState size="list" className="mention-autocomplete-empty">No nodes match.</EmptyState>
      )}
      {results.map((row, i) => {
        // The suggestion row and the inserted link carry the same label
        // (`mentionRows`). A day reads as its title ("Friday, 8 May", no
        // "Today"), since a date stays a link, and the link is all the row
        // will show; a day of another year names its year here, which its
        // link draws after the label. Any other block inserts its plain content, which is
        // what useAutoRenamePills treats as a "default-labeled" pill (label
        // matches canonical → tracks future renames). A day is never
        // renamed. A row of one of the node's other names inserts that name,
        // with the main name beside it (docs/plans/other-names.md).
        // A date typed in words with no day yet (DT2) has no result: its
        // day is made when it is picked.
        const r = row.result
        // The rows found by what was typed may have meant (a typo, a word
        // inside another) sit under a label after the rest (S5).
        const nearStart = r?.near !== undefined && results[i - 1]?.result?.near === undefined
        return (
          <Fragment key={`${r?.block.id ?? `day:${row.label}`}:${row.mainName === undefined ? '' : row.label}`}>
            {nearStart && <div className="global-search-group-label mention-near-label">{NEAR_LABEL}</div>}
            <PopupRow selected={i === selectedIndex} rowRef={el => { itemRefs.current[i] = el }} onPick={() => { onPick(row) }}>
              <SuggestionRow title={row.shown ?? row.label} id={row.mainName === undefined ? r?.block.id : undefined} content={r?.block.content} aside={row.mainName} tags={r?.tags ?? []} ancestors={r?.ancestors ?? []} heldIn={r?.heldIn} />
            </PopupRow>
          </Fragment>
        )
      })}
      </div>
      {onIgnore && (
        <Button
          variant="text"
          className="mention-autocomplete-ignore"
          onMouseDown={(e) => { e.preventDefault(); onIgnore() }}
        >
          <span>Ignore</span>
          <span className="mention-autocomplete-ignore-key">Esc</span>
        </Button>
      )}
    </PortaledAutocomplete>
  )
}

export function TagAutocomplete({
  results,
  selectedIndex,
  query,
  onSelect,
  onCreate,
  anchorOffset,
}: {
  results: string[]
  selectedIndex: number
  query: string
  onSelect: (tag: string) => void | Promise<void>
  onCreate: () => void
  anchorOffset?: number | null
}) {
  const { createRef, itemRefs } = useSelectedInView(selectedIndex)

  const sanitized = canonicalTagName(query)
  const createLabel = sanitized ? <>Create <TagName tag={sanitized} /></> : 'Create new tag'
  const showCreate = sanitized.length > 0 && !results.includes(sanitized)

  return (
    <PortaledAutocomplete anchorOffset={anchorOffset}>
      {showCreate && (
        <button
          ref={createRef}
          className={`mention-autocomplete-create${selectedIndex === -1 ? SELECTED : ''}`}
          onMouseDown={(e) => { e.preventDefault(); onCreate() }}
        >
          + {createLabel}
        </button>
      )}
      {results.length === 0 && !showCreate && (
        <EmptyState size="list" className="mention-autocomplete-empty">No tags yet. Type a name to create one.</EmptyState>
      )}
      {results.map((tag, i) => (
        <button
          key={tag}
          ref={el => { itemRefs.current[i] = el }}
          className={`mention-autocomplete-item${i === selectedIndex ? SELECTED : ''}`}
          onMouseDown={(e) => { e.preventDefault(); void onSelect(tag) }}
        >
          <TagName tag={tag} />
        </button>
      ))}
    </PortaledAutocomplete>
  )
}

/**
 * The row's actions under a `/` (K1, docs/plans/command-palette.md): the
 * palette's Row and Text actions the query matches, each with its key. It
 * shows only while something matches: the keys stay the row's otherwise.
 */
export function ActionAutocomplete({
  results,
  selectedIndex,
  onPick,
  anchorOffset,
}: {
  results: readonly PaletteAction[]
  selectedIndex: number
  onPick: (action: PaletteAction) => void
  anchorOffset?: number | null
}) {
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  useEffect(() => {
    itemRefs.current[selectedIndex]?.scrollIntoView({ block: 'nearest' })
  }, [selectedIndex])
  return (
    <PortaledAutocomplete anchorOffset={anchorOffset}>
      {results.map((action, i) => (
        <button
          key={action.id}
          ref={el => { itemRefs.current[i] = el }}
          className={`mention-autocomplete-item action-autocomplete-item${i === selectedIndex ? SELECTED : ''}`}
          onMouseDown={(e) => { e.preventDefault(); onPick(action) }}
        >
          <span className="palette-item-name">{action.name}</span>
          {action.keys !== undefined && <kbd className="palette-item-keys">{formatKeys(action.keys)}</kbd>}
        </button>
      ))}
    </PortaledAutocomplete>
  )
}

export function PropertyValueSuggestAutocomplete({
  results,
  selectedIndex,
  onSelect,
  outside = null,
  create = null,
}: {
  results: Block[]
  /** -1 for the new name's row, then the results, then the outside nodes. */
  selectedIndex: number
  onSelect: (block: Block) => void | Promise<void>
  /**
   * Nodes outside the source of a field whose values are nodes, whose text starts with the typed
   * name, after the results: each says the tag a pick gives it.
   */
  outside?: { blocks: Block[]; tag: string; onPick: (block: Block) => void } | null
  /**
   * A typed name the property does not have yet, offered first, as the @
   * menu's Create row is, in view from the start and ↑ from the first row
   * (your answer of 2026-11-13; it came last, below the scroll): added to
   * its options, or made a node with its tag, which the row says as an
   * outside node's does (Miguel's answer of 2026-10-08: no value is tagged
   * unseen).
   */
  create?: { label: string; tag?: string; onCreate: () => void } | null
}) {
  const outsideBlocks = outside?.blocks ?? []
  const { createRef, itemRefs } = useSelectedInView(selectedIndex)

  return (
    <PortaledAutocomplete>
      {create !== null && (
        <button
          ref={createRef}
          className={`mention-autocomplete-create${selectedIndex === -1 ? SELECTED : ''}`}
          onMouseDown={(e) => { e.preventDefault(); create.onCreate() }}
        >
          {create.tag === undefined ? (
            <>+ {create.label}</>
          ) : (
            <span className="property-name-suggestion">
              <span className="property-name-suggestion-label">+ {create.label}</span>
              <span className="property-name-suggestion-type">+ #{create.tag}</span>
            </span>
          )}
        </button>
      )}
      {results.map((b, i) => (
        <PopupRow key={b.id} selected={i === selectedIndex} rowRef={el => { itemRefs.current[i] = el }} onPick={() => { void onSelect(b) }}>
          {contentToPlainText(b.content) || <em>Untitled</em>}
        </PopupRow>
      ))}
      {outside !== null && outsideBlocks.map((b, j) => {
        const i = results.length + j
        return (
          <PopupRow key={b.id} selected={i === selectedIndex} rowRef={el => { itemRefs.current[i] = el }} onPick={() => { outside.onPick(b) }}>
            <span className="property-name-suggestion">
              <span className="property-name-suggestion-label">{contentToPlainText(b.content)}</span>
              <span className="property-name-suggestion-type">+ #{outside.tag}</span>
            </span>
          </PopupRow>
        )
      })}
    </PortaledAutocomplete>
  )
}

/**
 * The property picker on a row in a tag's Fields (`useFieldNamePicker`).
 *
 * The mention popup's surface and item rules, with the property-name row
 * layout: the name, then a muted word — its type, how many of the tag's
 * blocks use it. Definitions the tag already binds are greyed and inert
 * (decision P4). An ad-hoc key reads "Create property from …", since
 * picking it gives it a definition. Create comes last, and only while no
 * definition has exactly the typed name.
 */
export function FieldCandidateAutocomplete({
  entries,
  query,
  selected,
  tag,
  onPick,
}: {
  entries: FieldEntry[]
  query: string
  /** `entryKey` of the highlighted entry, or null for none. */
  selected: string | null
  tag: string
  onPick: (entry: FieldEntry) => void
}) {
  const itemRefs = useRef(new Map<string, HTMLButtonElement | null>())
  useEffect(() => {
    if (selected !== null) itemRefs.current.get(selected)?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  const usedOn = (n: number): ReactNode => (n > 0 ? <>on {n.toLocaleString('en')} <TagName tag={tag} /> {n === 1 ? 'node' : 'nodes'}</> : null)

  return (
    <PortaledAutocomplete>
      {entries.map((entry) => {
        const key = entryKey(entry)
        const bound = entry.kind === 'definition' && entry.candidate.bound
        const modifiers = [
          entry.kind === 'create' ? 'field-candidate-create' : 'field-candidate',
          bound ? 'is-bound' : '',
          selected === key ? 'mention-autocomplete-item--selected' : '',
        ].filter(Boolean).map((s) => ` ${s}`).join('')
        const onMouseDown = (e: React.MouseEvent) => {
          e.preventDefault()
          if (!bound) onPick(entry)
        }
        if (entry.kind === 'create') {
          return (
            <button key={key} ref={el => { itemRefs.current.set(key, el) }} className={`mention-autocomplete-item${modifiers}`} onMouseDown={onMouseDown}>
              + Create property "{query.trim()}"
            </button>
          )
        }
        const [label, detail] =
          entry.kind === 'adhoc'
            ? [`Create property from “${entry.key}”`, usedOn(entry.usageCount)]
            : [
                entry.candidate.definition.name,
                bound
                  ? <>already given by <TagName tag={tag} /></>
                  : (() => {
                      const used = usedOn(entry.candidate.usageCount)
                      const type = PROPERTY_TYPE_LABELS[entry.candidate.definition.type]
                      return used === null ? type : <>{type} · {used}</>
                    })(),
              ]
        return (
          <button
            key={key}
            ref={el => { itemRefs.current.set(key, el) }}
            className={`mention-autocomplete-item${modifiers}`}
            disabled={bound}
            aria-disabled={bound}
            onMouseDown={onMouseDown}
          >
            <span className="property-name-suggestion">
              <span className="property-name-suggestion-label">{label}</span>
              {detail && <span className="property-name-suggestion-type">{detail}</span>}
            </span>
          </button>
        )
      })}
    </PortaledAutocomplete>
  )
}
