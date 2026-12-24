import { useState } from 'react'
import { REQUEST_WORD_COUNT } from '@aleph/shared'
import { identityCalls } from '../../hooks/useIdentity.js'
import { approvalLine, typedWords } from '../../lib/identity-words.js'
import { showToast } from '../../lib/toast.js'
import { ConfirmDialog } from '../ConfirmDialog.js'
import { IdentityError, WordsField } from './PassphraseDialog.js'

// Approving a computer that asks to join (docs/plans/n1-identity.md, D16, and
// docs/plans/n1-review2-fixes.md, DF1 and 4.4): the person types the five
// words the new computer shows. The first names its request in the folder and
// the other four prove it, so the dialog shows nothing of any request before
// the words do: the computer's name appears in the toast once it is approved.
// A wrong set costs one of five tries, and the error line says how many are
// left; the last wrong one ends the request, and the new computer asks again
// with new words. The words live in the field alone.

export function ApproveDeviceDialog({ onClose }: { onClose: () => void }) {
  const [typed, setTyped] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const words = typedWords(typed)
  const ready = words.length === REQUEST_WORD_COUNT
  const send = async () => {
    if (busy || !ready) return
    setBusy(true)
    const result = await identityCalls.approve(words.map((word) => word.toLowerCase()))
    setBusy(false)
    if (result.ok) {
      onClose()
      showToast(`Approved ${result.name}`)
    } else setError(approvalLine(result.reason, result.triesLeft))
  }
  return (
    <ConfirmDialog
      title="Approve a computer"
      body={
        <>
          <p>Type the five words the other computer shows. Once approved, it can publish and share as you.</p>
          <div className="identity-fields">
            <WordsField label="Words on the other computer" value={typed} onChange={setTyped} onEnter={() => void send()} />
          </div>
          <IdentityError text={error} />
        </>
      }
      confirmLabel="Approve"
      confirmDisabled={busy || !ready}
      focusConfirm={false}
      onConfirm={() => void send()}
      onCancel={onClose}
    />
  )
}
