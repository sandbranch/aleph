// What the identity tests share: a stand-in for Electron's `safeStorage`, and
// a computer of the person's (its app data, its key store and its service)
// on a folder that stands for the workspace their computers share.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SafeStorage } from 'electron'
import type { DevicePlatform, IdentityView, PublicKeyHex } from '@aleph/shared'
import { signAs, type DeviceSigned } from '@aleph/identity'
import { folderCarrier } from './folder-carrier.js'
import { chooseStore, passphraseStore, systemStore, type KeyStore } from './key-store.js'
import { IdentityService } from './service.js'
import { openSealed, readKeystore, readState, UNREADABLE } from './store.js'

// A stand-in for Electron's `safeStorage`, typed as the installed `SafeStorage`
// so its signatures can't drift from Electron's. It seals with a key of its own,
// so a second fake plays another computer whose store can't open the first's.
// The real key store is reached only in the e2e step.
type Backend = ReturnType<SafeStorage['getSelectedStorageBackend']>
export class FakeSafeStorage implements SafeStorage {
  available = true
  asyncAvailable = true
  backend: Backend = 'gnome_libsecret'
  reEncrypt = false
  plainTextCalls = 0
  readonly calls: string[] = []
  readonly #key = randomBytes(32)

  #seal(text: string): Buffer {
    if (!this.available) throw new Error('Encryption is not available.')
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.#key, nonce)
    return Buffer.concat([nonce, cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()])
  }

  #open(sealed: Buffer): string {
    if (!this.available) throw new Error('Encryption is not available.')
    const decipher = createDecipheriv('aes-256-gcm', this.#key, sealed.subarray(0, 12))
    decipher.setAuthTag(sealed.subarray(sealed.length - 16))
    return Buffer.concat([decipher.update(sealed.subarray(12, sealed.length - 16)), decipher.final()]).toString('utf8')
  }

  decryptString(encrypted: Buffer): string {
    this.calls.push('decryptString')
    return this.#open(encrypted)
  }
  decryptStringAsync(encrypted: Buffer): Promise<Electron.DecryptStringAsyncReturnValue> {
    this.calls.push('decryptStringAsync')
    return Promise.resolve({ result: this.#open(encrypted), shouldReEncrypt: this.reEncrypt })
  }
  encryptString(plainText: string): Buffer {
    this.calls.push('encryptString')
    return this.#seal(plainText)
  }
  encryptStringAsync(plainText: string): Promise<Buffer> {
    this.calls.push('encryptStringAsync')
    return Promise.resolve(this.#seal(plainText))
  }
  getSelectedStorageBackend(): Backend {
    return this.backend
  }
  isAsyncEncryptionAvailable(): Promise<boolean> {
    return Promise.resolve(this.available && this.asyncAvailable)
  }
  isEncryptionAvailable(): boolean {
    return this.available
  }
  setUsePlainTextEncryption(): void {
    this.plainTextCalls += 1
  }
}

/** A computer in a test: its app data's `identity/` folder, its system store's fake, its store and its service. */
export interface TestComputer {
  dir: string
  safeStorage: FakeSafeStorage
  store: KeyStore
  service: IdentityService
}

/** What a test computer is made with. `workspace` answers the open workspace's folder, or null with none open. */
export interface ComputerOptions {
  root: string
  name: string
  workspace: () => string | null
  clock: () => number
  passphrase?: boolean
  platform?: DevicePlatform
}

/** A computer named `name` under `root`, on the system store's fake unless `passphrase` asks for a passphrase store. */
export function testComputer(options: ComputerOptions): TestComputer {
  const dir = join(options.root, options.name, 'identity')
  const safeStorage = new FakeSafeStorage()
  const store = options.passphrase === true ? passphraseStore(null) : systemStore(safeStorage, { api: 'async', platform: 'darwin' })
  return { dir, safeStorage, store, service: serviceOn(dir, store, options) }
}

/** A service on `dir` and `store`, as the app makes one at each start. */
function serviceOn(dir: string, store: KeyStore, options: ComputerOptions): IdentityService {
  const { workspace, clock, name, platform = 'mac' } = options
  return new IdentityService({
    dir,
    store,
    carrier: () => {
      const folder = workspace()
      return folder === null ? null : folderCarrier(folder)
    },
    clock,
    deviceName: name,
    platform,
  })
}

/** The view, or a thrown error when it is not the status asked for. */
/** A view of the status `S`: an intersection, since a variant such as `'ready' | 'removed'` holds more than one status. */
type ViewIn<S extends string> = Extract<IdentityView, { available: true }> & { status: S }

export function viewIn<S extends string>(view: IdentityView, status: S): ViewIn<S> {
  if (!('status' in view) || view.status !== status) throw new Error(`the view's status is ${'status' in view ? view.status : 'off'}, not ${status}`)
  return view as ViewIn<S>
}

/** What `computer`'s device signs of `body`, with its proof, as N2's blocks will carry it. The seed is opened for this alone. */
export async function signedBy(computer: { dir: string; store: KeyStore }, purpose: string, body: unknown): Promise<DeviceSigned> {
  const state = readState(computer.dir)
  if (state === null || state === 'unreadable') throw new Error('this computer has no identity')
  const opened = await openSealed(computer.dir, 'device', computer.store)
  if (!opened.ok) throw new Error(`the device key did not open: ${opened.reason}`)
  try {
    const sig = opened.secret.use((seed) => signAs(purpose, body, seed))
    return { purpose, body, sig, signer: { device: state.device, statement: state.statement } }
  } finally {
    opened.secret.wipe()
  }
}

// Helpers the service tests share.

export const seedOfText = (text: string): Uint8Array => new Uint8Array(createHash('sha256').update(text).digest())
/** A workspace folder shared by the computers made with `computer`; `roots` collects the folders to remove. */
export function sharedWorld(
  roots: string[],
  clock: () => number,
): { ws: string; computer: (name: string, more?: Partial<ComputerOptions>) => TestComputer; options: (name: string) => ComputerOptions } {
  const root = mkdtempSync(join(tmpdir(), 'aleph-identity-service-'))
  roots.push(root)
  const ws = join(root, 'workspace')
  mkdirSync(ws)
  const options = (name: string): ComputerOptions => ({ root, name, workspace: () => ws, clock })
  return { ws, options, computer: (name, more = {}) => testComputer({ ...options(name), ...more }) }
}

export const identityFolder = (ws: string, ...parts: string[]): string => join(ws, '.aleph', 'identity', ...parts)
export const filesIn = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir) : [])

/** Sets up an identity on `computer`, confirms its sheet unless asked not to, and ticks. Answers the sheet's words. */
export async function setUp(computer: TestComputer, confirm = true): Promise<string[]> {
  const made = await computer.service.create(null)
  if (!made.ok) throw new Error(`set-up refused: ${made.reason}`)
  if (confirm) {
    const asked = await computer.service.challenge()
    if (!asked.ok) throw new Error(`challenge refused: ${asked.reason}`)
    const confirmed = await computer.service.confirmSheet(asked.ask.map((place) => made.words[place - 1] ?? ''))
    if (!confirmed.ok) throw new Error(`confirm refused: ${confirmed.reason}`)
  }
  await computer.service.tick()
  return made.words
}

/** `computer` asks; answers the five words it shows, its request's word first. */
export async function asks(computer: TestComputer): Promise<string[]> {
  const asked = await computer.service.ask()
  if (!asked.ok) throw new Error(`ask refused: ${asked.reason}`)
  const request = viewIn(await computer.service.view(), 'none').request
  if (request === null) throw new Error('no request shows')
  return request.words
}

/** The device key of the request filed in `ws` under the first of `words`, read from the file. */
export function deviceAsking(ws: string, words: readonly string[]): PublicKeyHex {
  const file = identityFolder(ws, 'requests', `${words[0] ?? ''}.json`)
  const { device } = JSON.parse(readFileSync(file, 'utf8')) as { device: PublicKeyHex }
  return device
}

/** `holder` approves `asker` with the five words it shows, and both tick. Answers the asker's device key. */
export async function approveNew(holder: TestComputer, asker: TestComputer): Promise<PublicKeyHex> {
  const words = await asks(asker)
  const approved = await holder.service.approve(words)
  if (!approved.ok) throw new Error(`approve refused: ${approved.reason}`)
  await asker.service.tick()
  await holder.service.tick()
  const state = readState(asker.dir)
  if (state === null || state === UNREADABLE) throw new Error('the approval was not taken')
  return state.device
}

/**
 * The next start of the app on `computer`'s app data: a new service on the
 * store `keystore.json` records. The system's store is a new fake, which
 * can't open what the first sealed (a reset key store), unless a test gives
 * `safeStorage` to keep the keys.
 */
export async function restart(
  computer: TestComputer,
  options: ComputerOptions,
  safeStorage: FakeSafeStorage = new FakeSafeStorage(),
): Promise<IdentityService> {
  const recorded = readKeystore(computer.dir)
  const store = await chooseStore({ recorded: recorded === UNREADABLE ? null : recorded, safeStorage, platform: 'darwin', env: {} })
  return serviceOn(computer.dir, store, options)
}

export function personOf(computer: TestComputer): PublicKeyHex {
  const state = readState(computer.dir)
  if (state === null || state === UNREADABLE) throw new Error('no identity')
  return state.person
}

/** Writes `value` into the workspace's identity folder, as anyone who can write to the folder could. */
export function plant(ws: string, path: string[], value: unknown): void {
  const file = identityFolder(ws, ...path)
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, JSON.stringify(value))
}

/** `words` with their last word changed: the words of an approval with one secret word wrong, its request's word kept. */
export const otherThan = (words: readonly string[]): string[] =>
  words.map((word, index) => (index === words.length - 1 ? (word === 'zoo' ? 'abandon' : 'zoo') : word))
