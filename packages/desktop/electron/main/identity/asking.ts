// Asking, on a new computer (docs/plans/n1-identity.md, section 4.4 and D16).
// The computer makes a device key and four random words, seals the words in
// `request.sealed` and writes the request into the workspace's folder at
// `requests/<word>.json`, where `<word>` is its device key's word
// (docs/plans/n1-review2-fixes.md, section 4.4). It shows five words: that
// word, which its person types first on the computer that approves, so that
// computer reads this one file, then the four that prove it. It picks a key
// whose word no live request in the folder uses, trying up to `KEY_TRIES`
// keys, and writes its request again at each tick while it is alive, over
// anything else at its path, so a write that failed, a file deleted since or
// a file planted there gives way. At each tick it looks for the record that
// approves its key at `approvals/<its key>.json`, the one path it can name
// (docs/plans/n1-review2-fixes.md, section 4.3), so no number of names
// planted in the folder can hide it. It takes the record only when its
// statement verifies and names its key, and its seal holds under the code key
// of its words: the seal is what shows that the approver typed them, so a
// record planted by anyone else is never taken.
//
// The time bound D16 counts on is kept by this computer's own clock. A
// record's `issued_at` is chosen by whoever signed it, so it bounds nothing:
// once the request's life, the clock allowance and `SYNC_GRACE_MS` have
// passed since it asked, the computer stops taking any approval and forgets
// the words and their code key. Someone who searched the four words' 44 bits
// from the request's proof has that long, and no longer, to plant a record.
// A computer with no identity that gives its request up, by Cancel or at the
// cut-off, deletes the device key it asked with too, so an approval that
// arrives later vouches for a key no computer holds.
//
// The words never reach the folder. They rest sealed in app data, and are
// opened for one operation each: to make the code key once, and to show them
// on the page. The code key is kept in memory while the request waits.

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  APPROVAL_WORD_COUNT,
  CLOCK_SKEW_MS,
  REQUEST_LIFE_MS,
  type DeviceRecord,
  type DeviceRequest,
  type IdentityResult,
  type OutgoingRequest,
  type PublicKeyHex,
} from '@aleph/shared'
import { codeKey, isPublicKey, makeRequest, newSeed, publicKeyOf, randomWords, requestWordOf, sealHolds, Secret, stampOf, timeOf } from '@aleph/identity'
import { dropPending, isRefusal, isRemoved, localNow, readLocal, refuse, storeForNew, withSealed, type Context, type Pending } from './context.js'
import { requestOf } from './documents.js'
import type { FolderCarrier } from './folder-carrier.js'
import { removeSealed, removeState, writeKeystore, writeKnown, writeSealed, writeState } from './store.js'

/**
 * How long past its life and the clock allowance a waiting computer still
 * takes an approval: an approval made in the request's last minute can reach
 * it later through a slow sync service.
 */
export const SYNC_GRACE_MS = 10 * 60_000

/**
 * How long an approval is taken after its request was made, and kept in the
 * folder after it was issued: the request's life, the clock allowance and the
 * sync grace, 45 minutes.
 */
export const APPROVAL_WINDOW_MS = REQUEST_LIFE_MS + CLOCK_SKEW_MS + SYNC_GRACE_MS

/** The most device keys a new request tries for a word that no live request in the folder uses; the last is used whatever its path holds. */
const KEY_TRIES = 8

/** When a waiting computer stops taking an approval of a request made at `at` (ms), by its own clock. */
const cutOffOf = (at: number): number => at + APPROVAL_WINDOW_MS

/** What `request.sealed` holds: the words, when the request was made, the device that made it, and the request it wrote. */
interface Asked {
  words: string[]
  at: number
  device: PublicKeyHex
  request: DeviceRequest
}

const isWordList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length === APPROVAL_WORD_COUNT && value.every((word) => typeof word === 'string')

function askedOf(bytes: Uint8Array): Asked | null {
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    // why: a damaged file reads as no request, and the parser's message, which quotes it, is dropped.
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const { words, at, device, request } = value as Record<string, unknown>
  if (!isWordList(words) || typeof at !== 'number' || !isPublicKey(device)) return null
  const written = requestOf(request, device)
  return written === null ? null : { words, at, device, request: written }
}

/** The request this computer waits on, opened for one operation, or null when there is none or it won't open now. */
async function openAsked(ctx: Context): Promise<Asked | null> {
  if (!existsSync(join(ctx.dir, 'request.sealed'))) return null
  const opened = await withSealed(ctx, 'request', askedOf)
  return opened.ok ? opened.value : null
}

/**
 * What the page shows of this computer's request, or null with none (or with
 * the store locked): five words, the request's own word first. Once the
 * cut-off dropped it, the page still says that it ran out, with no words.
 */
export async function outgoingOf(ctx: Context): Promise<OutgoingRequest | null> {
  const asked = await openAsked(ctx)
  if (asked === null) return ctx.memory.ranOut === null ? null : { words: [], expiresAt: ctx.memory.ranOut, expired: true }
  const ends = asked.at + REQUEST_LIFE_MS
  return { words: [requestWordOf(asked.device), ...asked.words], expiresAt: stampOf(ends), expired: ctx.clock() > ends }
}

/** Deletes the folder's request of `device` and the approval of it: the request is over, taken or given up. */
function clearFolder(carrier: FolderCarrier | null, device: PublicKeyHex): void {
  carrier?.deleteRequest(device)
  carrier?.deleteApproval(device)
}

/** Deletes this computer's request: its file in the folder and the approval of it, its sealed words, and its code key. */
export async function forgetRequest(ctx: Context): Promise<void> {
  const device = ctx.memory.pending?.device ?? (await openAsked(ctx))?.device
  if (device !== undefined) clearFolder(ctx.carrier(), device)
  removeSealed(ctx.dir, 'request')
  dropPending(ctx.memory)
  ctx.memory.ranOut = null
}

/**
 * Ends a request past its cut-off: its file and the approval of it, its
 * sealed words and its code key go, and the page says it ran out. A computer
 * with no identity forgets the device key it asked with, as Cancel does.
 */
function endRequest(ctx: Context, device: PublicKeyHex, at: number): void {
  clearFolder(ctx.carrier(), device)
  removeSealed(ctx.dir, 'request')
  if (readLocal(ctx.dir).kind === 'none') removeSealed(ctx.dir, 'device')
  dropPending(ctx.memory)
  ctx.memory.ranOut = stampOf(at + REQUEST_LIFE_MS)
}

async function sealAll(ctx: Context, sealed: Array<['device' | 'request', Uint8Array]>): Promise<IdentityResult | null> {
  for (const [name, bytes] of sealed) {
    const written = await writeSealed(ctx.dir, name, ctx.store, bytes)
    if (!written.ok) return refuse(written.reason)
  }
  return null
}

/**
 * Makes the request of a new device key, seals it with its words, keeps its
 * code key in memory and writes it to the folder. A write that fails is
 * logged, and the next tick writes it again.
 */
async function makeAsk(ctx: Context, carrier: FolderCarrier, device: Secret): Promise<IdentityResult> {
  const words = randomWords(APPROVAL_WORD_COUNT)
  const at = ctx.clock()
  const pub = device.use(publicKeyOf)
  const key = new Secret(await codeKey(words, pub))
  const request = key.use((code) => device.use((seed) => makeRequest(seed, code, { name: ctx.deviceName, platform: ctx.platform }, at)))
  const asked = new TextEncoder().encode(JSON.stringify({ words, at, device: pub, request } satisfies Asked))
  try {
    const record = ctx.store.record()
    if (record === null) {
      key.wipe()
      return refuse('locked')
    }
    writeKeystore(ctx.dir, record)
    const refused = await device.use((seed) =>
      sealAll(ctx, [
        ['device', seed],
        ['request', asked],
      ]),
    )
    if (refused !== null) {
      key.wipe()
      return refused
    }
    ctx.memory.deviceOpens = true
  } finally {
    asked.fill(0)
  }
  ctx.memory.pending = { device: pub, at, request, key }
  ctx.memory.ranOut = null
  carrier.writeRequest(request)
  return { ok: true }
}

/**
 * Asks for approval of this computer. It needs an open workspace, and no
 * identity here other than a removed one that doesn't hold the key, whose
 * state is forgotten: the computer asks with a new device key. It never
 * deletes the person's key (docs/plans/n1-review2-fixes.md, R18): a removed
 * computer that holds it is refused, and its page offers to use it again or
 * to forget the key first. Keys that can't be read are left for the recovery
 * sheet, since a file that won't open now may open once the key store
 * answers. A request still alive is kept as it is, and written again.
 */
export async function ask(ctx: Context): Promise<IdentityResult> {
  const carrier = ctx.carrier()
  if (carrier === null) return refuse('no-workspace')
  const local = await localNow(ctx)
  if (local.kind === 'unreadable') return refuse('key-store')
  if (local.kind === 'identity' && (local.holdsKey || !isRemoved(local.known, local.state.device))) return refuse('exists')
  const store = await storeForNew(ctx.store, null)
  if (isRefusal(store)) return store
  const pending = await pendingOf(ctx)
  if (pending !== null && ctx.clock() <= pending.at + REQUEST_LIFE_MS) {
    carrier.writeRequest(pending.request)
    return { ok: true }
  }
  await forgetRequest(ctx)
  if (local.kind === 'identity') removeState(ctx.dir)
  const device = freeKey(carrier, ctx.clock())
  try {
    return await makeAsk(ctx, carrier, device)
  } finally {
    device.wipe()
  }
}

/**
 * A new device key whose word no request alive at `at` uses in the folder
 * (R14), so two computers asking in one workspace don't share a path. After
 * `KEY_TRIES` keys the last is used whatever its path holds: it writes its
 * request over what is there, at each tick.
 */
function freeKey(carrier: FolderCarrier, at: number): Secret {
  for (let tries = 1; ; tries++) {
    const seed = newSeed()
    const there = carrier.requestAt(requestWordOf(publicKeyOf(seed)), at)
    if (there === null || !there.alive || tries >= KEY_TRIES) return new Secret(seed)
    seed.fill(0)
  }
}

/** Cancels this computer's request. A computer with no identity forgets the device key it asked with. */
export async function cancelAsk(ctx: Context): Promise<IdentityResult> {
  await forgetRequest(ctx)
  if (readLocal(ctx.dir).kind === 'none') removeSealed(ctx.dir, 'device')
  return { ok: true }
}

/**
 * The request this computer waits on, with its code key made once from the
 * sealed words. Null when there is none, when the store is locked, and when
 * its cut-off has passed, which ends it before any code key is made.
 */
async function pendingOf(ctx: Context): Promise<Pending | null> {
  const pending = ctx.memory.pending
  if (pending !== null) {
    if (ctx.clock() <= cutOffOf(pending.at)) return pending
    endRequest(ctx, pending.device, pending.at)
    return null
  }
  const asked = await openAsked(ctx)
  if (asked === null) return null
  if (ctx.clock() > cutOffOf(asked.at)) {
    endRequest(ctx, asked.device, asked.at)
    return null
  }
  ctx.memory.pending = { device: asked.device, at: asked.at, request: asked.request, key: new Secret(await codeKey(asked.words, asked.device)) }
  return ctx.memory.pending
}

/**
 * Whether `record` approves the request `pending` waits on: sealed under its
 * code key, and stamped by the approver within the request's life and the
 * allowance for clocks that disagree. The stamp is the signer's choice, so it
 * bounds nothing on its own: the cut-off by this computer's clock does
 * (`pendingOf`). The record's statement was checked when it was read (it
 * verifies and names this device).
 */
function approves(record: DeviceRecord, pending: Pending): boolean {
  const issued = timeOf(record.statement.issued_at)
  if (issued === null || issued < pending.at - CLOCK_SKEW_MS || issued > pending.at + REQUEST_LIFE_MS + CLOCK_SKEW_MS) return false
  return pending.key.use((key) => sealHolds(record, key))
}

/** Takes an approval: this computer is the person's from here on, holding no person key. */
function accept(ctx: Context, carrier: FolderCarrier, record: DeviceRecord, pending: Pending): void {
  writeKnown(ctx.dir, { v: 1, devices: [record], removals: [], holders: [] })
  // An approval comes from a computer whose sheet was confirmed (D15), so it counts as confirmed here too.
  writeState(ctx.dir, { v: 1, person: record.statement.issuer, device: pending.device, statement: record.statement, sheetConfirmed: true, earlier: [] })
  clearFolder(carrier, pending.device)
  removeSealed(ctx.dir, 'request')
  dropPending(ctx.memory)
}

/**
 * The tick's half on a computer that waits. Past the cut-off it ends the
 * request (`pendingOf`). Before it, it takes the approval at its own key's
 * path when one is there, and otherwise writes its request again while it is
 * alive, or deletes it from the folder once it ran out: a request that ran
 * out still takes an approval made while it was alive, which a slow sync can
 * bring late.
 */
export async function awaitApproval(ctx: Context): Promise<void> {
  const pending = await pendingOf(ctx)
  if (pending === null) return
  const carrier = ctx.carrier()
  if (carrier === null) return
  const record = carrier.approval(pending.device)
  if (record !== null && approves(record, pending)) {
    accept(ctx, carrier, record, pending)
    return
  }
  if (ctx.clock() <= pending.at + REQUEST_LIFE_MS) carrier.writeRequest(pending.request)
  else carrier.deleteRequest(pending.device)
}
