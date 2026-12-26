import { useEffect, useLayoutEffect } from 'react'
import { isRestingView, NO_VIEW } from '@aleph/shared'
import { useBlockViewSettings } from '../../hooks/useBlockViewSettings.js'
import { useWritingMode } from '../../contexts/WritingModeContext.js'
import { usePageViewOptions } from '../../contexts/PageViewOptions.js'
import { useHoldReveal } from '../../contexts/RevealGate.js'
import { CollapsibleBody } from '../CollapsibleBody.js'
import { ViewOptions } from '../ViewPanel.js'
import { useBlock } from '../../hooks/useBlock.js'
import { useMadeIn } from '../../hooks/useMadeIn.js'
import { useNavigationContext } from '../../contexts/NavigationContext.js'
import { useOrphansOnly } from '../LibraryFilter.js'
import { PageViewButton } from '../PageViewButton.js'
import { ViewChip } from '../ViewChip.js'

/**
 * Where the page's node was made (docs/plans/where-made.md), under its
 * title: "Made in Casa", the place alone, opening its page, where the places
 * above it are followed by its field (your answer of 2026-11-17). Nothing for
 * a node that recorded none. Its words change in place.
 */
export function MadeInLine({ blockId }: { blockId: string }) {
  const places = useMadeIn(blockId)
  const { jumpToBlock } = useNavigationContext()
  const place = places[0]
  if (place === undefined) return null
  return (
    <div className="page-made-in">
      Made in{' '}
      <button type="button" className="page-made-in-place" onClick={() => void jumpToBlock(place.id, 'link')}>
        {place.name}
      </button>
    </div>
  )
}

/**
 * A section's title: its name, with the View button at its top right and the
 * view's chip under it, as a hoisted page's title has them (V1,
 * docs/plans/views.md). Every section's list takes a view like any other,
 * written on the anchor's drawer: Home's and the Library's (TASKS.md,
 * 2026-10-11: "No View options in Library, Home, or Calendar nodes"), and
 * Tags' and Properties' since 2026-10-20, where a tag's and a property's own
 * page still keep the schema's order.
 */
export function SectionTitle({ title, blockId }: { title: string; blockId: string }) {
  const { block } = useBlock(blockId)
  // Writing mode leaves the button out, as on a node's title (docs/plans/writing-mode.md).
  const writing = useWritingMode().on
  return (
    <div className="section-title-wrapper">
      <div className="section-title">{title}</div>
      {!writing && <PageViewButton blockId={blockId} view={block?.view} />}
    </div>
  )
}

/**
 * How the page's list shows (V1): the view's chip on a line of its own right
 * above the list, under the page's Properties or a search node's setup, as
 * on a row. Under the title it read as the Properties' and met the title's
 * tags (2026-10-11). Its own component, so a change to the block re-renders
 * the line alone. A click opens or closes the page's View options under the
 * title (`PageViewCard`).
 */
export function PageViewLine({ blockId }: { blockId: string }) {
  const { block } = useBlock(blockId)
  const options = usePageViewOptions()
  const orphansOnly = useOrphansOnly(blockId)
  if ((block?.view === undefined || isRestingView(blockId, block.view)) && !orphansOnly) return null
  return (
    <div className="hoist-title-view">
      <ViewChip blockId={blockId} view={block?.view ?? NO_VIEW} onToggle={options.toggle} expanded={options.open} controls={options.regionId} />
    </div>
  )
}

/**
 * The page's View options, in line under its title and its "Made in" line,
 * above its Properties (backlog #73, docs/plans/view-options-in-line.md; your
 * answers of 2026-11-24 and 2026-12-09). The title's button, the view's chip
 * and the title's menu open it; it stays open while you work in the rows, and
 * the button again, Esc or leaving the page closes it (D147). It grows under
 * the title once its contents have loaded and pushes what is below, as every
 * disclosure does, and shrinks the same way.
 */
export function PageViewCard({ blockId }: { blockId: string }) {
  const options = usePageViewOptions()
  return (
    <CollapsibleBody open={options.open} className="page-view-options" clipAlways>
      <PageViewCardBody blockId={blockId} />
    </CollapsibleBody>
  )
}

function PageViewCardBody({ blockId }: { blockId: string }) {
  const options = usePageViewOptions()
  const { view, applicable, save, filterSource } = useBlockViewSettings(blockId)
  const loading = view === null || applicable === null
  useHoldReveal(loading)
  // The card grows where the title is. With the title scrolled out above (the
  // chip opened it far down the page), the page goes to its top first, in one
  // frame, so the card is not opened out of sight.
  useLayoutEffect(() => {
    if (loading) return
    const card = options.regionRef.current
    const scroller = card?.closest('.app-main')
    if (card && scroller && card.getBoundingClientRect().top < scroller.getBoundingClientRect().top) scroller.scrollTop = 0
  }, [loading, options.regionRef])
  const { takeFocus } = options
  useEffect(() => {
    if (!loading) takeFocus()
  }, [loading, takeFocus])
  return (
    <div ref={options.regionRef} id={options.regionId} className="view-panel view-panel--inline">
      {!loading && <ViewOptions blockId={blockId} view={view} applicable={applicable} save={save} filterSource={filterSource} />}
    </div>
  )
}
