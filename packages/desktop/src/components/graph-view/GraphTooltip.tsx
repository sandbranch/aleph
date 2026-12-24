import type { CSSProperties, RefObject } from 'react'
import { displayTagName, type TagColorValue } from '@aleph/shared'
import type { TooltipState } from '../../hooks/useGraphPointerCards.js'
import { tagInkVar, tagTintVar } from '../../lib/tag-tint.js'
import { TagIcon } from '../BulletShape.js'
import { TagChip } from '../TagChip.js'

interface GraphTooltipProps {
  tooltip: TooltipState
  tooltipElRef: RefObject<HTMLDivElement>
  tagColors: ReadonlyMap<string, TagColorValue>
}

/** The tooltip over a node: its name, a block's tags, or a tag's glyph in its colour. */
export function GraphTooltip({ tooltip, tooltipElRef, tagColors }: GraphTooltipProps) {
  // The tooltip's tag glyph and name take the tag's colour through the same
  // seam as the chip: `--tag-tint` on the element, today's ink as the
  // fallback. On the tooltip's inverted surface the var resolves to the
  // other theme's palette (primitives.css flips its colour scheme).
  const tintOf = (tag: string | null): CSSProperties | undefined => {
    const colour = tag === null ? undefined : tagColors.get(tag)
    return colour ? ({ '--tag-tint': tagTintVar(colour), '--tag-ink': tagInkVar(colour) } as CSSProperties) : undefined
  }
  const tooltipTint = tintOf(tooltip.tag)

  return (
    <div ref={tooltipElRef} className="graph-tooltip" style={{ left: tooltip.pageX + 14, top: tooltip.pageY + 14 }}>
      <div className="graph-tooltip-label" style={tooltip.kind === 'tag' ? tooltipTint : undefined}>
        {tooltip.kind === 'tag' && tooltip.tag ? (
          <>
            <TagIcon className="graph-tooltip-tag-icon" />
            {displayTagName(tooltip.tag)}
          </>
        ) : (
          tooltip.label
        )}
      </div>
      {/* Each tag as its chip draws it in the outline, the outline's gap
          between them (your word of 2026-11-13: the names ran together). */}
      {tooltip.kind === 'block' && tooltip.tags.length > 0 && (
        <div className="graph-tooltip-tags">
          {tooltip.tags.map((tag) => (
            <TagChip key={tag} tag={tag} readOnly />
          ))}
        </div>
      )}
      {tooltip.kind === 'tag' && <div className="graph-tooltip-tag">Tag</div>}
    </div>
  )
}
