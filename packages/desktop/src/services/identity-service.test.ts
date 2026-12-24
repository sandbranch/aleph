import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IdentityResult, IdentityView } from '@aleph/shared'

// The identity service in the window (docs/plans/n1-identity.md, 4.5): a store
// that takes the main process's word at the first read, at each
// `identity:changed` and after each call. The bridge is a fake that answers
// what the test sets; module state is fresh in each test.

const NONE: IdentityView = { available: true, status: 'none', keyStore: 'system', locked: false, workspaceOpen: true, folderIdentity: null, request: null }
const READY: IdentityView = {
  available: true,
  status: 'ready',
  keyStore: 'system',
  locked: false,
  person: 'a'.repeat(64),
  holdsKey: true,
  holders: 1,
  sheetConfirmed: false,
  canShare: false,
  devices: [],
}
const DEVICE = 'ab'.repeat(32)

interface Bridge {
  answer: IdentityView | Error
  changed: Array<() => void>
  calls: string[]
  result: IdentityResult<{ words: string[] }>
}

function installBridge(): Bridge {
  const bridge: Bridge = { answer: NONE, changed: [], calls: [], result: { ok: true, words: ['abandon', 'ability'] } }
  const note =
    <T>(name: string, answer: () => T) =>
    (): Promise<T> => {
      bridge.calls.push(name)
      return Promise.resolve(answer())
    }
  vi.stubGlobal('aleph', {
    identityState: () => {
      bridge.calls.push('identityState')
      return bridge.answer instanceof Error ? Promise.reject(bridge.answer) : Promise.resolve(bridge.answer)
    },
    identityUnlock: note('identityUnlock', () => ({ ok: true })),
    identityCreate: note('identityCreate', () => bridge.result),
    identitySheet: note('identitySheet', () => bridge.result),
    identityChallenge: note('identityChallenge', () => ({ ok: true, ask: [4, 11, 19] })),
    identityConfirmSheet: note('identityConfirmSheet', () => ({ ok: true })),
    identityRecover: note('identityRecover', () => ({ ok: true })),
    identityAsk: note('identityAsk', () => ({ ok: true })),
    identityCancelAsk: note('identityCancelAsk', () => ({ ok: true })),
    identityApprove: note('identityApprove', () => ({ ok: false, reason: 'wrong-words', triesLeft: 4 })),
    identityRemove: note('identityRemove', () => ({ ok: true })),
    onIdentityChanged: (callback: () => void) => {
      bridge.changed.push(callback)
      return () => {}
    },
  })
  return bridge
}

let bridge: Bridge
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

async function load(): Promise<typeof import('./identity-service.js')> {
  vi.resetModules()
  return import('./identity-service.js')
}

beforeEach(() => {
  bridge = installBridge()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the identity view', () => {
  it('is off until the first answer, then takes the main process’s word, and tells those who listen', async () => {
    const service = await load()
    expect(service.identityView()).toEqual({ available: false })
    const heard = vi.fn()
    service.subscribeIdentity(heard)
    await settle()
    expect(service.identityView()).toEqual(NONE)
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('stays off in a channel without identity, and tells no one', async () => {
    bridge.answer = { available: false }
    const service = await load()
    const heard = vi.fn()
    service.subscribeIdentity(heard)
    await settle()
    expect(service.identityView()).toEqual({ available: false })
    expect(heard).not.toHaveBeenCalled()
  })

  it('follows identity:changed: the store reads again and a changed view reaches the listener', async () => {
    const service = await load()
    const heard = vi.fn()
    service.subscribeIdentity(heard)
    await settle()
    bridge.answer = READY
    expect(bridge.changed).toHaveLength(1)
    bridge.changed[0]?.()
    await settle()
    expect(service.identityView()).toEqual(READY)
    expect(heard).toHaveBeenCalledTimes(2)
  })

  it('tells no one when the event brings the view it already had', async () => {
    const service = await load()
    const heard = vi.fn()
    service.subscribeIdentity(heard)
    await settle()
    bridge.changed[0]?.()
    await settle()
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('starts following once, however many listen, and stops telling one that left', async () => {
    const service = await load()
    const first = vi.fn()
    const second = vi.fn()
    const leave = service.subscribeIdentity(first)
    service.subscribeIdentity(second)
    await settle()
    expect(bridge.changed).toHaveLength(1)
    expect(bridge.calls.filter((call) => call === 'identityState')).toHaveLength(1)
    leave()
    bridge.answer = READY
    bridge.changed[0]?.()
    await settle()
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(2)
  })

  it('keeps the view it had when a read fails', async () => {
    const service = await load()
    service.subscribeIdentity(() => {})
    await settle()
    bridge.answer = new Error('the channel is gone')
    bridge.changed[0]?.()
    await settle()
    expect(service.identityView()).toEqual(NONE)
  })
})

describe('a call', () => {
  it('goes through the bridge, answers its result as it came, and then reads the view', async () => {
    const service = await load()
    service.subscribeIdentity(() => {})
    await settle()
    bridge.answer = READY
    expect(await service.approveDevice(['acid', 'abandon', 'ability', 'able', 'about'])).toEqual({ ok: false, reason: 'wrong-words', triesLeft: 4 })
    expect(bridge.calls.slice(-2)).toEqual(['identityApprove', 'identityState'])
    expect(service.identityView()).toEqual(READY)
  })

  it('reaches every channel: unlock, create, confirm, recover, ask, cancel, remove', async () => {
    const service = await load()
    await service.unlockIdentity('a passphrase')
    await service.createIdentity(null)
    await service.confirmSheet(['a', 'b', 'c'])
    await service.recoverIdentity('abandon ability', null, false)
    await service.askToJoin()
    await service.cancelAsking()
    await service.removeDevice(DEVICE)
    const calls = bridge.calls.filter((call) => call !== 'identityState')
    expect(calls).toEqual(['identityUnlock', 'identityCreate', 'identityConfirmSheet', 'identityRecover', 'identityAsk', 'identityCancelAsk', 'identityRemove'])
  })

  it('hands the sheet’s words to the caller and keeps none of them', async () => {
    const service = await load()
    service.subscribeIdentity(() => {})
    await settle()
    const made = await service.createIdentity(null)
    const sheet = await service.identitySheetWords()
    expect(made).toEqual({ ok: true, words: ['abandon', 'ability'] })
    expect(sheet).toEqual({ ok: true, words: ['abandon', 'ability'] })
    expect(JSON.stringify(service.identityView())).not.toContain('abandon')
    // Reading the sheet or the challenge asks nothing of the view.
    const before = bridge.calls.length
    await service.sheetChallenge()
    expect(bridge.calls.slice(before)).toEqual(['identityChallenge'])
  })
})
