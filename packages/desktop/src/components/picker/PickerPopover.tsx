import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { PortaledAutocomplete } from '../AutocompletePopups.js'
import { useDismiss } from '../../hooks/useDismiss.js'
import { useFocusWhenPlaced } from '../../hooks/useFocusWhenPlaced.js'
import { Icon } from '../Icon.js'
import { TextInput } from '../buttons/TextInput.js'
import { NEAR_LABEL, firstActive } from '../../lib/near-rows.js'
import { pointerMoved } from '../../lib/pointer-moved.js'
import { EmptyState } from '../EmptyState.js'

export interface PickerItem {
  id: string
  /** Plain text, used when `content` is absent and for the accessible name. */
  label: string
  /** Richer row content (a breadcrumb, a count). Defaults to `label`. */
  content?: ReactNode
  /** Drawn subdued: an option nobody uses yet, a stale chip. */
  muted?: boolean
  /** Hover text, saying why an entry is muted. */
  title?: string
  /**
   * Found only as what was typed may have meant: a typo's neighbour, or a
   * word holding a typed one inside it (S5, docs/plans/s5-one-search.md,
   * The rule 5). Listed under a label after the rest, and never picked by
   * Enter alone: ↓ reaches it.
   */
  near?: boolean
}

// The one searchable picker (O2, rule §10): a search box over a list, in a
// portaled popover. Search-clause values, search-clause tags and `move to…`
// all open this, so keyboard handling and placement are solved once, and it
// closes by the popover rule (`useDismiss`).
//
// The caller owns what the list holds (`load`) and what a pick does
// (`onPick`). A picker that toggles membership passes `isSelected` so a
// chosen entry is marked; a picker that acts once closes itself in `onPick`.
export function PickerPopover({
  anchorEl,
  trigger,
  load,
  onPick,
  onClose,
  isSelected,
  placeholder = 'Search…',
  emptyText = 'No matches.',
}: {
  anchorEl: HTMLElement | null
  /** The control that opened the picker, when one did: it toggles. */
  trigger?: HTMLElement | null
  load: (query: string) => Promise<PickerItem[]>
  onPick: (item: PickerItem) => void
  onClose: () => void
  isSelected?: (item: PickerItem) => boolean
  placeholder?: string
  /** What an empty list says, or what it says for the query it answers. */
  emptyText?: string | ((query: string) => string)
}) {
  const [query, setQuery] = useState('')
  // The list with the query it answers, so its empty text fits it.
  const [items, setItems] = useState<PickerItem[] | null>(null)
  const [answered, setAnswered] = useState('')
  const [active, setActive] = useState(0)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  // `load` is usually an inline closure; reading it through a ref keeps a
  // parent re-render from refetching.
  const loadRef = useRef(load)
  loadRef.current = load

  useEffect(() => {
    let cancelled = false
    // The first load is immediate so the list opens populated; typing waits
    // for a pause.
    const timer = window.setTimeout(
      () => {
        void loadRef.current(query).then((next) => {
          if (cancelled) return
          setItems(next)
          setAnswered(query)
          setActive(firstActive(next))
        })
      },
      items === null ? 0 : 100,
    )
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the effect reads other values as they stand when it runs; the list names its triggers
  }, [query])

  useDismiss(surfaceRef, onClose, { trigger })

  // The popover is as tall as its rows, up to its cap (#1938), and holds the
  // tallest it has been while it is open: typing narrows the list and must
  // not move the field (#1619). The floor is the surface's `min-height`,
  // measured against the height its rows alone give it.
  const floorRef = useRef(0)
  useLayoutEffect(() => {
    const surface = surfaceRef.current
    if (!surface || items === null) return
    surface.style.minHeight = ''
    floorRef.current = Math.max(floorRef.current, surface.offsetHeight)
    surface.style.minHeight = `${floorRef.current}px`
  }, [items])

  const focusSearch = useFocusWhenPlaced(inputRef)

  // Keep the keyboard's row in view as it moves through a long list.
  useEffect(() => {
    const row = bodyRef.current?.querySelector<HTMLElement>(`[data-picker-index="${active}"]`)
    row?.scrollIntoView?.({ block: 'nearest' })
  }, [active])

  const list = items ?? []

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((i) => (list.length === 0 ? 0 : (i + 1) % list.length))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => (list.length === 0 ? 0 : i <= 0 ? list.length - 1 : i - 1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const item = list[active]
      if (item) onPick(item)
    }
  }

  return (
    <PortaledAutocomplete
      className={items === null ? 'picker-popover is-loading' : 'picker-popover'}
      anchorEl={anchorEl}
      surfaceRef={surfaceRef}
      onPlaced={focusSearch}
    >
      <div ref={bodyRef} className="picker-body">
        <TextInput
          ref={inputRef}
          search
          size="large"
          clearable
          type="text"
          boxClassName="picker-search-box"
          className="picker-search"
          value={query}
          placeholder={placeholder}
          onChange={(e) => {
            setQuery(e.target.value)
          }}
          onKeyDown={onKeyDown}
        />
        <div className="picker-list overlay-scroll">
          {items !== null && list.length === 0 && (
            <EmptyState size="list" className="picker-empty">
              {typeof emptyText === 'function' ? emptyText(answered) : emptyText}
            </EmptyState>
          )}
          {list.map((item, index) => {
            const selected = isSelected?.(item) ?? false
            const label = item.near === true && list[index - 1]?.near !== true
            return (
              <Fragment key={item.id}>
                {label && <div className="global-search-group-label picker-near-label">{NEAR_LABEL}</div>}
                <button
                  type="button"
                  data-picker-index={index}
                  className={`picker-item${index === active ? ' is-active' : ''}${selected ? ' is-selected' : ''}${item.muted ? ' is-muted' : ''}`}
                  title={item.title}
                  aria-selected={selected}
                  // The pointer highlights a row by moving over it. A row drawn under
                  // a resting pointer gets a mouseenter and a synthetic move, and
                  // must not take the highlight from the top match (#1846).
                  onMouseMove={(e) => {
                    if (pointerMoved(e)) setActive(index)
                  }}
                  onMouseDown={(e) => {
                    // Keep focus in the search box, so a toggling picker can
                    // take several picks in a row.
                    e.preventDefault()
                    onPick(item)
                  }}
                >
                  <span className="picker-item-content">{item.content ?? item.label}</span>
                  {selected && <Icon name="checkmark" size={16} className="picker-item-check" />}
                </button>
              </Fragment>
            )
          })}
        </div>
      </div>
    </PortaledAutocomplete>
  )
}
