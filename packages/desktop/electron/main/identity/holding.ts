// What a computer that holds the person's key does for the others
// (docs/plans/n1-identity.md, section 4.4, D15, D16 and D8): it approves a new
// computer when the person types the five words that computer shows, and it
// removes a computer for good.
//
// The first word names the request's file, `requests/<word>.json`
// (docs/plans/n1-review2-fixes.md, section 4.4), so the computer reads that
// one file whatever else the folder holds, and builds no path from typed text
// that isn't a word of the list. Nothing of a request is shown before the
// words prove it: the name a request carries reaches the page only in the
// answer to an approval that succeeded. A request is believed only once it
// verifies (`documents.ts`): signed by the device it names and alive. The
// other four words are believed only once the request's proof holds under
// their code key. Each wrong answer costs one of
// five tries, after which the request is dead and the new computer asks again
// with new words. The tries are counted in memory: a restart gives five more,
// which the 47 ms of each guess and the 44 bits of four words make worthless
// to an attacker.

import { APPROVAL_TRIES, REQUEST_WORD_COUNT, type DeviceRecord, type DeviceRequest, type IdentityResult, type PublicKeyHex } from '@aleph/shared'
import { codeKey, isListWord, makeDeviceStatement, makeRemoval, proofHolds, sealOf, Secret } from '@aleph/identity'
import { isRefusal, isRemoved, readLocal, refuse, withPersonKey, type Context, type Local, type Refusal } from './context.js'
import { writeKnown } from './store.js'

type Identity = Extract<Local, { kind: 'identity' }>

/** The key under which tries are counted: a request is its device and its time, so a new request starts with five. */
const triesKey = (request: DeviceRequest): string => `${request.device} ${request.requested_at}`

/** Tries left for `request`. */
const triesLeft = (ctx: Context, request: DeviceRequest): number => ctx.memory.tries.get(triesKey(request)) ?? APPROVAL_TRIES

/** This computer's identity when it stands, holds the key, and its store is open, else the refusal. */
function holding(ctx: Context): Identity | Refusal {
  const local = readLocal(ctx.dir)
  if (local.kind !== 'identity' || isRemoved(local.known, local.state.device) || !local.holdsKey) return refuse('not-holder')
  return ctx.store.locked() ? refuse('locked') : local
}

/** Signs the statement of `device` and writes its record, sealed under the code key `key`, to `known.json` and the folder, and its approval beside it. */
async function approveWith(ctx: Context, local: Identity, request: DeviceRequest, key: Secret): Promise<IdentityResult<{ name: string }>> {
  const signed = await withPersonKey(ctx, local.state.person, (seed) => makeDeviceStatement(seed, request.device, ctx.clock()))
  if (!signed.ok) return signed
  const statement = signed.value
  const record: DeviceRecord = { v: 1, statement, name: request.name, platform: request.platform, seal: key.use((code) => sealOf(statement, code)) }
  writeKnown(ctx.dir, { ...local.known, devices: [...local.known.devices, record] })
  const carrier = ctx.carrier()
  carrier?.writeRecord(record)
  // The new computer can't name the record's path under the person: it reads this copy by its own key.
  carrier?.writeApproval(record)
  ctx.memory.tries.delete(triesKey(request))
  return { ok: true, name: request.name }
}

/**
 * Approves the computer whose request is filed under the first of `typed`,
 * when the other four are the words it shows. The words are trimmed and
 * lower-cased. Needs the key here, an open store and a confirmed sheet
 * (D15), and at that word a request that verifies, of a device neither
 * approved nor removed, alive and with tries left. Answers the name the
 * request carries.
 */
export async function approve(ctx: Context, typed: readonly string[]): Promise<IdentityResult<{ name: string }>> {
  const local = holding(ctx)
  if (isRefusal(local)) return local
  if (!local.state.sheetConfirmed) return refuse('sheet-unconfirmed')
  const [word, ...words] = typed.map((each) => each.trim().toLowerCase())
  if (word === undefined || typed.length !== REQUEST_WORD_COUNT) return refuse('word-count')
  // Text that isn't a word of the list names no file, and nothing is read for it.
  if (!isListWord(word)) return refuse('unknown-device')
  const carrier = ctx.carrier()
  if (carrier === null) return refuse('no-workspace')
  const found = carrier.requestAt(word, ctx.clock())
  if (found === null) return refuse('unknown-device')
  const { device } = found.request
  // A removed device is checked first: its record is still known, and it is no longer one of the person's devices.
  if (isRemoved(local.known, device)) return refuse('unknown-device')
  if (local.known.devices.some((record) => record.statement.subject === device)) return refuse('exists')
  const left = triesLeft(ctx, found.request)
  if (!found.alive || left <= 0) return refuse('expired')
  const key = new Secret(await codeKey(words, device))
  try {
    if (key.use((code) => proofHolds(found.request, code))) return await approveWith(ctx, local, found.request, key)
    ctx.memory.tries.set(triesKey(found.request), left - 1)
    return refuse('wrong-words', { triesLeft: left - 1 })
  } finally {
    key.wipe()
  }
}

/**
 * Removes the computer `device` for good: the person's key signs a removal,
 * written to `known.json` and the folder. The computer in use can't remove
 * itself, so no one strands themselves by accident.
 */
export async function remove(ctx: Context, device: PublicKeyHex): Promise<IdentityResult> {
  const local = holding(ctx)
  if (isRefusal(local)) return local
  const known = local.known.devices.some((record) => record.statement.subject === device)
  if (!known || device === local.state.device) return refuse('unknown-device')
  if (isRemoved(local.known, device)) return { ok: true }
  const made = await withPersonKey(ctx, local.state.person, (seed) => makeRemoval(seed, device, ctx.clock()))
  if (!made.ok) return made
  writeKnown(ctx.dir, { ...local.known, removals: [...local.known.removals, made.value] })
  ctx.carrier()?.writeRemoval(made.value)
  return { ok: true }
}
