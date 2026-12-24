// The files of the app data's `identity/` folder (docs/plans/n1-identity.md,
// section 4.3): `keystore.json`, the three sealed files, `state.json` and
// `known.json`. The folder is the owner's alone (0700) and so is each file
// (0600). Each file is written whole to a staged file and renamed into place, as
// `document/device.ts` does, so a write cut short leaves the file it replaces.
//
// A new identity writes `keystore.json`, `device.sealed`, `person.sealed` and
// `known.json`, then `state.json` last: `state.json` is what says an identity
// exists, so a crash part-way reads as none, and the next set-up writes over the
// leftovers. A read never throws, and never repeats what it read in a message:
// a parse error's text can quote the file.

import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DeviceHolder, DeviceRecord, DeviceRemoval, DeviceStatement, PublicKeyHex, Statement } from '@aleph/shared'
import { isPublicKey } from '@aleph/identity'
import { keystoreRecordOf, type KeyStore, type KeystoreRecord, type OpenResult } from './key-store.js'

/** The sealed files: this computer's seed, the person's seed (on a holder alone), and a pending request's words and time. */
export type SealedName = 'device' | 'person' | 'request'

/** What `state.json` holds, all of it public. */
export interface IdentityState {
  v: 1
  person: PublicKeyHex
  device: PublicKeyHex
  statement: DeviceStatement
  sheetConfirmed: boolean
  /**
   * The device keys this computer's data held before a recovery replaced them:
   * the key it used before, or the key of the computer its data was copied
   * from, which can't be told apart. The page marks their rows, and nothing
   * removes them by itself.
   */
  earlier: PublicKeyHex[]
}

/** What `known.json` holds: the union of every record, removal and holder statement this computer has seen. */
export interface KnownSet {
  v: 1
  devices: DeviceRecord[]
  removals: DeviceRemoval[]
  holders: DeviceHolder[]
}

/** A file that is there but cannot be read as the shape this file writes. */
export const UNREADABLE = 'unreadable'

const FOLDER_MODE = 0o700
const FILE_MODE = 0o600

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Makes the folder, with the owner alone allowed in. */
function ensureFolder(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: FOLDER_MODE })
  // why: an existing folder keeps its mode through mkdir, and the umask can narrow a new one's.
  chmodSync(dir, FOLDER_MODE)
}

/** Writes `text` to `name` through a staged file renamed into place, readable by the owner alone. */
function writeStaged(dir: string, name: string, text: string): void {
  ensureFolder(dir)
  const path = join(dir, name)
  const staged = `${path}.writing`
  try {
    writeFileSync(staged, text, { mode: FILE_MODE })
    // why: a staged file left by a crash keeps its old mode through writeFileSync.
    chmodSync(staged, FILE_MODE)
    renameSync(staged, path)
  } catch (error) {
    rmSync(staged, { force: true })
    throw error
  }
}

/** The parsed JSON of `name`, null when there is no such file, or `UNREADABLE` when it is there and is not JSON. */
function readJson(dir: string, name: string): unknown {
  let text: string
  try {
    text = readFileSync(join(dir, name), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    // why: a file that is there and can't be read (its mode, a folder in its place) is damage, never absence.
    return UNREADABLE
  }
  try {
    return JSON.parse(text) as unknown
  } catch {
    // why: the parser's message quotes the text, so it is dropped.
    return UNREADABLE
  }
}

const asJson = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`

/** The recorded key store, null before set-up, or `UNREADABLE`. */
export function readKeystore(dir: string): KeystoreRecord | null | typeof UNREADABLE {
  const json = readJson(dir, 'keystore.json')
  if (json === null || json === UNREADABLE) return json
  return keystoreRecordOf(json) ?? UNREADABLE
}

export function writeKeystore(dir: string, record: KeystoreRecord): void {
  writeStaged(dir, 'keystore.json', asJson(record))
}

const sealedFile = (name: SealedName): string => `${name}.sealed`

/** Seals `bytes` with `store` and writes the sealed file. Answers the store's reason when it refuses, and writes nothing then. */
export async function writeSealed(
  dir: string,
  name: SealedName,
  store: KeyStore,
  bytes: Uint8Array,
): Promise<{ ok: true } | { ok: false; reason: 'locked' | 'unavailable' }> {
  const sealed = await store.seal(bytes)
  if (!sealed.ok) return sealed
  writeStaged(dir, sealedFile(name), asJson(sealed.sealed))
  return { ok: true }
}

/**
 * Opens a sealed file. `missing` when there is none. When the store asks for
 * the value to be sealed again (`shouldReEncrypt`), it is, and the file is
 * rewritten; a reseal that fails leaves the old file, which still opens.
 */
export async function openSealed(dir: string, name: SealedName, store: KeyStore): Promise<OpenResult | { ok: false; reason: 'missing' }> {
  const json = readJson(dir, sealedFile(name))
  if (json === null) return { ok: false, reason: 'missing' }
  const opened = await store.open(json === UNREADABLE ? undefined : json)
  if (opened.ok && opened.stale) {
    const resealed = await opened.secret.use((bytes) => store.seal(bytes))
    if (resealed.ok) writeStaged(dir, sealedFile(name), asJson(resealed.sealed))
  }
  return opened
}

export function removeSealed(dir: string, name: SealedName): void {
  rmSync(join(dir, sealedFile(name)), { force: true })
}

const PLATFORMS: ReadonlySet<unknown> = new Set(['mac', 'windows', 'linux'])

/** Whether `value` has a statement's fields. Its signature is checked by `verifyStatement` where it is used; here only its shape is. */
function isStatement<P extends string>(value: unknown, purpose: P): value is Statement<P> {
  if (!isObject(value) || value.v !== 1 || value.purpose !== purpose) return false
  return typeof value.issuer === 'string' && typeof value.subject === 'string' && typeof value.issued_at === 'string' && typeof value.sig === 'string'
}

function isDeviceRecord(value: unknown): value is DeviceRecord {
  if (!isObject(value) || value.v !== 1 || !isStatement(value.statement, 'device')) return false
  return typeof value.name === 'string' && PLATFORMS.has(value.platform) && (value.seal === null || typeof value.seal === 'string')
}

const isRemoval = (value: unknown): value is DeviceRemoval => isStatement(value, 'device-removal')
const isHolder = (value: unknown): value is DeviceHolder => isStatement(value, 'device-holder')

/** The earlier keys of a state: none when the field is absent, as a state written before any recovery has it, else a list of keys. */
function earlierOf(value: unknown): PublicKeyHex[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value)) return null
  const keys = value.filter(isPublicKey)
  return keys.length === value.length ? keys : null
}

function stateOf(value: unknown): IdentityState | null {
  if (!isObject(value) || value.v !== 1) return null
  const { person, device, statement, sheetConfirmed } = value
  if (typeof person !== 'string' || typeof device !== 'string' || !isStatement(statement, 'device') || typeof sheetConfirmed !== 'boolean') return null
  const earlier = earlierOf(value.earlier)
  return earlier === null ? null : { v: 1, person, device, statement, sheetConfirmed, earlier }
}

/** This computer's identity, null when there is none here (no `state.json`), or `UNREADABLE`. */
export function readState(dir: string): IdentityState | null | typeof UNREADABLE {
  const json = readJson(dir, 'state.json')
  if (json === null || json === UNREADABLE) return json
  return stateOf(json) ?? UNREADABLE
}

/** Written last in a set-up: from here on the identity exists. */
export function writeState(dir: string, state: IdentityState): void {
  writeStaged(dir, 'state.json', asJson(state))
}

/** Forgets this computer's identity, which then reads as none: a removed computer that asks again starts anew. */
export function removeState(dir: string): void {
  rmSync(join(dir, 'state.json'), { force: true })
}

/**
 * The known records and removals. A missing or damaged file reads as an empty
 * set: every entry also lives in the workspace's folder, so the next tick's
 * merge brings it back. An entry of another shape is left out; signatures are checked where entries are used.
 */
export function readKnown(dir: string): KnownSet {
  const json = readJson(dir, 'known.json')
  if (!isObject(json) || json.v !== 1 || !Array.isArray(json.devices) || !Array.isArray(json.removals) || !Array.isArray(json.holders)) {
    return { v: 1, devices: [], removals: [], holders: [] }
  }
  return { v: 1, devices: json.devices.filter(isDeviceRecord), removals: json.removals.filter(isRemoval), holders: json.holders.filter(isHolder) }
}

export function writeKnown(dir: string, known: KnownSet): void {
  writeStaged(dir, 'known.json', asJson(known))
}
