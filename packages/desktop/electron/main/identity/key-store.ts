// Where this computer's keys rest (docs/plans/n1-identity.md, D10, D11 and
// section 4.3). The system's key store, through Electron's `safeStorage`, when
// it is usable; a passphrase otherwise (scrypt, then AES-256-GCM). The choice
// is made once, at set-up, recorded in `keystore.json`, and followed from then
// on: a recorded system store that stops answering makes the identity
// `unavailable`, and nothing falls back to another store.
//
// What a sealed file holds, under either store, is the bytes as lowercase hex.
// No value this file handles (a seed, a passphrase, a derived key, a decrypted
// text) reaches an error, a log line or a result's reason: a failure answers a
// reason alone, and every call into `safeStorage` or `node:crypto` that could
// throw is caught here. `setUsePlainTextEncryption` is never called, since a key
// kept in plain text would be a false promise; `SafeStorageCalls` leaves it out,
// so no code here can reach it.

import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto'
import type { SafeStorage } from 'electron'
import type { KeyStoreKind } from '@aleph/shared'
import { Secret } from '@aleph/identity'

/** The calls of Electron's `safeStorage` this file makes. Tests pass a fake with the same signatures. */
export type SafeStorageCalls = Pick<
  SafeStorage,
  | 'isEncryptionAvailable'
  | 'isAsyncEncryptionAvailable'
  | 'getSelectedStorageBackend'
  | 'encryptString'
  | 'decryptString'
  | 'encryptStringAsync'
  | 'decryptStringAsync'
>

/** The Linux password managers that count as a system store (D10). `basic_text` keeps the key with a fixed password, and `unknown` is the answer before the app is ready. */
const LINUX_BACKENDS: ReadonlySet<string> = new Set(['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'])

/** D11's scrypt setting: 209 ms on the plan's Mac, once per run. */
const SCRYPT = { name: 'scrypt', n: 131_072, r: 8, p: 1 } as const
/** scrypt needs 128 × N × r bytes (128 MiB here), above Node's 32 MiB default. */
const SCRYPT_MAXMEM = 256 * 1024 * 1024
const SALT_BYTES = 16
const NONCE_BYTES = 12
const TAG_BYTES = 16
const KEY_BYTES = 32
/** The text `check` seals, so a wrong passphrase is told apart from a damaged sealed file. */
const CHECK_TEXT = 'aleph-keystore-check-v1'
/** The shortest passphrase set-up takes (section 4.6: "At least 10 characters."). */
const MIN_PASSPHRASE = 10

/** What `keystore.json` holds. */
export type KeystoreRecord =
  | { v: 1; kind: 'system'; api: 'async' | 'sync' }
  | { v: 1; kind: 'passphrase'; kdf: { name: 'scrypt'; n: number; r: number; p: number; salt: string }; check: { nonce: string; data: string } }

/** What a sealed file holds: base64 under the system store, hex with its nonce under a passphrase. */
type SealedFile = { v: 1; data: string } | { v: 1; nonce: string; data: string }

type UnlockResult = { ok: true } | { ok: false; reason: 'wrong-passphrase' | 'weak-passphrase' | 'unreadable' }
type SealResult = { ok: true; sealed: SealedFile } | { ok: false; reason: 'locked' | 'unavailable' }
/** An opened file: the bytes in a `Secret` the caller wipes after its one operation, and whether the store asks for the value to be sealed again. */
export type OpenResult = { ok: true; secret: Secret; stale: boolean } | { ok: false; reason: 'locked' | 'unavailable' | 'unreadable' }

export interface KeyStore {
  readonly kind: KeyStoreKind
  /** True for a passphrase store not yet unlocked in this run. */
  locked(): boolean
  /** Derives the passphrase's key and keeps it (never the passphrase) until quit. A new passphrase store takes any passphrase of 10 characters or more; a recorded one checks it. The system store needs none. */
  unlock(passphrase: string): Promise<UnlockResult>
  /** Whether the store can seal and open now. A recorded system store that stops answering is `unavailable`. */
  available(): Promise<boolean>
  /** Seals `bytes`. The bytes are read before the first wait, so the caller may wipe them once the promise is made. */
  seal(bytes: Uint8Array): Promise<SealResult>
  /** Opens a sealed file. Anything that is not a file this store sealed answers `unreadable`. */
  open(sealed: unknown): Promise<OpenResult>
  /** What `keystore.json` records for this store, or null for a passphrase store with no passphrase yet. */
  record(): KeystoreRecord | null
}

const hexOf = (bytes: Uint8Array): string => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('hex')

const HEX = /^(?:[0-9a-f]{2})*$/

/**
 * The bytes a hex text stands for, or null when it is not lowercase hex. The decoded buffer
 * can come from Node's shared pool, which later allocations reuse, so it is zeroed once copied.
 */
function bytesOfHex(text: string): Uint8Array | null {
  if (!HEX.test(text)) return null
  const decoded = Buffer.from(text, 'hex')
  const bytes = new Uint8Array(decoded)
  decoded.fill(0)
  return bytes
}

const isRecordObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Whether `safeStorage` is a usable system store now: available, and on Linux backed by a real password manager. */
function systemUsable(safeStorage: SafeStorageCalls, platform: NodeJS.Platform): boolean {
  try {
    if (!safeStorage.isEncryptionAvailable()) return false
    return platform !== 'linux' || LINUX_BACKENDS.has(safeStorage.getSelectedStorageBackend())
  } catch {
    // why: a store that throws when asked is not one to keep a key in.
    return false
  }
}

async function asyncUsable(safeStorage: SafeStorageCalls): Promise<boolean> {
  try {
    return await safeStorage.isAsyncEncryptionAvailable()
  } catch {
    // why: a call that fails is an answer of no; the sync pair is the other way.
    return false
  }
}

/** The system's key store, through the pair of calls `api` names: the pair that sealed a file opens it. */
export function systemStore(safeStorage: SafeStorageCalls, options: { api: 'async' | 'sync'; platform: NodeJS.Platform }): KeyStore {
  const { api, platform } = options
  const available = async (): Promise<boolean> => systemUsable(safeStorage, platform) && (api === 'sync' || (await asyncUsable(safeStorage)))
  return {
    kind: 'system',
    locked: () => false,
    unlock: () => Promise.resolve({ ok: true }),
    available,
    async seal(bytes) {
      const text = hexOf(bytes)
      if (!(await available())) return { ok: false, reason: 'unavailable' }
      try {
        const sealed = api === 'async' ? await safeStorage.encryptStringAsync(text) : safeStorage.encryptString(text)
        return { ok: true, sealed: { v: 1, data: sealed.toString('base64') } }
      } catch {
        // why: the store's message is dropped, since it could name what it was given.
        return { ok: false, reason: 'unavailable' }
      }
    },
    async open(sealed) {
      if (!isRecordObject(sealed) || sealed.v !== 1 || typeof sealed.data !== 'string' || 'nonce' in sealed) return { ok: false, reason: 'unreadable' }
      if (!(await available())) return { ok: false, reason: 'unavailable' }
      const data = Buffer.from(sealed.data, 'base64')
      let text: string
      let stale = false
      try {
        if (api === 'async') {
          const opened = await safeStorage.decryptStringAsync(data)
          text = opened.result
          stale = opened.shouldReEncrypt
        } else {
          text = safeStorage.decryptString(data)
        }
      } catch {
        // why: another computer's data, a reset key store or damage; the message is dropped with the value it might hold.
        return { ok: false, reason: 'unreadable' }
      }
      const bytes = bytesOfHex(text)
      return bytes === null ? { ok: false, reason: 'unreadable' } : { ok: true, secret: new Secret(bytes), stale }
    },
    record: () => ({ v: 1, kind: 'system', api }),
  }
}

/** scrypt through the asynchronous call, so the main process keeps answering while it runs. */
function derive(passphrase: string, salt: Uint8Array, kdf: { n: number; r: number; p: number }): Promise<Buffer | null> {
  return new Promise((resolve) => {
    try {
      scrypt(passphrase.normalize('NFC'), salt, KEY_BYTES, { N: kdf.n, r: kdf.r, p: kdf.p, maxmem: SCRYPT_MAXMEM }, (error, key) => {
        resolve(error === null ? key : null)
      })
    } catch {
      // why: settings scrypt refuses (a damaged record) answer null, and the error names no value.
      resolve(null)
    }
  })
}

function encrypt(key: Buffer, plain: Uint8Array): { nonce: string; data: string } {
  const nonce = randomBytes(NONCE_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  const data = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()])
  return { nonce: nonce.toString('hex'), data: data.toString('hex') }
}

/** The plain bytes, or null when the key is wrong or the data damaged (GCM tells neither apart). */
function decrypt(key: Buffer, nonceHex: string, dataHex: string): Buffer | null {
  const nonce = bytesOfHex(nonceHex)
  const data = bytesOfHex(dataHex)
  if (nonce === null || data === null || nonce.length !== NONCE_BYTES || data.length < TAG_BYTES) return null
  let head: Buffer | null = null
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce)
    decipher.setAuthTag(data.subarray(data.length - TAG_BYTES))
    head = decipher.update(data.subarray(0, data.length - TAG_BYTES))
    const tail = decipher.final()
    const plain = Buffer.concat([head, tail])
    tail.fill(0)
    return plain
  } catch {
    // why: a failed tag; the message is dropped.
    return null
  } finally {
    // The decipher's parts hold the plain text too: only the joined copy leaves, and its caller zeroes it.
    head?.fill(0)
  }
}

function sealWith(key: Buffer, bytes: Uint8Array): SealResult {
  const plain = Buffer.from(hexOf(bytes))
  try {
    return { ok: true, sealed: { v: 1, ...encrypt(key, plain) } }
  } finally {
    plain.fill(0)
  }
}

function openWith(key: Buffer, sealed: unknown): OpenResult {
  if (!isRecordObject(sealed) || sealed.v !== 1 || typeof sealed.nonce !== 'string' || typeof sealed.data !== 'string')
    return { ok: false, reason: 'unreadable' }
  const plain = decrypt(key, sealed.nonce, sealed.data)
  if (plain === null) return { ok: false, reason: 'unreadable' }
  const bytes = bytesOfHex(plain.toString())
  plain.fill(0)
  return bytes === null ? { ok: false, reason: 'unreadable' } : { ok: true, secret: new Secret(bytes), stale: false }
}

type PassphraseRecord = Extract<KeystoreRecord, { kind: 'passphrase' }>

/** Whether a recorded scrypt setting is D11's: a damaged or planted record could ask for any cost. */
const kdfIsOurs = (kdf: PassphraseRecord['kdf']): boolean => kdf.n === SCRYPT.n && kdf.r === SCRYPT.r && kdf.p === SCRYPT.p

/** The passphrase store, from its record in `keystore.json`, or null for one set-up will make. */
export function passphraseStore(recorded: PassphraseRecord | null): KeyStore {
  let record = recorded
  let key: Buffer | null = null
  return {
    kind: 'passphrase',
    locked: () => key === null,
    available: () => Promise.resolve(true),
    async unlock(passphrase) {
      if (record === null) {
        if (passphrase.length < MIN_PASSPHRASE) return { ok: false, reason: 'weak-passphrase' }
        const salt = randomBytes(SALT_BYTES)
        const made = await derive(passphrase, salt, SCRYPT)
        if (made === null) return { ok: false, reason: 'unreadable' }
        record = { v: 1, kind: 'passphrase', kdf: { ...SCRYPT, salt: salt.toString('hex') }, check: encrypt(made, Buffer.from(CHECK_TEXT)) }
        key = made
        return { ok: true }
      }
      const salt = bytesOfHex(record.kdf.salt)
      if (salt === null || !kdfIsOurs(record.kdf)) return { ok: false, reason: 'unreadable' }
      const tried = await derive(passphrase, salt, record.kdf)
      if (tried === null) return { ok: false, reason: 'unreadable' }
      const check = decrypt(tried, record.check.nonce, record.check.data)
      if (check === null) {
        tried.fill(0)
        return { ok: false, reason: 'wrong-passphrase' }
      }
      if (check.toString() !== CHECK_TEXT) {
        tried.fill(0)
        return { ok: false, reason: 'unreadable' }
      }
      key?.fill(0)
      key = tried
      return { ok: true }
    },
    seal: (bytes) => Promise.resolve(key === null ? { ok: false, reason: 'locked' } : sealWith(key, bytes)),
    open: (sealed) => Promise.resolve(key === null ? { ok: false, reason: 'locked' } : openWith(key, sealed)),
    record: () => record,
  }
}

/**
 * The store for this computer. A recorded choice is followed whatever the
 * system answers now. With none (set-up), `ALEPH_KEY_STORE=passphrase` forces
 * the passphrase store, for tests; otherwise the system store when it is
 * usable, through the asynchronous pair when that answers, else a passphrase.
 */
export async function chooseStore(options: {
  recorded: KeystoreRecord | null
  safeStorage: SafeStorageCalls
  platform: NodeJS.Platform
  env: Readonly<Record<string, string | undefined>>
}): Promise<KeyStore> {
  const { recorded, safeStorage, platform, env } = options
  if (recorded !== null) return recorded.kind === 'system' ? systemStore(safeStorage, { api: recorded.api, platform }) : passphraseStore(recorded)
  if (env.ALEPH_KEY_STORE === 'passphrase' || !systemUsable(safeStorage, platform)) return passphraseStore(null)
  return systemStore(safeStorage, { api: (await asyncUsable(safeStorage)) ? 'async' : 'sync', platform })
}

/** A `keystore.json` read from disk, or null when its shape is not one this file writes. */
export function keystoreRecordOf(value: unknown): KeystoreRecord | null {
  if (!isRecordObject(value) || value.v !== 1) return null
  if (value.kind === 'system') return value.api === 'async' || value.api === 'sync' ? { v: 1, kind: 'system', api: value.api } : null
  if (value.kind !== 'passphrase' || !isRecordObject(value.kdf) || !isRecordObject(value.check)) return null
  const { kdf, check } = value
  if (kdf.name !== 'scrypt' || typeof kdf.n !== 'number' || typeof kdf.r !== 'number' || typeof kdf.p !== 'number' || typeof kdf.salt !== 'string') return null
  if (typeof check.nonce !== 'string' || typeof check.data !== 'string') return null
  return { v: 1, kind: 'passphrase', kdf: { name: 'scrypt', n: kdf.n, r: kdf.r, p: kdf.p, salt: kdf.salt }, check: { nonce: check.nonce, data: check.data } }
}
