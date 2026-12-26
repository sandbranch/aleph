// The people, computers and shared node the tests sign with: the parties of the vector files,
// each seed the SHA-256 of the text the file gives it, so no seed is written here. Every one
// is invented.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { makeDeviceStatement, makePublishGrant, makeRemoval, publicKeyOf, type SignedBlockVectors } from '@aleph/identity'
import type { DeviceRemoval, PublicKeyHex, SignerProof } from '@aleph/shared'

const vectors = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../shared/fixtures/signed-block-vectors.json'), 'utf8')) as SignedBlockVectors

/** A key a test signs with: a person's, or a shared node's. */
export interface Party {
  seed: Uint8Array
  key: PublicKeyHex
}

/** One computer of a person: its key, and the proof that it signs as that person. */
export interface Device extends Party {
  owner: Party
  proof: SignerProof
}

function party(name: string): Party {
  const text = vectors.parties[name]?.seed_text
  if (text === undefined) throw new Error(`The vectors name no party ${name}.`)
  const seed = new Uint8Array(createHash('sha256').update(text, 'utf8').digest())
  return { seed, key: publicKeyOf(seed) }
}

/** The time every device was vouched for. */
export const VOUCHED = Date.parse('2026-12-01T09:00:00Z')

/** The proof that `device` signs as `owner`. */
const proofOf = (owner: Party, device: Party): SignerProof => ({ device: device.key, statement: makeDeviceStatement(owner.seed, device.key, VOUCHED) })

function device(name: string, owner: Party): Device {
  const own = party(name)
  return { ...own, owner, proof: proofOf(owner, own) }
}

export const ana = party('ana')
export const bea = party('bea')
export const cai = party('cai')
/** A shared node, which has a key of its own and no computer. */
export const bookshops = party('bookshops')
export const anaDesktop = device('ana-desktop', ana)
export const anaLaptop = device('ana-laptop', ana)
export const beaLaptop = device('bea-laptop', bea)
export const caiLaptop = device('cai-laptop', cai)

/** The grant by which `bookshops` lets Bea publish under its key. */
export const beasGrant = makePublishGrant(bookshops.seed, bea.key, VOUCHED)

/** The removal of `removed` by its own person, issued at `at`, in milliseconds. */
export const removalOf = (removed: Device, at: number): DeviceRemoval => makeRemoval(removed.owner.seed, removed.key, at)
