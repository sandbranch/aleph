import { useState } from 'react'
import { RECOVERY_WORD_COUNT, type IdentityResult } from '@aleph/shared'
import { identityCalls } from '../../hooks/useIdentity.js'
import { OTHER_IDENTITY_NOTE, failureLine, otherIdentityKeys, otherIdentityLine, typedWords, type OtherIdentity } from '../../lib/identity-words.js'
import { showToast } from '../../lib/toast.js'
import { ConfirmDialog } from '../ConfirmDialog.js'
import { CHOOSE_BODY, EMPTY_DRAFT, IdentityError, PassphraseFields, WordsField, draftError, draftReady, type PassphraseDraft } from './PassphraseDialog.js'

// The recovery sheet, typed (docs/plans/n1-identity.md, 4.4 and 4.6): on a
// computer with no identity it brings the identity back; on an approved one
// without the key ("Keep my key here too") it puts the key here as well. The
// words go in one field of four lines, in order, split as the service splits them, with a
// count under it that changes as they are typed (motion rule 1: typing is
// still). Where the computer has no key store Aleph can use and no
// passphrase yet, the service answers `locked`, and the passphrase's fields
// appear under the words. The words live in the field alone.
//
// Words that make another identity than the computer's or the workspace's
// (docs/plans/n1-review2-fixes.md, DF6) write nothing: the dialog shows both
// keys and goes on only at "Use this identity". Editing the words takes it
// back to its first state.

/** The sheet's field shows four lines: 24 words of the sheet's list, with their numbers, show whole at the dialog's width. */
const SHEET_LINES = 4

/** The error line of a refused recovery. */
function refusalLine(result: Exclude<IdentityResult, { ok: true }>): string {
  switch (result.reason) {
    case 'unknown-word':
      return `Word ${String(result.word ?? '')}, “${result.text ?? ''}”, isn’t one of the sheet’s words.`
    case 'checksum':
    case 'word-count':
      return 'These 24 words don’t make a recovery sheet. Check each one against the paper.'
    case 'other-identity':
      return result.other === undefined ? 'These words belong to another identity.' : otherIdentityLine(result.other)
    default:
      return failureLine(result.reason)
  }
}

export function RecoverDialog({ keep = false, onClose }: { keep?: boolean; onClose: () => void }) {
  const [typed, setTyped] = useState('')
  const [askPassphrase, setAskPassphrase] = useState(false)
  const [draft, setDraft] = useState<PassphraseDraft>(EMPTY_DRAFT)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // The identity the words were held against, once they made another: the dialog then shows both keys.
  const [different, setDifferent] = useState<OtherIdentity | null>(null)
  // Whether the person has already chosen "Use this identity", so a passphrase asked for after it goes on with that choice.
  const [forced, setForced] = useState(false)
  const count = typedWords(typed).length
  const ready = count === RECOVERY_WORD_COUNT && (!askPassphrase || draftReady('choose', draft))
  const edit = (value: string) => {
    setTyped(value)
    setDifferent(null)
    setForced(false)
    setError(null)
  }
  const send = async (other: boolean) => {
    if (busy || !ready) return
    const mismatch = askPassphrase ? draftError('choose', draft) : null
    if (mismatch !== null) {
      setError(mismatch)
      return
    }
    setBusy(true)
    const result = await identityCalls.recover(typed, askPassphrase ? draft.first : null, other)
    setBusy(false)
    if (result.ok) {
      showToast(keep ? 'Your key is on this computer now.' : 'Your identity is back on this computer.')
      onClose()
    } else if (result.reason === 'locked') {
      setError(null)
      setForced(other)
      setAskPassphrase(true)
    } else {
      setDifferent(result.reason === 'other-identity' ? (result.other ?? null) : null)
      setError(refusalLine(result))
    }
  }
  return (
    <ConfirmDialog
      wide
      title="Use your recovery sheet"
      body={
        <>
          <p>Type the 24 words in order, with a space after each.</p>
          <div className="identity-fields">
            <WordsField label="Recovery sheet" lines={SHEET_LINES} value={typed} onChange={edit} onEnter={() => void send(false)} />
            <p className="identity-hint identity-count">{`${String(count)} of ${String(RECOVERY_WORD_COUNT)} words`}</p>
          </div>
          {askPassphrase && (
            <div className="identity-step">
              <p>{CHOOSE_BODY}</p>
              <PassphraseFields mode="choose" draft={draft} onDraft={setDraft} onEnter={() => void send(forced)} />
            </div>
          )}
          <IdentityError text={error} />
          {different !== null && (
            <div className="identity-step">
              <p className="identity-key-lines">
                {otherIdentityKeys(different).map((line) => (
                  <span key={line.label}>
                    {line.label}: <span className="identity-key-value">{line.key}</span>
                  </span>
                ))}
              </p>
              <p>{OTHER_IDENTITY_NOTE}</p>
            </div>
          )}
        </>
      }
      confirmLabel={different !== null ? 'Use this identity' : keep ? 'Keep my key here' : 'Bring back my identity'}
      destructive={different !== null}
      confirmDisabled={busy || !ready}
      focusConfirm={false}
      onConfirm={() => void send(different !== null)}
      onCancel={onClose}
    />
  )
}
