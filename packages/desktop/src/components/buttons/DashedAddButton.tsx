import { forwardRef, type MouseEvent, type ReactNode } from 'react'

// Shared dashed-outline "add this thing" pill button. One primitive
// for every "+ Foo" affordance in the app: search panel clause adders,
// property tray re-adders, future tag/relation creators. Calling sites
// just nest text/icons as children.
//
// Folds the audit's R6 / design-system D1 (shared `<Chip>` primitive)
// halfway: this is the chip variant for "add" actions. Other chip
// variants (tag pills, ref-count badge, search-clause value chips,
// etc.) consolidate next.
interface DashedAddButtonProps {
  children: ReactNode
  onClick: (e: MouseEvent<HTMLButtonElement>) => void
  disabled?: boolean | undefined
  title?: string | undefined
  className?: string | undefined
  /**
   * A control of its own at the chip's right end: an empty property's mark
   * (backlog #1784). A button can't hold another, so the outline holds a
   * pair side by side: the chip's own button, then the control.
   */
  end?: ReactNode
}

export const DashedAddButton = forwardRef<HTMLButtonElement, DashedAddButtonProps>(function DashedAddButton(
  { children, onClick, disabled, title, className, end },
  ref,
) {
  if (end !== undefined) {
    return (
      <span className={`dashed-add-button-pair${className ? ' ' + className : ''}`}>
        <button ref={ref} type="button" className="dashed-add-button" onClick={onClick} disabled={disabled} title={title}>
          {children}
        </button>
        {end}
      </span>
    )
  }
  return (
    <button
      ref={ref}
      type="button"
      className={`dashed-add-button${className ? ' ' + className : ''}`}
      onClick={onClick}
      disabled={disabled}
      title={title}
    >
      {children}
    </button>
  )
})
