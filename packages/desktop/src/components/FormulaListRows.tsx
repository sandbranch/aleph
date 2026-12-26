import { useLayoutEffect, useRef, type ComponentType, type MutableRefObject, type ReactNode, type RefObject } from 'react'
import { formulaShown, type FormulaListValue, type FormulaOptions, type FormulaValue } from '@aleph/shared'
import { ListedRows, RowList } from '../contexts/RowsModelContext.js'
import { LIST_MORE, useFormulaList } from '../hooks/useFormulaList.js'
import { leaveAsSpace } from '../lib/row-leave.js'
import { RANK } from '../lib/visible-rows.js'
import { BlockBullet } from './BlockBullet.js'
import { BlockRowShell } from './BlockRowShell.js'
import { formulaNameOf, useFormulaOptions } from './FormulaRest.js'
import { ShowMoreRows } from './ShowMoreRows.js'
import { SEARCH_RESULT, type OutlineItemProps } from './outline-item/row-shared'

// The list a formula gives, under its row (FX6, docs/plans/fx6-nodes-and-lists.md
// D24 to D29, section 8; design-system D170): a decoration of the formula's
// row (rule §10), drawn after its typed rows, a line between the two.
//
// A node item is the node itself, the one row primitive as a search node's
// result is (`SEARCH_RESULT`): ticked, edited and opened in place, with no
// indent, outdent or drag, since its place in the tree is elsewhere. A plain
// value is no block, so it has no row primitive to be: it draws through
// `BlockRowShell` as a read-only row with a small dot, text a pointer can
// select and no stop for the arrows (the exception rule §10 asks to be
// written down: `docs/architecture-audit.md`).
//
// Nothing here animates by itself (motion rule 2): items arrive and change in
// place, and the row's own fold opens and closes the region. An item that
// stopped belonging while the user worked in the list leaves as a removed row
// does once they move on (rule 4, `lib/row-leave.ts`).

interface FormulaListRowsProps {
  /** The formula's row. */
  item: OutlineItemProps['item']
  /** The block the formula's row sits under. */
  parentBlockId: string
  /** The path down to the formula's row, itself left out. */
  ancestorIds: string[]
  tagContext: string | null
  onHoist: OutlineItemProps['onHoist']
  /** The formula's kept list: its length and its first items. */
  list: FormulaListValue
  /** Typed rows stand above the list: a line parts the two. */
  ruled: boolean
  /** The row primitive, handed down by the row that draws this list: imported here, it would close a cycle of imports. */
  Row: ComponentType<OutlineItemProps>
}

/** Before each item's key in the arrows' order: a formula listing its own typed rows holds each twice under it (#1708). */
const ITEM = 'item:'

function noop(): void {
  /* a value's dot takes no press */
}

export function FormulaListRows({ item, parentBlockId, ancestorIds, tagContext, onHoist, list, ruled, Row }: FormulaListRowsProps) {
  const region = useRef<HTMLDivElement>(null)
  const id = item.block.id
  const { rows, values, more, showMore, leaving } = useFormulaList(id, list, region)
  const options = useFormulaOptions()
  const name = formulaNameOf(item.block.content, options)
  const moreKey = `stop:more-items:${id}`
  const keys = [...rows.map((row) => ITEM + row.placement.id), ...(more > 0 ? [moreKey] : [])]
  const under = [...ancestorIds, id]
  const drawn = rows.length + values.length > 0
  return (
    <div
      ref={region}
      className={ruled && drawn ? 'formula-list is-ruled' : 'formula-list'}
      role="group"
      aria-label={name === null ? 'Items of this formula' : `Items of ${name}`}
    >
      <RowList rank={[RANK.formulaList]} keys={keys} />
      <ListedRows prefix={ITEM}>
        {rows.map((row, index) => (
          <LeavesAsSpace key={row.block.id} blockId={row.block.id} region={region} leaving={leaving}>
            <Row
              item={row}
              // An item is the node, listed by the formula: its place in the tree is elsewhere.
              decorationOverrides={SEARCH_RESULT}
              parentBlockId={id}
              parentKind={item.block.kind}
              tagContext={tagContext}
              parentPlacementId={item.placement?.id}
              grandparentBlockId={parentBlockId}
              siblings={rows}
              selfIndex={index}
              ancestorIds={under}
              onHoist={onHoist}
              // A node already up the chain opens a level at a time, as a child that is its own ancestor does.
              collapseKey={under.includes(row.block.id) ? `cycle:${row.placement.id}` : undefined}
              // The same placement stands in the tree too: no morph between the two.
              disableMorph
            />
          </LeavesAsSpace>
        ))}
      </ListedRows>
      {values.map((value, index) => (
        // A plain value has no identity but its place in the list.
        <FormulaValueRow key={index} value={value} options={options} />
      ))}
      {more > 0 && <ShowMoreRows stopKey={moreKey} count={Math.min(more, LIST_MORE)} onShow={showMore} />}
    </div>
  )
}

/**
 * A node item that leaves as a removed row does when a release takes it
 * (`useFormulaList`'s `leaving`): its space closes on the row spring while its
 * picture fades over `quick` (D43). Any other way out, a fold, a new list, it
 * just goes.
 */
function LeavesAsSpace({
  blockId,
  region,
  leaving,
  children,
}: {
  blockId: string
  region: RefObject<HTMLElement | null>
  leaving: MutableRefObject<ReadonlySet<string>>
  children: ReactNode
}) {
  // A layout effect's cleanup runs while React removes the row, its element still whole and in place.
  useLayoutEffect(
    () => () => {
      if (!leaving.current.has(blockId)) return
      // The item's own element, found once: the stand-in joins the region beside it.
      const el = region.current?.querySelector<HTMLElement>(`:scope > .outline-item:has(> .outline-item-row[data-row-block-id="${CSS.escape(blockId)}"])`)
      if (el !== null && el !== undefined) leaveAsSpace(el)
    },
    [blockId, region, leaving],
  )
  return children
}

/** A plain value of a list: read-only, a small dot, no caret and no stop for the arrows (D29). */
function FormulaValueRow({ value, options }: { value: FormulaValue; options: FormulaOptions }) {
  const shown = formulaShown(value, options)
  return (
    <BlockRowShell
      rowClassName="formula-value-row"
      bullet={<BlockBullet inert glyph="dot" hasHiddenContent={false} collapsed={false} onToggleCollapse={noop} onHoist={noop} />}
      content={
        <div className={shown.error === undefined ? 'block-editor-input formula-value-text' : 'block-editor-input formula-value-text formula-error'}>
          {shown.text}
        </div>
      }
    />
  )
}
