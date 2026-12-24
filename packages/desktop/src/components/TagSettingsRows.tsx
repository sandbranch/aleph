import { useCallback, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { TAG_COLOR_NAMES, canonicalTagName, displayTagName, isCustomTagColor, normalTagColor, type TagColorValue, type TagTaskInfo, type TagTaskSetting, type TagTextBy, type NamedTag, present } from '@aleph/shared'
import { TagName } from './TagName.js'
import { useTagColors } from '../hooks/useTagColors.js'
import { useTagExtends, useWriteFresh } from '../hooks/useTagExtends.js'
import { useTagTask } from '../hooks/useTagTask.js'
import { localDataService } from '../services/local-data-service.js'
import { ownTagColor, ownTagHueStrength, ownTagInk, tagInkVar, tagTintVar } from '../lib/tag-tint.js'
import { useEffectiveTheme, useTheme } from '../hooks/useTheme.js'
import { CollapsibleBody } from './CollapsibleBody.js'
import { ColorStrip } from './settings/ColorStrip.js'
import { OwnRows, SettingRow, SettingsBullet, type Choice, type SettingRows } from './PropertySettingsRows.js'
import { useBuildsText } from '../contexts/TagColorsContext.js'
import { useOutlinerContext } from '../contexts/OutlinerContext.js'
import { PickerPopover, type PickerItem } from './picker/PickerPopover.js'
import { TagChip } from './TagChip.js'
import { ContextMenu } from './ContextMenu.js'
import { Icon } from './Icon.js'

// A tag's settings, as rows inside the outline: Colour
// (docs/plans/tag-colours.md), Extends (T7,
// docs/plans/t7-tag-inheritance.md), Children, Text (backlog #31,
// docs/plans/built-text.md), and the task rows (T9,
// docs/plans/t9-tag-driven-tasks.md). Synthesised like a definition's rows
// (`PropertySettingsRows`, D13), drawn wherever the tag's row is expanded
// and under its hoisted title. Colour's value is a swatch, and it opens the
// twelve as swatches (your Inbox of 2026-11-13: a colour's name doesn't
// carry across themes): each an A in the colour a chip's text takes, over
// the wash its chip takes, so it previews the chip in the theme you see.
// A colour of your own is picked on two strips under them
// (docs/plans/tag-colour-picker.md).

/** The colour's word, for a screen reader alone: the swatch shows the colour. */
function colorLabel(color: TagColorValue): string {
  return color.charAt(0).toUpperCase() + color.slice(1)
}

/** A colour as a tag's chip draws it: an A in its text colour over its wash (D118). */
function Swatch({ color }: { color: TagColorValue }) {
  return (
    <span className="tag-swatch" style={{ '--tag-tint': tagTintVar(color), '--tag-ink': tagInkVar(color) } as CSSProperties} aria-hidden="true">
      A
    </span>
  )
}

/**
 * The Colour row: its swatch, opening the twelve, your own colour and Random
 * in two rows of seven (docs/plans/tag-colour-picker.md). Your own colour's
 * cell opens a fold under the grid: a hue strip and a strength strip,
 * painted in the colours the tag's chip will draw in this theme, since a
 * colour of your own keeps its hue and strength and the theme sets its
 * lightness (`tagTintVar`). While you drag, the tag's chip follows the
 * pointer in the colour under it; the tag takes it as you let go, one undo
 * step, and the popover stays open for another try.
 */
function ColourRow({ color, tag, onPick }: { color: TagColorValue | null; tag: string | undefined; onPick: (next: TagColorValue) => void }) {
  const [open, setOpen] = useState(false)
  const [picking, setPicking] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const own = color !== null && isCustomTagColor(color) ? color : null
  const theme = useEffectiveTheme(useTheme().preference)
  const [hue, setHue] = useState(0)
  const [strength, setStrength] = useState(0.7)
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null)
  const draft = ownTagColor(hue, strength)
  const pick = (next: TagColorValue) => {
    setOpen(false)
    setPicking(false)
    if (next !== color) onPick(next)
  }
  const keep = () => {
    setPointer(null)
    if (draft !== color) onPick(draft)
  }
  const openPicker = () => {
    if (!picking) {
      // From your colour, or a teal to start from.
      const from = own !== null ? ownTagHueStrength(own) : { hue: 190, strength: 0.7 }
      setHue(from.hue)
      setStrength(from.strength)
    }
    setPicking((p) => !p)
  }
  const hueAt = useCallback((t: number) => ownTagInk(t * 360, strength, theme), [strength, theme])
  const strengthAt = useCallback((t: number) => ownTagInk(hue, t, theme), [hue, theme])
  const follow = (e: React.PointerEvent) => {
    if (e.buttons & 1) setPointer({ x: e.clientX, y: e.clientY })
  }
  return (
    <div className="settings-row">
      <SettingsBullet />
      <span className="settings-row-label">Colour</span>
      <span className="settings-row-separator" aria-hidden="true">·</span>
      <button
        type="button"
        ref={triggerRef}
        className="settings-row-value settings-row-value--swatch"
        onClick={(e) => { e.stopPropagation(); setOpen(o => !o) }}
        onMouseDown={(e) => { e.stopPropagation() }}
        aria-haspopup="listbox"
        aria-label={`Colour: ${color === null ? 'none' : colorLabel(color)}`}
      >
        {color !== null && <Swatch color={color} />}
      </button>
      {open && (
        <ContextMenu onClose={() => { setOpen(false); setPicking(false) }} anchorRef={triggerRef} className="settings-popover tag-swatches">
          {TAG_COLOR_NAMES.map(c => (
            <button
              key={c}
              type="button"
              className={`tag-swatches-item${c === color ? ' is-current' : ''}`}
              aria-label={colorLabel(c)}
              aria-pressed={c === color}
              onClick={() => { pick(c) }}
            >
              <Swatch color={c} />
            </button>
          ))}
          {/* A colour of your own: the strips under the grid; then Random, a hue of its own. */}
          <button
            type="button"
            className={`tag-swatches-item tag-swatches-item--own${own !== null ? ' is-current' : ''}`}
            aria-label="Your own colour"
            aria-pressed={own !== null}
            aria-expanded={picking}
            onClick={openPicker}
          >
            {picking ? <Swatch color={draft} /> : own !== null ? <Swatch color={own} /> : <span className="tag-swatch tag-swatch--tool" aria-hidden="true"><Icon name="color" size={16} /></span>}
            {/* Your own colour reads apart from the twelve: a pencil on its corner (your Inbox of 2026-11-17). */}
            {(picking || own !== null) && (
              <span className="tag-swatches-edit" aria-hidden="true">
                <Icon name="edit" size={16} filled />
              </span>
            )}
          </button>
          <button
            type="button"
            className="tag-swatches-item"
            aria-label="Random colour"
            onClick={() => { pick(randomTagColor()) }}
          >
            <span className="tag-swatch tag-swatch--tool" aria-hidden="true"><Icon name="arrow_shuffle" size={16} /></span>
          </button>
          <CollapsibleBody open={picking} className="tag-swatches-picker">
            <div className="tag-swatches-strips" onPointerDown={follow} onPointerMove={follow} onPointerUp={() => { setPointer(null) }}>
              <ColorStrip value={hue / 360} onChange={(t) => { setHue(Math.min(359.99, t * 360)) }} onCommit={keep} colorAt={hueAt} label="Hue" valueText={`${Math.round(hue)}°`} />
              <ColorStrip value={strength} onChange={setStrength} onCommit={keep} colorAt={strengthAt} label="Strength" valueText={`${Math.round(strength * 100)}%`} />
            </div>
          </CollapsibleBody>
        </ContextMenu>
      )}
      {pointer !== null && tag !== undefined &&
        createPortal(
          // Above the pointer and right of it, clear of the strip it drags and the one under it.
          <div className="tag-colour-tooltip" style={{ left: pointer.x + 12, top: pointer.y - 44 }} aria-hidden="true">
            <TagChip tag={tag} color={draft} readOnly />
          </div>,
          document.body,
        )}
    </div>
  )
}

/**
 * A colour of its own for Random: a hue anywhere on the wheel, at a
 * saturation and lightness every theme's tint is drawn from (`tagTintVar`
 * keeps the hue and sets the rest), written as the drawer keeps it.
 */
function randomTagColor(): TagColorValue {
  const hue = Math.floor(Math.random() * 360)
  const hex = hslHex(hue, 0.65, 0.5)
  return normalTagColor(hex) ?? 'neutral'
}

/** `hsl(h, s, l)` as `#rrggbb`. */
function hslHex(h: number, s: number, l: number): string {
  const a = s * Math.min(l, 1 - l)
  const channel = (n: number) => {
    const k = (n + h / 30) % 12
    const v = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(v * 255).toString(16).padStart(2, '0')
  }
  return `#${channel(0)}${channel(8)}${channel(4)}`
}

/**
 * The tags this one extends. The value is their chips, or "None", and it
 * opens the shared picker (D21) in toggle mode: a pick adds a parent at the
 * end, a pick on a chosen one takes it off, and the list stays open for the
 * next. A tag below this one is listed muted and refuses the pick: it would
 * close a loop. The tag itself isn't listed.
 */
function ExtendsRow({ tagId, tag }: { tagId: string; tag: string }) {
  const { parents, below, setParents } = useTagExtends(tagId)
  const [open, setOpen] = useState(false)
  const valueRef = useRef<HTMLButtonElement>(null)
  const blocked = new Set(below)

  const load = async (query: string): Promise<PickerItem[]> => {
    const tags = await localDataService.searchTags(query)
    return tags
      .filter(t => t !== tag)
      .map(t => ({
        id: t,
        label: displayTagName(t),
        content: <TagName tag={t} />,
        ...(blocked.has(t)
          ? {
              muted: true,
              title: `${displayTagName(t)} extends ${displayTagName(tag)}, so ${displayTagName(tag)} can’t extend it.`,
              content: (
                <span className="picker-item-row">
                  <span className="picker-item-label"><TagName tag={t} /></span>
                  <span className="picker-item-meta">extends this</span>
                </span>
              ),
            }
          : {}),
      }))
  }

  return (
    <div className="settings-row">
      <SettingsBullet />
      <span className="settings-row-label">Extends</span>
      <span className="settings-row-separator" aria-hidden="true">·</span>
      <TagPickerButton
        valueRef={valueRef}
        setOpen={setOpen}
        label={`Extends: ${parents.length === 0 ? 'None' : parents.map(p => `#${displayTagName(p)}`).join(', ')}`}
      >
        {parents.length === 0 ? 'None' : parents.map(p => <TagChip key={p} tag={p} readOnly />)}
      </TagPickerButton>
      {open && (
        <PickerPopover
          anchorEl={valueRef.current}
          trigger={valueRef.current}
          load={load}
          isSelected={(item) => parents.includes(item.id)}
          onPick={(item) => {
            if (blocked.has(item.id)) return
            void setParents(
              parents.includes(item.id) ? parents.filter(p => p !== item.id) : [...parents, item.id],
            )
          }}
          onClose={() => { setOpen(false) }}
          placeholder="Search tags…"
          emptyText="No other tags."
        />
      )}
    </div>
  )
}

const NO_CHILD: NamedTag | null = null
const readChildTag = (tagId: string) => localDataService.getTagChildTag(tagId)

/**
 * The tag a row made under one of this tag's blocks takes (TASKS.md,
 * Properties & tags, 2026-10-18): one tag or none, picked from the tags or
 * typed as a new one, as Extends picks. The rows already there keep their
 * tags. One undo step (`setTagChildTag`).
 */
function ChildrenRow({ tagId }: { tagId: string }) {
  const child = useWriteFresh(tagId, NO_CHILD, readChildTag)
  const [open, setOpen] = useState(false)
  const valueRef = useRef<HTMLButtonElement>(null)

  const load = async (query: string): Promise<PickerItem[]> => {
    const names = await localDataService.searchTags(query.trim())
    const items: PickerItem[] = names.map(t => ({ id: `tag:${t}`, label: displayTagName(t), content: <TagName tag={t} /> }))
    const typed = canonicalTagName(query)
    if (typed !== '' && !names.includes(typed)) items.push({ id: `create:${typed}`, label: `Create ${displayTagName(typed)}`, content: <>Create <TagName tag={typed} /></> })
    if (child !== null && query.trim() === '') items.unshift({ id: 'none', label: 'None' })
    return items
  }

  const pick = async (item: PickerItem) => {
    setOpen(false)
    if (item.id === 'none') {
      await localDataService.setTagChildTag(tagId, null)
      return
    }
    const name = item.id.slice(item.id.indexOf(':') + 1)
    const childId = await localDataService.getOrCreateTagBlock(name)
    await localDataService.setTagChildTag(tagId, childId)
  }

  return (
    <div className="settings-row">
      <SettingsBullet />
      <span className="settings-row-label">Children</span>
      <span className="settings-row-separator" aria-hidden="true">·</span>
      <TagPickerButton
        valueRef={valueRef}
        setOpen={setOpen}
        label={`Children: ${child === null ? 'None' : `#${displayTagName(child.name)}`}`}
        title="A node made under one of this tag’s nodes takes the tag chosen here."
      >
        {child === null ? 'None' : <TagChip tag={child.name} readOnly />}
      </TagPickerButton>
      {open && (
        <PickerPopover
          anchorEl={valueRef.current}
          trigger={valueRef.current}
          load={load}
          isSelected={(item) => child !== null && item.id === `tag:${child.name}`}
          onPick={(item) => { void pick(item) }}
          onClose={() => { setOpen(false) }}
          placeholder="Search or create a tag…"
          emptyText="No tags yet. Type a name to create one."
        />
      )}
    </div>
  )
}

/** The setting a row starts from when it makes one: the tag's own, or what it follows. */
function baseOf(info: TagTaskInfo): TagTaskSetting {
  return info.own ?? info.effective ?? { mode: 'on', fieldId: null, doneId: null, todoId: null }
}

/**
 * Whether the tag's blocks are tasks, and what their checkbox sets. A tag
 * with a parent that has a setting follows it until one of these rows is
 * picked (`From #task`), and a pick copies the parent's as its start.
 */
function TaskRows({ tagId }: { tagId: string }) {
  const { info, set } = useTagTask(tagId)
  if (info === null) return null
  const eff = info.effective
  const parent = info.parent
  const follows = info.own === null

  type Mode = 'follow' | 'on' | 'off'
  const modeChoices: Array<Choice<Mode>> = parent !== null
    ? [
        {
          value: 'follow',
          label: <>From <TagName tag={parent.fromTag} /> · {parent.setting.mode === 'on' ? 'On' : 'Off'}</>,
          text: `From ${displayTagName(parent.fromTag)} · ${parent.setting.mode === 'on' ? 'On' : 'Off'}`,
        },
        { value: 'on', label: 'On' },
        { value: 'off', label: 'Off' },
      ]
    : [
        { value: 'follow', label: 'Off' },
        { value: 'on', label: 'On' },
      ]
  const mode: Mode = follows ? 'follow' : present(info.own).mode

  const on = eff?.mode === 'on'
  const field = on && eff.fieldId !== null ? info.fields.find(f => f.id === eff.fieldId) ?? null : null
  const fieldChoices: Array<Choice<string>> = [
    { value: '', label: 'Nothing' },
    ...info.fields.map(f => ({ value: f.id, label: f.name })),
  ]
  const options = field?.options ?? []
  const optionChoices: Array<Choice<string>> = options.map(o => ({ value: o.id, label: o.label }))
  const done = eff?.doneId ?? options[options.length - 1]?.id ?? ''
  const todo = eff?.todoId ?? options[0]?.id ?? ''

  return (
    <>
      <SettingRow
        label="Task"
        value={mode}
        choices={modeChoices}
        onPick={(next) =>
          next === 'follow'
            ? set(null)
            : next === 'off'
              ? set({ mode: 'off', fieldId: null, doneId: null, todoId: null })
              : set({ ...baseOf(info), mode: 'on' })
        }
      />
      {on && (
        <SettingRow
          label="Checkbox sets"
          value={eff.fieldId ?? ''}
          choices={fieldChoices}
          searchable
          onPick={(id) => set({ ...baseOf(info), mode: 'on', fieldId: id === '' ? null : id, doneId: null, todoId: null })}
        />
      )}
      {field !== null && field.type !== 'boolean' && options.length > 0 && (
        <>
          <SettingRow
            label="Done"
            value={done}
            choices={optionChoices}
            searchable
            onPick={(id) => set({ ...baseOf(info), mode: 'on', doneId: id })}
          />
          <SettingRow
            label="Not done"
            value={todo}
            choices={optionChoices}
            searchable
            onPick={(id) => set({ ...baseOf(info), mode: 'on', todoId: id })}
          />
        </>
      )}
    </>
  )
}

const TEXT_CHOICES: Array<Choice<TagTextBy>> = [
  { value: 'typed', label: 'Typed' },
  { value: 'formula', label: 'Formula' },
]

/**
 * Text (backlog #31, docs/plans/built-text.md D1): whether a tagged row's
 * text is what you typed, or what the tag's formula builds from its fields.
 * Formula writes the tag's `=THIS` row when it has none, with the caret at
 * its end, and the row is drawn under Text a level in, as Set by draws a
 * property's formula (rule §10: the formula row any formula is). Typed keeps
 * the row, hidden, and Formula again finds it. The choice reads where the
 * rows under it read it (`useBuildsText`), so both change in one frame.
 */
function TextRows({ tagId, rows }: { tagId: string; rows: SettingRows | undefined }) {
  const builds = useBuildsText(tagId)
  const { requestFocus } = useOutlinerContext()
  // Whether the formula drawn last time goes with this render: read by it as it unmounts (`OwnRows`).
  const leaves = useRef(false)
  leaves.current = !builds
  return (
    <>
      <SettingRow<TagTextBy>
        label="Text"
        value={builds ? 'formula' : 'typed'}
        choices={TEXT_CHOICES}
        onPick={async (by) => {
          const made = await localDataService.setTagTextBy(tagId, by)
          if (made !== null) requestFocus(made.block.id, made.block.content.length)
        }}
      />
      {builds && rows !== undefined && rows.keys.length > 0 && <OwnRows rows={rows} leaves={leaves} />}
    </>
  )
}

export function TagSettingsRows({ tagId, textRows }: { tagId: string; textRows?: SettingRows | undefined }) {
  const { byId, byName, setColor } = useTagColors()
  const tag = byId.get(tagId)
  // A tag gets its colour as it comes to exist, so the value is unset only
  // for the moment between a write and the map's refresh.
  const color = tag === undefined ? undefined : byName.get(tag)

  return (
    <div className="settings-rows settings-rows--tag">
      <ColourRow color={color ?? null} tag={tag} onPick={(next) => { void setColor(tagId, next) }} />
      {tag !== undefined && <ExtendsRow tagId={tagId} tag={tag} />}
      {tag !== undefined && <ChildrenRow tagId={tagId} />}
      {tag !== undefined && <TextRows tagId={tagId} rows={textRows} />}
      {tag !== undefined && <TaskRows tagId={tagId} />}
    </div>
  )
}
/** The button that shows a row's chosen tags and opens their picker. */
function TagPickerButton({
  valueRef,
  setOpen,
  label,
  title,
  children,
}: {
  valueRef: RefObject<HTMLButtonElement>
  setOpen: (toggle: (open: boolean) => boolean) => void
  label: string
  title?: string
  children: ReactNode
}) {
  return (
    <button
      type="button"
      ref={valueRef}
      className="settings-row-value settings-row-value--tags"
      onClick={(e) => { e.stopPropagation(); setOpen(o => !o) }}
      onMouseDown={(e) => { e.stopPropagation() }}
      aria-haspopup="listbox"
      aria-label={label}
      title={title}
    >
      {children}
    </button>
  )
}

