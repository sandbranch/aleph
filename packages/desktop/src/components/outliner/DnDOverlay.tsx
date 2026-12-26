import { createPortal } from 'react-dom'
import type { DnDOverlayState } from './useOutlinerDnD.js'

interface DnDOverlayProps {
  state: DnDOverlayState
}

// Renders the floating ghost (follows cursor) and the drop indicator line.
// Both are portal'd to <body> so they sit above any local stacking context
// and follow viewport coordinates instead of the outliner's scroll offset.
export function DnDOverlay({ state }: DnDOverlayProps) {
  if (!state.active) return null
  const { pointerX, pointerY, ghostLabel, ghostCount, target } = state

  // A tab under the pointer is lit where it is (tab-drag.ts), with no line.
  const indicator = target?.kind === 'placement' ? (
    <div
      className={[
        'outliner-dnd-indicator',
        target.invalid ? 'is-invalid' : null,
        // Between two cards it stands upright (docs/plans/page-layouts.md).
        target.indicatorHeight !== undefined ? 'is-upright' : null,
      ]
        .filter(Boolean)
        .join(' ')}
      style={{
        transform: `translate(${target.indicatorLeft}px, ${target.indicatorY}px)`,
        width: target.indicatorWidth,
        ...(target.indicatorHeight !== undefined ? { height: target.indicatorHeight } : {}),
      }}
    />
  ) : null

  return createPortal(
    <>
      {indicator}
      <div
        className="outliner-dnd-ghost"
        style={{ transform: `translate(${pointerX + 12}px, ${pointerY + 8}px)` }}
      >
        <span className="outliner-dnd-ghost-bullet" />
        <span className="outliner-dnd-ghost-label">{ghostLabel}</span>
        {ghostCount > 1 && (
          <span className="outliner-dnd-ghost-count">+{ghostCount - 1}</span>
        )}
      </div>
    </>,
    document.body,
  )
}
