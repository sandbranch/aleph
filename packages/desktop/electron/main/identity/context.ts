// What every part of the identity service shares (docs/plans/n1-identity.md,
// section 4.4): the options it was made with, what it keeps in memory between
// calls, a refusal's shape, this computer's identity as its app data holds it,
// and the one way a sealed seed is used, opened for one operation and wiped
// after it.
//
// This computer holds the person's key when `person.sealed` is there and the
// holder statements it knows include one for its own device
// (docs/plans/n1-review2-fixes.md, R16). Every use of that key goes through
// `withPersonKey`, which checks that the sealed seed makes the person
// `state.json` names, so a `person.sealed` left by a set-up that stopped
// part-way, or put there, never signs.

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { DevicePlatform, DeviceRequest, IdentityFailure, PublicKeyHex } from '@aleph/shared'
import { publicKeyOf, verifyStatement, type Secret } from '@aleph/identity'
import type { FolderCarrier } from './folder-carrier.js'
import { passphraseStore, type KeyStore } from './key-store.js'
import { holderOf, removalOf, recordOf } from './documents.js'
import { openSealed, readKeystore, readKnown, readState, UNREADABLE, type IdentityState, type KnownSet, type SealedName } from './store.js'

/** What the service is made with. */
export interface IdentityOptions {
  /** The app data's `identity/` folder. */
  dir: string
  /** The key store `keystore.json` records, or the one set-up would choose. */
  store: KeyStore
  /** The open workspace's folder as a carrier, or null with none open. */
  carrier: () => FolderCarrier | null
  /** The app's clock (`now()` from `@aleph/shared`), in milliseconds. */
  clock: () => number
  /** This computer's label, shown to the person on their other computers. */
  deviceName: string
  platform: DevicePlatform
}

/** This computer's request, while it waits: its device, when it asked, the request it wrote, and the code key of its words. */
export interface Pending {
  device: PublicKeyHex
  at: number
  request: DeviceRequest
  key: Secret
}

/** What the service keeps in memory. Nothing here is a seed or a word. */
export interface Memory {
  /** The three places of the sheet the person was asked for, 1-based. */
  challenge: number[] | null
  /** Tries left, by request (`device` and `requested_at`). */
  tries: Map<string, number>
  pending: Pending | null
  /** When the request this computer made ran out, once its cut-off dropped it: the page shows that it ran out. */
  ranOut: string | null
  /** Whether `device.sealed` opened when last tried with this store, or null before a try. */
  deviceOpens: boolean | null
}

/** The service's options, with the store it uses now: set-up and recovery can give it a new one. */
export interface Context extends IdentityOptions {
  memory: Memory
}

export interface Refusal {
  ok: false
  reason: IdentityFailure
  word?: number
  text?: string
  triesLeft?: number
  other?: { typed: PublicKeyHex; expected: PublicKeyHex | null; of: 'computer' | 'workspace' }
}

export const refuse = (reason: IdentityFailure, more: Omit<Refusal, 'ok' | 'reason'> = {}): Refusal => ({ ok: false, reason, ...more })

export const isRefusal = (value: unknown): value is Refusal =>
  typeof value === 'object' && value !== null && 'ok' in value && value.ok === false && 'reason' in value

/** Why a sealed file did not open, as a channel says it. */
function openFailure(reason: 'locked' | 'unavailable' | 'unreadable' | 'missing'): IdentityFailure {
  return reason === 'locked' || reason === 'unavailable' ? reason : 'key-store'
}

/**
 * Opens the sealed file `name`, runs `use` with its bytes, and wipes them,
 * whatever `use` does. The bytes are for that one operation: `use` keeps
 * nothing of them.
 */
export async function withSealed<T>(ctx: Context, name: SealedName, use: (bytes: Uint8Array) => T | Promise<T>): Promise<{ ok: true; value: T } | Refusal> {
  const opened = await openSealed(ctx.dir, name, ctx.store)
  if (!opened.ok) return refuse(openFailure(opened.reason))
  try {
    return { ok: true, value: await opened.secret.use(use) }
  } finally {
    opened.secret.wipe()
  }
}

/**
 * Opens `person.sealed`, checks that its seed makes `person`, runs `task`
 * with it and wipes it, whatever `task` does. A seed of anyone else answers
 * `key-store`, and `task` doesn't run.
 */
export async function withPersonKey<T>(
  ctx: Context,
  person: PublicKeyHex,
  task: (seed: Uint8Array) => T | Promise<T>,
): Promise<{ ok: true; value: T } | Refusal> {
  const opened = await openSealed(ctx.dir, 'person', ctx.store)
  if (!opened.ok) return refuse(openFailure(opened.reason))
  try {
    return await opened.secret.use(
      async (seed): Promise<{ ok: true; value: T } | Refusal> => (publicKeyOf(seed) === person ? { ok: true, value: await task(seed) } : refuse('key-store')),
    )
  } finally {
    opened.secret.wipe()
  }
}

/**
 * The store a new identity or a new request seals its seeds with. The system
 * store when it answers. A passphrase given makes a new passphrase store with
 * it, so a forgotten passphrase never stands between the person and their
 * recovery sheet; with none, the store unlocked in this run, else `locked`.
 */
export async function storeForNew(current: KeyStore, passphrase: string | null): Promise<KeyStore | Refusal> {
  if (current.kind === 'system') return (await current.available()) ? current : refuse('unavailable')
  if (passphrase === null) return current.locked() ? refuse('locked') : current
  const fresh = passphraseStore(null)
  const unlocked = await fresh.unlock(passphrase)
  if (unlocked.ok) return fresh
  return refuse(unlocked.reason === 'unreadable' ? 'key-store' : unlocked.reason)
}

/** This computer's identity, as app data holds it. */
export type Local = { kind: 'none' } | { kind: 'unreadable' } | { kind: 'identity'; state: IdentityState; known: KnownSet; holdsKey: boolean }

/** The records, removals and holder statements of `known` that are `person`'s and verify. `known.json` is checked for its shape alone when read. */
function trustedKnown(known: KnownSet, person: PublicKeyHex): KnownSet {
  return {
    v: 1,
    devices: known.devices.filter((record) => recordOf(record, person, record.statement.subject) !== null),
    removals: known.removals.filter((removal) => removalOf(removal, person, removal.subject) !== null),
    holders: known.holders.filter((holder) => holderOf(holder, person, holder.subject) !== null),
  }
}

/**
 * This computer's identity: none without `state.json`, unreadable when
 * `state.json` or `keystore.json` can't be read or the statement in
 * `state.json` doesn't verify as this computer's, else the state, the known
 * records, removals and holder statements that verify, and whether this
 * computer holds the key: `person.sealed` is there and a known holder
 * statement names this computer's device (R16).
 */
export function readLocal(dir: string): Local {
  const state = readState(dir)
  if (state === null) return { kind: 'none' }
  if (state === UNREADABLE) return { kind: 'unreadable' }
  const keystore = readKeystore(dir)
  if (keystore === null || keystore === UNREADABLE) return { kind: 'unreadable' }
  const { statement } = state
  if (!verifyStatement(statement) || statement.subject !== state.device || statement.issuer !== state.person) return { kind: 'unreadable' }
  const known = trustedKnown(readKnown(dir), state.person)
  const holdsKey = existsSync(join(dir, 'person.sealed')) && known.holders.some((holder) => holder.subject === state.device)
  return { kind: 'identity', state, known, holdsKey }
}

/**
 * Whether this computer's device key opens with the store: a sealed file
 * from another computer, a reset key store or damage makes the identity
 * unreadable. Tried once per store; a locked or silent store is not an answer.
 */
async function deviceOpens(ctx: Context): Promise<boolean> {
  if (ctx.store.locked()) return true
  if (ctx.memory.deviceOpens !== null) return ctx.memory.deviceOpens
  const opened = await openSealed(ctx.dir, 'device', ctx.store)
  if (opened.ok) opened.secret.wipe()
  else if (opened.reason === 'locked' || opened.reason === 'unavailable') return true
  ctx.memory.deviceOpens = opened.ok
  return opened.ok
}

/** This computer's identity, unreadable too when its device key won't open with the store. */
export async function localNow(ctx: Context): Promise<Local> {
  const local = readLocal(ctx.dir)
  return local.kind === 'identity' && !(await deviceOpens(ctx)) ? { kind: 'unreadable' } : local
}

/** What this computer's data held of an identity before a recovery replaces its keys. */
export interface HeldBefore {
  /** The records, removals and holder statements it had seen, each of which verifies. */
  known: KnownSet
  /** Its earlier device keys, those of earlier recoveries included, with none removed. */
  earlier: PublicKeyHex[]
}

/**
 * What this computer's data held of `person`'s identity, read before a
 * recovery writes over it: null when `state.json` holds no identity, can't be
 * read, is another person's, or its statement doesn't verify. The key store
 * plays no part, so a reset store or a damaged sealed file still tells the
 * device key this computer used.
 */
export function heldBefore(dir: string, person: PublicKeyHex): HeldBefore | null {
  const state = readState(dir)
  if (state === null || state === UNREADABLE || state.person !== person) return null
  const { statement } = state
  if (!verifyStatement(statement) || statement.subject !== state.device || statement.issuer !== person) return null
  const known = trustedKnown(readKnown(dir), person)
  return { known, earlier: [...new Set([...state.earlier, state.device])].filter((device) => !isRemoved(known, device)) }
}

/**
 * The person `state.json` names, whenever the file reads as a state, whatever
 * the key store or the rest of the data does: what a recovery holds the typed
 * key against. Null with no state, or one that doesn't read.
 */
export function personBefore(dir: string): PublicKeyHex | null {
  const state = readState(dir)
  return state === null || state === UNREADABLE ? null : state.person
}

/** Whether `known` holds a removal of `device`. Every entry of a trusted set verified. */
export const isRemoved = (known: KnownSet, device: PublicKeyHex): boolean => known.removals.some((removal) => removal.subject === device)

/** Forgets the code key of the request this computer waits on. */
export function dropPending(memory: Memory): void {
  memory.pending?.key.wipe()
  memory.pending = null
}
