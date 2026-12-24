/** An ed25519 public key: 64 lowercase hex characters. */
export type PublicKeyHex = string
/** An ed25519 signature: 128 lowercase hex characters. */
export type SignatureHex = string

/** The first line of every signed text, so a signature of this format can't pass as another's. */
export const SIGNING_PREFIX = 'aleph-sig-v1'
/** The length of the recovery sheet. */
export const RECOVERY_WORD_COUNT = 24
/** The length of the code a person types to approve another computer. */
export const APPROVAL_WORD_COUNT = 4
/** The words a new computer shows: one that names its request, then the four that prove it. */
export const REQUEST_WORD_COUNT = APPROVAL_WORD_COUNT + 1
/** How long a request for approval stays alive, in milliseconds (30 minutes). */
export const REQUEST_LIFE_MS = 30 * 60_000
/** The allowance for two computers whose clocks disagree, in milliseconds (5 minutes). */
export const CLOCK_SKEW_MS = 5 * 60_000
/** How many wrong codes a request takes before it is dead. */
export const APPROVAL_TRIES = 5

/** The kinds of computer a device can be. */
export type DevicePlatform = 'mac' | 'windows' | 'linux'

/** A signed claim by the person's key (`issuer`) about a device's key (`subject`). It carries no device name and no expiry. */
export interface Statement<P extends string> {
  v: 1
  purpose: P
  /** The person's key. */
  issuer: PublicKeyHex
  /** The device's key. */
  subject: PublicKeyHex
  /** ISO 8601 in UTC with whole seconds, e.g. '2026-12-23T10:15:00Z'. */
  issued_at: string
  /** The issuer's signature. */
  sig: SignatureHex
}
/** The person approves a device. */
export type DeviceStatement = Statement<'device'>
/** The person removes a device. It is permanent for that device key. */
export type DeviceRemoval = Statement<'device-removal'>
/** The person says that a device holds the person's key: it made the identity, or the recovery sheet was typed into it. A removal of the device ends it. */
export type DeviceHolder = Statement<'device-holder'>

/** What a new computer writes to ask for approval. */
export interface DeviceRequest {
  v: 1
  /** The new computer's own key. */
  device: PublicKeyHex
  /** A label for display, at most 64 characters. */
  name: string
  platform: DevicePlatform
  /** ISO 8601 in UTC with whole seconds. */
  requested_at: string
  /** HMAC-SHA256 under the code key, 64 hex characters. It shows the request was made with the four words. */
  proof: string
  /** The device's own signature. */
  sig: SignatureHex
}
/** What an approving computer writes back: the signed statement, the label and the seal. */
export interface DeviceRecord {
  v: 1
  statement: DeviceStatement
  name: string
  platform: DevicePlatform
  /** HMAC-SHA256 over the statement under the code key; null for the first device, which no request made. */
  seal: string | null
}
/** What a signer attaches to what it signed: its key and the person's statement about that key. */
export interface SignerProof {
  device: PublicKeyHex
  statement: DeviceStatement
}
/** The answer of a check of a signature made by a device. */
export type SignerCheck = { ok: true; person: PublicKeyHex } | { ok: false; reason: 'bad-statement' | 'wrong-device' | 'bad-signature' | 'removed' }

/** Where the keys rest: the system's key store, or a passphrase the person types once per run. */
export type KeyStoreKind = 'system' | 'passphrase'
/** A row of the list of the person's computers. */
export interface IdentityDevice {
  device: PublicKeyHex
  name: string
  platform: DevicePlatform
  approvedAt: string
  thisDevice: boolean
  removedAt: string | null
  /**
   * A key this computer's data held before a recovery replaced it: the key it
   * used before, or the key of a computer its data was copied from, which
   * can't be told apart. False once the key is removed.
   */
  earlier: boolean
  /** This computer has said, with the person's key, that it holds that key, and it has not been removed. This computer's own row also needs the key file here. */
  holdsKey: boolean
}
/** The request this new computer made, with the words it shows. */
export interface OutgoingRequest {
  /** Five words: the request's word, which names its file in the folder, then the four that prove it. Empty once it ran out. */
  words: string[]
  expiresAt: string
  expired: boolean
}
/** What the Identity page shows. `canShare` is true when the status is `ready` and the sheet is confirmed. `holders` counts the computers with a holder statement and no removal, the same on every computer of the identity once each has read the folder, except that a recovered computer leaves out its `earlier` keys. `locked` is true when a passphrase store is recorded and not unlocked in this run. `folderIdentity` is the identity the open workspace's folder holds and the computer it was made on; both fields are null when more than one person's records are there, or the folder was too large to read whole, since a planted record can't be told from the real one. */
export type IdentityView =
  | { available: false }
  | {
      available: true
      status: 'none'
      keyStore: KeyStoreKind
      locked: boolean
      workspaceOpen: boolean
      folderIdentity: { person: PublicKeyHex; madeOn: string } | { person: null; madeOn: null } | null
      request: OutgoingRequest | null
    }
  | {
      available: true
      status: 'ready' | 'removed'
      keyStore: KeyStoreKind
      locked: boolean
      person: PublicKeyHex
      holdsKey: boolean
      holders: number
      sheetConfirmed: boolean
      canShare: boolean
      devices: IdentityDevice[]
    }
  | { available: true; status: 'unreadable' | 'unavailable'; keyStore: KeyStoreKind }
/** Why an identity operation refused. */
export type IdentityFailure =
  | 'unavailable'
  | 'locked'
  | 'wrong-passphrase'
  | 'weak-passphrase'
  | 'key-store'
  | 'no-workspace'
  | 'not-holder'
  | 'sheet-unconfirmed'
  | 'word-count'
  | 'unknown-word'
  | 'checksum'
  | 'other-identity'
  | 'wrong-words'
  | 'expired'
  | 'unknown-device'
  | 'exists'
/** The answer of every identity channel. A wrong word or passphrase is a result with a reason and never a thrown error. */
export type IdentityResult<T = object> =
  | ({ ok: true } & T)
  | {
      ok: false
      reason: IdentityFailure
      word?: number
      text?: string
      triesLeft?: number
      /** With `other-identity` from a recovery: the key the typed words make, and the identity they were held against. Both keys are public. */
      other?: { typed: PublicKeyHex; expected: PublicKeyHex | null; of: 'computer' | 'workspace' }
    }
