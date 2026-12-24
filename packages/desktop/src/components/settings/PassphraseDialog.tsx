import { useState, type ReactNode } from 'react'
import { identityCalls } from '../../hooks/useIdentity.js'
import { failureLine } from '../../lib/identity-words.js'
import { ConfirmDialog } from '../ConfirmDialog.js'
import { TextArea, TextInput } from '../buttons/TextInput.js'

// The passphrase, on a computer with no key store Aleph can use
// (docs/plans/n1-identity.md, D11 and 4.6): chosen once, with the set-up or
// the first request, then typed once each run to unlock the key. The fields
// are shared by the set-up dialog's first step and this dialog, which the
// Identity page opens before any action while the key is locked, and before
// a request on a computer that has chosen none yet. A passphrase lives in
// the field's state alone, and goes with the dialog.

/** Unlock: the passphrase chosen before. Choose: a new one, typed twice. */
export type PassphraseMode = 'unlock' | 'choose'

/** The shortest passphrase the key store takes (`electron/main/identity/key-store.ts`). */
const MIN_PASSPHRASE = 10

/** A labelled field of an identity dialog. */
function IdentityField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="identity-field">
      <span className="identity-field-label">{label}</span>
      {children}
    </label>
  )
}

/**
 * A labelled field for typed words (the sheet's, or a request's four): no
 * spelling check, no autofill. Enter sends, and inserts nothing: the words
 * are split on white space. With `lines`, it is the field's multi-line form.
 */
export function WordsField({
  label,
  value,
  onChange,
  onEnter,
  autoFocus = true,
  lines,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  onEnter: () => void
  autoFocus?: boolean
  lines?: number
}) {
  const common = {
    autoFocus,
    autoComplete: 'off',
    spellCheck: false,
    value,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key !== 'Enter') return
      e.preventDefault()
      onEnter()
    },
  }
  return (
    <IdentityField label={label}>
      {lines === undefined ? (
        <TextInput
          {...common}
          onChange={(e) => {
            onChange(e.target.value)
          }}
        />
      ) : (
        <TextArea
          {...common}
          lines={lines}
          onChange={(e) => {
            onChange(e.target.value)
          }}
        />
      )}
    </IdentityField>
  )
}

/** A dialog's error line: it fades in at `quick` (4.6, Motion), and a new one replaces it in place. */
export function IdentityError({ text }: { text: string | null }) {
  if (text === null) return null
  return (
    <p key={text} className="identity-error" role="alert">
      {text}
    </p>
  )
}

/** What the fields hold, and whether they can be sent. */
export interface PassphraseDraft {
  first: string
  second: string
}

export const EMPTY_DRAFT: PassphraseDraft = { first: '', second: '' }

/** Whether the fields can be sent: a chosen passphrase of 10 characters or more, typed again; any passphrase to unlock. */
export const draftReady = (mode: PassphraseMode, draft: PassphraseDraft): boolean =>
  mode === 'unlock' ? draft.first !== '' : draft.first.length >= MIN_PASSPHRASE && draft.second !== ''

/** The check made before the fields are sent: null when they agree, else the error line. */
export const draftError = (mode: PassphraseMode, draft: PassphraseDraft): string | null =>
  mode === 'choose' && draft.first !== draft.second ? 'The two don’t match.' : null

export const CHOOSE_BODY =
  'This computer has no key store Aleph can use, so Aleph locks your key with a passphrase and asks for it once each time it starts. If you forget it, your recovery sheet brings your identity back.'

/** The passphrase fields: one to unlock, two and a hint to choose. Enter sends them. */
export function PassphraseFields({
  mode,
  draft,
  onDraft,
  onEnter,
}: {
  mode: PassphraseMode
  draft: PassphraseDraft
  onDraft: (draft: PassphraseDraft) => void
  onEnter: () => void
}) {
  const enter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    onEnter()
  }
  return (
    <div className="identity-fields">
      <IdentityField label="Passphrase">
        <TextInput
          type="password"
          autoFocus
          autoComplete={mode === 'choose' ? 'new-password' : 'current-password'}
          value={draft.first}
          onChange={(e) => {
            onDraft({ ...draft, first: e.target.value })
          }}
          onKeyDown={enter}
        />
      </IdentityField>
      {mode === 'choose' && (
        <>
          <IdentityField label="Type it again">
            <TextInput
              type="password"
              autoComplete="new-password"
              value={draft.second}
              onChange={(e) => {
                onDraft({ ...draft, second: e.target.value })
              }}
              onKeyDown={enter}
            />
          </IdentityField>
          <p className="identity-hint">At least 10 characters.</p>
        </>
      )}
    </div>
  )
}

/** Unlocks the key, or chooses its passphrase, then runs what asked for it. */
export function PassphraseDialog({ mode, onUnlocked, onCancel }: { mode: PassphraseMode; onUnlocked: () => void; onCancel: () => void }) {
  const [draft, setDraft] = useState<PassphraseDraft>(EMPTY_DRAFT)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const send = async () => {
    if (busy || !draftReady(mode, draft)) return
    const mismatch = draftError(mode, draft)
    if (mismatch !== null) {
      setError(mismatch)
      return
    }
    setBusy(true)
    const result = await identityCalls.unlock(draft.first)
    setBusy(false)
    if (result.ok) onUnlocked()
    else setError(failureLine(result.reason))
  }
  return (
    <ConfirmDialog
      title={mode === 'unlock' ? 'Unlock your key' : 'Choose a passphrase'}
      body={
        <>
          {mode === 'choose' && <p>{CHOOSE_BODY}</p>}
          <PassphraseFields mode={mode} draft={draft} onDraft={setDraft} onEnter={() => void send()} />
          <IdentityError text={error} />
        </>
      }
      confirmLabel={mode === 'unlock' ? 'Unlock' : 'Continue'}
      confirmDisabled={busy || !draftReady(mode, draft)}
      focusConfirm={false}
      onConfirm={() => void send()}
      onCancel={onCancel}
    />
  )
}
