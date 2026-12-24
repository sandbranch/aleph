import { motion } from 'motion/react'
import { CollapseProvider } from '../contexts/CollapseContext.js'
import { useRowTravel } from '../contexts/RowTravel.js'
import { ExpansionDepthBoundary } from '../contexts/ExpansionDepthContext.js'
import { useInverseRelations } from '../hooks/useInverseRelations.js'
import { SPRING } from '../lib/motion.js'
import { RANK } from '../lib/visible-rows.js'
import { ReferenceSubsection, RememberUnder } from './ReferencesSection.js'

/**
 * What points at a block, by name (inverse relations,
 * docs/plans/part-of-and-inverse.md): "People" on Lardo, the blocks whose
 * company is Lardo, "Reuniões" on a project, the meetings part of it. Each
 * name is a group of References' own kind, its holders their rows through
 * `OutlineItem` (rule §10), folding as a References group folds; their
 * holders leave References' "Appears as". On a page it sits below the
 * content, above References, under its own heading, Relations (your answer
 * of 2026-11-17), and travels with the rows above it as References does;
 * under an open row it stays under the row's Properties. On a place's own
 * page its first group is Made here, the notes made there, newest first
 * (docs/plans/map-section.md, part 2).
 */
export function InverseRelationsSection({
  blockId,
  atPage = false,
  onHoist,
  onNavigateAbsolute,
}: {
  blockId: string
  /** On the block's own page, where a long section scrolls through every entry (EA10); under a row, it shows 20 and "Show more…" reads 20 more (`ENTRIES_PAGE`). */
  atPage?: boolean
  onHoist: (blockId: string, ancestorIds: string[], fullPath?: string[]) => void
  onNavigateAbsolute: (blockId: string, fullPath: string[]) => void
}) {
  const { sections, more } = useInverseRelations(blockId, true, atPage)
  const travel = useRowTravel()
  if (sections.length === 0) return null
  return (
    <RememberUnder.Provider value={`inverse:${blockId}`}>
      <CollapseProvider key={blockId} storageKey={null} rememberAs={`inverse:${blockId}`} defaultCollapsed>
        <ExpansionDepthBoundary>
          <motion.div
            className="references-section inverse-relations-section"
            layout={atPage ? 'position' : false}
            layoutDependency={travel}
            transition={SPRING.row}
          >
            {atPage && <div className="references-heading">Relations</div>}
            {sections.map((section, i) => (
              <ReferenceSubsection
                key={section.name}
                rank={RANK.inverse}
                index={i}
                title={section.name}
                entries={section.entries}
                total={section.total}
                defaultExpanded
                onLoadMore={more}
                windowed={
                  atPage
                    ? { list: section.made === true ? { kind: 'made', blockId } : { kind: 'named', blockId, name: section.name }, topics: [`inverse:${blockId}`, `references:${blockId}`] }
                    : undefined
                }
                onHoist={onHoist}
                onNavigateAbsolute={onNavigateAbsolute}
              />
            ))}
          </motion.div>
        </ExpansionDepthBoundary>
      </CollapseProvider>
    </RememberUnder.Provider>
  )
}
