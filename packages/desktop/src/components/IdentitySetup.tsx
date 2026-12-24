import { useState } from 'react'
import { identityCalls } from '../hooks/useIdentity.js'
import { printPage } from '../lib/export-bridge.js'
import { failureLine } from '../lib/identity-words.js'
import { ConfirmDialog } from './ConfirmDialog.js'
import { Button } from './buttons/Button.js'
import { RecoverySheet } from './settings/RecoverySheet.js'
import {
  CHOOSE_BODY,
  EMPTY_DRAFT,
  IdentityError,
  PassphraseFields,
  WordsField,
  draftError,
  draftReady,
  type PassphraseDraft,
} from './settings/PassphraseDialog.js'

// The identity's set-up (docs/plans/n1-identity.md, 4.4 and 4.6), modelled on
// Settings › Storage's clean-up dialog so that N4's Publish can open it too.
// One dialog, three steps that cross-fade at `base` with no slide:
//
//   passphrase  where the computer has no key store Aleph can use; Continue makes the identity
//   sheet       the 24 words, Print, Continue (Done when the sheet was checked before)
//   confirm     three of the words, asked by their numbers; Later leaves the sheet unchecked
//
// The words live in this dialog's state alone, from the answer that brought
// them to the step that replaces them, and go with it.

/** Where the dialog starts: the passphrase, or the sheet with the words the page was given. */
export type SetupStart = { step: 'passphrase' } | { step: 'sheet'; words: string[] }

type Step = SetupStart | { step: 'confirm'; ask: number[] }

/** "4, 11 and 19". */
const numbers = (ask: readonly number[]): string => (ask.length < 2 ? ask.join('') : `${ask.slice(0, -1).join(', ')} and ${String(ask.at(-1))}`)

const SHEET_BODY =
  'These 24 words are your key. If you lose every computer that holds it, typing them into Aleph brings your identity back. Aleph keeps no copy and can’t recover them for you. Anyone who has these words can publish and share as you, so keep them on paper, somewhere safe.'

function useSetupSteps(start: SetupStart, onClose: () => void) {
  const [step, setStep] = useState<Step>(start)
  const [draft, setDraft] = useState<PassphraseDraft>(EMPTY_DRAFT)
  const [answers, setAnswers] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async (work: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    try {
      await work()
    } finally {
      setBusy(false)
    }
  }
  const go = (next: Step) => {
    setError(null)
    setStep(next)
  }
  const make = () =>
    run(async () => {
      const mismatch = draftError('choose', draft)
      if (mismatch !== null) {
        setError(mismatch)
        return
      }
      const made = await identityCalls.create(draft.first)
      setDraft(EMPTY_DRAFT)
      if (made.ok) go({ step: 'sheet', words: made.words })
      else setError(failureLine(made.reason))
    })
  const check = () =>
    run(async () => {
      const asked = await identityCalls.challenge()
      if (!asked.ok) {
        setError(failureLine(asked.reason))
        return
      }
      setAnswers(asked.ask.map(() => ''))
      go({ step: 'confirm', ask: asked.ask })
    })
  const confirm = (ask: readonly number[]) =>
    run(async () => {
      const checked = await identityCalls.confirmSheet(answers.map((answer) => answer.trim()))
      if (checked.ok) onClose()
      else setError(checked.reason === 'wrong-words' ? `Word ${String(checked.word ?? ask[0])} doesn’t match your sheet.` : failureLine(checked.reason))
    })
  return { step, draft, setDraft, answers, setAnswers, error, busy, make, check, confirm }
}

export function IdentitySetup({ start, confirmed = false, onClose }: { start: SetupStart; confirmed?: boolean; onClose: () => void }) {
  const { step, draft, setDraft, answers, setAnswers, error, busy, make, check, confirm } = useSetupSteps(start, onClose)
  // Each step's title and body arrive together, cross-fading over the last (4.6, Motion).
  const fade = (node: React.ReactNode) => (
    <div key={step.step} className="identity-step">
      {node}
    </div>
  )
  if (step.step === 'passphrase') {
    return (
      <ConfirmDialog
        wide
        title={fade('Choose a passphrase')}
        body={fade(
          <>
            <p>{CHOOSE_BODY}</p>
            <PassphraseFields mode="choose" draft={draft} onDraft={setDraft} onEnter={() => void make()} />
            <IdentityError text={error} />
          </>,
        )}
        confirmLabel="Continue"
        confirmDisabled={busy || !draftReady('choose', draft)}
        focusConfirm={false}
        onConfirm={() => void make()}
        onCancel={onClose}
      />
    )
  }
  if (step.step === 'sheet') {
    return (
      <ConfirmDialog
        wide
        title={fade('Your recovery sheet')}
        body={fade(
          <>
            <p>{SHEET_BODY}</p>
            <RecoverySheet words={step.words} />
            <IdentityError text={error} />
          </>,
        )}
        other={<Button onClick={() => void printPage()}>Print</Button>}
        confirmLabel={confirmed ? 'Done' : 'Continue'}
        confirmDisabled={busy}
        cancelLabel={null}
        onConfirm={() => {
          if (confirmed) onClose()
          else void check()
        }}
        onCancel={onClose}
      />
    )
  }
  const { ask } = step
  return (
    <ConfirmDialog
      wide
      title={fade('Check your recovery sheet')}
      body={fade(
        <>
          <p>{`Type words ${numbers(ask)} from your sheet.`}</p>
          <div className="identity-fields identity-fields--row">
            {ask.map((place, i) => (
              <WordsField
                key={place}
                label={`Word ${String(place)}`}
                autoFocus={i === 0}
                value={answers[i] ?? ''}
                onChange={(value) => {
                  const next = [...answers]
                  next[i] = value
                  setAnswers(next)
                }}
                onEnter={() => {
                  if (answers.every((answer) => answer.trim() !== '')) void confirm(ask)
                }}
              />
            ))}
          </div>
          <IdentityError text={error} />
        </>,
      )}
      confirmLabel="Confirm"
      confirmDisabled={busy || answers.some((answer) => answer.trim() === '')}
      cancelLabel="Later"
      focusConfirm={false}
      onConfirm={() => void confirm(ask)}
      onCancel={onClose}
    />
  )
}
