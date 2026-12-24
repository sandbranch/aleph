import { useMemo, useRef, useState } from 'react'
import { useOutlinerContext } from '../../contexts/OutlinerContext.js'
import { useSelectionContext, type SelectionActions } from '../../contexts/SelectionContext.js'
import { catalogAction } from '../../lib/action-catalog.js'
import { formatKeys } from '../../lib/actions.js'
import type { RowsModel } from '../../lib/visible-rows.js'
import { useTickSelected } from '../../hooks/useTickSelected.js'
import { FloatingToolbar, ToolbarButton, ToolbarRule, type ToolbarAnchor, type ToolbarIcon } from '../FloatingToolbar.js'
import { MoveToPicker } from '../picker/MoveToPicker.js'
import { AddTagPicker, RemoveTagPicker, SetFieldPicker } from './RowsToolbarPickers.js'

/** A picker the toolbar gave its place to, and the row it opens over. */
interface Open {
  kind: 'move' | 'tag' | 'untag' | 'field'
  at: HTMLElement
}

/**
 * The rows' toolbar (backlog #112, docs/plans/rows-toolbar.md): over two or
 * more selected rows, on the floating toolbar's surface (D86), the buttons
 * for what a selection already does by its keys and its menu: Move to…,
 * Add tag, Remove tag, Set property, Duplicate, Indent, Outdent, Tick done
 * while a selected row is an open task, and Delete. Each runs one write, one
 * undo step. It stays away while a sweep or a drag runs (`busy`), and gives
 * way to the picker a button opens (`RowsToolbarPickers.tsx`).
 */
export function RowsToolbar({ busy }: { busy: boolean }) {
  const { selectedIds, endRef } = useSelectionContext()
  const [open, setOpen] = useState<Open | null>(null)
  // How the toolbar goes, read as it unmounts: it fades out over `quick`,
  // as a menu does, when the selection was let go (Escape, a press
  // elsewhere, a narrowing); it goes at once for an action on its rows, a
  // picker in its place, a sweep or a drag, and a page change
  // (design-system D148, U4 item B).
  const fades = useRef(false)
  fades.current = selectedIds.size < 2 && open === null && !busy && endRef.current === 'dismissed'
  if (selectedIds.size < 2 && open === null) return null
  if (open !== null) {
    const close = () => {
      setOpen(null)
    }
    if (open.kind === 'move') return <MoveSelection anchorEl={open.at} onClose={close} />
    return <SelectionPicker open={open} onClose={close} />
  }
  if (busy) return null
  return (
    <Toolbar
      keys={selectedIds}
      fadesOut={() => fades.current}
      onOpen={(kind, at) => {
        setOpen({ kind, at })
      }}
    />
  )
}

/** The first selected row on screen: a row the window leaves out has no element. */
function firstShown(rows: RowsModel, keys: ReadonlySet<string>): HTMLElement | null {
  return rows.visible().find((r) => keys.has(r.key) && r.el.isConnected)?.el ?? null
}

/** The selected rows' open tasks, each block once. */
function openTasks(rows: RowsModel, keys: ReadonlySet<string>): string[] {
  const ids = new Set<string>()
  for (const row of rows.known()) {
    if (keys.has(row.key) && row.blockId !== null && row.propertyValueId === null && row.task === 'todo') ids.add(row.blockId)
  }
  return [...ids]
}

interface Spec {
  id: string
  icon: ToolbarIcon
  /** The keys that run it on a selection (`useSelectionActions`). */
  keys?: string
}

const MOVE_TO: Spec = { id: 'row.move-to', icon: 'folder_arrow_right' }
const ADD_TAG: Spec = { id: 'row.add-tag', icon: 'tag' }
const DUPLICATE: Spec = { id: 'row.duplicate', icon: 'square_multiple', keys: 'Mod+D' }
const INDENT: Spec = { id: 'row.indent', icon: 'text_indent_increase_ltr', keys: 'Tab' }
const OUTDENT: Spec = { id: 'row.outdent', icon: 'text_indent_decrease_ltr', keys: 'Shift+Tab' }

function Toolbar({ keys, onOpen, fadesOut }: { keys: ReadonlySet<string>; onOpen: (kind: Open['kind'], at: HTMLElement) => void; fadesOut: () => boolean }) {
  const { rows } = useOutlinerContext()
  const { actionsRef } = useSelectionContext()
  const tick = useTickSelected()
  // A row that left the page hands the toolbar to the next one shown.
  const [, setGone] = useState(0)
  const at = firstShown(rows, keys)
  const anchor = useMemo<ToolbarAnchor | null>(
    () => (at === null ? null : { contextElement: at, getBoundingClientRect: () => at.getBoundingClientRect() }),
    [at],
  )
  // Ticked here, the button goes at once for this selection: the rows'
  // facts catch up a render later.
  const [tickedFor, setTickedFor] = useState<ReadonlySet<string> | null>(null)
  if (anchor === null || at === null) return null
  const ticks = tickedFor !== keys && openTasks(rows, keys).length > 0

  const button = (spec: Spec, onRun: () => void, name = catalogAction(spec.id)?.name.replace(/…$/u, '') ?? spec.id) => (
    <ToolbarButton icon={spec.icon} name={name} keys={spec.keys === undefined ? undefined : formatKeys(spec.keys)} action={spec.id} onRun={onRun} />
  )
  const act = (run: (a: SelectionActions) => Promise<void>) => () => {
    const actions = actionsRef.current
    if (actions !== null) void run(actions)
  }

  return (
    <FloatingToolbar
      anchor={anchor}
      label="Rows"
      fadesOut={fadesOut}
      onGone={() => {
        setGone((n) => n + 1)
      }}
    >
      {button(MOVE_TO, () => {
        onOpen('move', at)
      })}
      {button(ADD_TAG, () => {
        onOpen('tag', at)
      })}
      <ToolbarButton
        icon="tag_dismiss"
        name="Remove tag"
        action="selection.remove-tag"
        onRun={() => {
          onOpen('untag', at)
        }}
      />
      <ToolbarButton
        icon="text_field"
        name="Set property"
        action="selection.set-property"
        onRun={() => {
          onOpen('field', at)
        }}
      />
      {button(
        DUPLICATE,
        act((a) => a.duplicateSelected()),
      )}
      {button(
        INDENT,
        act((a) => a.indentSelected()),
      )}
      {button(
        OUTDENT,
        act((a) => a.outdentSelected()),
      )}
      {ticks && (
        <ToolbarButton
          icon="checkmark"
          name="Tick done"
          action="selection.tick-done"
          onRun={() => {
            setTickedFor(keys)
            // The facts read again at the press: a Cmd+Enter since may have ticked some.
            void tick(openTasks(rows, keys))
          }}
        />
      )}
      <ToolbarRule />
      {button(
        { id: 'row.delete', icon: 'delete', keys: 'Backspace' },
        act((a) => a.deleteSelected()),
        'Delete',
      )}
    </FloatingToolbar>
  )
}

/** A tag or property picker in the toolbar's place, over the blocks selected as it opened. */
function SelectionPicker({ open, onClose }: { open: Open; onClose: () => void }) {
  const { actionsRef } = useSelectionContext()
  const [blockIds] = useState(() => actionsRef.current?.selectedBlockIds() ?? [])
  const Picker = open.kind === 'tag' ? AddTagPicker : open.kind === 'untag' ? RemoveTagPicker : SetFieldPicker
  return <Picker anchorEl={open.at} blockIds={blockIds} onClose={onClose} />
}

/** Move to…'s picker in the toolbar's place, as the row menu's Move N blocks to… opens it. */
function MoveSelection({ anchorEl, onClose }: { anchorEl: HTMLElement; onClose: () => void }) {
  const { actionsRef } = useSelectionContext()
  const [blockIds] = useState(() => actionsRef.current?.selectedBlockIds() ?? [])
  return (
    <MoveToPicker
      anchorEl={anchorEl}
      blockIds={blockIds}
      parentId={null}
      onClose={onClose}
      onMove={(destinationId) => {
        actionsRef.current?.moveSelectedTo(destinationId).catch((err: unknown) => {
          console.error('move to… refused', err)
        })
      }}
    />
  )
}
