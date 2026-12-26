import { useCallback, useId, useRef } from 'react'
import {
  LIBRARY_BLOCK_ID,
  PROPERTIES_BLOCK_ID,
  cardPictureOf,
  isRestingView,
  present,
  restingView,
  shownFieldIds,
  viewLayout,
  type BlockView,
  type CardPicture,
  type ViewSortKey,
} from '@aleph/shared'
import { PortaledAutocomplete } from './AutocompletePopups.js'
import { Icon } from './Icon.js'
import { Select } from './buttons/Select.js'
import { SegmentedControl } from './buttons/SegmentedControl.js'
import { Switch } from './buttons/Switch.js'
import { useDismiss } from '../hooks/useDismiss.js'
import { useBlockViewSettings } from '../hooks/useBlockViewSettings.js'
import { useBlock } from '../hooks/useBlock.js'
import { useNavigationContext } from '../contexts/NavigationContext.js'
import { numbersOffered } from '../lib/row-number.js'
import { useChildren, WHOLE_LIST } from '../hooks/useChildren.js'
import { useFieldName } from '../hooks/useFieldName.js'
import { useCardPictureFields } from '../hooks/useCardPictureFields.js'
import { usePropertyDefinitionsSetBy } from '../contexts/PropertyDefinitionsContext.js'
import { outlineArea } from '../lib/chrome.js'
import { contentToPlainText } from '../lib/render-links.js'
import { LibraryFilterRow, useLibraryFilter } from './LibraryFilter.js'
import { SearchSetupPanel } from './SearchSetupPanel.js'
import type { QuerySource } from '../lib/search-draft.js'
import { Button } from './buttons/Button.js'
import { layoutShown, numbersShown } from '../lib/layout-shown.js'

// "View…" (V1, docs/plans/views.md): how the list under a block shows.
// Sort by its text, its times or a field, either way; group by a field;
// hide completed tasks. Each change is saved at once, one undo step, and
// kept in the file on the block; the file keeps your order. The fields
// offered are those that apply to the list's rows, and the one set, by its
// name even once it has left the Properties anchor (a field in the trash,
// until the next open settles it). Clear takes the whole view off at once
// (the Library back to its own, Created, newest first, 2026-11-13),
// one undo step. The panel reads the view again on each change to the block
// or its list, so an undo while it is open shows here (2026-10-11). The
// Library's panel starts with its filter, All or Orphans (2026-10-14), which
// Clear takes off too. Show lists the fields each row shows at its end, the
// sort's own by default, each taken off by its ×, more added from the
// fields that apply; a search node's adds Paths, each result's path above it
// (`:SHOW:`, 2026-10-14). Filter keeps the rows a search node's criteria
// match, each under its parents, with the search node's own editor
// (docs/plans/view-filter.md); a search node lists by its query and has no
// filter, nor Completed but to turn off one its file holds (your answers
// of 2026-11-14). The Library has Filter too, combined with its Show: the
// list shows the nodes both keep, its filter testing its own nodes alone
// (docs/plans/library-filter.md).
//
// Its layout (your answer of 2026-11-20): one line of settings, Sort, Group,
// Show, Completed, Paths, Layout and Numbers (docs/plans/document-view.md), each a label and its control at one distance,
// wrapping where its container is narrow; Filter's label on a line of its own
// with its editor open under it, from the left edge; Clear at the foot's
// right. `ViewOptions` holds every row; two containers carry it: `ViewPanel`
// below, floating, and the page's in-line card (`PageViewCard`,
// docs/plans/view-options-in-line.md). Both read and save through
// `useBlockViewSettings`.

const NONE = ''

const DIRECTIONS = [
  { id: 'asc', label: 'Ascending' },
  { id: 'desc', label: 'Descending' },
] as const

/** The layouts (docs/plans/document-view.md, docs/plans/page-layouts.md). */
const LAYOUTS = [
  { id: 'outline', label: 'Outline' },
  { id: 'document', label: 'Document' },
  { id: 'tabs', label: 'Tabs' },
  { id: 'cards', label: 'Cards' },
] as const

const COMPLETED = [
  { id: 'show', label: 'Show' },
  { id: 'hide', label: 'Hide' },
] as const

/** A card picture's source in Picture's select: `cover`, `none`, or `field:<id>`. */
function pictureValue(picture: CardPicture): string {
  return picture.source === 'field' ? `field:${picture.propertyId ?? ''}` : picture.source
}

/** Picture's select read back, keeping Fit as it was; None has no picture to fit. */
function pictureOfValue(value: string, fit: boolean): CardPicture {
  if (value.startsWith('field:')) return { source: 'field', propertyId: value.slice('field:'.length), fit }
  if (value === 'none') return { source: 'none', propertyId: null, fit: false }
  return { source: 'cover', propertyId: null, fit }
}

/** A sort's key in the select: one of the three, or `field:<id>`. */
function sortValue(view: BlockView): string {
  const s = view.sort
  if (s === null) return NONE
  return s.by === 'field' ? `field:${s.propertyId ?? ''}` : s.by
}

/**
 * The floating container: a row's chip, a row's menu View… and the panel's
 * own pop. Kept to the outline area, clear of the sidebar, and no wider than
 * the room it has there. It pops from its chip as every overlay does (motion
 * rule: the overlay's pop), and its rows change in place.
 */
export function ViewPanel({
  blockId,
  anchorEl,
  trigger,
  onClose,
}: {
  blockId: string
  anchorEl: HTMLElement | null
  /** The control that opened the panel, which a press then closes it from. */
  trigger?: HTMLElement | null
  onClose: () => void
}) {
  const surfaceRef = useRef<HTMLDivElement>(null)
  useDismiss(surfaceRef, onClose, { trigger })
  const { view, applicable, save, filterSource } = useBlockViewSettings(blockId)
  // Kept inside the outline area, clear of the sidebar, measured at each placement.
  const inOutlineArea = useCallback(() => outlineArea(anchorEl), [anchorEl])
  if (view === null || applicable === null) return null
  return (
    <PortaledAutocomplete className="view-panel" anchorEl={anchorEl} surfaceRef={surfaceRef} boundary={inOutlineArea}>
      <ViewOptions blockId={blockId} view={view} applicable={applicable} save={save} filterSource={filterSource} />
    </PortaledAutocomplete>
  )
}

/** Every row of View…, for a view read already: the same in either container. */
export function ViewOptions({
  blockId,
  view,
  applicable,
  save,
  filterSource,
}: {
  blockId: string
  view: BlockView
  applicable: ReadonlySet<string>
  save: (next: BlockView) => Promise<void>
  filterSource: QuerySource
}) {
  const controlId = useId()
  const { items: definitions } = useChildren(PROPERTIES_BLOCK_ID, true, WHOLE_LIST)
  const sortFieldId = view.sort?.by === 'field' ? view.sort.propertyId : null
  const sortFieldName = useFieldName(sortFieldId)
  const groupFieldName = useFieldName(view.groupPropertyId)
  const libraryFilter = useLibraryFilter(blockId)
  const setBy = usePropertyDefinitionsSetBy()
  const { block } = useBlock(blockId)
  const { crossFade } = useNavigationContext()
  const isSearch = block?.kind === 'search'
  const cards = viewLayout(view) === 'cards' && blockId !== LIBRARY_BLOCK_ID
  const picture = cardPictureOf(view)
  const pictureFields = useCardPictureFields(blockId, cards)
  const pictureFieldName = useFieldName(picture.source === 'field' ? picture.propertyId : null)
  const shown = shownFieldIds(view)
  const set = new Set([view.sort?.propertyId, view.groupPropertyId, ...shown].filter((id): id is string => id != null))
  const fields = definitions
    .map((d) => ({ id: d.block.id, name: contentToPlainText(d.block.content).trim() }))
    .filter((f) => f.name !== '' && (applicable.has(f.id) || set.has(f.id)))
    .sort((a, b) => a.name.localeCompare(b.name))
  for (const [id, name] of [[sortFieldId, sortFieldName], [view.groupPropertyId, groupFieldName]] as const) {
    if (id !== null && !fields.some((f) => f.id === id)) fields.push({ id, name })
  }
  // Picture offers the fields holding an image on a row, and the one chosen, by its name even once it holds none.
  const pictureChoices = fields.filter((f) => pictureFields.has(f.id) || f.id === picture.propertyId)
  if (picture.propertyId !== null && !pictureChoices.some((f) => f.id === picture.propertyId)) pictureChoices.push({ id: picture.propertyId, name: pictureFieldName })
  // A property set by a formula shows; it neither sorts nor groups yet (FX4 2.16), unless chosen before.
  const orders = (chosen: string | null) => fields.filter((f) => setBy.get(f.id) !== 'formula' || f.id === chosen)
  const sortBy = (value: string) => {
    if (value === NONE) return void save({ ...view, sort: null })
    const [by, id] = value.startsWith('field:') ? ['field', value.slice('field:'.length)] : [value, null]
    void save({ ...view, sort: { by: by as ViewSortKey, propertyId: id, desc: view.sort?.desc ?? false } })
  }

  return (
    <div className="view-panel-body" role="group" aria-label="View">
      <div className="view-panel-line">
        {libraryFilter !== null && <LibraryFilterRow filter={libraryFilter} />}
        <div className="view-panel-field">
          <label className="view-panel-label" htmlFor={`${controlId}-sort`}>
            Sort
          </label>
          <div className="view-panel-control">
            <Select id={`${controlId}-sort`} aria-label="Sort by" value={sortValue(view)} onChange={(e) => { sortBy(e.target.value) }}>
              {/* The Library keeps its own order and is always sorted (your note of 2026-11-23). */}
              {blockId !== LIBRARY_BLOCK_ID && <option value={NONE}>Your order</option>}
              <option value="text">Text</option>
              <option value="created">Date created</option>
              <option value="edited">Date edited</option>
              {orders(sortFieldId).map((f) => (
                <option key={f.id} value={`field:${f.id}`}>
                  {f.name}
                </option>
              ))}
            </Select>
            {view.sort !== null && (
              <SegmentedControl
                segments={DIRECTIONS}
                value={view.sort.desc ? 'desc' : 'asc'}
                onChange={(d) => void save({ ...view, sort: { ...present(view.sort), desc: d === 'desc' } })}
                label="Sort direction"
              />
            )}
          </div>
        </div>
        <div className="view-panel-field">
          <label className="view-panel-label" htmlFor={`${controlId}-group`}>
            Group
          </label>
          <Select
            id={`${controlId}-group`}
            aria-label="Group by"
            value={view.groupPropertyId ?? NONE}
            onChange={(e) => void save({ ...view, groupPropertyId: e.target.value === NONE ? null : e.target.value })}
          >
            <option value={NONE}>None</option>
            {orders(view.groupPropertyId).map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </Select>
        </div>
        {/* Nothing to show, and no field the rows have: no field. */}
        {(shown.length > 0 || fields.length > 0) && (
          <div className="view-panel-field view-panel-field--show">
            <span className="view-panel-label">Show</span>
            <div className="view-panel-show">
              {shown.map((id) => (
                <ShownField key={id} id={id} onRemove={() => void save({ ...view, showFields: shown.filter((s) => s !== id) })} />
              ))}
              {fields.some((f) => !shown.includes(f.id)) && (
                <Select
                  aria-label="Show a property"
                  value={NONE}
                  onChange={(e) => {
                    if (e.target.value !== NONE) void save({ ...view, showFields: [...shown, e.target.value] })
                  }}
                >
                  <option value={NONE}>{shown.length === 0 ? 'Nothing' : 'Add a property'}</option>
                  {fields
                    .filter((f) => !shown.includes(f.id))
                    .map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                </Select>
              )}
            </div>
          </div>
        )}
        {(!isSearch || view.hideDone) && (
          <div className="view-panel-field">
            <span className="view-panel-label">Completed</span>
            <SegmentedControl
              segments={COMPLETED}
              value={view.hideDone ? 'hide' : 'show'}
              onChange={(c) => void save({ ...view, hideDone: c === 'hide' })}
              label="Completed tasks"
            />
          </div>
        )}
        {isSearch && (
          <label className="view-panel-field">
            <span className="view-panel-label">Paths</span>
            <Switch checked={view.showPath} onChange={(on) => void save({ ...view, showPath: on })} label="Show each result's path" />
          </label>
        )}
        {/* How the rows lay out (docs/plans/document-view.md), last on the line,
          so Sort and Group keep theirs. The Library files itself and keeps the outline. */}
        {blockId !== LIBRARY_BLOCK_ID && (
          <div className="view-panel-field">
            <span className="view-panel-label">Layout</span>
            <SegmentedControl
              segments={LAYOUTS}
              value={viewLayout(view)}
              // The list cross-fades into its new layout, as views do (D45).
              onChange={(layout) => {
                crossFade(async () => {
                  await save({ ...view, layout })
                  await layoutShown(blockId, layout)
                })
              }}
              label="How the rows are laid out"
            />
          </div>
        )}
        <NumbersRow blockId={blockId} view={view} save={save} isSearch={isSearch} />
        {/* Where each card's picture comes from (docs/plans/page-icons-and-covers.md, part 4), under Cards alone:
          the cover, a field holding an image on one of the rows, or none; Fit beside it shows each picture whole. */}
        {cards && (
          <div className="view-panel-field">
            <label className="view-panel-label" htmlFor={`${controlId}-picture`}>
              Picture
            </label>
            <Select
              id={`${controlId}-picture`}
              value={pictureValue(picture)}
              onChange={(e) => void save({ ...view, cardPicture: pictureOfValue(e.target.value, picture.fit) })}
            >
              <option value="cover">Cover</option>
              {pictureChoices.map((f) => (
                <option key={f.id} value={`field:${f.id}`}>
                  {f.name}
                </option>
              ))}
              <option value="none">None</option>
            </Select>
          </div>
        )}
        {cards && picture.source !== 'none' && (
          <label className="view-panel-field">
            <span className="view-panel-label">Fit</span>
            <Switch checked={picture.fit} onChange={(fit) => void save({ ...view, cardPicture: { ...picture, fit } })} />
          </label>
        )}
      </div>
      {!isSearch && (
        <div className="view-panel-row--filter">
          <span className="view-panel-label">Filter</span>
          <div className="view-panel-filter">
            <SearchSetupPanel blockId={blockId} source={filterSource} bare />
          </div>
        </div>
      )}
      {(!isRestingView(blockId, view) || libraryFilter?.value === 'orphans') && (
        <div className="view-panel-footer">
          <Button
            variant="ghost"
            onMouseDown={(e) => { e.preventDefault() }}
            onClick={() => {
              libraryFilter?.set('all')
              if (!isRestingView(blockId, view)) void save(restingView(blockId))
            }}
          >
            Clear
          </Button>
        </div>
      )}
    </div>
  )
}

/**
 * Each row's number (docs/plans/numbered-rows.md), offered where rows show
 * one: the outline, and a document, on its headings. Tabs and cards show
 * none and keep the setting. The Library, which files itself, takes none.
 */
function NumbersRow({ blockId, view, save, isSearch }: { blockId: string; view: BlockView; save: (next: BlockView) => Promise<void>; isSearch: boolean }) {
  const { crossFade } = useNavigationContext()
  if (blockId === LIBRARY_BLOCK_ID || !numbersOffered(view, isSearch)) return null
  return (
    <label className="view-panel-field">
      <span className="view-panel-label">Numbers</span>
      <Switch
        checked={view.numbered === true}
        // The list cross-fades as it gains or loses them (D45).
        onChange={(on) => {
          crossFade(async () => {
            await save({ ...view, numbered: on })
            await numbersShown(blockId, on)
          })
        }}
        label="Number the nodes"
      />
    </label>
  )
}

/** A field the rows show, by its name, even once it is in the trash; × stops showing it. */
function ShownField({ id, onRemove }: { id: string; onRemove: () => void }) {
  const name = useFieldName(id)
  return (
    <span className="search-clause-chip">
      {name}
      <button
        type="button"
        className="search-clause-chip-remove"
        aria-label={`Stop showing ${name}`}
        onMouseDown={(e) => { e.preventDefault() }}
        onClick={onRemove}
      >
        <Icon name="dismiss" size={12} />
      </button>
    </span>
  )
}
