import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { NONE_VIEW, READY_VIEW, answerNext, installIdentityBridge } from '../../../test-support/identity-bridge.js'
import { currentToast, dismissToast } from '../../lib/toast.js'
import { ApproveDeviceDialog } from './ApproveDeviceDialog.js'
import { RecoverDialog } from './RecoverDialog.js'

// The Identity page's two dialogs that take typed words
// (docs/plans/n1-identity.md, 4.6): the recovery sheet, with its count and
// its three errors, and the approval by the five words the new computer shows
// (docs/plans/n1-review2-fixes.md, 4.4 and 4.9), with its tries.

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  const shown = currentToast()
  if (shown !== null) dismissToast(shown.id)
})

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
const words = (n: number) => Array.from({ length: n }, (_, i) => `word${String(i + 1)}`).join(' ')

describe('RecoverDialog', () => {
  it('counts the words as they are typed, list numbers left out, and waits for all 24', () => {
    installIdentityBridge(NONE_VIEW)
    render(<RecoverDialog onClose={() => {}} />)
    expect(screen.getByText('0 of 24 words')).toBeTruthy()
    const field = screen.getByLabelText('Recovery sheet')
    fireEvent.change(field, { target: { value: '1. abandon, 2) ability 3 able' } })
    expect(screen.getByText('3 of 24 words')).toBeTruthy()
    fireEvent.change(field, { target: { value: words(18) } })
    expect(screen.getByText('18 of 24 words')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Bring back my identity' })).toHaveProperty('disabled', true)
    fireEvent.change(field, { target: { value: words(24) } })
    expect(screen.getByRole('button', { name: 'Bring back my identity' })).toHaveProperty('disabled', false)
  })

  it('takes the words in a field of four lines, where Enter inserts nothing and sends only all 24', async () => {
    const bridge = installIdentityBridge(NONE_VIEW)
    render(<RecoverDialog onClose={() => {}} />)
    const field = screen.getByLabelText('Recovery sheet')
    expect(field.tagName).toBe('TEXTAREA')
    expect((field as HTMLTextAreaElement).rows).toBe(4)
    fireEvent.change(field, { target: { value: words(18) } })
    expect(fireEvent.keyDown(field, { key: 'Enter' })).toBe(false)
    await settle()
    expect(bridge.calls).toEqual([])
    fireEvent.change(field, { target: { value: words(24) } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await settle()
    expect(bridge.calls.map((call) => call.name)).toEqual(['identityRecover'])
  })

  it('says which word isn’t one of the sheet’s, when the words make no sheet, and when they are another identity’s', async () => {
    const bridge = installIdentityBridge(NONE_VIEW)
    answerNext(bridge, 'identityRecover', { ok: false, reason: 'unknown-word', word: 3, text: 'abandn' })
    answerNext(bridge, 'identityRecover', { ok: false, reason: 'checksum' })
    answerNext(bridge, 'identityRecover', { ok: false, reason: 'other-identity' })
    render(<RecoverDialog keep onClose={() => {}} />)
    fireEvent.change(screen.getByLabelText('Recovery sheet'), { target: { value: words(24) } })
    const send = screen.getByRole('button', { name: 'Keep my key here' })
    fireEvent.click(send)
    await settle()
    expect(screen.getByRole('alert').textContent).toBe('Word 3, “abandn”, isn’t one of the sheet’s words.')
    fireEvent.click(send)
    await settle()
    expect(screen.getByRole('alert').textContent).toBe('These 24 words don’t make a recovery sheet. Check each one against the paper.')
    fireEvent.click(send)
    await settle()
    expect(screen.getByRole('alert').textContent).toBe('These words belong to another identity.')
    // With keep the service never answers `other`: today's line, and no way on.
    expect(screen.queryByRole('button', { name: 'Use this identity' })).toBeNull()
  })

  const TYPED = 'ab12cd34ef56ab78'
  const THEIRS = '1a2b3c4d5e6f7a8b'

  async function otherIdentityStep(of: 'computer' | 'workspace', expected: string | null) {
    const bridge = installIdentityBridge(NONE_VIEW)
    answerNext(bridge, 'identityRecover', {
      ok: false,
      reason: 'other-identity',
      other: { typed: TYPED.repeat(4), expected: expected === null ? null : expected.repeat(4), of },
    })
    const onClose = vi.fn()
    render(<RecoverDialog onClose={onClose} />)
    fireEvent.change(screen.getByLabelText('Recovery sheet'), { target: { value: words(24) } })
    fireEvent.click(screen.getByRole('button', { name: 'Bring back my identity' }))
    await settle()
    return { bridge, onClose }
  }

  it('shows both keys when the words belong to another identity than the computer’s, and goes on only at “Use this identity”', async () => {
    const { bridge, onClose } = await otherIdentityStep('computer', THEIRS)
    expect(screen.getByRole('alert').textContent).toBe(
      'These words belong to a different identity from this computer’s. One wrong word can do that, so check each one against the paper.',
    )
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.textContent).toContain('These words: ab12 cd34 ef56 ab78')
    expect(dialog.textContent).toContain('This computer: 1a2b 3c4d 5e6f 7a8b')
    expect(dialog.textContent).toContain(
      'If the words are right, you can use this identity here. Aleph then replaces what this computer keeps of the other one, its copy of that identity’s key included.',
    )
    expect(screen.queryByRole('button', { name: 'Bring back my identity' })).toBeNull()
    // Enter in the words field asks again and never chooses it.
    answerNext(bridge, 'identityRecover', {
      ok: false,
      reason: 'other-identity',
      other: { typed: TYPED.repeat(4), expected: THEIRS.repeat(4), of: 'computer' },
    })
    fireEvent.keyDown(screen.getByLabelText('Recovery sheet'), { key: 'Enter' })
    await settle()
    expect(bridge.calls.map((call) => call.args[2])).toEqual([false, false])
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Use this identity' }))
    await settle()
    expect(bridge.calls[2]).toEqual({ name: 'identityRecover', args: [words(24), null, true] })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('names the workspace when the words were held against it, and leaves out the second key when it names no single identity', async () => {
    await otherIdentityStep('workspace', null)
    expect(screen.getByRole('alert').textContent).toBe(
      'These words belong to a different identity from this workspace’s. One wrong word can do that, so check each one against the paper.',
    )
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.textContent).toContain('These words: ab12 cd34 ef56 ab78')
    expect(dialog.textContent).not.toContain('This workspace:')
    expect(dialog.textContent).not.toContain('This computer:')
    expect(screen.getByRole('button', { name: 'Use this identity' })).toBeTruthy()
  })

  it('shows the workspace’s key under its own label', async () => {
    await otherIdentityStep('workspace', THEIRS)
    expect(screen.getByRole('alertdialog').textContent).toContain('This workspace: 1a2b 3c4d 5e6f 7a8b')
  })

  it('goes back to its first state when the words are edited', async () => {
    await otherIdentityStep('computer', THEIRS)
    fireEvent.change(screen.getByLabelText('Recovery sheet'), { target: { value: words(23) } })
    expect(screen.queryByRole('button', { name: 'Use this identity' })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText(/These words:/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Bring back my identity' })).toBeTruthy()
  })

  it('asks for a passphrase after “Use this identity” and keeps the choice when it sends it', async () => {
    const { bridge } = await otherIdentityStep('computer', THEIRS)
    answerNext(bridge, 'identityRecover', { ok: false, reason: 'locked' })
    fireEvent.click(screen.getByRole('button', { name: 'Use this identity' }))
    await settle()
    fireEvent.change(screen.getByLabelText('Passphrase'), { target: { value: 'a long passphrase' } })
    fireEvent.change(screen.getByLabelText('Type it again'), { target: { value: 'a long passphrase' } })
    fireEvent.click(screen.getByRole('button', { name: 'Use this identity' }))
    await settle()
    expect(bridge.calls.map((call) => [call.args[1], call.args[2]])).toEqual([
      [null, false],
      [null, true],
      ['a long passphrase', true],
    ])
  })

  it('brings the identity back and says so', async () => {
    const bridge = installIdentityBridge(NONE_VIEW)
    const onClose = vi.fn()
    render(<RecoverDialog onClose={onClose} />)
    fireEvent.change(screen.getByLabelText('Recovery sheet'), { target: { value: words(24) } })
    fireEvent.click(screen.getByRole('button', { name: 'Bring back my identity' }))
    await settle()
    expect(bridge.calls[0]).toEqual({ name: 'identityRecover', args: [words(24), null, false] })
    expect(onClose).toHaveBeenCalledOnce()
    expect(currentToast()?.text).toBe('Your identity is back on this computer.')
  })

  it('asks for a passphrase where the computer has none yet, then sends it with the words', async () => {
    const bridge = installIdentityBridge({ ...NONE_VIEW, keyStore: 'passphrase' })
    answerNext(bridge, 'identityRecover', { ok: false, reason: 'locked' })
    render(<RecoverDialog onClose={() => {}} />)
    fireEvent.change(screen.getByLabelText('Recovery sheet'), { target: { value: words(24) } })
    fireEvent.click(screen.getByRole('button', { name: 'Bring back my identity' }))
    await settle()
    fireEvent.change(screen.getByLabelText('Passphrase'), { target: { value: 'a long passphrase' } })
    fireEvent.change(screen.getByLabelText('Type it again'), { target: { value: 'a long passphrase' } })
    fireEvent.click(screen.getByRole('button', { name: 'Bring back my identity' }))
    await settle()
    expect(bridge.calls.map((call) => call.args[1])).toEqual([null, 'a long passphrase'])
  })
})

describe('ApproveDeviceDialog', () => {
  it('names no computer, waits for all five words, sends them lower-cased, and names the computer approved in a toast', async () => {
    const bridge = installIdentityBridge(READY_VIEW)
    answerNext(bridge, 'identityApprove', { ok: true, name: 'Cai’s tablet' })
    const onClose = vi.fn()
    render(<ApproveDeviceDialog onClose={onClose} />)
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.textContent).toContain('Approve a computer')
    expect(dialog.textContent).toContain('Type the five words the other computer shows. Once approved, it can publish and share as you.')
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
    const approve = screen.getByRole('button', { name: 'Approve' })
    const field = screen.getByLabelText('Words on the other computer')
    fireEvent.change(field, { target: { value: 'Happy acid bike cave' } })
    expect(approve).toHaveProperty('disabled', true)
    fireEvent.keyDown(field, { key: 'Enter' })
    await settle()
    expect(bridge.calls).toEqual([])
    fireEvent.change(field, { target: { value: 'Happy acid bike cave dune' } })
    fireEvent.click(approve)
    await settle()
    expect(bridge.calls[0]).toEqual({ name: 'identityApprove', args: [['happy', 'acid', 'bike', 'cave', 'dune']] })
    expect(onClose).toHaveBeenCalledOnce()
    expect(currentToast()?.text).toBe('Approved Cai’s tablet')
  })

  it('says when no computer asks with the first word, counts down the tries, and says when the request ran out or the computer is already approved', async () => {
    const bridge = installIdentityBridge(READY_VIEW)
    const lines: Array<[object, string]> = [
      [
        { ok: false, reason: 'unknown-device' },
        'No computer is asking with those words. Check the first word, and that the other computer has this workspace open.',
      ],
      [{ ok: false, reason: 'wrong-words', triesLeft: 4 }, 'Those aren’t the words on that computer. 4 tries left.'],
      [{ ok: false, reason: 'wrong-words', triesLeft: 1 }, 'Those aren’t the words on that computer. 1 try left.'],
      [{ ok: false, reason: 'wrong-words', triesLeft: 0 }, 'This request ran out. Ask again from the other computer.'],
      [{ ok: false, reason: 'expired' }, 'This request ran out. Ask again from the other computer.'],
      [{ ok: false, reason: 'exists' }, 'That computer is already one of your devices.'],
      [{ ok: false, reason: 'sheet-unconfirmed' }, 'Check your recovery sheet before you approve another computer.'],
    ]
    for (const [answer] of lines) answerNext(bridge, 'identityApprove', answer)
    render(<ApproveDeviceDialog onClose={() => {}} />)
    fireEvent.change(screen.getByLabelText('Words on the other computer'), { target: { value: 'happy acid bike cave dune' } })
    const approve = screen.getByRole('button', { name: 'Approve' })
    for (const [, line] of lines) {
      fireEvent.click(approve)
      await settle()
      expect(screen.getByRole('alert').textContent).toBe(line)
    }
    expect(currentToast()).toBeNull()
  })
})
