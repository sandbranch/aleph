import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { PROPERTY_TYPE_LABELS, VALUES_MODE_LABELS } from '../lib/property-type-labels.js'
import type { PrimitiveType, PropertyDefinition, PropertyDefinitionPatch, TagFieldSetting, TagFieldSettingPatch, ValuesMode } from '@aleph/shared'
import { PART_OF_SECTION_NAME, capabilitiesFor, effectiveValuesMode, relationsApply, suggestionsApply, inverseSectionName, defaultVariablesFor, isNearMatch, liveVariablesFor, rankByWords, type DateShow, type FieldSetBy, present } from '@aleph/shared'
import { useResolvedOptions } from '../hooks/useResolvedOptions.js'
import { contentToPlainText } from '../lib/render-links.js'
import { usePropertyDefinitions } from '../hooks/usePropertyDefinitions.js'
import { ContextMenu } from './ContextMenu.js'
import { useCollapseContext } from '../contexts/CollapseContext.js'
import { rowKeyFor } from '../lib/row-key.js'
import { PickerPopover, type PickerItem } from './picker/PickerPopover.js'
import { ConfirmDialog } from './ConfirmDialog.js'
import { TextInput } from './buttons/TextInput.js'
import { commitOnEnter } from '../lib/commit-on-enter.js'
import { TagChip } from './TagChip.js'
import { TagName } from './TagName.js'
import { localDataService } from '../services/local-data-service.js'
import { recordFillFieldDefault } from '../services/history/index.js'
import { RowList } from '../contexts/RowsModelContext.js'
import { RANK } from '../lib/visible-rows.js'
import { arriveAsSpace, leaveAsSpace } from '../lib/row-leave.js'
import { usePropertyDefinitionMode, usePropertyDefinitionSetBy } from '../contexts/PropertyDefinitionsContext.js'
import { useOutlinerContext } from '../contexts/OutlinerContext.js'

// A property definition's settings, as rows inside the outline.
//
// This is decision #6 of the tag & property outline program, and the answer
// to the complaint the program opened on: "instead of dropdowns and cryptic
// symbols on the right of the row, I want the user to select those options
// *from within* the outline". Every one of these was a right-aligned chip
// until 2026-09-23.
//
// The rows are SYNTHESISED — there is no block behind them. `:TYPE:`,
// `:MULTI:`, `:VALUES:` and `:SUGGEST:` are drawer keys on the definition,
// which is where the parser, the index, the serializer and the search
// compiler all read them; a real block per setting would mean two sources of
// truth, and the value ("Free") would have nowhere to live because a heading
// cannot hold one.
//
// So they are drawn with their own bullet and muted text, and they are not
// draggable, indentable or deletable. The `Options` container and the
// field's search ARE real blocks and keep the ordinary bullet — the
// difference between chrome and content stays visible in one glance. Each
// sits under the setting it belongs to, Values (`lib/definition-rows.ts`),
// drawn by the caller through `OutlineItem` and handed in as `valuesRows`.

export interface Choice<T> {
  value: T
  /** What the popover and the row's value show; a node when a mark goes
   *  beside the word (a tag's colour swatch, `TagSettingsRows`). */
  label: ReactNode
  /** The label as text, for the value's accessible name when `label` is a
   *  node. */
  text?: string
}

/** A choice's label as text: `text`, or `label` when that is a string. */
function choiceText<T>(choice: Choice<T> | undefined): string {
  if (choice === undefined) return 'unset'
  if (choice.text !== undefined) return choice.text
  return typeof choice.label === 'string' ? choice.label : String(choice.value)
}

const TYPE_CHOICES: Array<Choice<PrimitiveType>> = (
  Object.entries(PROPERTY_TYPE_LABELS) as Array<[PrimitiveType, string]>
).map(([value, label]) => ({ value, label }))

const MULTI_CHOICES: Array<Choice<boolean>> = [
  { value: false, label: 'Single' },
  { value: true, label: 'Multiple' },
]

const VALUES_CHOICES: Array<Choice<ValuesMode>> = (['freeform', 'fixed', 'nodes'] as const).map((value) => ({
  value,
  label: VALUES_MODE_LABELS[value],
}))

/** What a Date field's cell shows of a value (docs/plans/date-display.md). */
const DATE_SHOW_CHOICES: Array<Choice<DateShow>> = [
  { value: 'both', label: 'Day and time' },
  { value: 'day', label: 'Day' },
  { value: 'time', label: 'Time' },
]

const ON_OFF_CHOICES: Array<Choice<boolean>> = [
  { value: true, label: 'On' },
  { value: false, label: 'Off' },
]

/** The `◦` a synthesised row carries instead of a block bullet. */
export function SettingsBullet() {
  return (
    <span className="settings-row-bullet" aria-hidden="true">
      <svg viewBox="0 0 12 12" width="12" height="12">
        <circle cx="6" cy="6" r="3" fill="none" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    </span>
  )
}

/**
 * A setting's value: the word, and the popover it opens. `searchable` opens the searchable picker in its place, for a list that
 * grows with the workspace (a field's options, a tag's fields): one that
 * long can't be read as a menu, and the search box and arrow keys come
 * with the picker.
 */
function ChoiceButton<T>({
  label,
  value,
  choices,
  onPick,
  emptyLabel = '—',
  searchable = false,
}: {
  label: string
  value: T
  choices: Array<Choice<T>>
  onPick: (next: T) => void | Promise<void>
  emptyLabel?: string
  searchable?: boolean
}) {
  const [open, setOpen] = useState(false)
  const current = choices.find(c => c.value === value)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const pick = async (choice: Choice<T>) => {
    setOpen(false)
    if (choice.value !== value) await onPick(choice.value)
  }

  // A choice's place in the list is its id in the picker: values can be
  // null, booleans or links. By the search rule (S5): "reuniao" finds
  // "reunião", and what a typo may have meant comes under a label.
  const load = async (query: string): Promise<PickerItem[]> =>
    rankByWords(choices.map((choice, i) => ({ choice, i })), query, ({ choice }) => choiceText(choice)).map(({ item: { choice, i }, match }) => ({
      id: String(i),
      label: choiceText(choice),
      content: choice.label,
      ...(match !== null && isNearMatch(match) ? { near: true } : {}),
    }))

  return (
    <>
      <button
        type="button"
        ref={triggerRef}
        className="settings-row-value"
        // A second press on the word closes the list.
        onClick={(e) => { e.stopPropagation(); setOpen(o => !o) }}
        onMouseDown={(e) => { e.stopPropagation() }}
        aria-haspopup="listbox"
        aria-label={`${label}: ${choiceText(current)}`}
      >
        {current?.label ?? emptyLabel}
      </button>
      {open && searchable && (
        <PickerPopover
          anchorEl={triggerRef.current}
          trigger={triggerRef.current}
          load={load}
          isSelected={(item) => choices[Number(item.id)]?.value === value}
          onPick={(item) => {
            const choice = choices[Number(item.id)]
            if (choice) void pick(choice)
          }}
          onClose={() => { setOpen(false) }}
        />
      )}
      {open && !searchable && (
        // Anchored under the word: the word is what the user aimed at, and
        // the list lines up with it.
        <ContextMenu onClose={() => { setOpen(false) }} anchorRef={triggerRef} className="settings-popover">
          {choices.map(choice => (
            <button
              key={String(choice.value)}
              type="button"
              className={`settings-popover-item${choice.value === value ? ' is-current' : ''}`}
              onClick={() => void pick(choice)}
            >
              {choice.label}
            </button>
          ))}
        </ContextMenu>
      )}
    </>
  )
}

/**
 * One setting. The VALUE is the affordance — click the word, pick from the
 * popover. Nothing is right-aligned, which is the whole point.
 */
export function SettingRow<T>({
  label,
  labelContent,
  value,
  choices,
  onPick,
  searchable = false,
}: {
  label: string
  /** What the row draws for its label, when a tag's name is in it (`TagName`); `label` stays its text. */
  labelContent?: ReactNode
  value: T
  choices: Array<Choice<T>>
  onPick: (next: T) => void | Promise<void>
  /** A list that grows with the workspace (`ChoiceButton`). */
  searchable?: boolean
}) {
  return (
    <div className="settings-row">
      <SettingsBullet />
      <span className="settings-row-label">{labelContent ?? label}</span>
      <span className="settings-row-separator" aria-hidden="true">·</span>
      <ChoiceButton label={label} value={value} choices={choices} onPick={onPick} searchable={searchable} />
    </div>
  )
}

// A Date's default is a system variable, copied when the tag goes on
// (docs/plans/system-variables.md): Today, Now, Block created.
const DATE_DEFAULTS: Array<Choice<string | null>> = [
  { value: null, label: 'None' },
  ...defaultVariablesFor('date').map(v => ({ value: v.id, label: v.label })),
]

// Who sets a property: the user, a system variable shown live (a Date's
// Created or Updated), or a formula worked out for each node that has the
// property (FX4, docs/plans/fx4-formulas-in-fields.md 2.5), on every type.
function setByChoices(type: PrimitiveType): Array<Choice<FieldSetBy | null>> {
  return [
    { value: null, label: 'You' },
    ...liveVariablesFor(type).map(v => ({ value: v.id, label: v.label })),
    { value: 'formula', label: 'Formula' },
  ]
}

const BOOLEAN_DEFAULTS: Array<Choice<string | null>> = [
  { value: null, label: 'None' },
  { value: 'true', label: 'Yes' },
  { value: 'false', label: 'No' },
]

/** A default as its row shows it: the variable's name, Yes or No, an option's label, the text. */
function defaultLabel(type: PrimitiveType, value: string): string {
  const choices = type === 'date' ? DATE_DEFAULTS : type === 'boolean' ? BOOLEAN_DEFAULTS : []
  const named = choices.find(c => c.value === value)
  if (named) return typeof named.label === 'string' ? named.label : value
  return /^\[\[id:[^\]]+\]\[([^\]]*)\]\]$/.exec(value)?.[1] ?? value
}

/**
 * A field's default (FD4, docs/plans/fields.md): what a block takes when a
 * tag binding the field is added and it has no value. A system variable for
 * a Date, Yes or No for a checkbox, one of the options for fixed options, a typed value
 * for text and numbers.
 */
function DefaultRow({
  propertyId,
  type,
  fixed,
  value,
  onSet,
}: {
  propertyId: string
  type: PrimitiveType
  fixed: boolean
  value: string | null
  onSet: (next: string | null) => Promise<void>
}) {
  const { options } = useResolvedOptions(fixed ? propertyId : null, type, 'fixed')
  const [draft, setDraft] = useState(value ?? '')
  useEffect(() => { setDraft(value ?? '') }, [value])
  const row = (control: ReactNode) => (
    <div className="settings-row">
      <SettingsBullet />
      <span className="settings-row-label">Default</span>
      <span className="settings-row-separator" aria-hidden="true">·</span>
      {control}
    </div>
  )
  if (type === 'date') return row(<ChoiceButton label="Default" value={value} choices={DATE_DEFAULTS} onPick={onSet} />)
  if (type === 'boolean') return row(<ChoiceButton label="Default" value={value} choices={BOOLEAN_DEFAULTS} onPick={onSet} />)
  if (fixed) {
    const choices: Array<Choice<string | null>> = [
      { value: null, label: 'None' },
      ...options.map((o) => {
        const label = contentToPlainText(o.block.block.content)
        return { value: `[[id:${o.block.block.id}][${label}]]`, label }
      }),
    ]
    // An option renamed since is still the one its link names.
    const id = value === null ? null : /^\[\[id:([^\]]+)\]/.exec(value)?.[1] ?? null
    const current = choices.find((c) => c.value !== null && id !== null && c.value.startsWith(`[[id:${id}]`))?.value ?? value
    return row(<ChoiceButton label="Default" value={current} choices={choices} onPick={onSet} emptyLabel="None" searchable />)
  }
  const commit = () => {
    const next = draft.trim() === '' ? null : draft.trim()
    if (next !== value) void onSet(next)
  }
  return row(
    <TextInput
      look="word"
      className="settings-row-input"
      aria-label="Default"
      placeholder="None"
      value={draft}
      onChange={(e) => { setDraft(e.target.value) }}
      onBlur={commit}
      onKeyDown={commitOnEnter(commit)}
    />,
  )
}

/**
 * The name the nodes a field's values point at list its holders under, in a
 * section under their Properties (inverse relations,
 * docs/plans/part-of-and-inverse.md): "People" on a company, for #pessoa's
 * company. Typed in place, as the Default; empty for None, the holders
 * staying in References.
 */
/**
 * The part-of switch's line, spoken from the holder's side: "A #city or
 * #region is part of its Country", every tag the field is on named, and "A
 * block" when it is on none (Miguel's answers of 2026-10-18).
 */
function partOfLine(def: Pick<PropertyDefinition, 'name' | 'onTags' | 'tagSettings'>): string {
  const tags = partOfTags(def)
  const holder =
    tags.length === 0 ? 'block' : tags.length === 1 ? present(tags[0]) : `${tags.slice(0, -1).join(', ')} or ${present(tags[tags.length - 1])}`
  return `A ${holder} is part of its ${contentToPlainText(def.name)}`
}

/** `partOfLine` as the row draws it, each tag's name as `TagName` draws it. */
function partOfLineContent(def: Pick<PropertyDefinition, 'name' | 'onTags' | 'tagSettings'>): ReactNode {
  const tags = partOfTags(def)
  if (tags.length === 0) return partOfLine(def)
  return (
    <>
      A{' '}
      {tags.map((t, i) => (
        <Fragment key={t}>
          {i > 0 && (i === tags.length - 1 ? ' or ' : ', ')}
          <TagName tag={t} />
        </Fragment>
      ))}{' '}
      is part of its {contentToPlainText(def.name)}
    </>
  )
}

/**
 * The tags the field's own switch holds for: those whose Fields hold it,
 * less the ones that set their own (docs/plans/inverse-by-tag.md), which
 * say it on their own rows.
 */
function partOfTags(def: Pick<PropertyDefinition, 'onTags' | 'tagSettings'>): string[] {
  const own = new Set(def.tagSettings.filter((s) => s.partOf !== null).map((s) => s.tag))
  return def.onTags.filter((t) => !own.has(t))
}

function InverseNameRow({
  value,
  partOf,
  onSet,
}: {
  value: string | null
  /** A part-of field lists its holders as Parts while it has no name. */
  partOf: boolean
  onSet: (next: string | null) => Promise<void>
}) {
  const [draft, setDraft] = useState(value ?? '')
  // What was last sent: Enter commits and the blur that follows would send
  // it again before the definition comes back, a second undo step.
  const sent = useRef(value)
  useEffect(() => {
    setDraft(value ?? '')
    sent.current = value
  }, [value])
  const commit = () => {
    const next = draft.trim() === '' ? null : draft.trim()
    if (next === sent.current) return
    sent.current = next
    void onSet(next)
  }
  return (
    <div className="settings-row">
      <SettingsBullet />
      <span className="settings-row-label">Listed on the value as</span>
      <span className="settings-row-separator" aria-hidden="true">·</span>
      <TextInput
        look="word"
        className="settings-row-input"
        aria-label="Listed on the value as"
        placeholder={partOf ? PART_OF_SECTION_NAME : 'None'}
        value={draft}
        onChange={(e) => { setDraft(e.target.value) }}
        onBlur={commit}
        onKeyDown={commitOnEnter(commit)}
      />
    </div>
  )
}

/**
 * One tag's heading and part-of switch on a field it carries, beside the
 * field's own (docs/plans/inverse-by-tag.md): the tag's chip, its heading
 * typed in place, the field's own its placeholder, and its switch, On, Off
 * or as the field's. A setting equal to the field's goes back to "as the
 * field", which the file doesn't write.
 */
function TagSettingRow({
  def,
  setting,
  onSet,
}: {
  def: PropertyDefinition
  setting: TagFieldSetting
  onSet: (patch: TagFieldSettingPatch) => Promise<void>
}) {
  const [draft, setDraft] = useState(setting.inverseName ?? '')
  // What was last sent: Enter commits and the blur that follows would send
  // it again before the definition comes back, a second undo step.
  const sent = useRef(setting.inverseName)
  useEffect(() => {
    setDraft(setting.inverseName ?? '')
    sent.current = setting.inverseName
  }, [setting.inverseName])
  const commit = () => {
    const next = draft.trim() === '' ? null : draft.trim()
    if (next === sent.current) return
    sent.current = next
    void onSet({ inverseName: next })
  }
  const label = `Listed on the value as, for ${setting.tag}`
  const switchLabel = `A ${setting.tag} is part of its ${contentToPlainText(def.name)}`
  const choices: Array<Choice<boolean | null>> = [
    { value: null, label: `As the property (${def.partOf ? 'On' : 'Off'})` },
    { value: true, label: 'On' },
    { value: false, label: 'Off' },
  ]
  return (
    <div className="settings-row settings-row--tag">
      <SettingsBullet />
      <TagChip tag={setting.tag} readOnly />
      <span className="settings-row-separator" aria-hidden="true">·</span>
      <TextInput
        look="word"
        className="settings-row-input"
        aria-label={label}
        placeholder={inverseSectionName(def) ?? 'None'}
        value={draft}
        onChange={(e) => { setDraft(e.target.value) }}
        onBlur={commit}
        onKeyDown={commitOnEnter(commit)}
      />
      <span className="settings-row-separator" aria-hidden="true">·</span>
      <ChoiceButton label={switchLabel} value={setting.partOf} choices={choices} onPick={(partOf) => onSet({ partOf })} />
    </div>
  )
}

/**
 * A setting's own rows, drawn under it: the rows themselves, each an
 * `OutlineItem` the caller draws, and their keys in order for the
 * visible-rows model.
 */
export interface SettingRows {
  keys: readonly string[]
  rows: ReactNode
  /** A choice of Values brought them: their space opens and they fade in (`useOwnRowsArrive`). */
  arrives: boolean
}

/**
 * A setting's own rows, a level in: Values' (its search, its Options),
 * Set by · Formula's formula (FX4), or a tag's Text · Formula's formula
 * (backlog #31, `TagSettingsRows`). A choice that brings them opens their space
 * on the row spring, pushing the settings after Values and the rows below
 * down, while they fade in at `base`, as a row an edit brings arrives
 * (`arriveAsSpace`, motion rule 4); opening the field or its page puts them
 * in place at once. A choice that takes them away (`leaves`, set as the
 * settings render without them) closes their space on the row spring while
 * their picture fades over `quick`, as a row an edit takes away leaves
 * (`leaveAsSpace`, D43); a field folded or a page left takes them at once
 * with the rest.
 */
export function OwnRows({ rows, leaves }: { rows: SettingRows; leaves: RefObject<boolean> }) {
  const [fades] = useState(rows.arrives)
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    const stop = fades && el !== null ? arriveAsSpace(el) : null
    return () => {
      if (leaves.current === true && el !== null) leaveAsSpace(el)
      stop?.()
    }
  }, [leaves, fades])
  return (
    <div ref={ref} className="outline-item-children settings-row-children">
      <RowList rank={[RANK.settings]} keys={rows.keys} />
      {rows.rows}
    </div>
  )
}

/**
 * Which settings a definition shows, by its type, its Values choice and its
 * Set by. `Values` and `Suggest saved` only where they bind: a boolean
 * already defines its two values and a date comes from the calendar, so
 * those definitions show neither. Nodes is a Values choice on a Free field
 * alone; one stored on another type shows as Freeform
 * (docs/plans/one-field-type-for-writing.md). Set by a variable or a
 * formula, the field shows its one value, read only, and what the user sets
 * hides, kept as it was; Set by · Formula's settings are Type, Set by and
 * the formula under it (FX4 2.5). A setting's own rows show under it when
 * there are any.
 */
function shownSettings(type: PrimitiveType, mode: ValuesMode, setBy: FieldSetBy | null, hasOwnRows: boolean) {
  const byFormula = setBy === 'formula'
  const yours = setBy === null
  const values = !byFormula && capabilitiesFor(type).options
  return {
    formulaRows: byFormula && hasOwnRows,
    multi: yours,
    relations: !byFormula && relationsApply(type, mode),
    values,
    ownRows: values && hasOwnRows,
    suggest: !byFormula && suggestionsApply(type, mode),
    fromParent: yours,
    dateShow: type === 'date' && !byFormula,
    default: yours && mode !== 'nodes',
  }
}

/** A field whose values can be nodes: they can list who points at them, and its holder can be part of its value. */
function RelationRows({ def, patch, onTagSetting }: {
  def: PropertyDefinition
  patch: (p: PropertyDefinitionPatch) => Promise<void>
  onTagSetting: (tag: string, p: TagFieldSettingPatch) => Promise<void>
}) {
  return (
    <>
      <InverseNameRow value={def.inverseName} partOf={def.partOf} onSet={(inverseName) => patch({ inverseName })} />
      <SettingRow
        label={partOfLine(def)}
        labelContent={partOfLineContent(def)}
        value={def.partOf}
        choices={ON_OFF_CHOICES}
        onPick={(partOf) => patch({ partOf })}
      />
      {/* A field on two tags or more sets them apart, a row a tag. */}
      {def.tagSettings.length > 1 &&
        def.tagSettings.map((setting) => (
          <TagSettingRow key={setting.tag} def={def} setting={setting} onSet={(p) => onTagSetting(setting.tag, p)} />
        ))}
    </>
  )
}

/** The offer to fill the empty fields of the nodes already tagged with a new default. */
function FillOfferDialog({ def, offer, onDone }: { def: PropertyDefinition; offer: { count: number; value: string }; onDone: () => void }) {
  const name = contentToPlainText(def.name)
  return (
    <ConfirmDialog
      title={`Fill the empty ${name} values?`}
      body={
        // A whole sentence per count (docs/plans/copy-rewrite.md).
        offer.count === 1 ? (
          <p>
            In <strong>1 node</strong>, {name} is empty. It takes{' '}
            <strong>{defaultLabel(def.type, offer.value)}</strong>, the new default. Undo empties it again.
          </p>
        ) : (
          <p>
            In <strong>{offer.count.toLocaleString('en')} nodes</strong>, {name} is empty. Each takes{' '}
            <strong>{defaultLabel(def.type, offer.value)}</strong>, the new default. Undo empties them again.
          </p>
        )
      }
      confirmLabel="Fill"
      onConfirm={() => {
        onDone()
        void recordFillFieldDefault(def.id)
      }}
      onCancel={onDone}
    />
  )
}

export function PropertySettingsRows({ propertyId, valuesRows }: { propertyId: string; valuesRows?: SettingRows | undefined }) {
  const { definitions, update, setValuesMode, setSetBy, setTagSetting } = usePropertyDefinitions()
  const { ensureExpanded } = useCollapseContext()
  const { requestFocus } = useOutlinerContext()
  const def = definitions.find(d => d.id === propertyId)
  // The Values and Set by choices from where the rows under them read them,
  // so the rows that follow from them and the rows drawn under them change in
  // one frame.
  const drawnMode = usePropertyDefinitionMode(propertyId)
  const drawnSetBy = usePropertyDefinitionSetBy(propertyId)
  // Whether the rows drawn last time under Values, or under Set by, go with
  // this render: read by them as they unmount, in this render's commit (`OwnRows`).
  const ownRowsLeave = useRef(false)
  const formulaRowsLeave = useRef(false)

  const patch = useCallback(
    async (p: PropertyDefinitionPatch): Promise<void> => {
      await update(propertyId, p)
    },
    [update, propertyId],
  )

  // A default set on a field in use offers to fill the empty fields of the
  // blocks already tagged ("Fill 30 empty idade fields with 13?", your
  // answer of 2026-10-13), one undo step of its own. A Today or Now default
  // offers none; the main process counts only what a fill would write.
  const [fillOffer, setFillOffer] = useState<{ count: number; value: string } | null>(null)
  const setDefault = useCallback(async (defaultValue: string | null): Promise<void> => {
    await patch({ defaultValue })
    if (defaultValue === null) return
    const count = await localDataService.countFieldDefaultFill(propertyId)
    if (count > 0) setFillOffer({ count, value: defaultValue })
  }, [patch, propertyId])

  if (!def) {
    ownRowsLeave.current = false
    formulaRowsLeave.current = false
    return null
  }
  const mode = drawnMode ?? effectiveValuesMode(def.type, def.valuesMode)
  const setBy = drawnSetBy === undefined ? def.setBy : drawnSetBy
  const valuesChoices = capabilitiesFor(def.type).nodes ? VALUES_CHOICES : VALUES_CHOICES.filter((c) => c.value !== 'nodes')
  const shown = shownSettings(def.type, mode, setBy, valuesRows !== undefined && valuesRows.keys.length > 0)
  ownRowsLeave.current = !shown.ownRows
  formulaRowsLeave.current = !shown.formulaRows

  return (
    <div className="settings-rows">
      <SettingRow
        label="Type"
        value={def.type}
        choices={TYPE_CHOICES}
        onPick={(type) => patch({ type })}
      />
      <SettingRow
        label="Set by"
        value={setBy}
        choices={setByChoices(def.type)}
        // Formula writes its `=` under the definition when it has none, and
        // the caret goes after it, where the picker lists the functions.
        onPick={async (next) => {
          const made = await setSetBy(propertyId, next)
          if (made !== null) requestFocus(made.block.id, made.block.content.length)
        }}
      />
      {shown.formulaRows && (
        // The property's formula, under Set by a level in, as Values' rows
        // sit under Values: the formula row any formula is (rule §10).
        <OwnRows rows={present(valuesRows)} leaves={formulaRowsLeave} />
      )}
      {shown.dateShow && (
        <SettingRow
          label="Show"
          value={def.dateShow}
          choices={DATE_SHOW_CHOICES}
          onPick={(dateShow) => patch({ dateShow })}
        />
      )}
      {shown.multi && (
        <SettingRow
          label="Multi"
          value={def.multi}
          choices={MULTI_CHOICES}
          onPick={(multi) => patch({ multi })}
        />
      )}
      {shown.relations && <RelationRows def={def} patch={patch} onTagSetting={(tag, p) => setTagSetting(propertyId, tag, p)} />}
      {shown.values && (
        <SettingRow
          label="Values"
          value={mode}
          choices={valuesChoices}
          // Nodes writes its search under the definition, the search's panel
          // open to build it: tags or anything else. Coming back to Nodes
          // finds the search it kept, hidden, with its query.
          onPick={async (valuesMode) => {
            const made = await setValuesMode(propertyId, valuesMode)
            // A new row starts folded; open it, and its panel shows.
            if (made !== null) ensureExpanded(present(rowKeyFor({ placementId: made.placement.id })))
          }}
        />
      )}
      {shown.ownRows && (
        // Values' own rows, under it a level in, as a row's children are:
        // its search while Nodes, its Options while Fixed options. The
        // setting takes no fold; the rows keep their bullets.
        <OwnRows rows={present(valuesRows)} leaves={ownRowsLeave} />
      )}
      {shown.suggest && (
        <SettingRow
          label="Suggest saved"
          value={def.suggestSaved}
          choices={ON_OFF_CHOICES}
          onPick={(suggestSaved) => patch({ suggestSaved })}
        />
      )}
      {/* An empty value takes the row above's, before any default fills it
          (docs/plans/field-from-parent.md). A field set by a variable holds none. */}
      {shown.fromParent && (
        <SettingRow
          label="Fill from the parent"
          value={def.fromParent}
          choices={ON_OFF_CHOICES}
          onPick={(fromParent) => patch({ fromParent })}
        />
      )}
      {shown.default && (
        <DefaultRow
          propertyId={propertyId}
          type={def.type}
          fixed={mode === 'fixed'}
          value={def.defaultValue}
          onSet={setDefault}
        />
      )}
      {fillOffer && <FillOfferDialog def={def} offer={fillOffer} onDone={() => { setFillOffer(null) }} />}
    </div>
  )
}
