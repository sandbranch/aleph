import { useRef, useState } from 'react'
import { PortaledAutocomplete } from './AutocompletePopups.js'
import { Icon } from './Icon.js'
import { useDismiss } from '../hooks/useDismiss.js'
import { useFocusWhenPlaced } from '../hooks/useFocusWhenPlaced.js'
import { useOtherNames } from '../hooks/useOtherNames.js'
import { TextInput } from './buttons/TextInput.js'
import { Button } from './buttons/Button.js'

// The field "Edit label" opens under a link pill. Enter or a click
// elsewhere saves; Escape leaves the label as it was. Empty means "use the
// target's text again" (see `useEditLinkLabel`), and so does the reset
// button in the field, shown while the label differs. A label that is none of the
// target's names can become one of them, "Add as another name"
// (docs/plans/other-names.md). A web link's "Edit link" is the same panel
// with its address under the label (`href`), both saved as one edit (your
// Inbox of 2026-11-17).
export function LinkLabelEditor({
  pill,
  onSave,
  onClose,
  placeholder = "the target's name",
  href,
}: {
  pill: HTMLElement
  onSave: (label: string, opts?: { asName?: boolean; href?: string }) => void
  onClose: () => void
  /** What an empty field means: a web link's goes back to its address. */
  placeholder?: string
  /** A web link's address: a field of its own under the label. */
  href?: string | undefined
}) {
  const [address, setAddress] = useState(href ?? '')
  const addressRef = useRef(address)
  addressRef.current = address
  // A bare address, or a label that is its address, shows no label.
  const shown = pill.textContent
  const [value, setValue] = useState(href !== undefined && (shown === href || pill.classList.contains('auto-link')) ? '' : shown)
  const { block: target, main, names } = useOtherNames(pill.dataset.linkId ?? '')
  const typed = value.trim()
  const offerName = target !== null && typed !== '' && typed !== main && !names.includes(typed)
  // A label that isn't the target's name can go back to it.
  const canReset = target !== null && main !== '' && typed !== main
  const inputRef = useRef<HTMLInputElement>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const valueRef = useRef(value)
  valueRef.current = value
  const doneRef = useRef(false)

  const finish = (save: boolean, asName = false) => {
    if (doneRef.current) return
    doneRef.current = true
    if (save) onSave(valueRef.current, href === undefined ? { asName } : { asName, href: addressRef.current })
    onClose()
  }

  const focusLabel = useFocusWhenPlaced(inputRef, { select: true })

  // A press outside, or another popover opening, saves what was typed.
  useDismiss(
    surfaceRef,
    () => {
      finish(true)
    },
    {
      onEscape: () => {
        finish(false)
      },
    },
  )

  return (
    <PortaledAutocomplete className="link-label-editor" anchorEl={pill} surfaceRef={surfaceRef} onPlaced={focusLabel}>
      <div className="link-label-editor-body">
        <div className="link-label-field">
          <TextInput
            ref={inputRef}
            type="text"
            aria-label="Link label"
            value={value}
            placeholder={placeholder}
            onChange={(e) => {
              setValue(e.target.value)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                finish(true)
              }
            }}
          />
          {canReset && (
            // Back to the target's name, in the field: Enter or a click
            // elsewhere saves it, Escape keeps the label as it was.
            <Button
              variant="ghost"
              size="small"
              iconOnly
              round
              className="link-label-reset"
              title={`Back to "${main}"`}
              aria-label="Back to the target's name"
              onMouseDown={(e) => {
                e.preventDefault()
              }}
              onClick={() => {
                setValue(main)
                inputRef.current?.focus()
              }}
            >
              <Icon name="arrow_counterclockwise" size={16} />
            </Button>
          )}
        </div>
        {href !== undefined && (
          <div className="link-label-field">
            <TextInput
              type="url"
              aria-label="Link address"
              value={address}
              placeholder="https://…"
              spellCheck={false}
              onChange={(e) => {
                setAddress(e.target.value)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  finish(true)
                }
              }}
            />
          </div>
        )}
        {offerName && (
          <Button
            variant="text"
            className="link-label-editor-as-name"
            title={`Makes “${typed}” another name for ${main}, so typing @${typed} finds it`}
            onMouseDown={(e) => {
              e.preventDefault()
            }}
            onClick={() => {
              finish(true, true)
            }}
          >
            Add as another name
          </Button>
        )}
      </div>
    </PortaledAutocomplete>
  )
}
