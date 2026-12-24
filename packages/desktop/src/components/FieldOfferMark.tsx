import { useRef, useState } from 'react'
import type { FieldOffer, FieldOfferNode } from '@aleph/shared'
import { Button } from './buttons/Button.js'
import { Icon } from './Icon.js'
import { PickerPopover, type PickerItem } from './picker/PickerPopover.js'
import { choosesWords, everyNodeWords, fillsWords } from '../lib/field-offer-words.js'

// The mark of an empty property whose node's text links nodes it accepts
// (backlog #1784, docs/plans/fill-from-links.md): `@`, at the end of the
// property's chip or of its empty row. A click reads the offer again, then
// fills the property when there is one way to fill it, or opens a picker of
// the nodes. Its hover and press are a small icon button's, over `quick`
// (motion rule 6); it comes and goes at once with its offer.

/** The picker's row that takes every node. */
const EVERY = '\u0000every'

interface FieldOfferMarkProps {
  offer: FieldOffer
  /** The property's name, as the section shows it. */
  propertyName: string
  /** Whether the property takes several values: its picker then starts with a row for every node. */
  multi: boolean
  /** The offer read again, or null when it changed and the click writes nothing. */
  recheck: (shown: FieldOffer) => Promise<FieldOffer | null>
  onFill: (nodes: readonly FieldOfferNode[]) => Promise<void>
  /** The glyph's drawing: 12 on a chip, 16 on a row. */
  size: 12 | 16
  className: string
}

export function FieldOfferMark({ offer, propertyName, multi, recheck, onFill, size, className }: FieldOfferMarkProps) {
  const [pickerAt, setPickerAt] = useState<HTMLElement | null>(null)
  const busy = useRef(false)
  const names = offer.nodes.map((n) => n.label)
  const words = offer.fills ? fillsWords(propertyName, names) : choosesWords(propertyName, names)

  const act = async (el: HTMLElement) => {
    if (busy.current) return
    busy.current = true
    try {
      const fresh = await recheck(offer)
      if (fresh === null) return
      if (fresh.fills) await onFill(fresh.nodes)
      else setPickerAt(el)
    } finally {
      busy.current = false
    }
  }

  const items = (query: string): PickerItem[] => {
    const words = query.trim().toLowerCase()
    const rows = offer.nodes.filter((n) => n.label.toLowerCase().includes(words)).map((n) => ({ id: n.id, label: n.label }))
    const every = multi && offer.nodes.length > 1 && words === '' ? [{ id: EVERY, label: everyNodeWords(names) }] : []
    return [...every, ...rows]
  }

  return (
    <>
      <Button
        variant="ghost"
        size="small"
        iconOnly
        round
        className={`field-offer-mark ${className}`}
        title={words}
        aria-label={words}
        aria-expanded={offer.fills ? undefined : pickerAt !== null}
        pressed={offer.fills ? undefined : pickerAt !== null}
        // The caret stays where it was: in the node's text, when it was there.
        onMouseDown={(e) => {
          e.preventDefault()
          e.stopPropagation()
        }}
        onClick={(e) => {
          if (pickerAt !== null) setPickerAt(null)
          else void act(e.currentTarget)
        }}
      >
        <Icon name="mention" size={size} />
      </Button>
      {pickerAt !== null && (
        <PickerPopover
          anchorEl={pickerAt}
          trigger={pickerAt}
          load={(query) => Promise.resolve(items(query))}
          onPick={(item) => {
            setPickerAt(null)
            void onFill(item.id === EVERY ? offer.nodes : offer.nodes.filter((n) => n.id === item.id))
          }}
          onClose={() => {
            setPickerAt(null)
          }}
        />
      )}
    </>
  )
}
