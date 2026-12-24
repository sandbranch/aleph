import { useEffect, useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useOverlayLeave } from '../hooks/useOverlayLeave.js'
import { useEscapeLayer } from '../hooks/useEscapeLayer.js'
import { Button } from './buttons/Button.js'

// The app's modal confirmation, for a delete that reaches what the user
// cannot see from where they are standing.
//
// Tag deletion came first: deleting `#album` from the Tags page strips it
// from twelve blocks somewhere else. Deleting a top-level Library row that
// something uses is the second (O7): its places, mentions and values turn
// to plain text elsewhere. Everything else destructive in Aleph is either
// local and visible (a row you are looking at) or undoable without
// explanation. A write that reaches what the user can't see asks here too:
// a default set on a field in use offers to fill its empty fields.
//
// It paints through `.overlay-surface`, like every other floating panel —
// see `docs/plans/surface-consolidation.md`. The only thing this file's own
// CSS says is what makes it a DIALOG rather than a popover: centred, a
// backdrop, a width. The `surface-ratchet` test enforces that boundary.
//
// Deliberately not a general modal system. No stacking, no focus trap beyond
// the initial focus, no promise-returning `confirm()` helper. The second
// caller has the first one's shape (a title, counts in sentences, one
// destructive button), so that is still all a dialog means here.
export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  onConfirm,
  onCancel,
  destructive = false,
  confirmDisabled = false,
  wide = false,
  other,
  cancelLabel = 'Cancel',
  focusConfirm = true,
}: {
  /** A sentence, a tag's name in it drawn as `TagName` draws it. */
  title: ReactNode
  /** Sentences, not a string, so a caller can emphasise the counts. */
  body: ReactNode
  confirmLabel: ReactNode
  onConfirm: () => void
  onCancel: () => void
  destructive?: boolean
  /** The confirming button waits, while nothing is chosen to confirm. */
  confirmDisabled?: boolean
  /** A body that holds a list: the dialog takes a wider box. */
  wide?: boolean
  /**
   * Another way on, at the actions' left, as a Mac dialog keeps it: a tag's
   * delete offers Replace with… there (docs/plans/tag-deletion.md).
   */
  other?: ReactNode
  /**
   * The way back's name: "Later" where the step can wait (the recovery
   * sheet's check), or null for a step with no way back but Escape (the
   * sheet itself, which offers Print and Continue).
   */
  cancelLabel?: ReactNode
  /** False where the body holds a field that takes the focus itself, so typing starts there. */
  focusConfirm?: boolean
}) {
  const confirmRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  // The backdrop, and the dialog on it, fade out together.
  const backdropRef = useRef<HTMLDivElement>(null)
  useOverlayLeave(backdropRef)

  // Focus lands on Cancel's neighbour, not on Cancel: the user opened this by
  // asking to delete, so Enter should complete the gesture they started.
  // Escape and the backdrop both cancel, which are the two ways out everyone
  // already tries.
  useEffect(() => {
    if (focusConfirm) confirmRef.current?.focus()
  }, [focusConfirm])

  useEscapeLayer(onCancel)

  return createPortal(
    <div ref={backdropRef} className="confirm-backdrop" onMouseDown={onCancel}>
      <div
        className={`overlay-surface confirm-dialog${wide ? ' confirm-dialog--wide' : ''}`}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onMouseDown={(e) => { e.stopPropagation() }}
      >
        <div id={titleId} className="confirm-title">{title}</div>
        <div className="confirm-body">{body}</div>
        <div className="confirm-actions">
          {/* The existing button primitive, both of them — this dialog has no
              opinion about what a button looks like. */}
          {other !== undefined && <span className="confirm-other">{other}</span>}
          {cancelLabel !== null && <Button onClick={onCancel}>{cancelLabel}</Button>}
          <Button ref={confirmRef} variant={destructive ? 'danger' : 'primary'} disabled={confirmDisabled} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
