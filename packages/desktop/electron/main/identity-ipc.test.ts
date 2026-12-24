import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { format } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { present } from '@aleph/shared'

// The channels of docs/plans/n1-identity.md, 4.5, on the fake `safeStorage`
// and temp folders: never the real key store or the app's data.

const registered = vi.hoisted(() => new Map<string, (event: unknown, ...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => registered.set(channel, fn), on: () => {} },
}))

import { setAppPage } from './app-page'
import { DEV_NAME, RELEASE_NAME, SERVER_NAME } from './channel'
import { deviceLabel, IDENTITY_CHANGED_CHANNEL, IDENTITY_TICK_MS, startIdentity, stopIdentity, type IdentityStart } from './identity-ipc'
import { FakeSafeStorage } from './identity/test-support'

const PAGE = 'file:///Applications/Aleph.app/Contents/Resources/app.asar/out/renderer/index.html'
const own = { senderFrame: { url: PAGE, parent: null } }
const DEVICE = 'ab'.repeat(32)
const PASSPHRASE = 'ana-test-passphrase'

const roots: string[] = []

beforeEach(() => {
  setAppPage(PAGE)
  registered.clear()
  // Only the interval is faked, so a test runs a tick when it chooses and none waits five real seconds.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
})

afterEach(() => {
  stopIdentity()
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const call = (channel: string, ...args: unknown[]): unknown => present(registered.get(channel))(own, ...args)

interface Rig {
  dataDir: string
  workspace: string
  safeStorage: FakeSafeStorage
  send: ReturnType<typeof vi.fn>
  start: (more?: Partial<IdentityStart>) => void
}

/** App data and a workspace folder in temp, the fake store and one window; `start` makes the app's call. */
function rig(appName: string, env: Record<string, string> = {}): Rig {
  const root = mkdtempSync(join(tmpdir(), 'aleph-identity-ipc-'))
  roots.push(root)
  const dataDir = join(root, 'app-data')
  const workspace = join(root, 'workspace')
  mkdirSync(dataDir)
  mkdirSync(workspace)
  const safeStorage = new FakeSafeStorage()
  const send = vi.fn()
  return {
    dataDir,
    workspace,
    safeStorage,
    send,
    start: (more = {}) => {
      startIdentity({
        dataDir,
        appName,
        env,
        safeStorage,
        windows: () => [{ webContents: { send } }],
        workspaceFolder: () => workspace,
        computerName: () => 'Ana’s Mac',
        platform: 'darwin',
        ...more,
      })
    },
  }
}

/** Runs the timer's callback and waits long enough for its tick to end. */
async function tickOnce(): Promise<void> {
  vi.advanceTimersByTime(IDENTITY_TICK_MS)
  await new Promise((resolve) => setTimeout(resolve, 150))
}

const OTHERS = [
  'identity:unlock',
  'identity:create',
  'identity:sheet',
  'identity:challenge',
  'identity:confirm-sheet',
  'identity:recover',
  'identity:ask',
  'identity:cancel-ask',
  'identity:approve',
  'identity:remove',
  'identity:rejoin',
  'identity:forget-key',
]
/** Each channel with arguments the guard accepts. */
const ARGUMENTS: Record<string, unknown[]> = {
  'identity:unlock': ['a passphrase'],
  'identity:create': [null],
  'identity:confirm-sheet': [['abandon']],
  'identity:recover': ['abandon', null, false],
  'identity:approve': [['abandon', 'ability', 'able', 'about', 'above']],
  'identity:remove': [DEVICE],
}

describe('identity off', () => {
  const OFF_RUNS: Array<[string, Record<string, string>]> = [
    [RELEASE_NAME, {}],
    [RELEASE_NAME, { ALEPH_IDENTITY: '1' }],
    [DEV_NAME, {}],
  ]

  for (const [name, env] of OFF_RUNS) {
    it(`${name} with ${JSON.stringify(env)} gives the fixed answers and makes nothing`, async () => {
      const r = rig(name, env)
      r.start()
      expect(await call('identity:state')).toEqual({ available: false })
      for (const channel of OTHERS) expect(await call(channel, ...(ARGUMENTS[channel] ?? []))).toEqual({ ok: false, reason: 'unavailable' })
      // Nothing in app data, no call to the system's key store, no timer.
      expect(readdirSync(r.dataDir)).toEqual([])
      expect(readdirSync(r.workspace)).toEqual([])
      expect(r.safeStorage.calls).toEqual([])
      expect(vi.getTimerCount()).toBe(0)
    })
  }

  it('registers all thirteen channels, so the bridge never rejects a missing one', () => {
    rig(RELEASE_NAME).start()
    expect([...registered.keys()].sort()).toEqual(['identity:state', ...OTHERS].sort())
  })
})

describe('identity on', () => {
  const ON_RUNS: Array<[string, Record<string, string>]> = [
    [SERVER_NAME, {}],
    [DEV_NAME, { ALEPH_IDENTITY: '1' }],
  ]

  for (const [name, env] of ON_RUNS) {
    it(`${name} reaches the service: set-up, the sheet and the view`, async () => {
      const r = rig(name, env)
      r.start()
      expect(await call('identity:state')).toMatchObject({ available: true, status: 'none', keyStore: 'system', workspaceOpen: true })
      const made = (await call('identity:create', null)) as { ok: boolean; words?: string[] }
      expect(made.ok).toBe(true)
      expect(made.words).toHaveLength(24)
      expect(await call('identity:sheet')).toMatchObject({ ok: true })
      expect(await call('identity:state')).toMatchObject({ available: true, status: 'ready', sheetConfirmed: false, holdsKey: true })
      // A computer that stands neither rejoins nor forgets its key: both reach the service and are refused there.
      expect(await call('identity:rejoin')).toEqual({ ok: false, reason: 'not-holder' })
      expect(await call('identity:forget-key')).toEqual({ ok: false, reason: 'not-holder' })
      expect(readdirSync(join(r.dataDir, 'identity')).sort()).toContain('state.json')
    })
  }

  it('chooses the key store once the app is ready, since safeStorage says no before it', async () => {
    const r = rig(DEV_NAME, { ALEPH_IDENTITY: '1' })
    r.safeStorage.available = false
    let ready: () => void = () => undefined
    r.start({ ready: new Promise<void>((resolve) => (ready = resolve)) })
    // The store comes up as the app becomes ready: the choice made now would have been a passphrase.
    r.safeStorage.available = true
    ready()
    expect(await call('identity:state')).toMatchObject({ available: true, status: 'none', keyStore: 'system' })
  })

  it('answers a wrong sheet word as a result', async () => {
    const r = rig(SERVER_NAME)
    r.start()
    await call('identity:create', null)
    const challenge = (await call('identity:challenge')) as { ok: boolean; ask?: number[] }
    expect(challenge.ok).toBe(true)
    expect(await call('identity:confirm-sheet', ['zoo', 'zoo', 'zoo'])).toMatchObject({ ok: false })
  })

  it('answers a wrong passphrase as a result, and no thrown message or log line holds it', async () => {
    const logged: string[] = []
    for (const level of ['error', 'warn', 'log', 'info'] as const)
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => logged.push(format(...args)))
    const r = rig(SERVER_NAME, { ALEPH_KEY_STORE: 'passphrase' })
    r.start()
    expect(await call('identity:create', PASSPHRASE)).toMatchObject({ ok: true })
    // A new run: the recorded passphrase store is locked until the passphrase is typed.
    stopIdentity()
    registered.clear()
    r.start()
    expect(await call('identity:state')).toMatchObject({ status: 'ready', locked: true, keyStore: 'passphrase' })
    const wrong = 'not-the-passphrase-at-all'
    expect(await call('identity:unlock', wrong)).toEqual({ ok: false, reason: 'wrong-passphrase' })
    expect(await call('identity:unlock', PASSPHRASE)).toEqual({ ok: true })
    expect(logged.filter((line) => line.includes(wrong) || line.includes(PASSPHRASE))).toEqual([])
  })

  it('refuses a malformed call before it runs, naming nothing that was typed', () => {
    rig(SERVER_NAME).start()
    const typed = 'typed-by-mistake'
    let message = ''
    try {
      call('identity:remove', typed)
    } catch (error) {
      message = error instanceof Error ? error.message : ''
    }
    expect(message).toMatch(/InvalidInput/)
    expect(message).not.toContain(typed)
  })

  it('answers an unexpected failure as off or unavailable, and logs its name alone', async () => {
    const logged: string[] = []
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => logged.push(format(...args)))
    const secret = 'secret-words-typed-here'
    const r = rig(SERVER_NAME)
    r.start({
      workspaceFolder: () => {
        throw new TypeError(`the folder of ${secret}`)
      },
    })
    expect(await call('identity:state')).toEqual({ available: false })
    expect(await call('identity:ask')).toEqual({ ok: false, reason: 'unavailable' })
    expect(logged.length).toBeGreaterThan(0)
    expect(logged.filter((line) => line.includes(secret))).toEqual([])
    expect(logged.join('\n')).toContain('TypeError')
  })

  it('answers as off when the service cannot be made, and logs the error name alone', async () => {
    const logged: string[] = []
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => logged.push(format(...args)))
    rig(SERVER_NAME).start({
      computerName: () => {
        throw new RangeError('private detail')
      },
    })
    expect(await call('identity:state')).toEqual({ available: false })
    expect(logged.join('\n')).toContain('RangeError')
    expect(logged.join('\n')).not.toContain('private detail')
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('the tick', () => {
  it('runs every 5 seconds, on a timer that does not hold the process', async () => {
    const real = globalThis.setInterval
    const made: Array<{ ms: unknown; timer: NodeJS.Timeout }> = []
    vi.spyOn(globalThis, 'setInterval').mockImplementation((...args: Parameters<typeof setInterval>) => {
      const timer = real(...args)
      made.push({ ms: args[1], timer })
      return timer
    })
    const r = rig(SERVER_NAME)
    r.start()
    await call('identity:state')
    expect(IDENTITY_TICK_MS).toBe(5000)
    expect(made).toHaveLength(1)
    expect(made[0]?.ms).toBe(IDENTITY_TICK_MS)
    expect(made[0]?.timer.hasRef()).toBe(false)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('tells the windows when the view changed, with no payload, and when it did not, nothing', async () => {
    const r = rig(SERVER_NAME)
    r.start()
    // The view the first call read is the one the timer has seen.
    expect(await call('identity:state')).toMatchObject({ status: 'none' })
    await tickOnce()
    expect(r.send).not.toHaveBeenCalled()
    await call('identity:create', null)
    await tickOnce()
    expect(r.send.mock.calls).toEqual([[IDENTITY_CHANGED_CHANNEL]])
    await tickOnce()
    expect(r.send).toHaveBeenCalledTimes(1)
  })

  it('stops with stopIdentity: the timer is cleared, nothing is sent, and the channels answer as off', async () => {
    const r = rig(SERVER_NAME)
    r.start()
    await call('identity:state')
    expect(vi.getTimerCount()).toBe(1)
    stopIdentity()
    expect(vi.getTimerCount()).toBe(0)
    await tickOnce()
    expect(r.send).not.toHaveBeenCalled()
    expect(await call('identity:state')).toEqual({ available: false })
    expect(await call('identity:ask')).toEqual({ ok: false, reason: 'unavailable' })
  })
})

describe('a device label', () => {
  it('is the computer’s name in the release channel, and carries the channel’s name outside it', () => {
    expect(deviceLabel('Ana’s Mac', RELEASE_NAME)).toBe('Ana’s Mac')
    expect(deviceLabel('Ana’s Mac', SERVER_NAME)).toBe('Ana’s Mac (Aleph Server)')
    expect(deviceLabel('Ana’s Mac', DEV_NAME)).toBe('Ana’s Mac (Aleph Dev)')
  })

  it('stays within a request’s 64 characters, and the channel stays when the computer’s name gives way', () => {
    const label = deviceLabel('x'.repeat(100), SERVER_NAME)
    expect(Array.from(label)).toHaveLength(64)
    expect(label.endsWith(' (Aleph Server)')).toBe(true)
    expect(Array.from(deviceLabel('y'.repeat(100), RELEASE_NAME))).toHaveLength(64)
  })
})
