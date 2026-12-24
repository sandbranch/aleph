// The person's key on this computer (docs/plans/n1-identity.md, section 4.4,
// D12 to D15): setting up a new identity, showing and checking the recovery
// sheet, and recovering from it, either on a computer with no identity or on
// an approved computer that doesn't hold the key ("Keep my key here too").
// The key rests where it was made or typed, and nowhere else (Q1, option A).
//
// A removal can't take the key back from a computer that holds it
// (docs/plans/n1-review2-fixes.md, DF4). A removed computer that still holds
// it can do two things, each at its person's word: vouch for a new device key
// of its own with the key it holds (`rejoin`), or delete its copy of the key
// (`forgetKey`). Nothing else deletes or replaces the key: a new identity is
// made only where there is none (DF5).
//
// A seed is held in a `Secret` and wiped once its operation is done. The
// sheet's words leave the main process in two answers alone: set-up's, once,
// and the sheet's own channel on a computer that holds the key.

import { randomInt } from 'node:crypto'
import { RECOVERY_WORD_COUNT, type DeviceRecord, type IdentityResult, type PublicKeyHex } from '@aleph/shared'
import { makeDeviceStatement, makeHolder, newSeed, publicKeyOf, Secret, seedOf, wordsOf } from '@aleph/identity'
import { forgetRequest } from './asking.js'
import {
  heldBefore,
  isRefusal,
  isRemoved,
  localNow,
  personBefore,
  readLocal,
  refuse,
  storeForNew,
  withPersonKey,
  type Context,
  type HeldBefore,
  type Local,
  type Refusal,
} from './context.js'
import { folderIdentityOf } from './folder-identity.js'
import type { KeyStore } from './key-store.js'
import { removeSealed, writeKeystore, writeKnown, writeSealed, writeState } from './store.js'

/** How many of the sheet's words a check asks for (D15). */
const ASKED = 3
/** The fewest letters that name a word of the list on their own. */
const PREFIX = 4

type Identity = Extract<Local, { kind: 'identity' }>

/**
 * Writes a new identity on this computer, sealed with `store`: its files in
 * the order that leaves no identity if it stops part-way (`keystore.json`,
 * `device.sealed`, `person.sealed`, `known.json`, then `state.json`). The
 * record of this computer has no seal, since no request made it, and its
 * holder statement says that it holds the key.
 */
async function writeIdentity(
  ctx: Context,
  store: KeyStore,
  seeds: { person: Uint8Array; device: Uint8Array },
  sheetConfirmed: boolean,
  before: HeldBefore | null,
): Promise<IdentityResult> {
  const keystore = store.record()
  if (keystore === null) return refuse('locked')
  const device = publicKeyOf(seeds.device)
  const at = ctx.clock()
  const statement = makeDeviceStatement(seeds.person, device, at)
  const holder = makeHolder(seeds.person, device, at)
  const record: DeviceRecord = { v: 1, statement, name: ctx.deviceName, platform: ctx.platform, seal: null }
  writeKeystore(ctx.dir, keystore)
  for (const [name, bytes] of [
    ['device', seeds.device],
    ['person', seeds.person],
  ] as const) {
    const written = await writeSealed(ctx.dir, name, store, bytes)
    if (!written.ok) return refuse(written.reason)
  }
  // A recovery of the same identity keeps what this computer knew of it: its earlier key's record stays listed, and marked.
  const known = before?.known ?? { v: 1, devices: [], removals: [], holders: [] }
  writeKnown(ctx.dir, { v: 1, devices: [record, ...known.devices], removals: known.removals, holders: [holder, ...known.holders] })
  writeState(ctx.dir, { v: 1, person: statement.issuer, device, statement, sheetConfirmed, earlier: before?.earlier ?? [] })
  ctx.carrier()?.writeHolder(holder)
  ctx.store = store
  ctx.memory.challenge = null
  ctx.memory.deviceOpens = true
  return { ok: true }
}

/**
 * A new identity from `person`, with a new device key, after forgetting any
 * request this computer made. A recovery passes what this computer's data held
 * of the same identity (`heldBefore`), and a set-up passes null.
 */
async function startWith(ctx: Context, store: KeyStore, person: Secret, sheetConfirmed: boolean, before: HeldBefore | null): Promise<IdentityResult> {
  await forgetRequest(ctx)
  const device = new Secret(newSeed())
  try {
    return await person.use((personSeed) =>
      device.use((deviceSeed) => writeIdentity(ctx, store, { person: personSeed, device: deviceSeed }, sheetConfirmed, before)),
    )
  } finally {
    device.wipe()
  }
}

/** Whether this computer has an identity that stands: one that reads and was not removed. */
const standing = (local: Local): local is Identity => local.kind === 'identity' && !isRemoved(local.known, local.state.device)

/**
 * Sets up a new identity and answers its 24 words, once. Refused wherever
 * this computer has an identity, a removed one or one whose keys can't be
 * read included (DF5): only the recovery sheet replaces those.
 */
export async function create(ctx: Context, passphrase: string | null): Promise<IdentityResult<{ words: string[] }>> {
  if ((await localNow(ctx)).kind !== 'none') return refuse('exists')
  const store = await storeForNew(ctx.store, passphrase)
  if (isRefusal(store)) return store
  const person = new Secret(newSeed())
  try {
    const made = await startWith(ctx, store, person, false, null)
    return made.ok ? { ok: true, words: person.use(wordsOf) } : made
  } finally {
    person.wipe()
  }
}

/** The person's key, typed, on an approved computer that doesn't hold it: it must be the same person's. */
async function keepKeyHere(ctx: Context, local: Identity, person: Secret, passphrase: string | null): Promise<IdentityResult> {
  if (person.use(publicKeyOf) !== local.state.person) return refuse('other-identity')
  if (local.holdsKey) return refuse('exists')
  if (ctx.store.locked()) {
    if (passphrase === null) return refuse('locked')
    const unlocked = await ctx.store.unlock(passphrase)
    if (!unlocked.ok) return refuse(unlocked.reason === 'unreadable' ? 'key-store' : unlocked.reason)
  }
  const written = await person.use((seed) => writeSealed(ctx.dir, 'person', ctx.store, seed))
  if (!written.ok) return refuse(written.reason)
  // The other computers learn that this one holds the key, so each counts the holders alike.
  const holder = person.use((seed) => makeHolder(seed, local.state.device, ctx.clock()))
  writeKnown(ctx.dir, { ...local.known, holders: [...local.known.holders, holder] })
  ctx.carrier()?.writeHolder(holder)
  // Every word was typed, which is more than the check asks.
  writeState(ctx.dir, { ...local.state, sheetConfirmed: true })
  return { ok: true }
}

/**
 * Holds the typed key against what this computer knows before a recovery
 * writes anything (docs/plans/n1-review2-fixes.md, DF6): the person its
 * `state.json` names, else the open workspace's folder, where the typed key
 * should have a record or the folder should hold no identity. One wrong word
 * in 24 still makes a valid sheet about once in 256 slips. Null when they
 * agree or there is nothing to hold it against, else the refusal that shows
 * both keys.
 */
function disagreement(ctx: Context, typed: PublicKeyHex): Refusal | null {
  const before = personBefore(ctx.dir)
  if (before !== null) return before === typed ? null : refuse('other-identity', { other: { typed, expected: before, of: 'computer' } })
  const carrier = ctx.carrier()
  if (carrier === null || carrier.listRecords(typed).length > 0) return null
  const made = folderIdentityOf(carrier)
  return made === null ? null : refuse('other-identity', { other: { typed, expected: made.person, of: 'workspace' } })
}

/**
 * Brings the identity back from the typed sheet. On a computer with no
 * identity, or one that can't be read or was removed, the words make the
 * person's key and a new device key, and the sheet counts as confirmed. On
 * an approved computer without the key, the words must be its person's, and
 * the computer becomes one that holds it. Elsewhere, words that make another
 * identity than the computer's or the workspace's write nothing and answer
 * both keys, until the person sends them again with `other` true, which
 * starts the typed identity here with nothing kept of the other.
 */
export async function recover(ctx: Context, text: string, passphrase: string | null, other: boolean): Promise<IdentityResult> {
  const seed = seedOf(text)
  if (!(seed instanceof Uint8Array)) {
    const { reason, word, text: typed } = seed
    return refuse(reason, { ...(word === undefined ? {} : { word }), ...(typed === undefined ? {} : { text: typed }) })
  }
  const person = new Secret(seed)
  try {
    const local = await localNow(ctx)
    if (standing(local)) return await keepKeyHere(ctx, local, person, passphrase)
    const typed = person.use(publicKeyOf)
    const differs = other ? null : disagreement(ctx, typed)
    if (differs !== null) return differs
    const store = await storeForNew(ctx.store, passphrase)
    if (isRefusal(store)) return store
    // The device key the data held is not removed by itself: it may be another computer's, whose data was copied here (Remove asks first).
    return await startWith(ctx, store, person, true, heldBefore(ctx.dir, typed))
  } finally {
    person.wipe()
  }
}

/** This computer's identity when it stands and holds the key, else the refusal. */
function holder(ctx: Context): Identity | Refusal {
  const local = readLocal(ctx.dir)
  return standing(local) && local.holdsKey ? local : refuse('not-holder')
}

/** The sheet's 24 words again, on a computer that holds the key. */
export async function sheet(ctx: Context): Promise<IdentityResult<{ words: string[] }>> {
  const local = holder(ctx)
  if (isRefusal(local)) return local
  const opened = await withPersonKey(ctx, local.state.person, wordsOf)
  return opened.ok ? { ok: true, words: opened.value } : opened
}

/** Three places of the sheet, 1-based and in order, kept in memory for the check that follows. */
export function challenge(ctx: Context): IdentityResult<{ ask: number[] }> {
  const local = holder(ctx)
  if (isRefusal(local)) return local
  const places = new Set<number>()
  while (places.size < ASKED) places.add(randomInt(RECOVERY_WORD_COUNT) + 1)
  const ask = [...places].sort((a, b) => a - b)
  ctx.memory.challenge = ask
  return { ok: true, ask }
}

/** Whether a typed answer is the sheet's word: the whole word, or four or more of its first letters, in any case. */
function matches(answer: string, word: string): boolean {
  const typed = answer.trim().toLowerCase()
  return typed === word || (typed.length >= PREFIX && word.startsWith(typed))
}

/** The place of the first answer that isn't its word, or null when all match. */
function firstMismatch(words: readonly string[], ask: readonly number[], answers: readonly string[]): number | null {
  for (const [index, place] of ask.entries()) {
    if (!matches(answers[index] ?? '', words[place - 1] ?? '')) return place
  }
  return null
}

/** Checks the answers to the last challenge, and marks the sheet confirmed when every one matches. */
export async function confirmSheet(ctx: Context, answers: readonly string[]): Promise<IdentityResult> {
  const local = holder(ctx)
  if (isRefusal(local)) return local
  const ask = ctx.memory.challenge
  if (ask === null) return refuse('expired')
  if (answers.length !== ask.length) return refuse('word-count')
  const checked = await withPersonKey(ctx, local.state.person, (seed) => firstMismatch(wordsOf(seed), ask, answers))
  if (!checked.ok) return checked
  if (checked.value !== null) return refuse('wrong-words', { word: checked.value })
  writeState(ctx.dir, { ...local.state, sheetConfirmed: true })
  ctx.memory.challenge = null
  return { ok: true }
}

/** This computer's identity when it was removed and still holds the key, else the refusal. */
function removedHolder(ctx: Context): Identity | Refusal {
  const local = readLocal(ctx.dir)
  return local.kind === 'identity' && isRemoved(local.known, local.state.device) && local.holdsKey ? local : refuse('not-holder')
}

/**
 * "Use this computer again": a removed computer that holds the key vouches,
 * with that key, for a new device key of its own, and becomes one of the
 * person's computers again. It writes `device.sealed`, then `known.json` with
 * the new record and holder statement, then `state.json` with the new device,
 * keeping the rest of the state (`earlier` included). The removed key stays
 * removed.
 */
export async function rejoin(ctx: Context): Promise<IdentityResult> {
  const local = removedHolder(ctx)
  if (isRefusal(local)) return local
  if (ctx.store.locked()) return refuse('locked')
  const device = new Secret(newSeed())
  try {
    const key = device.use(publicKeyOf)
    const at = ctx.clock()
    const made = await withPersonKey(ctx, local.state.person, (seed) => ({ statement: makeDeviceStatement(seed, key, at), holder: makeHolder(seed, key, at) }))
    if (!made.ok) return made
    const written = await device.use((seed) => writeSealed(ctx.dir, 'device', ctx.store, seed))
    if (!written.ok) return refuse(written.reason)
    const { statement, holder } = made.value
    const record: DeviceRecord = { v: 1, statement, name: ctx.deviceName, platform: ctx.platform, seal: null }
    writeKnown(ctx.dir, { ...local.known, devices: [record, ...local.known.devices], holders: [holder, ...local.known.holders] })
    writeState(ctx.dir, { ...local.state, device: key, statement })
    ctx.carrier()?.writeHolder(holder)
    ctx.memory.deviceOpens = true
    return { ok: true }
  } finally {
    device.wipe()
  }
}

/**
 * "Forget my key here": a removed computer that holds the key deletes its
 * copy of it. It is then a removed computer like any other, which asks for
 * approval again.
 */
export function forgetKey(ctx: Context): IdentityResult {
  const local = removedHolder(ctx)
  if (isRefusal(local)) return local
  removeSealed(ctx.dir, 'person')
  ctx.memory.challenge = null
  return { ok: true }
}
