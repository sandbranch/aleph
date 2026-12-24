import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { DeviceHolder, DeviceRecord, DeviceRemoval, DeviceStatement } from '@aleph/shared'
import { passphraseStore, type KeyStore } from './key-store'
import {
  openSealed,
  readKeystore,
  readKnown,
  readState,
  removeSealed,
  UNREADABLE,
  writeKeystore,
  writeKnown,
  writeSealed,
  writeState,
  type IdentityState,
} from './store'

// Invented, public values: the files' shapes are what is tested here, and
// signatures are checked where the service uses them.
const ANA = 'a'.repeat(64)
const LAPTOP = 'b'.repeat(64)
const statement: DeviceStatement = { v: 1, purpose: 'device', issuer: ANA, subject: LAPTOP, issued_at: '2026-12-23T10:15:00Z', sig: 'c'.repeat(128) }
const state: IdentityState = { v: 1, person: ANA, device: LAPTOP, statement, sheetConfirmed: false, earlier: [] }
const record: DeviceRecord = { v: 1, statement, name: 'Ana’s laptop', platform: 'mac', seal: null }
const removal: DeviceRemoval = { ...statement, purpose: 'device-removal' }
const holder: DeviceHolder = { ...statement, purpose: 'device-holder' }
const SEED = new Uint8Array(createHash('sha256').update('ana person seed, a test value').digest())

const made: string[] = []
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function appData(): string {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-identity-store-'))
  made.push(dir)
  return join(dir, 'identity')
}

async function passphrase(): Promise<KeyStore> {
  const store = passphraseStore(null)
  expect(await store.unlock('ana-test-passphrase')).toEqual({ ok: true })
  return store
}

/** Set-up's writes in their order, stopping before `state.json`. */
async function setUpUntilState(dir: string, store: KeyStore): Promise<void> {
  const keystore = store.record()
  if (keystore === null) throw new Error('no record')
  writeKeystore(dir, keystore)
  expect(await writeSealed(dir, 'device', store, SEED)).toEqual({ ok: true })
  expect(await writeSealed(dir, 'person', store, SEED)).toEqual({ ok: true })
  writeKnown(dir, { v: 1, devices: [record], removals: [], holders: [] })
}

describe('the files in app data', () => {
  it('a folder with nothing in it, or no folder, is no identity', () => {
    const dir = appData()
    expect(readState(dir)).toBeNull()
    expect(readKeystore(dir)).toBeNull()
    expect(readKnown(dir)).toEqual({ v: 1, devices: [], removals: [], holders: [] })
  })

  it('a crash before state.json reads as no identity, and the next set-up writes over the leftovers', async () => {
    const dir = appData()
    await setUpUntilState(dir, await passphrase())
    // A crash in the middle of writing state.json leaves its staged file.
    writeFileSync(join(dir, 'state.json.writing'), '{ "v": 1, "per')
    expect(readState(dir)).toBeNull()

    const second = await passphrase()
    await setUpUntilState(dir, second)
    writeState(dir, state)
    expect(readState(dir)).toEqual(state)
    expect(readKeystore(dir)).toEqual(second.record())
    const opened = await openSealed(dir, 'person', second)
    expect(opened.ok).toBe(true)
    if (opened.ok) opened.secret.wipe()
    expect(readdirSync(dir).sort()).toEqual(['device.sealed', 'keystore.json', 'known.json', 'person.sealed', 'state.json'])
  })

  it('reads back what it wrote', () => {
    const dir = appData()
    writeState(dir, { ...state, sheetConfirmed: true })
    expect(readState(dir)).toEqual({ ...state, sheetConfirmed: true })
    writeKnown(dir, { v: 1, devices: [record], removals: [removal], holders: [holder] })
    expect(readKnown(dir)).toEqual({ v: 1, devices: [record], removals: [removal], holders: [holder] })
  })

  it('reads the earlier keys of a state, none where the field is absent, and a list of anything but keys as unreadable', () => {
    const dir = appData()
    writeState(dir, { ...state, earlier: [ANA] })
    expect(readState(dir)).toEqual({ ...state, earlier: [ANA] })
    const { earlier: _left, ...withoutEarlier } = state
    writeFileSync(join(dir, 'state.json'), JSON.stringify(withoutEarlier))
    expect(readState(dir)).toEqual(state)
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ ...state, earlier: ['not a key'] }))
    expect(readState(dir)).toBe(UNREADABLE)
  })

  it('a damaged state.json or keystore.json reads as unreadable, never as no identity', () => {
    const dir = appData()
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'state.json'), '{ "v": 1, "person": ')
    writeFileSync(join(dir, 'keystore.json'), JSON.stringify({ v: 1, kind: 'system', api: 'other' }))
    expect(readState(dir)).toBe(UNREADABLE)
    expect(readKeystore(dir)).toBe(UNREADABLE)
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ ...state, statement: { ...statement, purpose: 'device-removal' } }))
    expect(readState(dir)).toBe(UNREADABLE)
  })

  it('known.json keeps the entries of its shape and leaves out the rest; a damaged one reads as empty', () => {
    const dir = appData()
    mkdirSync(dir, { recursive: true })
    const planted = { v: 1, devices: [record, { v: 1, name: 'no statement' }, 'text'], removals: [removal, statement], holders: [holder, removal] }
    writeFileSync(join(dir, 'known.json'), JSON.stringify(planted))
    expect(readKnown(dir)).toEqual({ v: 1, devices: [record], removals: [removal], holders: [holder] })
    writeFileSync(join(dir, 'known.json'), '[')
    expect(readKnown(dir)).toEqual({ v: 1, devices: [], removals: [], holders: [] })
  })

  it('removes a sealed file, and a second removal is quiet', async () => {
    const dir = appData()
    const store = await passphrase()
    expect(await writeSealed(dir, 'request', store, SEED)).toEqual({ ok: true })
    removeSealed(dir, 'request')
    removeSealed(dir, 'request')
    expect(existsSync(join(dir, 'request.sealed'))).toBe(false)
    expect(await openSealed(dir, 'request', store)).toEqual({ ok: false, reason: 'missing' })
  })

  it('a locked store writes no sealed file', async () => {
    const dir = appData()
    const keystore = (await passphrase()).record()
    if (keystore?.kind !== 'passphrase') throw new Error('no record')
    expect(await writeSealed(dir, 'device', passphraseStore(keystore), SEED)).toEqual({ ok: false, reason: 'locked' })
    expect(existsSync(join(dir, 'device.sealed'))).toBe(false)
  })
})

describe.skipIf(process.platform === 'win32')('file modes (POSIX)', () => {
  const mode = (path: string): number => statSync(path).mode & 0o777

  it('the folder is 0700 and every file 0600, even over files and folders made wider before', async () => {
    const dir = appData()
    mkdirSync(dir, { recursive: true, mode: 0o755 })
    chmodSync(dir, 0o755)
    writeFileSync(join(dir, 'state.json'), '{}', { mode: 0o644 })
    writeFileSync(join(dir, 'known.json.writing'), '{}', { mode: 0o644 })

    await setUpUntilState(dir, await passphrase())
    writeState(dir, state)

    expect(mode(dir)).toBe(0o700)
    for (const name of readdirSync(dir)) expect([name, mode(join(dir, name))]).toEqual([name, 0o600])
    expect(readFileSync(join(dir, 'state.json'), 'utf8')).toContain(LAPTOP)
  })
})
