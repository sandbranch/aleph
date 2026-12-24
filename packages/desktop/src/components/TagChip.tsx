import type { CSSProperties } from 'react'
import { displayTagName , type TagColorValue } from '@aleph/shared'
import { Icon } from './Icon.js'
import { TagIcon } from './BulletShape.js'
import { useTagColors } from '../hooks/useTagColors.js'
import { tagInkVar, tagTintVar } from '../lib/tag-tint.js'

interface TagChipProps {
  tag: string
  onOpen?: (() => void) | undefined
  onRemove?: (() => void) | undefined
  // A label only: no remove cross and nothing to open. The suggestion rows
  // draw their tags this way.
  readOnly?: boolean | undefined
  /** The colour drawn in its tag's place: the picker's tooltip shows a colour before the tag takes it. */
  color?: TagColorValue | undefined
  /** Words a hover shows on the chip: a tag whose formula doesn't build this row's text (backlog #31, D8). */
  note?: string | undefined
}

/**
 * A tag on a row or a hoisted title. The whole chip opens the tag's page; on
 * hover the remove cross takes the icon's place, outside the chip's fill
 * (design-system D27). The name stays a button, so the keyboard reaches it,
 * and its click bubbles up to the chip.
 *
 * The chip reads its tag's colour itself and sets it as `--tag-tint`, so
 * every surface that draws a tag gets the colour with nothing to pass
 * (docs/plans/tag-colours.md). A tag with no colour yet keeps the accent.
 */
export function TagChip({ tag, onOpen, onRemove, readOnly = false, color: shown, note }: TagChipProps) {
  const name = displayTagName(tag)
  const kept = useTagColors().byName.get(tag)
  const color = shown ?? kept
  const style = color !== undefined ? ({ '--tag-tint': tagTintVar(color), '--tag-ink': tagInkVar(color) } as CSSProperties) : undefined
  if (readOnly) {
    return (
      <span className="block-tag block-tag--readonly" style={style} title={note}>
        <TagIcon className="block-tag-icon" />
        <span className="block-tag-name">{name}</span>
      </span>
    )
  }
  return (
    <span
      className="block-tag"
      style={style}
      title={note}
      onMouseDown={(e) => { e.preventDefault() }}
      onClick={onOpen}
    >
      <TagIcon className="block-tag-icon" />
      <button
        className="block-tag-remove"
        onClick={(e) => { e.stopPropagation(); onRemove?.() }}
        aria-label={`Remove tag ${name}`}
      ><Icon name="dismiss" size={12} /></button>
      <button className="block-tag-name">{name}</button>
    </span>
  )
}
