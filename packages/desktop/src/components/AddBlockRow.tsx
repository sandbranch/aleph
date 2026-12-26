import { useRowStop } from '../contexts/RowsModelContext.js'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { ClipboardEvent, KeyboardEvent } from 'react'
import { motion } from 'motion/react'
import type { SavedAsset } from '@aleph/shared'
import { SPRING } from '../lib/motion.js'
import { typesCharacter } from '../lib/keys.js'
import { typeHeldKeysInto } from '../lib/held-keys.js'
import { useOutlinerContext } from '../contexts/OutlinerContext.js'
import { useRowTravel } from '../contexts/RowTravel.js'
import { localDataService } from '../services/local-data-service.js'
import { saveFilesAsAssets } from '../lib/attachments.js'
import { ContextMenu } from './ContextMenu.js'

interface AddBlockRowProps {
  onAdd: () => void | Promise<void>
  /**
   * Words beside the +, when a list has more than one place a row can go —
   * a tag page's "Add property" and "Add template content". Without one the
   * row is the bare + every other list ends with.
   */
  label?: string | undefined
  /**
   * Makes the row a keyboard stop: a printable key typed on it starts the
   * new row with that character, Enter or Space adds an empty one, and ↑/↓
   * move on. For a list whose + row can be where the caret lands — an empty
   * value field, after its last value was removed.
   */
  onType?: ((char: string) => void) | undefined
  /** Take focus on mount. Only meaningful with `onType`. */
  focusOnMount?: boolean | undefined
  /**
   * Makes the row one of the rows the arrow keys visit (`OutlinerContext`'s
   * FOCUSABLE), so ↑/↓ from a neighbour land on it. For the + of an empty
   * outline, which is the only place under a childless title to go. Only
   * meaningful with `onType`.
   */
  arrowStop?: boolean | undefined
  /**
   * The key the site that renders this row lists it under in the
   * visible-rows model (`lib/visible-rows.ts`), where a typable row is a
   * keyboard stop. Unlisted without one.
   */
  stopKey?: string | undefined
  /**
   * Lets the caret be sent here: the row registers under this key with
   * `OutlinerContext`, the way an editor registers under its block id, and
   * `requestFocus(focusKey)` lands on it, now or once it mounts. The
   * required-field prompt sends it to an empty field (Stage 6). Only
   * meaningful with `onType`.
   */
  focusKey?: string | undefined
  /**
   * The block whose row Escape returns to, while the caret sits here because
   * it was sent through `focusKey`. Once the row loses focus, Escape does
   * nothing here again.
   */
  escapeTo?: string | undefined
  /**
   * Faint words after the caret position, standing in for what the row
   * would hold: an empty value cell shows its property's note here, the way
   * Tana shows a field's description. One line, cut short with an ellipsis.
   */
  /** The words of an empty row, or a node drawn as them (a Date field's trigger). */
  placeholder?: ReactNode | undefined
  /**
   * ← and Shift+Tab, on a row that is a table cell: back to the previous
   * cell. An empty value field's + row goes back to the field's name.
   * Only meaningful with `onType`.
   */
  onPrevCell?: (() => void) | undefined
  /**
   * A new entry can be made of files here (A2, docs/plans/attachments.md):
   * right-click offers "Attach file…", and a file dragged from the OS onto
   * this row lands as one (`useFileDrop` targets the row and hands the
   * saved files over through an `aleph:attach-files` event). The owner
   * says what an entry is — a value in an empty field, rows at an
   * outline's end.
   */
  onAttachFiles?: ((saved: SavedAsset[]) => void | Promise<void>) | undefined
  /**
   * A click makes a row in the outline and puts the caret in it: what is
   * typed meanwhile is held for that row (`lib/held-keys.ts`). Typed on the
   * page while the row was being made, the first key started a row of its
   * own, the focus keeper's at the page's end (2026-10-18).
   */
  makesRow?: boolean | undefined
  /**
   * The pointer comes onto the row, or the caret comes to it: the owner reads
   * ahead what the row it makes needs, so a click or a key makes it at the
   * key (a page's + row, backlog #1885).
   */
  onNear?: (() => void) | undefined
  /**
   * A control at the row's right end, beside it: an empty property's mark
   * (backlog #1784). The row is a button, which can't hold another.
   */
  end?: ReactNode
}

/** A row's own editor, the one a made row puts the caret in: no title. */
const isRowEditor = (el: HTMLElement) => el.dataset.blockId !== undefined && el.dataset.titleRow === undefined

// Affordance for "create a new block at the end of this list". Mirrors the
// outline-item-row layout so the + bullet sits in the same column as sibling
// bullets — clicking the row creates an empty block and focuses it.
// `layout="position"` and `layoutDependency` match BlockRowShell, so when a
// click inserts a block above it the "+" slides down with the sibling rows,
// and it stays put when anything else moves it.
export function AddBlockRow({ onAdd, label, onType, focusOnMount, arrowStop, focusKey, escapeTo, placeholder, onPrevCell, onAttachFiles, stopKey, makesRow = false, onNear, end }: AddBlockRowProps) {
  const ctx = useOutlinerContext()
  const rowRef = useRef<HTMLDivElement>(null)
  // A typable row is a keyboard stop in the visible-rows model, listed by
  // the site that renders it under `stopKey` (`lib/visible-rows.ts`).
  useRowStop(onType !== undefined ? stopKey : undefined, rowRef)
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null)
  const attachRef = useRef(onAttachFiles)
  attachRef.current = onAttachFiles

  // Files dropped on this row arrive saved from `useFileDrop`.
  useEffect(() => {
    if (onAttachFiles === undefined) return
    const el = rowRef.current
    if (!el) return
    const onFiles = (e: Event) => {
      void attachRef.current?.((e as CustomEvent<SavedAsset[]>).detail)
    }
    el.addEventListener('aleph:attach-files', onFiles)
    return () => { el.removeEventListener('aleph:attach-files', onFiles) }
  }, [onAttachFiles])
  const typable = onType !== undefined
  // True while the caret sits here because it was sent through `focusKey`.
  const sentRef = useRef(false)
  const travel = useRowTravel()

  useEffect(() => {
    if (!typable || focusKey === undefined) return
    ctx.registerBlock(focusKey, () => {
      sentRef.current = true
      rowRef.current?.focus()
    })
    return () => { ctx.unregisterBlock(focusKey) }
  }, [typable, focusKey, ctx])

  // A layout effect, so focus lands in the same commit that removed the row
  // which had it — before the focus keeper sees the body holding focus and
  // restores it to the row above.
  useLayoutEffect(() => {
    if (typable && focusOnMount) rowRef.current?.focus()
    // Mount only: a later prop change must not pull focus back here.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount only, a later prop change must not pull focus back
  }, [])

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!onType) return
    // Option with a key that makes no character stays the page's; with one
    // that does (`@` on a Portuguese layout), it is typing.
    if (e.metaKey || e.ctrlKey || (e.altKey && !typesCharacter(e))) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      void onAdd()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      ctx.focusPrev()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      ctx.focusNext()
    } else if (onPrevCell && (e.key === 'ArrowLeft' || (e.key === 'Tab' && e.shiftKey))) {
      e.preventDefault()
      onPrevCell()
    } else if (e.key === 'Escape') {
      if (sentRef.current && escapeTo !== undefined && rowRef.current) {
        e.preventDefault()
        ctx.focusRowBefore(escapeTo, rowRef.current)
      } else if (sentRef.current && rowRef.current) {
        // Sent here with no row to return to (a field's pick): Escape leaves.
        e.preventDefault()
        rowRef.current.blur()
      }
    } else if (typesCharacter(e)) {
      e.preventDefault()
      onType(e.key)
    }
  }

  // A paste where the caret blinks after the + (your Inbox, 2026-10-27, and
  // answer, 2026-11-14): files with no text land as a drop's do, one entry
  // holding them (an image pasted into an empty field becomes its value);
  // a line of text starts the entry, as typing it would. Cmd+V reaches the
  // row as a paste event, the app menu's Paste the same.
  const handlePaste = (e: ClipboardEvent<HTMLDivElement>) => {
    const text = e.clipboardData.getData('text/plain')
    const files = Array.from(e.clipboardData.files)
    if (files.length > 0 && text === '' && onAttachFiles !== undefined) {
      e.preventDefault()
      void saveFilesAsAssets(files).then((saved) => (saved.length > 0 ? attachRef.current?.(saved) : undefined))
      return
    }
    if (onType !== undefined && text !== '' && !/[\r\n]/u.test(text.trimEnd())) {
      e.preventDefault()
      onType(text.trimEnd())
    }
  }

  return (
    <motion.div
      className={end === undefined ? 'outline-item' : 'outline-item outline-item-add-ends'}
      layout="position"
      layoutDependency={travel}
      transition={SPRING.row}
    >
      <div
        ref={rowRef}
        className="outline-item-row outline-item-add-row"
        role="button"
        aria-label={label ?? 'Add block'}
        tabIndex={typable ? -1 : undefined}
        data-row-stop={typable && arrowStop ? '' : undefined}
        data-attach-files={onAttachFiles !== undefined ? 'true' : undefined}
        onMouseDown={(e) => { e.preventDefault() }}
        onClick={(e) => {
          e.stopPropagation()
          if (makesRow) {
            // The row it makes: the press keeps the caret where it was, in a
            // row whose editor isn't the new one's.
            const before = document.activeElement
            void typeHeldKeysInto((el) => isRowEditor(el) && el !== before, async () => { await onAdd() })
          } else void onAdd()
        }}
        onContextMenu={
          onAttachFiles === undefined
            ? undefined
            : (e) => {
                e.preventDefault()
                setMenuAt({ x: e.clientX, y: e.clientY })
              }
        }
        onKeyDown={typable ? handleKeyDown : undefined}
        onPaste={typable || onAttachFiles !== undefined ? handlePaste : undefined}
        onBlur={() => { sentRef.current = false }}
        onPointerEnter={onNear}
        onFocus={onNear}
      >
        <span className="outline-item-toggle outline-item-add-toggle">
          <span className="outline-item-bullet outline-item-add-bullet">
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path
                d="M5 1.5 V 8.5 M 1.5 5 H 8.5"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                fill="none"
              />
            </svg>
          </span>
        </span>
        {label !== undefined && <span className="outline-item-add-label">{label}</span>}
        {typable && (
          <span className="outline-item-add-caret-slot" aria-hidden="true">
            <span className="caret-slot" data-caret-slot="" />
          </span>
        )}
        {placeholder !== undefined && (
          <span className="outline-item-add-label outline-item-add-placeholder">{placeholder}</span>
        )}
      </div>
      {end}

      {menuAt !== null && onAttachFiles !== undefined && (
        <ContextMenu x={menuAt.x} y={menuAt.y} onClose={() => { setMenuAt(null) }} className="block-context-menu">
          <button
            className="block-context-menu-item"
            onMouseDown={(e) => { e.preventDefault() }}
            onClick={() => {
              setMenuAt(null)
              void (async () => {
                const saved = await localDataService.pickAttachments()
                if (saved.length > 0) await attachRef.current?.(saved)
              })()
            }}
          >
            <span className="block-context-menu-label">Attach file…</span>
          </button>
        </ContextMenu>
      )}
    </motion.div>
  )
}
