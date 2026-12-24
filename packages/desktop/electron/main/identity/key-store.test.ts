import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chooseStore, keystoreRecordOf, passphraseStore, systemStore, type KeyStore } from './key-store'
import { openSealed, readKeystore, writeKeystore, writeSealed } from './store'
import { FakeSafeStorage } from './test-support'

// Fixed test values: hashes of fixed texts, never a real key.
const SEED = new Uint8Array(createHash('sha256').update('ana device seed, a test value').digest())
const SEED_HEX = Buffer.from(SEED).toString('hex')
const PASSPHRASE = 'bea-test-passphrase'

const made: string[] = []
const fakes: FakeSafeStorage[] = []
afterEach(() => {
  vi.restoreAllMocks()
  // setUsePlainTextEncryption is never called, by any test (D11).
  for (const fake of fakes.splice(0)) expect(fake.plainTextCalls).toBe(0)
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-key-store-'))
  made.push(dir)
  return dir
}

function fake(set: Partial<Pick<FakeSafeStorage, 'available' | 'asyncAvailable' | 'backend' | 'reEncrypt'>> = {}): FakeSafeStorage {
  const safeStorage = Object.assign(new FakeSafeStorage(), set)
  fakes.push(safeStorage)
  return safeStorage
}

async function sealOk(store: KeyStore, bytes: Uint8Array): Promise<unknown> {
  const sealed = await store.seal(bytes)
  if (!sealed.ok) throw new Error(`seal refused: ${sealed.reason}`)
  return sealed.sealed
}

async function openedHex(store: KeyStore, sealed: unknown): Promise<string> {
  const opened = await store.open(sealed)
  if (!opened.ok) throw new Error(`open refused: ${opened.reason}`)
  const hex = opened.secret.use((bytes) => Buffer.from(bytes).toString('hex'))
  opened.secret.wipe()
  return hex
}

async function unlocked(): Promise<KeyStore> {
  const store = passphraseStore(null)
  expect(await store.unlock(PASSPHRASE)).toEqual({ ok: true })
  return store
}

describe('choosing the store at set-up', () => {
  it('takes the system store when it is available, through the asynchronous pair when that answers', async () => {
    const safeStorage = fake()
    const store = await chooseStore({ recorded: null, safeStorage, platform: 'darwin', env: {} })
    expect(store.kind).toBe('system')
    expect(store.record()).toEqual({ v: 1, kind: 'system', api: 'async' })
    expect(await openedHex(store, await sealOk(store, SEED))).toBe(SEED_HEX)
    expect(safeStorage.calls).toEqual(['encryptStringAsync', 'decryptStringAsync'])
  })

  it('takes the synchronous pair when the asynchronous one does not answer, and keeps it once recorded', async () => {
    const safeStorage = fake({ asyncAvailable: false })
    const store = await chooseStore({ recorded: null, safeStorage, platform: 'win32', env: {} })
    expect(store.record()).toEqual({ v: 1, kind: 'system', api: 'sync' })
    const sealed = await sealOk(store, SEED)
    safeStorage.asyncAvailable = true
    const reopened = await chooseStore({ recorded: store.record(), safeStorage, platform: 'win32', env: {} })
    expect(await openedHex(reopened, sealed)).toBe(SEED_HEX)
    expect(safeStorage.calls).toEqual(['encryptString', 'decryptString'])
  })

  it('no usable system store at set-up: asks for a passphrase', async () => {
    const store = await chooseStore({ recorded: null, safeStorage: fake({ available: false }), platform: 'darwin', env: {} })
    expect(store.kind).toBe('passphrase')
    expect(store.locked()).toBe(true)
    expect(store.record()).toBeNull()
  })

  it.each(['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'] as const)('on Linux, %s counts as a system store', async (backend) => {
    const store = await chooseStore({ recorded: null, safeStorage: fake({ backend }), platform: 'linux', env: {} })
    expect(store.kind).toBe('system')
  })

  it.each(['basic_text', 'unknown'] as const)('on Linux, %s does not, and the passphrase is asked for', async (backend) => {
    const store = await chooseStore({ recorded: null, safeStorage: fake({ backend }), platform: 'linux', env: {} })
    expect(store.kind).toBe('passphrase')
  })

  it('reads the Linux backend on Linux alone', async () => {
    const store = await chooseStore({ recorded: null, safeStorage: fake({ backend: 'unknown' }), platform: 'darwin', env: {} })
    expect(store.kind).toBe('system')
  })

  it('ALEPH_KEY_STORE=passphrase forces the passphrase store', async () => {
    const store = await chooseStore({ recorded: null, safeStorage: fake(), platform: 'darwin', env: { ALEPH_KEY_STORE: 'passphrase' } })
    expect(store.kind).toBe('passphrase')
  })
})

describe('the failure table (section 4.3)', () => {
  it('keystore.json says system and the store is not answering now: unavailable, nothing written, no fallback, and a later try works', async () => {
    const dir = folder()
    const safeStorage = fake()
    const first = await chooseStore({ recorded: null, safeStorage, platform: 'darwin', env: {} })
    const record = first.record()
    if (record === null) throw new Error('no record')
    writeKeystore(dir, record)
    expect(await writeSealed(dir, 'device', first, SEED)).toEqual({ ok: true })
    const before = readFileSync(join(dir, 'device.sealed'), 'utf8')

    safeStorage.available = false
    const recorded = readKeystore(dir)
    expect(recorded).toEqual({ v: 1, kind: 'system', api: 'async' })
    const store = await chooseStore({ recorded: recorded === 'unreadable' ? null : recorded, safeStorage, platform: 'darwin', env: {} })
    expect(store.kind).toBe('system')
    expect(await store.available()).toBe(false)
    expect(await openSealed(dir, 'device', store)).toEqual({ ok: false, reason: 'unavailable' })
    expect(await writeSealed(dir, 'person', store, SEED)).toEqual({ ok: false, reason: 'unavailable' })
    expect(existsSync(join(dir, 'person.sealed'))).toBe(false)
    expect(readFileSync(join(dir, 'device.sealed'), 'utf8')).toBe(before)

    // "Try again" asks the store again.
    safeStorage.available = true
    expect(await store.available()).toBe(true)
    const opened = await openSealed(dir, 'device', store)
    expect(opened.ok).toBe(true)
    if (opened.ok) opened.secret.wipe()
  })

  it('a sealed file that will not open: another computer’s store, damage, or the other store’s format all answer unreadable', async () => {
    const mine = systemStore(fake(), { api: 'async', platform: 'darwin' })
    const other = systemStore(fake(), { api: 'async', platform: 'darwin' })
    const sealed = await sealOk(other, SEED)
    expect(await mine.open(sealed)).toEqual({ ok: false, reason: 'unreadable' })
    expect(await mine.open({ v: 1, data: 'not a sealed value' })).toEqual({ ok: false, reason: 'unreadable' })
    expect(await mine.open({ v: 2, data: '' })).toEqual({ ok: false, reason: 'unreadable' })
    expect(await mine.open(null)).toEqual({ ok: false, reason: 'unreadable' })
    const fromPassphrase = await sealOk(await unlocked(), SEED)
    expect(await mine.open(fromPassphrase)).toEqual({ ok: false, reason: 'unreadable' })
    expect(await (await unlocked()).open(sealed)).toEqual({ ok: false, reason: 'unreadable' })
  })

  it('a damaged sealed file on disk answers unreadable through the store', async () => {
    const dir = folder()
    writeFileSync(join(dir, 'device.sealed'), '{ "v": 1, "data": ')
    const store = systemStore(fake(), { api: 'sync', platform: 'darwin' })
    expect(await openSealed(dir, 'device', store)).toEqual({ ok: false, reason: 'unreadable' })
    expect(await openSealed(dir, 'person', store)).toEqual({ ok: false, reason: 'missing' })
  })

  it('a wrong passphrase answers wrong-passphrase, with no count and no lock-out', async () => {
    const first = await unlocked()
    const record = first.record()
    if (record?.kind !== 'passphrase') throw new Error('no record')
    const sealed = await sealOk(first, SEED)

    const store = passphraseStore(record)
    expect(store.locked()).toBe(true)
    expect(await store.open(sealed)).toEqual({ ok: false, reason: 'locked' })
    expect(await store.seal(SEED)).toEqual({ ok: false, reason: 'locked' })
    for (let i = 0; i < 3; i += 1) expect(await store.unlock('not-the-passphrase')).toEqual({ ok: false, reason: 'wrong-passphrase' })
    expect(store.locked()).toBe(true)
    expect(await store.unlock(PASSPHRASE)).toEqual({ ok: true })
    expect(store.locked()).toBe(false)
    expect(await openedHex(store, sealed)).toBe(SEED_HEX)
  })

  it('the check tells a wrong passphrase apart from a damaged sealed file', async () => {
    const store = await unlocked()
    const sealed = (await sealOk(store, SEED)) as { v: 1; nonce: string; data: string }
    const last = sealed.data.endsWith('0') ? '1' : '0'
    expect(await store.open({ ...sealed, data: sealed.data.slice(0, -1) + last })).toEqual({ ok: false, reason: 'unreadable' })
  })

  it('a forgotten passphrase takes the way out of unreadable: a new passphrase cannot open the old files', async () => {
    const sealed = await sealOk(await unlocked(), SEED)
    const fresh = passphraseStore(null)
    expect(await fresh.unlock('another-passphrase-entirely')).toEqual({ ok: true })
    expect(await fresh.open(sealed)).toEqual({ ok: false, reason: 'unreadable' })
  })

  it('a new passphrase shorter than 10 characters is refused', async () => {
    const store = passphraseStore(null)
    expect(await store.unlock('short')).toEqual({ ok: false, reason: 'weak-passphrase' })
    expect(store.locked()).toBe(true)
    expect(store.record()).toBeNull()
  })

  it('a recorded scrypt setting other than D11’s is refused as unreadable', async () => {
    const record = (await unlocked()).record()
    if (record?.kind !== 'passphrase') throw new Error('no record')
    const store = passphraseStore({ ...record, kdf: { ...record.kdf, n: 2 ** 30 } })
    expect(await store.unlock(PASSPHRASE)).toEqual({ ok: false, reason: 'unreadable' })
  })
})

describe('what reaches the disk', () => {
  it('a sealed file never holds the seed, as hex, raw bytes or base64, under either store', async () => {
    const dir = folder()
    const forms = [SEED_HEX, Buffer.from(SEED).toString('base64'), Buffer.from(SEED_HEX).toString('base64')]
    for (const store of [
      systemStore(fake(), { api: 'async', platform: 'darwin' }),
      systemStore(fake(), { api: 'sync', platform: 'linux' }),
      await unlocked(),
    ]) {
      expect(await writeSealed(dir, 'device', store, SEED)).toEqual({ ok: true })
      const bytes = readFileSync(join(dir, 'device.sealed'))
      for (const form of forms) expect(bytes.toString('utf8')).not.toContain(form)
      expect(bytes.indexOf(Buffer.from(SEED))).toBe(-1)
      const opened = await openSealed(dir, 'device', store)
      expect(opened.ok).toBe(true)
      if (opened.ok) opened.secret.wipe()
    }
  })

  it('keystore.json holds no passphrase and no derived key, only the salt and the check', async () => {
    const dir = folder()
    const store = await unlocked()
    const record = store.record()
    if (record === null) throw new Error('no record')
    writeKeystore(dir, record)
    const text = readFileSync(join(dir, 'keystore.json'), 'utf8')
    expect(text).not.toContain(PASSPHRASE)
    expect(Object.keys(JSON.parse(text) as object).sort()).toEqual(['check', 'kdf', 'kind', 'v'])
    expect(keystoreRecordOf(JSON.parse(text))).toEqual(record)
  })

  it('a result never carries the value it sealed or opened', async () => {
    const store = systemStore(fake(), { api: 'async', platform: 'darwin' })
    const opened = await store.open(await sealOk(store, SEED))
    expect(JSON.stringify(opened)).not.toContain(SEED_HEX)
    expect(String(opened.ok && opened.secret)).not.toContain(SEED_HEX)
  })
})

describe('what stays in memory', () => {
  /** Whether `buffer` holds the seed as raw bytes or as hex text. */
  const holdsSeed = (buffer: Buffer): boolean => buffer.indexOf(Buffer.from(SEED)) !== -1 || buffer.includes(SEED_HEX)

  it('an open zeroes every buffer it made of the seed on its way to the secret, under either store', async () => {
    for (const store of [systemStore(fake(), { api: 'async', platform: 'darwin' }), await unlocked()]) {
      const sealed = await sealOk(store, SEED)
      // Spied after the seal, so only the open's own buffers are seen: hex decoded by Buffer.from, and the parts the decipher gives.
      const from = vi.spyOn(Buffer, 'from')
      const concat = store.kind === 'passphrase' ? vi.spyOn(Buffer, 'concat') : null
      const opened = await store.open(sealed)
      const made: Uint8Array[] = [
        ...from.mock.results.map((result) => result.value as Buffer),
        ...(concat?.mock.calls.flatMap(([parts]) => [...parts]) ?? []),
        ...(concat?.mock.results.map((result) => result.value as Buffer) ?? []),
      ]
      vi.restoreAllMocks()
      expect(opened.ok && opened.secret.use((bytes) => Buffer.from(bytes).equals(Buffer.from(SEED)))).toBe(true)
      if (opened.ok) opened.secret.wipe()
      expect(made.filter((bytes) => holdsSeed(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))).length, store.kind).toBe(0)
    }
  })
})

describe('when the store asks for the value to be sealed again', () => {
  it('shouldReEncrypt rewrites the file, and the new file still opens', async () => {
    const dir = folder()
    const safeStorage = fake()
    const store = systemStore(safeStorage, { api: 'async', platform: 'darwin' })
    expect(await writeSealed(dir, 'device', store, SEED)).toEqual({ ok: true })
    const before = readFileSync(join(dir, 'device.sealed'), 'utf8')

    const unchanged = await openSealed(dir, 'device', store)
    expect(unchanged.ok && unchanged.stale).toBe(false)
    expect(readFileSync(join(dir, 'device.sealed'), 'utf8')).toBe(before)

    safeStorage.reEncrypt = true
    const stale = await openSealed(dir, 'device', store)
    expect(stale.ok && stale.stale).toBe(true)
    if (stale.ok) stale.secret.wipe()
    const after = readFileSync(join(dir, 'device.sealed'), 'utf8')
    expect(after).not.toBe(before)

    safeStorage.reEncrypt = false
    const again = await openSealed(dir, 'device', store)
    if (!again.ok) throw new Error('the rewritten file did not open')
    expect(again.secret.use((bytes) => Buffer.from(bytes).toString('hex'))).toBe(SEED_HEX)
    again.secret.wipe()
  })
})
