import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { EmojiPicker, type EmojiPickerListCategoryHeaderProps, type EmojiPickerListEmojiProps, type EmojiPickerListRowProps } from 'frimousse'
import type { SkinTone } from '@aleph/shared'
import { PortaledAutocomplete } from '../AutocompletePopups.js'
import { Icon } from '../Icon.js'
import { TextInput } from '../buttons/TextInput.js'
import { useDismiss } from '../../hooks/useDismiss.js'
import { useFocusWhenPlaced } from '../../hooks/useFocusWhenPlaced.js'
import {
  PANEL_COLUMNS,
  RECENT_CATEGORY,
  categoryStarts,
  panelData,
  readRecentEmoji,
  readSkinTone,
  saveSkinTone,
  type EmojiSet,
} from '../../lib/emoji-panel.js'
import { Button } from '../buttons/Button.js'
import { EmptyState } from '../EmptyState.js'
import { present } from '@aleph/shared'

// The workspace's emoji panel (docs/plans/emoji-panel.md, design-system
// D124): a search, the categories as tabs, the grid, and a footer naming
// the emoji under the pointer beside the skin tone. Frimousse draws the
// grid; `lib/emoji-panel.ts` says what it holds.

/** Each category's tab: its Fluent icon. */
const TAB_ICONS = {
  [RECENT_CATEGORY]: 'history',
  0: 'emoji',
  1: 'person',
  3: 'animal_dog',
  4: 'food',
  5: 'vehicle_car',
  6: 'sport',
  7: 'lightbulb',
  8: 'symbols',
  9: 'flag',
} as const
type TabCategory = keyof typeof TAB_ICONS

function CategoryHeader({ category, ...props }: EmojiPickerListCategoryHeaderProps) {
  return (
    <div {...props} className="global-search-group-label emoji-panel-head">
      {category.label}
    </div>
  )
}

function Row({ children, ...props }: EmojiPickerListRowProps) {
  return (
    <div {...props} className="emoji-panel-row">
      {children}
    </div>
  )
}

function Emoji({ emoji, ...props }: EmojiPickerListEmojiProps) {
  return (
    <button {...props} className="emoji-panel-emoji">
      {emoji.emoji}
    </button>
  )
}

/** Mounted while Frimousse reads its data and measures its rows: its leaving says the grid is drawn. */
function Drawing({ onDrawn }: { onDrawn: () => void }) {
  useLayoutEffect(() => onDrawn, [onDrawn])
  return null
}

export function EmojiPanel({
  set,
  anchorEl,
  trigger,
  onPick,
  onClose,
  onRemove,
}: {
  set: EmojiSet
  anchorEl: HTMLElement | null
  /** The button that opened it: a press on it closes the panel. */
  trigger: HTMLElement | null
  /** The emoji picked, toned as shown. */
  onPick: (emoji: string) => void
  onClose: () => void
  /** Takes the emoji away: a Remove button at the footer's end, where there is one to take (a node's icon). */
  onRemove?: (() => void) | undefined
}) {
  const [query, setQuery] = useState('')
  // Recent as it was when the panel opened: a pick closes it.
  const [recent] = useState(readRecentEmoji)
  const [tone, setTone] = useState<SkinTone>(readSkinTone)
  const [drawn, setDrawn] = useState(false)
  const [atCategory, setAtCategory] = useState<number | null>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)

  const data = useMemo(() => panelData(set, { query, recent }), [set, query, recent])
  const starts = useMemo(() => categoryStarts(data, PANEL_COLUMNS), [data])
  const dataRef = useRef(data)
  dataRef.current = data
  // Frimousse asks its resolver again when the key it caches by changes:
  // the query is that key (`emojibaseUrl`, which a resolver of one's own
  // only names). It answers from memory.
  const resolve = useCallback(() => dataRef.current, [])
  const onDrawn = useCallback(() => { setDrawn(true) }, [])

  useDismiss(surfaceRef, onClose, { trigger })
  const focusSearch = useFocusWhenPlaced(inputRef)

  // A new search starts at the top of its results.
  useLayoutEffect(() => {
    viewportRef.current?.scrollTo({ top: 0 })
  }, [query])

  // The heads and rows' heights, as Frimousse measured them.
  const metrics = () => {
    const root = surfaceRef.current?.querySelector<HTMLElement>('[frimousse-root]')
    const style = root === null || root === undefined ? null : getComputedStyle(root)
    return {
      row: parseFloat(style?.getPropertyValue('--frimousse-row-height') ?? '') || 0,
      head: parseFloat(style?.getPropertyValue('--frimousse-category-header-height') ?? '') || 0,
    }
  }
  const topOf = (start: { row: number; heads: number }) => {
    const { row, head } = metrics()
    return start.heads * head + start.row * row
  }

  // The tab of the category at the grid's top.
  const markCategory = useCallback(() => {
    const viewport = viewportRef.current
    if (viewport === null || query.trim() !== '') { setAtCategory(null); return }
    let at: number | null = null
    for (const s of starts) if (topOf(s) <= viewport.scrollTop + 1) at = s.index
    setAtCategory(at)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the effect reads other values as they stand when it runs; the list names its triggers
  }, [starts, query])
  useEffect(() => {
    if (drawn) markCategory()
  }, [drawn, markCategory])

  const goToCategory = (index: number) => {
    // A tab clears a search, then jumps once the grid holds every category.
    if (query !== '') {
      setQuery('')
      pendingTab.current = index
      return
    }
    const start = starts.find((s) => s.index === index)
    if (start !== undefined) viewportRef.current?.scrollTo({ top: topOf(start) })
    inputRef.current?.focus()
  }
  const pendingTab = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (query !== '' || pendingTab.current === null) return
    const start = starts.find((s) => s.index === pendingTab.current)
    if (start === undefined) return
    pendingTab.current = null
    viewportRef.current?.scrollTo({ top: topOf(start) })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the effect reads other values as they stand when it runs; the list names its triggers
  }, [starts, query])

  const pick = (emoji: string) => { onPick(emoji) }
  const tabs = [...(recent.length > 0 ? [{ index: RECENT_CATEGORY, label: 'Recent' }] : []), ...set.categories] as Array<{ index: TabCategory; label: string }>

  return (
    <PortaledAutocomplete className={drawn ? 'emoji-panel is-drawn' : 'emoji-panel'} anchorEl={anchorEl} surfaceRef={surfaceRef} onPlaced={focusSearch}>
      <EmojiPicker.Root
        className="emoji-panel-picker"
        locale={set.lang}
        columns={PANEL_COLUMNS}
        sticky={false}
        skinTone={tone}
        resolveEmojiData={resolve}
        emojibaseUrl={`aleph-emoji:${query}`}
        onEmojiSelect={(e) => { pick(e.emoji) }}
      >
        <TextInput
          ref={inputRef}
          search
          clearable
          type="text"
          boxClassName="emoji-panel-search-box"
          className="emoji-panel-search"
          placeholder="Search emoji…"
          aria-label="Search emoji"
          value={query}
          // Frimousse moves through the grid with the arrows while its
          // search holds the focus: this is its search.
          {...{ 'frimousse-search': '' }}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => { setQuery(e.target.value) }}
          onKeyDown={(e) => {
            // Enter with no emoji marked picks the first one shown.
            if (e.key !== 'Enter' || surfaceRef.current?.querySelector('[frimousse-emoji][data-active]')) return
            const first = data.emojis[0]
            if (first === undefined) return
            e.preventDefault()
            pick(tone !== 'none' && first.skins !== undefined ? first.skins[tone] : first.emoji)
          }}
        />
        <div className="emoji-panel-tabs" role="tablist" aria-label="Categories">
          {tabs.map((t) => (
            <Button
              key={t.index}
              variant="ghost"
              iconOnly
              role="tab"
              aria-selected={atCategory === t.index}
              className={atCategory === t.index ? 'emoji-panel-tab is-current' : 'emoji-panel-tab'}
              title={t.label}
              aria-label={t.label}
              // The search keeps the focus.
              onMouseDown={(e) => { e.preventDefault() }}
              onClick={() => { goToCategory(t.index) }}
            >
              <Icon name={TAB_ICONS[t.index]} size={16} filled={atCategory === t.index} />
            </Button>
          ))}
        </div>
        <EmojiPicker.Viewport ref={viewportRef} className="emoji-panel-viewport overlay-scroll" onScroll={markCategory}>
          <EmojiPicker.Loading>
            <Drawing onDrawn={onDrawn} />
          </EmojiPicker.Loading>
          {query.trim() !== '' && data.emojis.length === 0 && <EmptyState size="list" className="emoji-panel-empty">{`No emoji match “${query.trim()}”.`}</EmptyState>}
          <EmojiPicker.List className="emoji-panel-list" components={{ CategoryHeader, Row, Emoji }} />
        </EmojiPicker.Viewport>
        <div className="emoji-panel-footer">
          <EmojiPicker.ActiveEmoji>
            {({ emoji }) =>
              emoji === undefined ? (
                <span className="emoji-panel-hint">{query.trim() === '' ? 'Pick an emoji' : `${data.emojis.length.toLocaleString('en')} found`}</span>
              ) : (
                <>
                  <span className="emoji-panel-active">{emoji.emoji}</span>
                  <span className="emoji-panel-name">{emoji.label}</span>
                </>
              )
            }
          </EmojiPicker.ActiveEmoji>
          <EmojiPicker.SkinTone emoji="✋">
            {({ skinTone, skinToneVariations }) => {
              const at = skinToneVariations.findIndex((v) => v.skinTone === skinTone)
              const next = present(skinToneVariations[(at + 1) % skinToneVariations.length])
              const name = skinTone === 'none' ? 'Default skin tone' : set.tones[skinTone]
              return (
                <Button
                  variant="ghost"
                  iconOnly
                  className="emoji-panel-tone"
                  title={`${name}: click for the next`}
                  aria-label={`Skin tone: ${name}`}
                  onMouseDown={(e) => { e.preventDefault() }}
                  onClick={() => {
                    setTone(next.skinTone)
                    saveSkinTone(next.skinTone)
                  }}
                  style={{ '--frimousse-emoji-font': 'inherit' } as CSSProperties}
                >
                  {present(skinToneVariations[Math.max(0, at)]).emoji}
                </Button>
              )
            }}
          </EmojiPicker.SkinTone>
          {onRemove !== undefined && (
            <Button variant="ghost" className="emoji-panel-remove" onMouseDown={(e) => { e.preventDefault() }} onClick={onRemove}>
              Remove
            </Button>
          )}
        </div>
      </EmojiPicker.Root>
    </PortaledAutocomplete>
  )
}
