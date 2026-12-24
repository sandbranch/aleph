import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { IdentityView } from '@aleph/shared'
import { identityCalls } from '../../hooks/useIdentity.js'
import {
  BEA_LAPTOP,
  NONE_VIEW,
  READY_VIEW,
  THIS_DESKTOP,
  answerNext,
  installIdentityBridge,
  type FakeIdentityBridge,
} from '../../../test-support/identity-bridge.js'
import { IdentitySection } from './IdentitySection.js'

// Settings › Identity, one test a state of docs/plans/n1-identity.md, 4.6, on
// a fake bridge: what each state shows, and which call each press makes.

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** The page drawn over the view the main process answers. */
async function page(view: IdentityView): Promise<FakeIdentityBridge> {
  const bridge = installIdentityBridge(view)
  await act(async () => {
    await identityCalls.refresh()
  })
  render(<IdentitySection />)
  return bridge
}

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
const called = (bridge: FakeIdentityBridge) => bridge.calls.map((call) => call.name)

describe('Settings › Identity', () => {
  it('draws nothing while identity is off', async () => {
    await page({ available: false })
    expect(document.body.textContent).toBe('')
  })

  it('with no identity, says what one is, and offers to set one up or bring one back', async () => {
    const bridge = await page(NONE_VIEW)
    expect(screen.getByText(/Your identity is a key that signs what you publish and share/)).toBeTruthy()
    const setUp = screen.getByRole('button', { name: 'Set up identity' })
    expect(setUp.className).toMatch(/btn--primary/)
    expect(screen.getByRole('button', { name: 'Use a recovery sheet' })).toBeTruthy()
    answerNext(bridge, 'identityCreate', { ok: true, words: Array.from({ length: 24 }, () => 'abandon') })
    fireEvent.click(setUp)
    await settle()
    expect(called(bridge)).toEqual(['identityCreate'])
    expect(screen.getByRole('alertdialog').textContent).toContain('Your recovery sheet')
  })

  it('where two identities compete in the workspace, names no computer and still offers to ask for approval', async () => {
    await page({ ...NONE_VIEW, folderIdentity: { person: null, madeOn: null } })
    expect(screen.getByText('This workspace already has an identity.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ask to approve this computer' }).className).toMatch(/btn--primary/)
    expect(screen.getByRole('button', { name: 'Start a new identity' })).toBeTruthy()
  })

  it('where the workspace has an identity, offers to ask for approval, and asks before starting a new one', async () => {
    const bridge = await page({ ...NONE_VIEW, folderIdentity: { person: READY_VIEW.person, madeOn: 'Ana’s desktop' } })
    expect(screen.getByText('This workspace already has an identity, made on Ana’s desktop.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ask to approve this computer' }).className).toMatch(/btn--primary/)
    expect(screen.getByRole('button', { name: 'Use a recovery sheet' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Start a new identity' }))
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.textContent).toContain('Start a new identity?')
    expect(dialog.textContent).toContain('A new identity is a different person to everyone you share with.')
    expect(called(bridge)).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Ask to approve this computer' }))
    await settle()
    expect(called(bridge)).toEqual(['identityAsk'])
  })

  it('while waiting, shows the five words, where to type them, when the request ends, and Cancel request', async () => {
    const bridge = await page({
      ...NONE_VIEW,
      request: { words: ['happy', 'acid', 'bike', 'cave', 'dune'], expiresAt: '2026-12-23T10:30:00Z', expired: false },
    })
    expect(screen.getByText('happy acid bike cave dune')).toBeTruthy()
    expect(
      screen.getByText('Waiting for approval. On a computer that holds your key, open Settings › Identity, choose Approve a computer, and type these words.'),
    ).toBeTruthy()
    expect(screen.getByText(/^The request lasts 30 minutes, until \d\d:\d\d\.$/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }))
    await settle()
    expect(called(bridge)).toEqual(['identityCancelAsk'])
  })

  it('when the request ran out, says so and offers to ask again', async () => {
    const bridge = await page({ ...NONE_VIEW, request: { words: ['acid', 'bike', 'cave', 'dune'], expiresAt: '2026-12-23T10:30:00Z', expired: true } })
    expect(screen.getByText('The request ran out.')).toBeTruthy()
    expect(screen.queryByText('acid bike cave dune')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Ask again' }))
    await settle()
    expect(called(bridge)).toEqual(['identityAsk'])
  })

  it('ready, shows the key in fours, the sheet, this computer first, and Approve a computer under the devices', async () => {
    const bridge = await page(READY_VIEW)
    expect(screen.getByRole('region', { name: 'You' }).textContent).toContain('a1b2 c3d4 e5f6 a7b8')
    const devices = screen.getByRole('region', { name: 'Your devices' })
    const text = devices.textContent
    expect(text.indexOf('Ana’s desktop')).toBeLessThan(text.indexOf('Bea’s laptop'))
    expect(text).toContain('This computer · Holds your key · Mac')
    expect(text).toContain('Bea’s laptop')
    expect(text).not.toContain('Holds your key · Linux')
    expect(text).toContain('Key bea10000')
    // Two rows, and no row for a request: none is listed.
    expect(devices.querySelectorAll('.settings-item')).toHaveLength(2)
    fireEvent.click(within(devices).getByRole('button', { name: 'Approve a computer…' }))
    expect(screen.getByRole('alertdialog').textContent).toContain('Type the five words the other computer shows.')
    expect(called(bridge)).toEqual([])
    // This computer's row has no Remove; another's has.
    expect(within(devices).queryByRole('button', { name: 'Remove Ana’s desktop' })).toBeNull()
    expect(within(devices).getByRole('button', { name: 'Remove Bea’s laptop' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Show the sheet' })).toBeTruthy()
    // Two holders: no note under "You".
    expect(screen.queryByText(/Your key is on this computer alone/)).toBeNull()
  })

  it('with the sheet unchecked, its row carries the warning icon, the note and Check the sheet', async () => {
    const bridge = await page({ ...READY_VIEW, sheetConfirmed: false, canShare: false })
    const row = screen.getByText(/Before you share anything, check that you can read your recovery sheet\./).closest('.settings-item')
    expect(row?.classList.contains('is-warning')).toBe(true)
    expect(row?.querySelector('.settings-item-warning-icon')).not.toBeNull()
    answerNext(bridge, 'identitySheet', { ok: true, words: Array.from({ length: 24 }, () => 'zoo') })
    fireEvent.click(screen.getByRole('button', { name: 'Check the sheet' }))
    await settle()
    expect(called(bridge)).toEqual(['identitySheet'])
    expect(screen.getByRole('alertdialog').textContent).toContain('Your recovery sheet')
  })

  it('without the key here, offers to keep it here too, and has no Approve or Remove', async () => {
    await page({ ...READY_VIEW, holdsKey: false })
    expect(screen.getByText('Your key isn’t on this computer. To approve or remove devices from here, type your recovery sheet.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Approve/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Keep my key here too' }))
    expect(screen.getByRole('alertdialog').textContent).toContain('Use your recovery sheet')
  })

  it('names a key this computer held before its recovery for what it is, and its Remove says what removing it does', async () => {
    const earlier = { ...BEA_LAPTOP, name: 'Ana’s desktop', platform: 'mac' as const, earlier: true }
    const bridge = await page({ ...READY_VIEW, devices: [THIS_DESKTOP, earlier] })
    const devices = screen.getByRole('region', { name: 'Your devices' })
    expect(devices.textContent).toContain('This computer’s key before its recovery, or the computer its data was copied from · Mac')
    fireEvent.click(within(devices).getByRole('button', { name: 'Remove Ana’s desktop' }))
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.textContent).toContain('Remove Ana’s desktop?')
    expect(dialog.textContent).toContain(
      'This is the key this computer used before its recovery, or the key of the computer its data was copied from. A computer still using it will stop publishing and sharing as you, and what it signs is refused. To bring that computer back later, approve it again.',
    )
    expect(called(bridge)).toEqual([])
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await settle()
    expect(called(bridge)).toEqual(['identityRemove'])
  })

  it('says in a row whether its computer holds the key, and Remove says what it can’t do to one that does', async () => {
    const bridge = await page({ ...READY_VIEW, devices: [THIS_DESKTOP, { ...BEA_LAPTOP, holdsKey: true }] })
    const devices = screen.getByRole('region', { name: 'Your devices' })
    expect(devices.textContent).toContain('Holds your key · Linux')
    fireEvent.click(within(devices).getByRole('button', { name: 'Remove Bea’s laptop' }))
    expect(screen.getByRole('alertdialog').textContent).toContain(
      'Bea’s laptop holds your key. Once removed, what it signs with its own key is refused, but Aleph can’t take your key back from it. If you still have that computer, open Aleph on it and choose Forget my key here. If someone else has it and can get into it, they can still act as you.',
    )
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }))
    await settle()
    expect(called(bridge)).toEqual(['identityRemove'])
  })

  it('Remove on a computer without the key says what removing does', async () => {
    await page(READY_VIEW)
    fireEvent.click(screen.getByRole('button', { name: 'Remove Bea’s laptop' }))
    expect(screen.getByRole('alertdialog').textContent).toContain(
      'It can no longer publish or share as you, and what it signs is refused. To bring it back later, approve it again.',
    )
  })

  it('an earlier key that holds the key carries both in its line, and its Remove says both', async () => {
    const earlier = { ...BEA_LAPTOP, name: 'Ana’s desktop', platform: 'mac' as const, earlier: true, holdsKey: true }
    await page({ ...READY_VIEW, devices: [THIS_DESKTOP, earlier] })
    const devices = screen.getByRole('region', { name: 'Your devices' })
    expect(devices.textContent).toContain('This computer’s key before its recovery, or the computer its data was copied from · Holds your key · Mac')
    fireEvent.click(within(devices).getByRole('button', { name: 'Remove Ana’s desktop' }))
    expect(screen.getByRole('alertdialog').textContent).toContain(
      'This is the key this computer used before its recovery, or the key of the computer its data was copied from. A computer still using it will stop publishing and sharing as you, and what it signs is refused. If that computer holds your key, Aleph can’t take the key back from it. To bring that computer back later, approve it again.',
    )
  })

  it('on the one computer that holds the key, says so calmly under "You"', async () => {
    await page({ ...READY_VIEW, holders: 1 })
    expect(screen.getByText('Your key is on this computer alone. If you lose it, you’ll need your recovery sheet.')).toBeTruthy()
  })

  it('locked by a passphrase, opens the passphrase dialog before the approve dialog', async () => {
    const bridge = await page({ ...READY_VIEW, keyStore: 'passphrase', locked: true })
    fireEvent.click(screen.getByRole('button', { name: 'Approve a computer…' }))
    expect(screen.getByRole('alertdialog').textContent).toContain('Unlock your key')
    fireEvent.change(screen.getByLabelText('Passphrase'), { target: { value: 'a long passphrase' } })
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }))
    await settle()
    expect(screen.getByRole('alertdialog').textContent).toContain('Approve a computer')
    expect(called(bridge)).toEqual(['identityUnlock'])
  })

  it('locked by a passphrase, shows the devices, and an action opens the passphrase dialog first', async () => {
    const bridge = await page({ ...READY_VIEW, keyStore: 'passphrase', locked: true })
    expect(screen.getByText('Bea’s laptop')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Bea’s laptop' }))
    expect(screen.getByRole('alertdialog').textContent).toContain('Unlock your key')
    fireEvent.change(screen.getByLabelText('Passphrase'), { target: { value: 'a long passphrase' } })
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }))
    await settle()
    expect(screen.getByRole('alertdialog').textContent).toContain('Remove Bea’s laptop?')
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await settle()
    expect(bridge.calls.map((call) => [call.name, ...call.args])).toEqual([
      ['identityUnlock', 'a long passphrase'],
      ['identityRemove', BEA_LAPTOP.device],
    ])
  })

  it('locked with no identity, unlocks before it asks to join', async () => {
    const bridge = await page({ ...NONE_VIEW, keyStore: 'passphrase', locked: true, folderIdentity: { person: READY_VIEW.person, madeOn: 'Ana’s desktop' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask to approve this computer' }))
    expect(called(bridge)).toEqual([])
    fireEvent.change(screen.getByLabelText('Passphrase'), { target: { value: 'a long passphrase' } })
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }))
    await settle()
    expect(called(bridge)).toEqual(['identityUnlock', 'identityAsk'])
  })

  it('with no passphrase chosen yet, asks for one when the request needs it', async () => {
    const bridge = await page({ ...NONE_VIEW, keyStore: 'passphrase', folderIdentity: { person: READY_VIEW.person, madeOn: 'Ana’s desktop' } })
    answerNext(bridge, 'identityAsk', { ok: false, reason: 'locked' })
    fireEvent.click(screen.getByRole('button', { name: 'Ask to approve this computer' }))
    await settle()
    expect(screen.getByRole('alertdialog').textContent).toContain('Choose a passphrase')
    fireEvent.change(screen.getByLabelText('Passphrase'), { target: { value: 'a long passphrase' } })
    fireEvent.change(screen.getByLabelText('Type it again'), { target: { value: 'a long passphrase' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await settle()
    expect(called(bridge)).toEqual(['identityAsk', 'identityUnlock', 'identityAsk'])
  })

  it('removed without the key, says so once and offers to ask again', async () => {
    const bridge = await page({ ...READY_VIEW, status: 'removed', canShare: false, holdsKey: false })
    expect(screen.getByText(/^This computer was removed from your devices\./)).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Your devices' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Approve/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Ask again' }))
    await settle()
    expect(called(bridge)).toEqual(['identityAsk'])
  })

  it('removed with the key still here, says so and offers to forget it or use this computer again, and never to ask again', async () => {
    const bridge = await page({ ...READY_VIEW, status: 'removed', canShare: false })
    expect(
      screen.getByText(
        'Another computer that holds your key removed this one, so what this computer signs no longer counts. Your key is still here. If you removed it yourself, you can forget your key here. If you didn’t, someone else has your key, and Aleph can’t take it back from them.',
      ),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Ask again' })).toBeNull()
    const forget = screen.getByRole('button', { name: 'Forget my key here…' })
    const again = screen.getByRole('button', { name: 'Use this computer again' })
    for (const button of [forget, again]) expect(button.className).not.toMatch(/btn--primary/)
    expect(forget.compareDocumentPosition(again) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(again)
    await settle()
    expect(called(bridge)).toEqual(['identityRejoin'])
  })

  it('asks before it forgets the key, and forgets it only on Forget key', async () => {
    const bridge = await page({ ...READY_VIEW, status: 'removed', canShare: false })
    fireEvent.click(screen.getByRole('button', { name: 'Forget my key here…' }))
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.textContent).toContain('Forget your key on this computer?')
    expect(dialog.textContent).toContain(
      'Aleph deletes its copy of your key from this computer. Your recovery sheet and the other computers that hold your key keep theirs. To use this computer again afterwards, ask for approval from one of them, or type your recovery sheet.',
    )
    expect(called(bridge)).toEqual([])
    fireEvent.click(within(dialog).getByRole('button', { name: 'Forget key' }))
    await settle()
    expect(called(bridge)).toEqual(['identityForgetKey'])
  })

  it('with keys it can’t read, offers to try again and to use the recovery sheet, and Try again asks for the state', async () => {
    const bridge = await page({ available: true, status: 'unreadable', keyStore: 'system' })
    expect(
      screen.getByText(
        'Aleph can’t read the keys on this computer. If the system’s key store was locked or refused Aleph, try again. If it still can’t, your recovery sheet brings them back.',
      ),
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Use a recovery sheet' }).className).toMatch(/btn--primary/)
    expect(screen.getByRole('button', { name: 'Try again' }).className).not.toMatch(/btn--primary/)
    bridge.view = READY_VIEW
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await settle()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(screen.getByText('Checked. Show it again to print a new copy.')).toBeTruthy()
    bridge.view = { available: true, status: 'unreadable', keyStore: 'system' }
    await act(async () => {
      await identityCalls.refresh()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Use a recovery sheet' }))
    expect(screen.getByRole('alertdialog').textContent).toContain('Use your recovery sheet')
  })

  it('with no identity and a workspace that holds none, draws no empty actions strip', async () => {
    await page(NONE_VIEW)
    expect(document.querySelector('.settings-group-actions')).toBeNull()
  })

  it('with the key store not answering, says so and tries again', async () => {
    const bridge = await page({ available: true, status: 'unavailable', keyStore: 'system' })
    expect(screen.getByText('The system’s key store isn’t answering.')).toBeTruthy()
    bridge.view = NONE_VIEW
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await settle()
    expect(screen.getByRole('button', { name: 'Set up identity' })).toBeTruthy()
  })

  it('has no control that copies anything', async () => {
    await page({ ...READY_VIEW, sheetConfirmed: false })
    expect(screen.queryByRole('button', { name: /copy/i })).toBeNull()
  })
})
