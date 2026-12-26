// Published blocks (the N3 plan's sections 4.6 and 4.15): the write that publishes them,
// unpublishes them and stores an author's card, and the reads of one block and of an
// author's list. A write is judged whole before a row is touched, and applied whole or not
// at all. Anyone may send a signed document (D14), so what is held at an address is
// replaced only by something signed later, or by the same version signed again on another
// computer.

import { checkSignedBlock, checkSignedProfile, checkSignedTombstone, laterProfile, stampOf } from '@aleph/identity'
import type {
  BlockListAnswer,
  DeviceRemoval,
  DigestHex,
  InstanceError,
  ProfileResult,
  PublicKeyHex,
  PublishResult,
  SignedBlock,
  SignedProfile,
  SignedTombstone,
  SignerProof,
  UnpublishResult,
  WriteBlocksAnswer,
} from '@aleph/shared'
import type { Store } from '../db/store.js'
import { aheadOfClock, bytesOf, documentIn, storable } from './documents.js'
import { currentOf, releaseOf } from './handles.js'
import { quotaOf } from './quota.js'
import { accept, refuse, type ServiceResult } from './result.js'
import type { InstanceSettings } from './settings.js'
import type { Signers } from './signers.js'

interface Services {
  store: Store
  signers: Signers
  settings: InstanceSettings
}

/** Half a screen frame: phase one gives the event loop a turn once it has held it this long. */
const TURN_MS = 8
/** How many blocks a list holds when its caller doesn't say, and at most. */
const PAGE = 100
const MOST_ON_A_PAGE = 1000

type Where = NonNullable<InstanceError['item']>

/** One document of a write, as it arrived. */
interface Item {
  where: Where
  value: unknown
}

/** What a document that passed its checks is applied by. */
interface Checked {
  where: Where
  author: PublicKeyHex
  signer: PublicKeyHex
  device: PublicKeyHex
  fingerprint: DigestHex
  /** A block's `published_at`, a request's `unpublished_at`, or a card's `issued_at`. */
  signedAt: string
  document: Uint8Array
  proof: SignerProof
}
type Judged = Checked & ({ list: 'publish' | 'unpublish'; id: string } | { list: 'profile'; card: SignedProfile })

const CHECKS = { publish: checkSignedBlock, unpublish: checkSignedTombstone, profile: checkSignedProfile }

/** The address a document names, read before it is checked. A document that names none is left to its check. */
function addressOf(value: unknown, member: 'block' | 'tombstone'): string[] {
  const body = (value as Partial<Record<string, { author?: unknown; id?: unknown }>> | null)?.[member]
  return typeof body?.author === 'string' && typeof body.id === 'string' ? [JSON.stringify([body.author, body.id])] : []
}

/**
 * A write's documents in the order they are judged: the blocks, the requests to unpublish,
 * then the card. Nothing when the request doesn't have its shape: `publish` and `unpublish`
 * lists where they are given, from 1 to `most` documents, and no address twice.
 */
function itemsOf(body: unknown, most: number): Item[] | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
  const { publish = [], unpublish = [], profile } = body as { publish?: unknown; unpublish?: unknown; profile?: unknown }
  if (!Array.isArray(publish) || !Array.isArray(unpublish)) return null
  const card: Item[] = profile === undefined ? [] : [{ where: { list: 'profile' }, value: profile }]
  const count = publish.length + unpublish.length + card.length
  if (count < 1 || count > most) return null
  const addresses = [...publish.flatMap((value) => addressOf(value, 'block')), ...unpublish.flatMap((value) => addressOf(value, 'tombstone'))]
  if (new Set(addresses).size !== addresses.length) return null
  return [
    ...publish.map((value, index): Item => ({ where: { list: 'publish', index }, value })),
    ...unpublish.map((value, index): Item => ({ where: { list: 'unpublish', index }, value })),
    ...card,
  ]
}

/** The parts of a document its check passed: its time, its proof, and the address or the card. */
function partsOf(list: Where['list'], value: unknown) {
  if (list === 'publish') {
    const { block, signer } = value as SignedBlock
    return { list, id: block.id, signedAt: block.published_at, proof: signer }
  }
  if (list === 'unpublish') {
    const { tombstone, signer } = value as SignedTombstone
    return { list, id: tombstone.id, signedAt: tombstone.unpublished_at, proof: signer }
  }
  const card = value as SignedProfile
  return { list, card, signedAt: card.profile.issued_at, proof: card.signer }
}

/**
 * Phase one for one document, in the plan's order: its check, with the signer's removals;
 * the whole value's canonical form and size; its time against the clock; and a name here for
 * its author.
 */
function judge({ store, signers, settings }: Services, { where, value }: Item, at: number): ServiceResult<Judged> {
  const item = { item: where }
  const checked = CHECKS[where.list](value, { removals: signers.removalsFor(value) })
  if (!checked.ok) return refuse(checked.reason, item)
  const kept = storable(value, settings.limits.block_bytes)
  if (!kept.ok) return refuse(kept.error.code, item)
  const parts = partsOf(where.list, value)
  if (aheadOfClock(parts.signedAt, at)) return refuse('ahead-of-clock', item)
  const { author, signer, device, fingerprint } = checked
  if (currentOf(store, author) === undefined) return refuse('not-registered', item)
  return accept({ ...parts, where, author, signer, device, fingerprint, document: kept.value })
}

const aTurn = () => new Promise<void>((done) => setImmediate(done))

/**
 * Phase one for every document, the first refusal ending it. A check can take milliseconds,
 * so the loop gives way whenever it has run for `TURN_MS`, and a read or a removal that
 * arrived is served in between.
 */
async function judgeAll(services: Services, items: readonly Item[], at: number): Promise<ServiceResult<Judged[]>> {
  const judged: Judged[] = []
  let since = performance.now()
  for (const item of items) {
    const one = judge(services, item, at)
    if (!one.ok) return one
    judged.push(one.value)
    if (performance.now() - since >= TURN_MS) {
      await aTurn()
      since = performance.now()
    }
  }
  return accept(judged)
}

/**
 * The second look, inside the transaction: a removal of a signer, or the release of an
 * author, may have arrived while phase one gave way.
 */
function overtaken({ store, signers }: Services, judged: readonly Judged[]): ServiceResult<never> | null {
  for (const { where, author, signer, device } of judged) {
    if (signers.isRemoved(signer, device)) return refuse('removed', { item: where })
    if (currentOf(store, author) === undefined) return refuse('not-registered', { item: where })
  }
  return null
}

type HeldBlock = NonNullable<ReturnType<Store['blockAt']>>
type HeldCard = NonNullable<ReturnType<Store['profileOf']>>

/** Whether the computer that signed what is held signed this too. */
const sameSigner = (held: { signer: PublicKeyHex; device: PublicKeyHex }, next: Checked) => held.signer === next.signer && held.device === next.device

// The rows of section 4.6's table. Times in the wire's form sort as text. The proof that
// makes a version `resigned` is another computer's: the same computer makes the same
// signature, so what else differs is unsigned, and what is held stays.

function blockOutcome(held: HeldBlock | undefined, next: Checked): PublishResult | 'stale' | 'conflict' {
  if (held === undefined) return 'stored'
  // A tie between a block and a request to unpublish goes to the request.
  if (held.state === 'unpublished') return next.signedAt > held.signedAt ? 'stored' : 'stale'
  if (next.signedAt !== held.signedAt) return next.signedAt > held.signedAt ? 'stored' : 'stale'
  if (next.fingerprint !== held.fingerprint) return 'conflict'
  return sameSigner(held, next) ? 'unchanged' : 'resigned'
}

function tombstoneOutcome(held: HeldBlock | undefined, next: Checked): UnpublishResult | 'stale' {
  if (held === undefined) return 'unpublished'
  if (next.signedAt < held.signedAt) return 'stale'
  return held.state === 'unpublished' && next.signedAt === held.signedAt ? 'unchanged' : 'unpublished'
}

/** A card meets the stored card (section 4.15): the latest by N2's order is kept. */
function cardOutcome(held: HeldCard | undefined, next: Checked & { card: SignedProfile }): ProfileResult | 'stale' {
  if (held === undefined) return 'stored'
  if (held.fingerprint === next.fingerprint) return sameSigner(held, next) ? 'unchanged' : 'resigned'
  return laterProfile(documentIn(held.document) as SignedProfile, next.card) === next.card ? 'stored' : 'stale'
}

/** Applies one judged document to what is held, puts its result in `answer`, and answers why it can't be applied. */
function applyItem(store: Store, item: Judged, receivedAt: string, answer: WriteBlocksAnswer): 'stale' | 'conflict' | null {
  const { author, signedAt, fingerprint, signer, device, document } = item
  // What was signed at or before the time the author left stays out.
  const floor = store.authorRow(author)?.notBefore ?? ''
  if (signedAt <= floor) return 'stale'
  if (item.list === 'profile') {
    const result = cardOutcome(store.profileOf(author), item)
    if (result === 'stale') return result
    if (result !== 'unchanged') store.putProfile({ author, issuedAt: signedAt, fingerprint, signer, device, document, receivedAt })
    answer.profile = result
    return null
  }
  const held = store.blockAt(author, item.id)
  const row = { author, id: item.id, signedAt, signer, device, document, receivedAt }
  if (item.list === 'publish') {
    const result = blockOutcome(held, item)
    if (result === 'stale' || result === 'conflict') return result
    if (result !== 'unchanged') store.putBlock({ ...row, state: 'published', fingerprint })
    answer.published.push(result)
    return null
  }
  const result = tombstoneOutcome(held, item)
  if (result === 'stale') return result
  if (result !== 'unchanged') store.putBlock({ ...row, state: 'unpublished', fingerprint: null })
  answer.unpublished.push(result)
  return null
}

/** The size of the published block `item` asks to take away, or nothing when it takes none away. */
function takenAway(store: Store, item: Judged): number | undefined {
  if (item.list !== 'unpublish') return undefined
  const held = store.blockAt(item.author, item.id)
  return held?.state === 'published' ? held.document.byteLength : undefined
}

const addTo = (sums: Map<PublicKeyHex, number>, key: PublicKeyHex, bytes: number) => sums.set(key, (sums.get(key) ?? 0) + bytes)

/** Phase two, inside one transaction, which a refusal undoes. */
function applyWrite(services: Services, judged: readonly Judged[], at: number): ServiceResult<WriteBlocksAnswer> {
  const { store, signers, settings } = services
  const refusal = overtaken(services, judged)
  if (refusal !== null) return refusal
  const answer: WriteBlocksAnswer = { published: [], unpublished: [] }
  const receivedAt = stampOf(at)
  // Each author, and each person whose device statement the write may note.
  const overQuota = quotaOf(
    store,
    settings.limits,
    judged.flatMap((item) => [item.author, item.proof.statement.issuer]),
  )
  // Taking a block away is never refused for quota, so what it adds counts against no one: the
  // request where it is larger than the block, and the statement of a computer first seen with it.
  const exempt = new Map<PublicKeyHex, number>()
  for (const item of judged) {
    const block = takenAway(store, item)
    const code = applyItem(store, item, receivedAt, answer)
    if (code !== null) return refuse(code, { item: item.where })
    const noted = signers.noteDevice(item.proof, at)
    if (block === undefined) continue
    addTo(exempt, item.author, Math.max(0, item.document.byteLength - block))
    if (noted) addTo(exempt, item.proof.statement.issuer, bytesOf(item.proof.statement).byteLength)
  }
  return overQuota(exempt) ? refuse('over-quota') : accept(answer)
}

async function writeBlocks(services: Services, body: unknown, at: number): Promise<ServiceResult<WriteBlocksAnswer>> {
  const items = itemsOf(body, services.settings.limits.items_per_write)
  if (items === null) return refuse('malformed')
  const judged = await judgeAll(services, items, at)
  if (!judged.ok) return judged
  await aTurn()
  return services.store.transaction(() => applyWrite(services, judged.value, at))
}

/** Why an author's blocks can't be read here: no author by that key, or one who left. */
function authorGone(store: Store, author: PublicKeyHex): ServiceResult<never> | null {
  if (store.authorRow(author) === undefined) return refuse('not-found')
  return currentOf(store, author) === undefined ? refuse('released', releaseOf(store, author)) : null
}

/** The published block at an address, or why it can't be served, in the plan's order. */
export function servableBlock(store: Store, author: PublicKeyHex, id: string): ServiceResult<HeldBlock> {
  const gone = authorGone(store, author)
  if (gone !== null) return gone
  const held = store.blockAt(author, id)
  if (held === undefined) return refuse('not-found')
  if (held.state === 'unpublished') return refuse('unpublished', { tombstone: documentIn(held.document) as SignedTombstone })
  const removal = store.removalAt(held.signer, held.device)
  if (removal !== undefined) return refuse('withheld', { removal: documentIn(removal) as DeviceRemoval })
  return accept(held)
}

interface ListQuery {
  after?: string
  limit?: string
  device?: string
}

/** A page of an author's published blocks by id, `withheld` marked on those a removed computer signed. */
function listBlocks({ store, signers }: Services, author: PublicKeyHex, query: ListQuery): ServiceResult<BlockListAnswer> {
  const gone = authorGone(store, author)
  if (gone !== null) return gone
  const limit = Math.min(Number(query.limit ?? PAGE), MOST_ON_A_PAGE)
  // One row more than the page holds says whether there is a next page.
  const rows = store.listPublished(author, query.after, limit + 1, query.device)
  const page = rows.slice(0, limit)
  const blocks = page.map(({ id, fingerprint, signedAt, signer, device }) => ({
    id,
    fingerprint,
    published_at: signedAt,
    signer,
    device,
    ...(signers.isRemoved(signer, device) ? { withheld: true as const } : {}),
  }))
  const more = rows.length > limit ? page.at(-1)?.id : undefined
  return accept({ blocks, ...(more === undefined ? {} : { more }) })
}

/** `at` is the clock's time in milliseconds. */
export function makePublishedBlocks(store: Store, signers: Signers, settings: InstanceSettings) {
  const services: Services = { store, signers, settings }
  return {
    write: (body: unknown, at: number) => writeBlocks(services, body, at),
    /** The stored bytes of the block at an address, which are the ones that were verified. */
    read(author: PublicKeyHex, id: string): ServiceResult<Uint8Array> {
      const held = servableBlock(store, author, id)
      return held.ok ? accept(held.value.document) : held
    },
    list: (author: PublicKeyHex, query: ListQuery) => listBlocks(services, author, query),
  }
}
