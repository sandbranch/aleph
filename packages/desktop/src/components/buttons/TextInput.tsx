import { forwardRef, useCallback, useRef, type ComponentPropsWithoutRef, type ReactNode } from 'react'
import { Icon } from '../Icon.js'
import { Button } from './Button.js'
import { present } from '@aleph/shared'

// The one text field (design-system D136, revised from D4 on 2026-11-21):
// every form field and search field in the app is this component, so one
// fill, one corner per size and one focus look reach all of them. Its CSS is
// the "Text field" block of primitives.css; `building-blocks.test.ts` fails
// when a field is drawn any other way (part 2 of
// docs/plans/frontend-pass.md).

export interface TextInputProps extends Omit<ComponentPropsWithoutRef<'input'>, 'size'> {
  /** field: the boxed field. bare: no box, its container is the field. inline: typed inside a row's text, at its height (the tag query). word: a value typed in place (D13). */
  look?: 'field' | 'bare' | 'inline' | 'word'
  /** regular 28 px (--control-height, --radius-sm); large 32 px (--radius-md). */
  size?: 'regular' | 'large'
  /** Caption-size text, for a field among selects (a search clause's row). */
  dense?: boolean
  /** The magnifier inside the box's start; type defaults to "search". */
  search?: boolean
  /** Over live content with no surface under it: its own pane of glass. */
  floating?: boolean
  /** Layout for the box a search field draws (position, margin, width). */
  boxClassName?: string
  /**
   * A clear inside the field's end, shown only while the field holds text (a
   * controlled field: `value` is read). It empties the field through the
   * field's own `onChange`, as typing the text away would, and leaves the
   * caret in it. It takes no Tab stop and no mousedown focus, so a picker's
   * keyboard use and a field's blur are as they were. A boxed field that is
   * no search field is drawn as the box, with no magnifier.
   */
  clearable?: boolean
}

const join = (...parts: ReadonlyArray<string | false | undefined>) => parts.filter(Boolean).join(' ')

/** Empty an input the way typing would: React's `onChange` runs with `''`, then the caret returns. */
function clearInput(input: HTMLInputElement) {
  present(Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')).set?.call(input, '')
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.focus()
}

export const TextInput = forwardRef<HTMLInputElement, TextInputProps>(function TextInput(
  { look = 'field', size = 'regular', dense = false, search = false, floating = false, clearable = false, boxClassName, className, type, ...rest },
  ref,
) {
  const inner = useRef<HTMLInputElement | null>(null)
  const setRef = useCallback(
    (el: HTMLInputElement | null) => {
      inner.current = el
      if (typeof ref === 'function') ref(el)
      else if (ref) ref.current = el
    },
    [ref],
  )
  const held = rest.value !== undefined && String(rest.value) !== ''
  const clear: ReactNode =
    clearable && held && (look === 'field' || look === 'bare') ? (
      <Button
        variant="ghost"
        size="small"
        iconOnly
        round
        className="input-clear"
        title="Clear"
        aria-label="Clear"
        tabIndex={-1}
        disabled={rest.disabled}
        // The press never takes focus off the field, so its blur runs nothing and the caret stays.
        onMouseDown={(e) => {
          e.preventDefault()
        }}
        onClick={() => {
          if (inner.current) clearInput(inner.current)
        }}
      >
        <Icon name="dismiss" size={16} />
      </Button>
    ) : null
  const field = (cls: string, kind = type) => <input ref={setRef} type={kind} className={cls} {...rest} />
  if (look === 'bare') {
    return (
      <>
        {field(join('input--bare', className))}
        {clear}
      </>
    )
  }
  if (look === 'inline') return field(join('input--inline', className))
  if (look === 'word') return field(join('input--word', className))
  const modifiers = [size === 'large' && 'input--large', dense && 'input--dense', floating && 'input--floating'] as const
  if (!search && !clearable) return field(join('input', ...modifiers, className))
  return (
    <span className={join('input-box', ...modifiers, boxClassName)}>
      {search && <Icon name="search" size={16} className="input-box-icon" />}
      {field(join('input-box-control', className), search ? (type ?? 'search') : type)}
      {clear}
    </span>
  )
})

export interface TextAreaProps extends Omit<ComponentPropsWithoutRef<'textarea'>, 'rows'> {
  /** How many lines show: the field keeps that height, wraps its text, and scrolls past it, with no resize handle. */
  lines: number
}

/**
 * The field's multi-line form, for text a person types in several lines,
 * such as a recovery sheet's 24 words read off paper: the boxed field's look
 * (the same fill, edge, corner and focus, from the "Text field" block of
 * primitives.css), a fixed number of visible lines, the text wrapping.
 */
export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea({ lines, className, ...rest }, ref) {
  return <textarea ref={ref} rows={lines} className={join('input', 'input--lines', className)} {...rest} />
})
