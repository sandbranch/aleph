import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { ACTION_GROUPS, formatKeys, matchActions, type PaletteAction } from '../lib/actions.js'
import { NEAR_LABEL, firstActive } from '../lib/near-rows.js'
import { useEscapeLayer } from '../hooks/useEscapeLayer.js'
import { useOverlayLeave } from '../hooks/useOverlayLeave.js'
import { Icon } from './Icon.js'
import { TextInput } from './buttons/TextInput.js'
import { EmptyState } from './EmptyState.js'
import { pointerMoved } from '../lib/pointer-moved.js'

/**
 * Cmd+K (K1, docs/plans/command-palette.md): the actions on offer, by name,
 * each with its key. The box Cmd+F opens, the same scrim and field; the
 * actions are grouped while nothing is typed, and the best matches come
 * first once something is. `onClose` gets the action picked, or nothing.
 */
export function CommandPalette({
  actions,
  onClose,
}: {
  actions: readonly PaletteAction[]
  onClose: (picked: PaletteAction | null) => void
}) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const backdropRef = useRef<HTMLDivElement>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  useOverlayLeave(backdropRef)
  // Escape goes to the topmost overlay alone, through the stack.
  useEscapeLayer(() => { onClose(null) })

  const shown = useMemo(() => matchActions(actions, query), [actions, query])
  useEffect(() => {
    inputRef.current?.focus()
  }, [])
  useEffect(() => {
    itemRefs.current[selected]?.scrollIntoView({ block: 'nearest' })
  }, [selected])

  const grouped = query.trim() === ''
  const item = (a: PaletteAction, i: number) => (
    <button
      key={a.id}
      ref={(el) => { itemRefs.current[i] = el }}
      className={`global-search-item palette-item${i === selected ? ' global-search-item--selected' : ''}`}
      // The pointer selects a row by moving over it, as in Cmd+F's box: a
      // row the palette opens under a resting pointer gets a mouseenter,
      // and took the selection from the first row.
      onMouseMove={(e) => { if (pointerMoved(e)) setSelected(i) }}
      onMouseDown={(e) => {
        e.preventDefault()
        onClose(a)
      }}
    >
      <span className="palette-item-name">{a.name}</span>
      {a.keys !== undefined && <kbd className="palette-item-keys">{formatKeys(a.keys)}</kbd>}
    </button>
  )

  let index = 0
  return (
    <div
      ref={backdropRef}
      className="global-search-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose(null)
      }}
    >
      <div className="global-search-modal overlay-surface" role="dialog" aria-label="Actions">
        <div className="global-search-input-row">
          <Icon name="search" size={20} className="global-search-icon" />
          <TextInput
            ref={inputRef}
            look="bare"
          clearable
            className="global-search-input"
            type="text"
            placeholder="Type an action"
            aria-label="Type an action"
            value={query}
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            // The best match is selected with the text that finds it, in the
            // same update. Reset by an effect, a later and lower update, the
            // hover the pointer resting over the list had made could land
            // after it: Enter then read a row past the end and did nothing
            // (e2e/collapse-all.spec.ts, 1 run in 6).
            onChange={(e) => {
              setQuery(e.target.value)
              // The first action found as typed; none while only what a typo
              // may have meant shows (S5): Enter runs nothing then, ↓ reaches it.
              setSelected(firstActive(matchActions(actions, e.target.value)))
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setSelected((i) => Math.min(i + 1, shown.length - 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setSelected((i) => Math.max(i - 1, 0))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                const a = shown[selected]
                if (a !== undefined) onClose(a)
              }
            }}
          />
        </div>
        <div className="global-search-results">
          {shown.length === 0 ? (
            <EmptyState size="list" className="global-search-empty">No actions</EmptyState>
          ) : grouped ? (
            ACTION_GROUPS.map((g) => {
              const inGroup = shown.filter((a) => a.group === g)
              if (inGroup.length === 0) return null
              return (
                <div key={g}>
                  <div className="global-search-group-label">{g}</div>
                  {inGroup.map((a) => item(a, index++))}
                </div>
              )
            })
          ) : (
            shown.map((a, i) => (
              <Fragment key={a.id}>
                {a.near === true && shown[i - 1]?.near !== true && <div className="global-search-group-label">{NEAR_LABEL}</div>}
                {item(a, i)}
              </Fragment>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
