import type { PublicKeyHex, SignatureHex, SignerProof, Statement } from './identity.js'
import type { TypedValue } from './search.js'

/** The version of the published format, which a change an old reader would misread raises. */
export const BLOCK_VERSION = 1
/** The purpose a device's signature of a block is made for. */
export const BLOCK_PURPOSE = 'block'
/** The purpose of the statement that lets a person publish under another key. */
export const GRANT_PURPOSE = 'publish-grant'
/** The purpose a device's signature of a change's envelope is made for. */
export const CHANGE_PURPOSE = 'change'

/** A SHA-256 as the format writes it: a block's fingerprint, or the digest of a change's bytes. */
export type DigestHex = string // 64 lowercase hex characters, a SHA-256

/** One value of a published field: `TypedValue`'s own keys, without a query's `dateConstant`. */
export type PublishedValue = Pick<TypedValue, 'type' | 'raw'> & { refBlockId?: string }
/** One field of a published block that holds values, by the name its author sees. */
export interface PublishedProperty {
  name: string
  values: PublishedValue[]
}

/** The body a block's signature and fingerprint cover, every field of it, unknown ones included. */
export interface PublishedBlock {
  v: 1
  id: string
  author: PublicKeyHex
  content: string
  kind?: string
  children?: string[]
  properties?: PublishedProperty[]
  created_at: string // '2026-12-23T10:15:00Z'
  updated_at: string
  published_at: string
}

/** The statement in which the key a block is published under lets a person publish under it. */
export type PublishGrant = Statement<'publish-grant'>

/** A block as it travels: the body, a device's signature of it, the proof of that device and, for another's key, the grant. */
export interface SignedBlock {
  block: PublishedBlock
  sig: SignatureHex // by the signer's device, purpose 'block'
  signer: SignerProof
  grant?: PublishGrant // present when the signer's person is not block.author
}

/** Why a signed block's check refused. */
export type BlockRefusal = 'malformed' | 'unknown-version' | 'bad-statement' | 'wrong-device' | 'bad-signature' | 'removed' | 'no-grant' | 'bad-grant'
/** The answer of a signed block's check. `signer` is the person whose device signed. */
export type BlockCheck =
  | { ok: true; author: PublicKeyHex; signer: PublicKeyHex; device: PublicKeyHex; fingerprint: DigestHex }
  | { ok: false; reason: BlockRefusal }

/** The body a change's signature covers: whose it is, for which room, and the digest of its bytes. */
export interface ChangeBody {
  v: 1
  room: string
  author: PublicKeyHex
  digest: DigestHex
}
/** A change's envelope as it travels, beside its bytes. */
export interface SignedChange {
  change: ChangeBody
  sig: SignatureHex
  signer: SignerProof
}
/** Why a change's check refused. */
export type ChangeRefusal = 'malformed' | 'unknown-version' | 'bad-statement' | 'wrong-device' | 'bad-signature' | 'removed' | 'wrong-author' | 'bad-digest'
/** The answer of a change's check. */
export type ChangeCheck = { ok: true; author: PublicKeyHex; device: PublicKeyHex } | { ok: false; reason: ChangeRefusal }

/** The purpose a device's signature of a profile card is made for. */
export const PROFILE_PURPOSE = 'profile'
/** The most a card's name holds, counted in Unicode code points: at most 256 bytes of UTF-8. */
export const PROFILE_NAME_CHARS = 64

/**
 * The body a profile card's signature covers: the name people read beside the author's handle.
 * A card with no `name` says that the author shows none, and readers show the handle alone.
 */
export interface ProfileBody {
  v: 1
  author: PublicKeyHex
  name?: string
  issued_at: string // '2026-12-23T10:15:00Z'
}
/** A profile card as it travels, with the same proof a block carries. */
export interface SignedProfile {
  profile: ProfileBody
  sig: SignatureHex // by the signer's device, purpose 'profile'
  signer: SignerProof
  grant?: PublishGrant // present when the signer's person is not profile.author
}

/** Why a device's signature does not speak for an author: N1's four reasons, then the grant's two. */
export type ActsForRefusal = 'bad-statement' | 'wrong-device' | 'bad-signature' | 'removed' | 'no-grant' | 'bad-grant'
/** Whether a device's signature speaks for an author. `signer` is the person whose device signed. */
export type ActsForCheck = { ok: true; signer: PublicKeyHex; device: PublicKeyHex } | { ok: false; reason: ActsForRefusal }

/** Why a profile card's check refused. */
export type ProfileRefusal = 'malformed' | 'unknown-version' | ActsForRefusal
/** The answer of a profile card's check. `signer` is the person whose device signed. */
export type ProfileCheck =
  | { ok: true; author: PublicKeyHex; signer: PublicKeyHex; device: PublicKeyHex; fingerprint: DigestHex }
  | { ok: false; reason: ProfileRefusal }
