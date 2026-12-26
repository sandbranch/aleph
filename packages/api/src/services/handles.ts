// Names (the N3 plan's section 4.7): claiming one, renaming, leaving the instance, and what
// a name or an author answers. A name is what a reader trusts to find a key, so a name a key
// once held here never passes to another, and a claim or a release that was overtaken by a
// later one is refused, however often it is sent again. Both are held to the instance's
// limit on a document's size, and a claim to its limit on an author's bytes.

import { canonicalJson, checkSignedHandleClaim, checkSignedHandleRelease, stampOf } from '@aleph/identity'
import {
  type AuthorAnswer,
  type ClaimAnswer,
  type HandleAnswer,
  type HandleClaimBody,
  type InstanceErrorCode,
  type PublicKeyHex,
  type ReleaseAnswer,
  type SignedHandleClaim,
  type SignedHandleRelease,
  type SignedProfile,
  type WellKnownAnswer,
} from '@aleph/shared'
import type { Store } from '../db/store.js'
import { aheadOfClock, bytesOf, documentIn, storable } from './documents.js'
import { quotaOf } from './quota.js'
import { accept, refuse, type ServiceResult } from './result.js'
import type { InstanceSettings } from './settings.js'
import type { Signers } from './signers.js'

interface Services {
  store: Store
  signers: Signers
  settings: InstanceSettings
}

/** The name the author goes by today. An author with none has left the instance, or never claimed one. */
export const currentOf = (store: Store, author: PublicKeyHex) => store.namesOf(author).find((row) => row.state === 'current')

/** Makes `signed` the current name of its author, over the row the name had. */
function putCurrent(store: Store, signed: SignedHandleClaim, at: number): void {
  const { name, author, claimed_at: claimedAt } = signed.claim
  store.putName({ name, author, state: 'current', claimedAt, document: bytesOf(signed), receivedAt: stampOf(at) })
}

/**
 * Makes the author's row for a first claim, when this instance gives that key a name. A key
 * whose author left comes back only with a claim signed after the release.
 */
function admit({ store, settings }: Services, { author, claimed_at: claimedAt }: HandleClaimBody, at: number): InstanceErrorCode | null {
  const row = store.authorRow(author)
  if (row === undefined) {
    if (settings.registration === 'listed' && !settings.registrationKeys.includes(author)) return 'registration-closed'
    store.addAuthor(author, stampOf(at))
    return null
  }
  // Times in the wire's form sort as text.
  return row.notBefore !== null && claimedAt <= row.notBefore ? 'stale' : null
}

/** Gives the author the claim's name, or keeps the latest claim of the name they have. */
function takeName({ store, settings }: Services, signed: SignedHandleClaim, at: number): ClaimAnswer['result'] | 'stale' | 'too-many-names' {
  const { name, author, claimed_at: claimedAt } = signed.claim
  const current = currentOf(store, author)
  if (current?.name === name) {
    if (claimedAt > current.claimedAt) putCurrent(store, signed, at)
    return 'unchanged'
  }
  if (current !== undefined && claimedAt <= current.claimedAt) return 'stale'
  // A name the author once had is theirs already, so going back to it adds none.
  if (store.nameRow(name) === undefined && store.namesOf(author).length >= settings.limits.names_per_author) return 'too-many-names'
  if (current !== undefined) store.setNameState(current.name, 'former')
  putCurrent(store, signed, at)
  return current === undefined ? 'claimed' : 'renamed'
}

/** What a claim that passed its own checks does to the names, inside one transaction. */
function applyClaim(services: Services, signed: SignedHandleClaim, at: number): ServiceResult<ClaimAnswer> {
  const { store, signers, settings } = services
  const { name, author } = signed.claim
  if (settings.reservedNames.includes(name)) return refuse('name-reserved')
  const held = store.nameRow(name)
  if (held !== undefined && held.author !== author) return refuse('name-taken')
  const overQuota = quotaOf(store, settings.limits, [author, signed.signer.statement.issuer])
  const unwelcome = admit(services, signed.claim, at)
  if (unwelcome !== null) return refuse(unwelcome)
  const result = takeName(services, signed, at)
  if (result === 'stale' || result === 'too-many-names') return refuse(result)
  signers.noteDevice(signed.signer, at)
  if (overQuota()) return refuse('over-quota')
  return accept({ result, name, author })
}

/** The claim `body` of the name in the path. The document's check comes first, then what it names, then the clock. */
function claimName(services: Services, name: string, body: unknown, at: number): ServiceResult<ClaimAnswer> {
  const { store, signers, settings } = services
  const checked = checkSignedHandleClaim(body, { removals: signers.removalsFor(body) })
  if (!checked.ok) return refuse(checked.reason)
  const signed = body as SignedHandleClaim
  const kept = storable(signed, settings.limits.block_bytes)
  if (!kept.ok) return kept
  if (signed.claim.name !== name) return refuse('address-mismatch')
  if (signed.claim.domain !== settings.domain) return refuse('wrong-domain')
  if (aheadOfClock(signed.claim.claimed_at, at)) return refuse('ahead-of-clock')
  return store.transaction(() => applyClaim(services, signed, at))
}

/** What a release that passed its own checks does, inside one transaction. Removals are kept. */
function applyRelease({ store, signers }: Services, signed: SignedHandleRelease, at: number): ServiceResult<ReleaseAnswer> {
  const { author, released_at: releasedAt } = signed.release
  const current = currentOf(store, author)
  if (current === undefined) {
    // The same request, whichever of the author's computers signed it this time: the stored one is kept.
    const stored = store.authorRow(author)?.release
    const again =
      stored !== undefined && stored !== null && canonicalJson((documentIn(stored) as SignedHandleRelease).release) === canonicalJson(signed.release)
    return again ? accept({ result: 'unchanged', blocks_removed: 0 }) : refuse('not-found')
  }
  if (releasedAt <= current.claimedAt) return refuse('stale')
  const removed = store.deleteBlocksOf(author)
  store.deleteProfile(author)
  store.setAllNamesReleased(author)
  store.setAuthorRelease(author, bytesOf(signed), releasedAt)
  signers.noteDevice(signed.signer, at)
  // Leaving is never refused for quota. What stays held is still counted on the author's row.
  store.countHeld(author)
  return accept({ result: 'released', blocks_removed: removed })
}

/** The release `body` of the author in the path. Only a device of the author's own key passes the check. */
function leaveInstance(services: Services, author: PublicKeyHex, body: unknown, at: number): ServiceResult<ReleaseAnswer> {
  const { store, signers, settings } = services
  const checked = checkSignedHandleRelease(body, { removals: signers.removalsFor(body) })
  if (!checked.ok) return refuse(checked.reason)
  const signed = body as SignedHandleRelease
  const kept = storable(signed, settings.limits.block_bytes)
  if (!kept.ok) return kept
  if (signed.release.author !== author) return refuse('address-mismatch')
  if (signed.release.domain !== settings.domain) return refuse('wrong-domain')
  if (aheadOfClock(signed.release.released_at, at)) return refuse('ahead-of-clock')
  return store.transaction(() => applyRelease(services, signed, at))
}

/** The author's card, as the member of an answer it goes in. A card whose device was removed is left out. */
function cardOf({ store, signers }: Services, author: PublicKeyHex): { profile?: SignedProfile } {
  const card = store.profileOf(author)
  if (card === undefined || signers.isRemoved(card.signer, card.device)) return {}
  return { profile: documentIn(card.document) as SignedProfile }
}

/** The request by which the author left, as the member of an answer it goes in. */
export function releaseOf(store: Store, author: PublicKeyHex): { release?: SignedHandleRelease } {
  const release = store.authorRow(author)?.release
  return release === undefined || release === null ? {} : { release: documentIn(release) as SignedHandleRelease }
}

/** Who a current or former name stands for, with the claim of that name. */
function resolveName(services: Services, name: string): ServiceResult<HandleAnswer> {
  const { store, settings } = services
  const row = store.nameRow(name)
  if (row === undefined) return refuse('not-found')
  const current = currentOf(store, row.author)
  if (row.state === 'released' || current === undefined) return refuse('released', releaseOf(store, row.author))
  const claim = documentIn(row.document) as SignedHandleClaim
  return accept({ name, domain: settings.domain, author: row.author, current: current.name, claim, ...cardOf(services, row.author) })
}

/**
 * What the instance holds about one author. The release is answered only while the author is
 * away: after a new claim it is kept, and its time still bars what was signed before it, but
 * answering it would say that the author has left.
 */
function readAuthor(services: Services, author: PublicKeyHex): ServiceResult<AuthorAnswer> {
  const { store } = services
  const row = store.authorRow(author)
  if (row === undefined) return refuse('not-found')
  const names = store.namesOf(author)
  const current = names.find((name) => name.state === 'current')
  const former = names.filter((name) => name.state === 'former').map((name) => name.name)
  return accept({
    author,
    blocks: row.blocks,
    ...(current === undefined ? releaseOf(store, author) : { name: current.name, claim: documentIn(current.document) as SignedHandleClaim }),
    ...(former.length === 0 ? {} : { former_names: former }),
    ...cardOf(services, author),
  })
}

/** The key of one current or former name, and no name otherwise. It never lists the names. */
function wellKnownName(store: Store, name: string | undefined): ServiceResult<WellKnownAnswer> {
  const row = name === undefined ? undefined : store.nameRow(name)
  return accept({ names: row === undefined || row.state === 'released' ? {} : { [row.name]: row.author } })
}

/** `at` is the clock's time in milliseconds. */
export function makeHandles(store: Store, signers: Signers, settings: InstanceSettings) {
  const services: Services = { store, signers, settings }
  return {
    claim: (name: string, body: unknown, at: number) => claimName(services, name, body, at),
    leave: (author: PublicKeyHex, body: unknown, at: number) => leaveInstance(services, author, body, at),
    resolve: (name: string) => resolveName(services, name),
    wellKnown: (name: string | undefined) => wellKnownName(store, name),
    author: (author: PublicKeyHex) => readAuthor(services, author),
  }
}
