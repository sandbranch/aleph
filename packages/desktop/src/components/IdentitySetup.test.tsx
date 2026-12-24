import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { NONE_VIEW, SHEET_WORDS, answerNext, installIdentityBridge } from '../../test-support/identity-bridge.js'
import { IdentitySetup } from './IdentitySetup.js'

// The set-up dialog (docs/plans/n1-identity.md, 4.6): its three steps, the
// passphrase's mismatch and the check's wrong word, Print through the bridge
// once, and no way to copy the words.

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
const dialog = () => screen.getByRole('alertdialog')
const type = (label: string, value: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

describe('IdentitySetup', () => {
  it('walks the passphrase, the sheet and the check, then closes', async () => {
    const bridge = installIdentityBridge({ ...NONE_VIEW, keyStore: 'passphrase' })
    answerNext(bridge, 'identityCreate', { ok: true, words: SHEET_WORDS })
    answerNext(bridge, 'identityChallenge', { ok: true, ask: [4, 11, 19] })
    const onClose = vi.fn()
    render(<IdentitySetup start={{ step: 'passphrase' }} onClose={onClose} />)

    expect(dialog().textContent).toContain('Choose a passphrase')
    expect(dialog().textContent).toContain('At least 10 characters.')
    const next = screen.getByRole('button', { name: 'Continue' })
    type('Passphrase', 'too short')
    type('Type it again', 'too short')
    expect(next).toHaveProperty('disabled', true)
    type('Passphrase', 'a long passphrase')
    type('Type it again', 'a long passphrase')
    fireEvent.click(next)
    await settle()
    expect(bridge.calls[0]).toEqual({ name: 'identityCreate', args: ['a long passphrase'] })

    expect(dialog().textContent).toContain('Your recovery sheet')
    expect(dialog().textContent).toContain('These 24 words are your key.')
    const items = screen.getAllByRole('listitem')
    expect(items).toHaveLength(24)
    expect(items[0]?.textContent).toBe('1word1')
    expect(items[23]?.textContent).toBe('24word24')
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await settle()

    expect(dialog().textContent).toContain('Check your recovery sheet')
    expect(dialog().textContent).toContain('Type words 4, 11 and 19 from your sheet.')
    // The words left with the sheet's step.
    expect(dialog().textContent).not.toContain('word4')
    expect(screen.getByRole('button', { name: 'Later' })).toBeTruthy()
    type('Word 4', 'word4')
    type('Word 11', 'word11')
    type('Word 19', 'word19')
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await settle()
    expect(bridge.calls.map((call) => call.name)).toEqual(['identityCreate', 'identityChallenge', 'identityConfirmSheet'])
    expect(bridge.calls[2]?.args).toEqual([['word4', 'word11', 'word19']])
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('says when the two passphrases don’t match, and makes nothing', async () => {
    const bridge = installIdentityBridge({ ...NONE_VIEW, keyStore: 'passphrase' })
    render(<IdentitySetup start={{ step: 'passphrase' }} onClose={() => {}} />)
    type('Passphrase', 'a long passphrase')
    type('Type it again', 'a long passphrasf')
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await settle()
    expect(screen.getByRole('alert').textContent).toBe('The two don’t match.')
    expect(bridge.calls).toEqual([])
  })

  it('names the word that doesn’t match the sheet, and Later closes with the sheet unchecked', async () => {
    const bridge = installIdentityBridge(NONE_VIEW)
    answerNext(bridge, 'identityChallenge', { ok: true, ask: [4, 11, 19] })
    answerNext(bridge, 'identityConfirmSheet', { ok: false, reason: 'wrong-words', word: 11 })
    const onClose = vi.fn()
    render(<IdentitySetup start={{ step: 'sheet', words: SHEET_WORDS }} onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await settle()
    type('Word 4', 'word4')
    type('Word 11', 'wrong')
    type('Word 19', 'word19')
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await settle()
    expect(screen.getByRole('alert').textContent).toBe('Word 11 doesn’t match your sheet.')
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Later' }))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('prints through the bridge once a press, and offers no way to copy the words', async () => {
    const bridge = installIdentityBridge(NONE_VIEW)
    render(<IdentitySetup start={{ step: 'sheet', words: SHEET_WORDS }} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Print' }))
    await settle()
    expect(bridge.printed).toBe(1)
    expect(screen.queryByRole('button', { name: /copy/i })).toBeNull()
    expect(dialog().querySelector('.recovery-sheet')).not.toBeNull()
  })

  it('shown again after the check, ends with Done', () => {
    installIdentityBridge(NONE_VIEW)
    const onClose = vi.fn()
    render(<IdentitySetup start={{ step: 'sheet', words: SHEET_WORDS }} confirmed onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onClose).toHaveBeenCalledOnce()
  })
})
