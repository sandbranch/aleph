// What the Identity page shows (docs/plans/n1-identity.md, sections 4.1 and
// 4.6), worked out from app data and the open workspace's folder. Every
// record and removal it lists passed its check (`documents.ts`). It shows no
// request of another computer: a request is read only at the word its person
// types, when approving (docs/plans/n1-review2-fixes.md, section 4.4), so
// nothing a stranger writes to the folder reaches the page unproved.

import type { IdentityDevice, IdentityView, KeyStoreKind } from '@aleph/shared'
import { outgoingOf } from './asking.js'
import { isRemoved, localNow, type Context, type Local } from './context.js'
import { folderIdentityOf } from './folder-identity.js'

type Identity = Extract<Local, { kind: 'identity' }>

async function noneView(ctx: Context, keyStore: KeyStoreKind): Promise<IdentityView> {
  const carrier = ctx.carrier()
  return {
    available: true,
    status: 'none',
    keyStore,
    // A passphrase store recorded and not unlocked: the page asks to unlock it, never to choose one.
    locked: ctx.store.locked() && ctx.store.record() !== null,
    workspaceOpen: carrier !== null,
    folderIdentity: carrier === null ? null : folderIdentityOf(carrier),
    request: await outgoingOf(ctx),
  }
}

/**
 * The person's computers: this one first, then by when each was approved. A
 * removed one carries when. A key this computer's data held before a recovery
 * is marked `earlier` until it is removed. A computer holds the key when a
 * known holder statement names it and it has no removal; this computer's row
 * also needs the key file here (`readLocal`).
 */
function devicesOf(ctx: Context, local: Identity): IdentityDevice[] {
  const { state, known } = local
  const removedAt = new Map(known.removals.map((removal) => [removal.subject, removal.issued_at]))
  const earlier = new Set(state.earlier)
  const holders = new Set(known.holders.map((holder) => holder.subject))
  const records = known.devices.some((record) => record.statement.subject === state.device)
    ? known.devices
    : [{ v: 1 as const, statement: state.statement, name: ctx.deviceName, platform: ctx.platform, seal: null }, ...known.devices]
  return records
    .map((record) => ({
      device: record.statement.subject,
      name: record.name,
      platform: record.platform,
      approvedAt: record.statement.issued_at,
      thisDevice: record.statement.subject === state.device,
      removedAt: removedAt.get(record.statement.subject) ?? null,
      earlier: earlier.has(record.statement.subject) && !removedAt.has(record.statement.subject),
      holdsKey:
        !removedAt.has(record.statement.subject) && (record.statement.subject === state.device ? local.holdsKey : holders.has(record.statement.subject)),
    }))
    .sort((a, b) => Number(b.thisDevice) - Number(a.thisDevice) || a.approvedAt.localeCompare(b.approvedAt) || a.device.localeCompare(b.device))
}

/**
 * The computers that hold the key: each with a holder statement and no
 * removal. Every computer of the identity merges the same statements from
 * the folder, so each counts the same, with one exception: a recovered
 * computer leaves out its earlier keys, which the others don't know as such.
 * A reset key store or damaged data loses that key for good, and counting it
 * would hide the note that this computer alone holds the key.
 */
function holdersOf(local: Identity): number {
  const earlier = new Set(local.state.earlier)
  return new Set(local.known.holders.map((holder) => holder.subject).filter((device) => !isRemoved(local.known, device) && !earlier.has(device))).size
}

function identityView(ctx: Context, local: Identity, keyStore: KeyStoreKind): IdentityView {
  const { state, holdsKey } = local
  const removed = isRemoved(local.known, state.device)
  return {
    available: true,
    status: removed ? 'removed' : 'ready',
    keyStore,
    locked: ctx.store.locked(),
    person: state.person,
    holdsKey,
    holders: holdersOf(local),
    sheetConfirmed: state.sheetConfirmed,
    canShare: !removed && state.sheetConfirmed,
    devices: devicesOf(ctx, local),
  }
}

/** What the page shows now. */
export async function viewOf(ctx: Context): Promise<IdentityView> {
  const keyStore = ctx.store.kind
  if (keyStore === 'system' && !(await ctx.store.available())) return { available: true, status: 'unavailable', keyStore }
  const local = await localNow(ctx)
  if (local.kind === 'none') return noneView(ctx, keyStore)
  if (local.kind === 'unreadable') return { available: true, status: 'unreadable', keyStore }
  return identityView(ctx, local, keyStore)
}
