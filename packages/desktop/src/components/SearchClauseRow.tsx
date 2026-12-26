import { HiddenRows, useRowList } from '../contexts/RowsModelContext.js'
import { RANK } from '../lib/visible-rows.js'
import { KIND_FILTERS, ORIGIN_FILTERS, THIS_NODE, THIS_NODE_LABELS, THIS_PARENT, canonicalTagName, foldValueText, displayTagName, isNearMatch, isThisNode, nodesApply, rankByWords, present } from '@aleph/shared'
import { TagName } from './TagName.js'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PrimitiveType, PropertyDefinition, PropertyOp, SearchRelation, TagOp, ShapeFilter, KindFilter, OriginFilter, TaskFilterState, TimeField, TypedValue, ValuesMode } from '@aleph/shared'
import { localDataService } from '../services/local-data-service.js'
import { DateClauseValue } from './DateClauseValue.js'
import type { LiveDate } from './DateValuePicker.js'
import { ChipPicker } from './picker/ChipPicker.js'
import { PickerPopover, type PickerItem } from './picker/PickerPopover.js'
import { OutlineItem } from './OutlineItem.js'
import { AddBlockRow } from './AddBlockRow.js'
import { listingRow } from '../lib/decoration.js'
import type { RowGestures } from '../lib/row-gestures.js'
import { useNavigationContext } from '../contexts/NavigationContext.js'
import { searchBlockItems } from './picker/blockItems.js'
import { contentToPlainText } from '../lib/render-links.js'
import { loadPropertyValueEntries } from '../lib/property-value-entries.js'
import { RemoveButton } from './buttons/RemoveButton.js'
import type { ClauseDraft } from '../lib/search-draft.js'
import { useClauseNodeRow } from '../hooks/search-panel-read.js'
import { Icon } from './Icon.js'
import { Select } from './buttons/Select.js'
import { TextInput } from './buttons/TextInput.js'

// Op options per property type. Each option's label is self-contained
// (it includes any negation directly: "is not", "is empty"), so the
// property clause editor needs no separate verb toggle — the op chip
// reads as the predicate verb. Tag clauses work the same way (O2, [190]):
// see TAG_CHOICES.
//
// Type-specific filtering keeps nonsensical ops out of the picker
// (a text property like Author shouldn't offer `<`). When the user
// switches a clause's property to a different type and the current op
// isn't valid for the new type, the editor falls back to a sane
// default (the first option for that type).
interface OpOption { value: PropertyOp; label: string }

const IS: OpOption = { value: 'eq', label: 'is' }
const IS_NOT: OpOption = { value: 'neq', label: 'is not' }
// "is one of" / "is all of", as the tag clause says them.
const ONE_OF: OpOption[] = [
  { value: 'has-any', label: 'is one of' },
  { value: 'has-all', label: 'is all of' },
]
const ORDERED: OpOption[] = [
  { value: 'lt', label: '<' },
  { value: 'lte', label: '≤' },
  { value: 'gt', label: '>' },
  { value: 'gte', label: '≥' },
]
const SET_OR_EMPTY: OpOption[] = [
  { value: 'exists', label: 'is set' },
  { value: 'not-exists', label: 'is empty' },
]

const COMPARABLE_OPS: OpOption[] = [IS, IS_NOT, ...ORDERED, ...SET_OR_EMPTY]

// A number compares and also takes a set of values from the picker.
const NUMBER_OPS: OpOption[] = [IS, IS_NOT, ...ONE_OF, ...ORDERED, ...SET_OR_EMPTY]

const STRINGY_OPS: OpOption[] = [IS, IS_NOT, ...ONE_OF, ...SET_OR_EMPTY]

const BOOLEAN_OPS: OpOption[] = [IS, ...SET_OR_EMPTY]

function opOptionsForType(propType: PrimitiveType): OpOption[] {
  switch (propType) {
    case 'number':
      return NUMBER_OPS
    case 'date':
      return COMPARABLE_OPS
    case 'boolean':
      return BOOLEAN_OPS
    case 'free':
    default:
      return STRINGY_OPS
  }
}

// Comparison ops take exactly one value — chip multiplicity collapses on
// switch from has-any.
const SINGLE_VALUE_OPS: ReadonlySet<PropertyOp> = new Set([
  'eq', 'neq', 'lt', 'lte', 'gt', 'gte',
])

const VALUELESS_OPS: ReadonlySet<PropertyOp> = new Set(['exists', 'not-exists'])

// Range comparisons: one value, typed freely, with values in use offered.
const RANGE_OPS: ReadonlySet<PropertyOp> = new Set(['lt', 'lte', 'gt', 'gte'])

// What a tag clause can say. The select shows one entry per (op, not) pair
// so the negation reads as part of the verb, as it does for properties.
// "is none of" is the old `is not` toggle, widened to a list.
interface TagChoice { key: string; label: string; op: TagOp; not: boolean }

const TAG_CHOICES: TagChoice[] = [
  { key: 'one-of', label: 'is one of', op: 'has-any', not: false },
  { key: 'all-of', label: 'is all of', op: 'has-all', not: false },
  { key: 'none-of', label: 'is none of', op: 'has-any', not: true },
  { key: 'set', label: 'has a tag', op: 'exists', not: false },
  { key: 'not-set', label: 'has no tag', op: 'not-exists', not: false },
]

// A stored pair the list doesn't name (a hand-written `not` + `has-all`,
// say) gets an entry of its own, so it is displayed and kept, never
// silently rewritten into a neighbour.
function tagChoicesFor(op: TagOp, not: boolean): { choices: TagChoice[]; current: TagChoice } {
  const found = TAG_CHOICES.find((c) => c.op === op && c.not === not)
  if (found) return { choices: TAG_CHOICES, current: found }
  const labels: Record<TagOp, string> = {
    'has-any': 'is one of',
    'has-all': 'is all of',
    exists: 'has a tag',
    'not-exists': 'has no tag',
  }
  const extra: TagChoice = { key: 'stored', label: `not: ${labels[op]}`, op, not }
  return { choices: [...TAG_CHOICES, extra], current: extra }
}

interface SearchClauseRowProps {
  /** Its place among the panel's clauses, for the visible-rows model. */
  index: number
  clause: ClauseDraft
  propertyById: Map<string, PropertyDefinition>
  definitions: PropertyDefinition[]
  allowedTags?: Set<string> | null
  onChange: (patch: Partial<ClauseDraft>) => void
  onRemove: () => void
  onValidateTags?: (op: TagOp, tags: string[]) => Promise<string | null>
  formatPropertyName: (name: string) => string
  // Drag-reorder: HTML5 DnD with continuous-reorder model. The grip
  // is the only `draggable` element so the row body can still receive
  // text-select gestures. On dragstart we set the entire row as the
  // drag preview via `setDragImage`. The row reports cursor crossings
  // via `onDragOverPosition`; the panel reorders in real time.
  //
  // `is-dragging` applies `opacity: 0` to the source row — fully
  // invisible but still rendered (visibility:hidden cancels the
  // active drag in WKWebView).
  isDragging?: boolean
  onDragStart?: () => void
  onDragEnd?: () => void
  onDragOverPosition?: (position: 'above' | 'below') => void
  /** A search node's clause takes "This day", the date of the day the search sits on; a view's filter doesn't (#1587). */
  offersThisDay?: boolean
}

export function SearchClauseRow({
  index,
  clause,
  propertyById,
  definitions,
  allowedTags,
  onChange,
  onRemove,
  onValidateTags,
  formatPropertyName,
  isDragging = false,
  onDragStart,
  onDragEnd,
  onDragOverPosition,
  offersThisDay = false,
}: SearchClauseRowProps) {
  const rowRef = useRef<HTMLDivElement>(null)

  const handleDragStart = (e: React.DragEvent<HTMLSpanElement>) => {
    e.dataTransfer.setData('text/plain', clause.id)
    e.dataTransfer.effectAllowed = 'move'
    // The default `setDragImage(liveElement, ...)` uses a live reference
    // in WKWebView, so when the source row goes `opacity: 0` (via the
    // `is-dragging` class) the floating preview also vanishes. Cloning
    // the row at dragstart, parking it offscreen, and using the clone
    // as the drag image gives a stable, opaque preview that's
    // independent of the source's runtime styling.
    if (rowRef.current) {
      const rect = rowRef.current.getBoundingClientRect()
      const clone = rowRef.current.cloneNode(true) as HTMLElement
      clone.style.position = 'absolute'
      clone.style.top = '-9999px'
      clone.style.left = '-9999px'
      clone.style.width = `${rect.width}px`
      clone.style.opacity = '1'
      clone.style.pointerEvents = 'none'
      // Strip is-dragging in case it ever lands on the source before
      // the snapshot — the clone shouldn't be transparent.
      clone.classList.remove('is-dragging')
      document.body.appendChild(clone)
      e.dataTransfer.setDragImage(
        clone,
        e.clientX - rect.left,
        e.clientY - rect.top,
      )
      // Browser captures the bitmap synchronously during dragstart.
      // Remove the offscreen clone on the next tick to keep the DOM
      // tidy — the floating preview retains the captured image.
      setTimeout(() => { clone.remove() }, 0)
    }
    onDragStart?.()
  }

  // dragenter + dragover both call preventDefault and pin
  // dropEffect='move' so the OS shows the move cursor (no green "+"
  // copy indicator).
  const setMoveEffect = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
  }

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    setMoveEffect(e)
    if (!onDragOverPosition) return
    const rect = e.currentTarget.getBoundingClientRect()
    const midpoint = rect.top + rect.height / 2
    onDragOverPosition(e.clientY < midpoint ? 'above' : 'below')
  }
  return (
    <div
      ref={rowRef}
      className={`search-setup-row search-clause-row${isDragging ? ' is-dragging' : ''}`}
      data-clause-id={clause.id}
      onDragEnter={setMoveEffect}
      onDragOver={handleDragOver}
      onDrop={setMoveEffect}
    >
      <span
        className="search-clause-drag-handle"
        draggable
        onDragStart={handleDragStart}
        onDragEnd={onDragEnd}
        title="Drag to reorder"
        aria-label="Drag to reorder"
      >
        <Icon name="re_order_dots_vertical" size={16} />
      </span>
      {clause.kind === 'tag' ? (
        <TagClauseEditor
          clause={clause}
          allowedTags={allowedTags ?? null}
          onChange={onChange}
          onValidate={onValidateTags}
        />
      ) : clause.kind === 'property' ? (
        <PropertyClauseEditor
          clause={clause}
          definitions={definitions}
          propertyById={propertyById}
          onChange={onChange}
          formatPropertyName={formatPropertyName}
          offersThisDay={offersThisDay}
        />
      ) : clause.kind === 'relation' ? (
        <RelationClauseEditor index={index} clause={clause} onChange={onChange} />
      ) : clause.kind === 'text' ? (
        <TextClauseEditor clause={clause} onChange={onChange} />
      ) : clause.kind === 'meaning' ? (
        <MeaningClauseEditor clause={clause} onChange={onChange} />
      ) : clause.kind === 'task' ? (
        <TaskClauseEditor clause={clause} onChange={onChange} />
      ) : clause.kind === 'shape' ? (
        <ShapeClauseEditor clause={clause} onChange={onChange} />
      ) : clause.kind === 'block-kind' ? (
        <KindClauseEditor clause={clause} onChange={onChange} />
      ) : clause.kind === 'origin' ? (
        <OriginClauseEditor clause={clause} onChange={onChange} />
      ) : (
        <TimeClauseEditor clause={clause} onChange={onChange} offersThisDay={offersThisDay} />
      )}
      <RemoveButton onClick={onRemove} title="Remove clause" />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Tag clause: an op select and the shared chip picker over every tag.
// ---------------------------------------------------------------------------

/** A picker entry that makes the tag it names. */
const CREATE_TAG = 'create:'

function TagClauseEditor({
  clause,
  allowedTags,
  onChange,
  onValidate,
}: {
  clause: Extract<ClauseDraft, { kind: 'tag' }>
  allowedTags: Set<string> | null
  onChange: (patch: Partial<ClauseDraft>) => void
  onValidate?: ((op: TagOp, tags: string[]) => Promise<string | null>) | undefined
}) {
  const [error, setError] = useState<string | null>(null)
  const { choices, current } = tagChoicesFor(clause.op, clause.not)
  const takesTags = clause.op === 'has-any' || clause.op === 'has-all'

  // Validate before propagating: a positive tag can rule out a property
  // clause beside it (see the panel's `validateTagChange`). A refused
  // change is shown and not applied.
  const tryChange = async (op: TagOp, not: boolean, tags: string[]) => {
    if (onValidate && !not) {
      const err = await onValidate(op, tags)
      if (err) {
        setError(err)
        return
      }
    }
    setError(null)
    onChange({ op, not, tags })
  }

  const load = async (query: string): Promise<PickerItem[]> => {
    const tags = await localDataService.searchTags(query)
    const shown = allowedTags ? tags.filter((t) => allowedTags.has(t) || clause.tags.includes(t)) : tags
    const items: PickerItem[] = shown.map((t) => ({ id: t, label: displayTagName(t) }))
    // A tag not made yet, last, as the tag menu offers it: the clause can
    // name a tag before any block carries it (TASKS.md, 2026-10-15). Not
    // where a field clause narrows the tags to those binding its field,
    // which a new tag binds none of.
    const typed = canonicalTagName(query)
    if (typed !== '' && allowedTags === null && !tags.includes(typed)) {
      items.push({ id: `${CREATE_TAG}${typed}`, label: `Create ${displayTagName(typed)}`, content: <>Create <TagName tag={typed} /></> })
    }
    return items
  }

  const pick = async (item: PickerItem) => {
    let tag = item.id
    if (tag.startsWith(CREATE_TAG)) {
      tag = tag.slice(CREATE_TAG.length)
      await localDataService.getOrCreateTagBlock(tag)
    }
    await tryChange(clause.op, clause.not, [...clause.tags, tag])
  }

  return (
    <div className="search-clause-tag">
      <span className="search-clause-subject">Tag</span>
      <Select
        className="search-clause-op-select"
        value={current.key}
        onChange={(e) => {
          const next = choices.find((c) => c.key === e.target.value)
          if (!next) return
          // A presence op ignores the list; keep it anyway, so switching
          // back to "is one of" restores what was there.
          void tryChange(next.op, next.not, clause.tags)
        }}
      >
        {choices.map((c) => (
          <option key={c.key} value={c.key}>
            {c.label}
          </option>
        ))}
      </Select>
      {takesTags && (
        <ChipPicker
          noun="tag"
          placeholder="Search tags…"
          emptyText="No tags."
          selected={clause.tags.map((t) => ({ id: t, label: displayTagName(t) }))}
          load={load}
          onPick={(item) => void pick(item)}
          onRemove={(item) => {
            setError(null)
            onChange({ tags: clause.tags.filter((t) => t !== item.id) })
          }}
        />
      )}
      {error && <div className="search-clause-error">{error}</div>}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Node clause (O2b): a relation to one picked block. Clones count as the
// block itself, so the structure relations read every placement.
// ---------------------------------------------------------------------------

/**
 * "This node" and "This node's parent" (FD2, docs/plans/fields.md), first
 * among a picker's nodes while the typed words could name them: the block
 * the search node sits under, read where it runs, so a template's copy
 * finds its own.
 */
function thisNodeItems(query: string): PickerItem[] {
  // By the search rule's match alone (S5): they lead the picker's rows.
  return rankByWords([THIS_NODE, THIS_PARENT] as const, query, (id) => THIS_NODE_LABELS[id], 0).map(({ item: id }) => ({
    id,
    label: THIS_NODE_LABELS[id],
  }))
}

const RELATIONS: Array<{ value: SearchRelation; label: string; notLabel: string }> = [
  { value: 'child-of', label: 'child of', notLabel: 'not child of' },
  { value: 'parent-of', label: 'parent of', notLabel: 'not parent of' },
  { value: 'descendant-of', label: 'descendant of', notLabel: 'not descendant of' },
  { value: 'ancestor-of', label: 'ancestor of', notLabel: 'not ancestor of' },
  { value: 'links-to', label: 'links to', notLabel: "doesn't link to" },
  { value: 'linked-from', label: 'linked from', notLabel: 'not linked from' },
  { value: 'references', label: 'references', notLabel: "doesn't reference" },
  { value: 'part-of', label: 'part of', notLabel: 'not part of' },
  { value: 'made-at', label: 'made at', notLabel: 'not made at' },
]

// Each relation, then each negated, as the task row lists its choices: Not
// is one of the choices, so the row reads as a sentence (2026-11-13).
interface RelationChoice { key: string; label: string; relation: SearchRelation; not: boolean }

const RELATION_CHOICES: RelationChoice[] = [
  ...RELATIONS.map((r) => ({ key: r.value, label: r.label, relation: r.value, not: false })),
  ...RELATIONS.map((r) => ({ key: `not-${r.value}`, label: r.notLabel, relation: r.value, not: true })),
]

function RelationClauseEditor({
  index,
  clause,
  onChange,
}: {
  index: number
  clause: Extract<ClauseDraft, { kind: 'relation' }>
  onChange: (patch: Partial<ClauseDraft>) => void
}) {
  const { jumpToBlock } = useNavigationContext()
  // The target as a row; null once it is known to be gone.
  const row = useClauseNodeRow(clause.target)
  // The clause's node is a hidden row of the search node: a stop for the
  // arrows, no row for selection (`lib/visible-rows.ts`).
  useRowList([RANK.search, index], row ? [row.placement.id] : [])
  const [picking, setPicking] = useState(false)
  const addRef = useRef<HTMLDivElement>(null)
  const removeTarget = useCallback(() => { onChange({ target: '' }) }, [onChange])
  const removeGestures = useMemo<RowGestures>(
    () => ({ onDelete: removeTarget, deleteLabel: 'Remove from search' }),
    [removeTarget],
  )

  // The picked node shows no path, so opening it, or anything under it, is
  // a jump: where it lives, with no path, and Back returns to the search
  // node (docs/plans/library-out-of-paths.md, §1).
  const hoist = useCallback((blockId: string) => { void jumpToBlock(blockId, 'clause') }, [jumpToBlock])

  return (
    <div className="search-clause-body">
      <span className="search-clause-subject">Node</span>
      <Select
        className="search-clause-op-select"
        value={`${clause.not ? 'not-' : ''}${clause.relation}`}
        onChange={(e) => {
          const pick = RELATION_CHOICES.find((c) => c.key === e.target.value)
          if (pick) onChange({ relation: pick.relation, not: pick.not })
        }}
      >
        {RELATION_CHOICES.map((c) => (
          <option key={c.key} value={c.key}>
            {c.label}
          </option>
        ))}
      </Select>
      {/* The picked node is a real outline row (rule §10, "everything is a
          node"): it wraps like any row, and its bullet, menu and editor
          work as they do in the outline. The query stores only its id. */}
      <div className={`search-clause-nodes${clause.relation === 'part-of' ? ' search-clause-nodes--fit' : ''}`}>
        {isThisNode(clause.target) ? (
          // A word, not a node: it names one where the search runs.
          <span className="search-clause-this chip chip--muted">
            {THIS_NODE_LABELS[clause.target]}
            <RemoveButton title="Remove from search" onClick={removeTarget} />
          </span>
        ) : row ? (
          <HiddenRows><OutlineItem
            item={row}
            parentBlockId={row.placement.parentId ?? ''}
            grandparentBlockId={null}
            siblings={[row]}
            selfIndex={0}
            ancestorIds={(row.ancestors ?? []).map((a) => a.blockId)}
            onHoist={hoist}
            disableMorph
            // A clause's target is a control; the node's note shows on its row.
            decorationOverrides={{ ...listingRow({ editors: true }), notes: false }}
            // A clone of the node, as a property value that names a block is:
            // the diamond pill, collapsed until opened, and every way of
            // removing it (Backspace on the pill, Cmd+Shift+Backspace, the menu's
            // Delete) takes it out of the search and leaves the node alone.
            collapseKey={`searchvalue:${row.block.id}`}
            asClonePill
            onDetachOverride={removeTarget}
            rowGestures={removeGestures}
          /></HiddenRows>
        ) : row === null ? (
          <span className="search-clause-missing">This node no longer exists.</span>
        ) : null}
        {!row && !isThisNode(clause.target) && (
          <div ref={addRef}>
            <AddBlockRow label="Pick a node" onAdd={() => { setPicking((p) => !p) }} />
          </div>
        )}
        {picking && (
          <PickerPopover
            anchorEl={addRef.current}
            trigger={addRef.current}
            load={async (q) => [...thisNodeItems(q), ...(await searchBlockItems(q))]}
            placeholder="search nodes"
            emptyText="No nodes match."
            onPick={(item) => {
              setPicking(false)
              onChange({ target: item.id })
            }}
            onClose={() => { setPicking(false) }}
          />
        )}
      </div>
      {clause.relation === 'part-of' && (
        // The chain's reach, typed as the time clause's days are; empty for
        // the whole chain (Miguel's answer of 2026-10-18).
        <span className="search-clause-depth">
          <span className="search-clause-subject">within</span>
          <TextInput
            dense
            type="number"
            min={1}
            className="search-clause-input search-clause-input-number"
            aria-label="Levels"
            placeholder="all"
            value={clause.depth > 0 ? clause.depth : ''}
            onChange={(e) => { onChange({ depth: e.target.value === '' ? 0 : Math.max(0, Math.floor(Number(e.target.value))) }) }}
          />
          <span className="search-clause-subject">{clause.depth === 1 ? 'level' : 'levels'}</span>
        </span>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Text clause (O2b): every word as a prefix, or the exact phrase; either
// negated (2026-11-13), as Notion and Airtable offer "does not contain".
// ---------------------------------------------------------------------------

function TextClauseEditor({
  clause,
  onChange,
}: {
  clause: Extract<ClauseDraft, { kind: 'text' }>
  onChange: (patch: Partial<ClauseDraft>) => void
}) {
  return (
    <div className="search-clause-body">
      <span className="search-clause-subject">Text</span>
      <Select
        className="search-clause-op-select"
        value={`${clause.not ? 'not-' : ''}${clause.exact ? 'exact' : 'words'}`}
        onChange={(e) => { onChange({ exact: e.target.value.endsWith('exact'), not: e.target.value.startsWith('not-') }) }}
      >
        <option value="words">contains</option>
        <option value="exact">contains exactly</option>
        <option value="not-words">does not contain</option>
        <option value="not-exact">does not contain exactly</option>
      </Select>
      <TextInput
        clearable
        dense
        type="text"
        className="search-clause-input"
        value={clause.text}
        placeholder={clause.exact ? 'a phrase' : 'words'}
        onChange={(e) => { onChange({ text: e.target.value }) }}
      />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Meaning clause (S4): the blocks closest in meaning to the text, the
// `count` closest among what the other clauses allow. No Not and no op
// select: the clause is one sentence with a window.
// ---------------------------------------------------------------------------

function MeaningClauseEditor({
  clause,
  onChange,
}: {
  clause: Extract<ClauseDraft, { kind: 'meaning' }>
  onChange: (patch: Partial<ClauseDraft>) => void
}) {
  return (
    <div className="search-clause-body">
      <span className="search-clause-subject">Meaning</span>
      <span className="search-clause-subject">about</span>
      <TextInput
        clearable
        dense
        type="text"
        className="search-clause-input"
        value={clause.text}
        placeholder="what the blocks are about"
        onChange={(e) => { onChange({ text: e.target.value }) }}
      />
      <TextInput
        dense
        type="number"
        className="search-clause-input search-clause-input-number"
        value={clause.count}
        min={1}
        max={1000}
        onChange={(e) => {
          const n = Math.floor(Number(e.target.value))
          onChange({ count: Number.isFinite(n) ? Math.min(Math.max(n, 1), 1000) : clause.count })
        }}
      />
      <span className="search-clause-subject">closest</span>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Task clause (O8b): which tasks match. Not is one of the choices, as on the
// tag row, so the row reads as a sentence.
// ---------------------------------------------------------------------------

interface TaskChoice { key: string; label: string; state: TaskFilterState; not: boolean }

const TASK_CHOICES: TaskChoice[] = [
  { key: 'open', label: 'is open', state: 'todo', not: false },
  { key: 'done', label: 'is done', state: 'done', not: false },
  { key: 'any', label: 'is a task', state: 'any', not: false },
  { key: 'not-done', label: 'is not done', state: 'done', not: true },
  { key: 'not-any', label: 'is not a task', state: 'any', not: true },
]

function TaskClauseEditor({
  clause,
  onChange,
}: {
  clause: Extract<ClauseDraft, { kind: 'task' }>
  onChange: (patch: Partial<ClauseDraft>) => void
}) {
  const current = TASK_CHOICES.find((c) => c.state === clause.state && c.not === clause.not)
  // A query written by hand can hold a pairing the list doesn't offer
  // ("not open"); it shows as itself and stays until changed.
  const choices = current
    ? TASK_CHOICES
    : [...TASK_CHOICES, { key: 'stored', label: `is not ${clause.state === 'todo' ? 'open' : clause.state}`, state: clause.state, not: clause.not }]
  const selected = current ?? present(choices[choices.length - 1])
  return (
    <div className="search-clause-body">
      <span className="search-clause-subject">Task</span>
      <Select
        className="search-clause-op-select"
        value={selected.key}
        onChange={(e) => {
          const pick = choices.find((c) => c.key === e.target.value)
          if (pick) onChange({ state: pick.state, not: pick.not })
        }}
      >
        {choices.map((c) => (
          <option key={c.key} value={c.key}>{c.label}</option>
        ))}
      </Select>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Shape clause: rows under a block or none, one place or more. Not is folded
// into the choices, as on the Task row.
// ---------------------------------------------------------------------------

const SHAPE_CHOICES: Array<{ key: string; label: string; shape: ShapeFilter; not: boolean }> = [
  { key: 'children', label: 'has children', shape: 'children', not: false },
  { key: 'no-children', label: 'has no children', shape: 'children', not: true },
  { key: 'multi', label: 'is in more than one place', shape: 'multi-placed', not: false },
  { key: 'single', label: 'is in one place', shape: 'multi-placed', not: true },
]

function ShapeClauseEditor({
  clause,
  onChange,
}: {
  clause: Extract<ClauseDraft, { kind: 'shape' }>
  onChange: (patch: Partial<ClauseDraft>) => void
}) {
  const selected = SHAPE_CHOICES.find((c) => c.shape === clause.shape && c.not === clause.not) ?? present(SHAPE_CHOICES[0])
  return (
    <div className="search-clause-body">
      <span className="search-clause-subject">Shape</span>
      <Select
        className="search-clause-op-select"
        value={selected.key}
        onChange={(e) => {
          const pick = SHAPE_CHOICES.find((c) => c.key === e.target.value)
          if (pick) onChange({ shape: pick.shape, not: pick.not })
        }}
      >
        {SHAPE_CHOICES.map((c) => (
          <option key={c.key} value={c.key}>{c.label}</option>
        ))}
      </Select>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Kind clause: what a block is for, from its `:KIND:`.
// ---------------------------------------------------------------------------

const KIND_LABELS: Record<KindFilter, string> = {
  search: 'a search node',
  code: 'a code block',
  quote: 'a quote',
  trail: 'a trail', formula: 'a formula',
  // What the text holds (FD3).
  link: 'a link',
  number: 'a number',
  date: 'a date',
}

// "Kind [is | is not] [a search node]": the sense and the kind in two
// selects, as the Date clause splits its field and its op (review,
// 2026-10-09).
function KindClauseEditor({
  clause,
  onChange,
}: {
  clause: Extract<ClauseDraft, { kind: 'block-kind' }>
  onChange: (patch: Partial<ClauseDraft>) => void
}) {
  return (
    <div className="search-clause-body">
      <span className="search-clause-subject">Kind</span>
      <Select
        className="search-clause-op-select"
        aria-label="Kind is or is not"
        value={clause.not ? 'is-not' : 'is'}
        onChange={(e) => { onChange({ not: e.target.value === 'is-not' }) }}
      >
        <option value="is">is</option>
        <option value="is-not">is not</option>
      </Select>
      <Select
        className="search-clause-op-select"
        aria-label="Kind"
        value={(KIND_FILTERS as readonly string[]).includes(clause.is) ? clause.is : KIND_FILTERS[0]}
        onChange={(e) => { onChange({ is: e.target.value as KindFilter }) }}
      >
        {KIND_FILTERS.map((is) => (
          <option key={is} value={is}>{KIND_LABELS[is]}</option>
        ))}
      </Select>
    </div>
  )
}

// Origin (docs/plans/mcp-and-api.md, F6): where a block came from when it
// wasn't typed in Aleph, and whether you edited it since.
const ORIGIN_LABELS: Record<OriginFilter, string> = {
  elsewhere: 'not typed here',
  pasted: 'pasted',
  phone: 'the phone',
  app: 'an app',
}

function OriginClauseEditor({
  clause,
  onChange,
}: {
  clause: Extract<ClauseDraft, { kind: 'origin' }>
  onChange: (patch: Partial<ClauseDraft>) => void
}) {
  return (
    <div className="search-clause-body">
      <span className="search-clause-subject">Origin</span>
      <Select
        className="search-clause-op-select"
        aria-label="Origin is or is not"
        onChange={(e) => { onChange({ not: e.target.value === 'is-not' }) }}
        value={clause.not ? 'is-not' : 'is'}
      >
        <option value="is">is</option>
        <option value="is-not">is not</option>
      </Select>
      <Select
        className="search-clause-op-select"
        aria-label="Origin"
        value={(ORIGIN_FILTERS as readonly string[]).includes(clause.from) ? clause.from : ORIGIN_FILTERS[0]}
        onChange={(e) => { onChange({ from: e.target.value as OriginFilter }) }}
      >
        {ORIGIN_FILTERS.map((from) => (
          <option key={from} value={from}>{ORIGIN_LABELS[from]}</option>
        ))}
      </Select>
      <Select
        className="search-clause-op-select"
        aria-label="Edited by you"
        value={clause.edited}
        onChange={(e) => { onChange({ edited: e.target.value as 'any' | 'yes' | 'no' }) }}
      >
        <option value="any">edited or not</option>
        <option value="yes">edited by you</option>
        <option value="no">never edited by you</option>
      </Select>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Date clause (O2b): created / edited / done before or after a day, or in
// the last N days.
// ---------------------------------------------------------------------------

function TimeClauseEditor({
  clause,
  onChange,
  offersThisDay,
}: {
  clause: Extract<ClauseDraft, { kind: 'time' }>
  onChange: (patch: Partial<ClauseDraft>) => void
  offersThisDay: boolean
}) {
  // "This day" goes with on, before and after: a day on a page can be past (#1587).
  const thisDay: LiveDate[] = offersThisDay ? ['this-day'] : []
  const value: TypedValue | null =
    clause.date === 'today' || clause.date === 'this-day'
      ? { type: 'date', raw: '', dateConstant: clause.date }
      : clause.date
        ? { type: 'date', raw: clause.date }
        : null
  return (
    <div className="search-clause-body">
      <Select
        className="search-clause-op-select"
        value={clause.field}
        onChange={(e) => { onChange({ field: e.target.value as TimeField }) }}
      >
        <option value="created">Created</option>
        <option value="edited">Edited</option>
        <option value="done">Done</option>
      </Select>
      <Select
        className="search-clause-op-select"
        value={clause.op}
        onChange={(e) => {
          const op = e.target.value as 'before' | 'after' | 'on' | 'within'
          // These times are never in the future: "after today" finds
          // nothing and "before today" all but today, so today goes with
          // "on" alone; before and after ask for a day (2026-10-11).
          if (op === 'on' && clause.date === '') onChange({ op, date: 'today' })
          // "On" is a whole day: a time picked for before or after goes.
          else if (op === 'on' && clause.date.includes('T')) onChange({ op, date: clause.date.slice(0, 10) })
          else if ((op === 'before' || op === 'after') && clause.date === 'today') onChange({ op, date: '' })
          else onChange({ op })
        }}
      >
        <option value="on">on</option>
        <option value="before">before</option>
        <option value="after">after</option>
        <option value="within">in the last</option>
      </Select>
      {clause.op === 'within' ? (
        <>
          <TextInput
            dense
            type="number"
            min={1}
            className="search-clause-input search-clause-input-number"
            value={clause.days > 0 ? clause.days : ''}
            onChange={(e) => { onChange({ days: Math.floor(Number(e.target.value)) }) }}
          />
          <span className="search-clause-subject">days</span>
        </>
      ) : (
        <DateClauseValue
          value={value}
          constants={clause.op === 'on' ? ['today', ...thisDay] : thisDay}
          withTime={clause.op !== 'on'}
          onChange={(v) => { onChange({ date: v?.dateConstant === 'today' || v?.dateConstant === 'this-day' ? v.dateConstant : v?.raw ?? '' }) }}
          onSetConstant={(c) => { onChange({ date: c }) }}
        />
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Property clause: property picker + multi-select value chips.
// ---------------------------------------------------------------------------

function PropertyClauseEditor({
  clause,
  definitions,
  propertyById,
  onChange,
  formatPropertyName,
  offersThisDay,
}: {
  clause: Extract<ClauseDraft, { kind: 'property' }>
  definitions: PropertyDefinition[]
  propertyById: Map<string, PropertyDefinition>
  onChange: (patch: Partial<ClauseDraft>) => void
  formatPropertyName: (name: string) => string
  offersThisDay: boolean
}) {
  const def = propertyById.get(clause.propertyId)
  const propType: PrimitiveType = def?.type ?? 'free'
  const opOptions = opOptionsForType(propType)
  // If the clause's current op isn't valid for this property's type
  // (e.g. user switched from a number prop to a text prop while op
  // was `<`), fall back to the first option for the new type.
  const opIsValid = opOptions.some((o) => o.value === clause.op)
  const effectiveOp: PropertyOp = opIsValid ? clause.op : (opOptions[0]?.value ?? 'eq')
  const isSingle = SINGLE_VALUE_OPS.has(effectiveOp)
  const isValueless = VALUELESS_OPS.has(effectiveOp)

  // Switching op may invalidate the current values shape — collapse to
  // one value when moving from has-any to a comparison op, clear when
  // moving to exists / not-exists. Keep the existing single value when
  // going the other way (has-any can carry one chip just fine).
  const handleOpChange = (next: PropertyOp) => {
    if (VALUELESS_OPS.has(next)) {
      onChange({ op: next, values: [] })
      return
    }
    if (SINGLE_VALUE_OPS.has(next) && clause.values.length > 1) {
      onChange({ op: next, values: clause.values.slice(0, 1) })
      return
    }
    onChange({ op: next })
  }

  // Switching property may put the current op out of range for the new
  // type. Detect the mismatch in an effect and silently rewrite the op
  // to the first valid one for the new type, also clearing values
  // (different type → existing values were typed for the old shape).
  useEffect(() => {
    if (!def) return
    if (!opOptions.some((o) => o.value === clause.op)) {
      onChange({ op: opOptions[0]?.value ?? 'eq', values: [] })
    }
    // We intentionally depend on def.type, not the full def, so an
    // unrelated def edit (e.g. rename) doesn't re-fire this.
  }, [def?.type, clause.op, onChange]) // eslint-disable-line react-hooks/exhaustive-deps -- depends on def.type, so an unrelated def edit does not re-fire it

  return (
    <div className="search-clause-property">
      <Select
        className="search-clause-property-select"
        value={clause.propertyId}
        onChange={(e) =>
          { onChange({ propertyId: e.target.value, values: [] }) }
        }
      >
        {definitions.length === 0 && (
          <option value="" disabled>
            no properties yet
          </option>
        )}
        {/* A field set by a system variable holds no values: the Created and
            Edited clauses read the block's times. */}
        {definitions.filter((d) => d.setBy === null).map((d) => (
          <option key={d.id} value={d.id}>
            {formatPropertyName(d.name)}
          </option>
        ))}
      </Select>
      <Select
        className="search-clause-op-select"
        value={effectiveOp}
        onChange={(e) => { handleOpChange(e.target.value as PropertyOp) }}
      >
        {opOptions.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
      {!isValueless && (
        // Dates keep their calendar, booleans their select; everything else
        // picks from the property's values.
        propType === 'date' || propType === 'boolean' ? (
          <SingleValueEditor
            propType={propType}
            value={clause.values[0] ?? null}
            onChange={(v) => { onChange({ values: v ? [v] : [] }) }}
            offersThisDay={offersThisDay}
          />
        ) : (
          <ValuePicker
            propertyId={clause.propertyId}
            propType={propType}
            valuesMode={def?.valuesMode}
            mode={!isSingle ? 'multi' : RANGE_OPS.has(effectiveOp) ? 'free' : 'single'}
            values={clause.values}
            onChange={(values) => { onChange({ values }) }}
          />
        )
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Value picker (O2b): the property's Options and every value in use, each
// with the number of blocks carrying it. Picked values are matched by text,
// so the count is what the clause returns.
//
//   multi  — is one of / is all of: several chips
//   single — is / is not: one chip, a pick replaces it
//   free   — a range (<, ≥ …): one value, and whatever is typed can be used
// ---------------------------------------------------------------------------

const valueId = (text: string) => `v:${text}`

function ValuePicker({
  propertyId,
  propType,
  valuesMode,
  mode,
  values,
  onChange,
}: {
  propertyId: string
  propType: PrimitiveType
  valuesMode: ValuesMode | undefined
  mode: 'multi' | 'single' | 'free'
  values: TypedValue[]
  onChange: (values: TypedValue[]) => void
}) {
  // The values in use, for marking a chip whose value no block has now.
  const [known, setKnown] = useState<Set<string> | null>(null)
  useEffect(() => {
    if (!propertyId) return
    let cancelled = false
    void loadPropertyValueEntries(propertyId, propType, valuesMode).then((entries) => {
      if (!cancelled) setKnown(new Set(entries.filter((e) => e.count > 0 || e.isOption).map((e) => foldValueText(e.text))))
    })
    return () => {
      cancelled = true
    }
  }, [propertyId, propType, valuesMode, values])

  const load = async (query: string): Promise<PickerItem[]> => {
    if (!propertyId) return []
    const q = query.trim()
    const entries = await loadPropertyValueEntries(propertyId, propType, valuesMode)
    // By the search rule (S5): a value whose words what was typed starts
    // first, then, with room, what a typo may have meant, under a label.
    const items: PickerItem[] = rankByWords(entries, q, (e) => contentToPlainText(e.text))
      .map(({ item: e, match }) => {
        const label = contentToPlainText(e.text)
        return {
          id: valueId(e.text),
          label,
          content: (
            <span className="picker-item-row">
              <span className="picker-item-label">{label}</span>
              <span className="picker-item-meta">{e.count}</span>
            </span>
          ),
          ...(e.count === 0 ? { muted: true, title: 'An option no block uses yet' } : {}),
          ...(match !== null && isNearMatch(match) ? { near: true } : {}),
        }
      })
    if (mode === 'free' && q !== '' && !items.some((i) => foldValueText(i.label) === foldValueText(q))) {
      items.unshift({ id: valueId(q), label: q, content: `Use “${q}”` })
    }
    // A field whose values can be nodes can be "this node" (FD2).
    return nodesApply(propType) ? [...thisNodeItems(q), ...items] : items
  }

  // A value naming a block ("this node") is keyed by it; the rest by text.
  const chipId = (v: TypedValue) => (v.refBlockId ? v.refBlockId : valueId(v.raw))
  const selected: PickerItem[] = values.map((v) => {
    const stale = known !== null && !v.refBlockId && !known.has(foldValueText(v.raw))
    return {
      id: chipId(v),
      label: contentToPlainText(v.raw),
      ...(stale ? { muted: true, title: 'No block has this value now' } : {}),
    }
  })

  const textOf = (item: PickerItem) => item.id.slice(2)
  return (
    <ChipPicker
      single={mode !== 'multi'}
      noun="value"
      placeholder={mode === 'free' ? 'type or pick a value' : 'search values'}
      emptyText="No values yet."
      selected={selected}
      load={load}
      onPick={(item) => {
        const picked: TypedValue = isThisNode(item.id)
          ? { type: propType, raw: THIS_NODE_LABELS[item.id], refBlockId: item.id }
          : { type: propType, raw: textOf(item) }
        onChange(mode === 'multi' ? [...values, picked] : [picked])
      }}
      onRemove={(item) => { onChange(values.filter((v) => chipId(v) !== item.id)) }}
    />
  )
}

// ---------------------------------------------------------------------------
// Single-value editor (used for eq, neq, lt, lte, gt, gte). Renders a typed
// input matching the property type. Date types also offer Today/Now quick
// picks that resolve to a `dateConstant` rather than a literal date — saved
// searches stay live as time advances.
// ---------------------------------------------------------------------------

function SingleValueEditor({
  propType,
  value,
  onChange,
  offersThisDay,
}: {
  propType: PrimitiveType
  value: TypedValue | null
  onChange: (v: TypedValue | null) => void
  offersThisDay: boolean
}) {
  const setRaw = (raw: string) => {
    if (raw === '') onChange(null)
    else onChange({ type: propType, raw })
  }

  const setDateConstant = (c: LiveDate) => {
    onChange({ type: propType, raw: '', dateConstant: c })
  }

  if (propType === 'date') {
    return (
      <DateClauseValue
        value={value}
        constants={['today', 'now', ...(offersThisDay ? (['this-day'] as const) : [])]}
        onChange={onChange}
        onSetConstant={setDateConstant}
      />
    )
  }
  if (propType === 'number') {
    return (
      <TextInput
        dense
        type="number"
        className="search-clause-input search-clause-input-number"
        value={value?.raw ?? ''}
        placeholder="0"
        onChange={(e) => { setRaw(e.target.value) }}
      />
    )
  }
  if (propType === 'boolean') {
    return (
      <Select
        className="search-clause-op-select"
        value={value?.raw ?? ''}
        onChange={(e) => { setRaw(e.target.value) }}
      >
        <option value="">—</option>
        <option value="true">true</option>
        <option value="false">false</option>
      </Select>
    )
  }
  // text, url, image, location, file — plain text input.
  return (
    <TextInput
      clearable
      dense
      type="text"
      className="search-clause-input"
      value={value?.raw ?? ''}
      placeholder="value"
      onChange={(e) => { setRaw(e.target.value) }}
    />
  )
}
