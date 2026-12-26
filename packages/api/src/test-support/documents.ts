// An instance over a database in memory, and the signed documents the service tests send to
// it. Every name and every line of text is invented.

import { makeProfile, publishedBlock, signAs, signBlock, signHandleClaim, signProfile, signTombstone } from '@aleph/identity'
import type { InstanceLimits, PublishGrant, SignedBlock, SignedHandleClaim } from '@aleph/shared'
import { openDatabase } from '../db/open.js'
import { makeStore } from '../db/store.js'
import { makeBlockTree } from '../services/block-tree.js'
import { makeHandles } from '../services/handles.js'
import { makePublishedBlocks } from '../services/published-blocks.js'
import { makeSigners } from '../services/signers.js'
import { AT, day, DOMAIN, settings } from './instance.js'
import { ana, anaDesktop, bea, beaLaptop, beasGrant, bookshops, type Device, type Party } from './parties.js'

/** Every service over one store, with `limits` over the defaults. */
export function newInstance(limits: Partial<InstanceLimits> = {}, store = makeStore(openDatabase(':memory:'))) {
  const config = settings({}, limits)
  const signers = makeSigners(store, config.limits)
  return {
    store,
    signers,
    names: makeHandles(store, signers, config),
    blocks: makePublishedBlocks(store, signers, config),
    tree: makeBlockTree(store, signers),
  }
}

interface Signing {
  author?: Party
  by?: Device
  /** When it was signed, in milliseconds. */
  at?: number
  grant?: PublishGrant
}

export function claimOf(name: string, { author = ana, by = anaDesktop, at = day(10), grant }: Signing = {}): SignedHandleClaim {
  return signHandleClaim({ name, domain: DOMAIN, author: author.key, claimedAt: at }, by.seed, by.proof, grant)
}

/** Gives Ana, Bea and the shared node their names, the node's claimed by Bea. */
export function claimNames({ names }: ReturnType<typeof newInstance>): void {
  const claims = [claimOf('ana'), claimOf('bea', { author: bea, by: beaLaptop }), claimOf('bookshops', { author: bookshops, by: beaLaptop, grant: beasGrant })]
  for (const signed of claims) {
    const answer = names.claim(signed.claim.name, signed, AT)
    if (!answer.ok) throw new Error(`no name ${signed.claim.name}: ${answer.error.code}`)
  }
}

export function blockOf(
  id: string,
  {
    author = ana,
    by = anaDesktop,
    at = day(12),
    grant,
    content = 'A list of bookshops',
    children = [] as string[],
  }: Signing & { content?: string; children?: string[] } = {},
): SignedBlock {
  const block = publishedBlock({ id, author: author.key, content, children, createdAt: day(1), updatedAt: day(1), publishedAt: at })
  return signBlock(block, by.seed, by.proof, grant)
}

/** The body of `blockOf`'s block signed by `by` without a check, for a signature a reader would refuse. */
export function forcedBlockOf(id: string, { author = ana, by = anaDesktop, at = day(12), grant }: Signing = {}) {
  const block = publishedBlock({ id, author: author.key, content: 'A list of bookshops', createdAt: day(1), updatedAt: day(1), publishedAt: at })
  return { block, sig: signAs('block', block, by.seed), signer: by.proof, ...(grant === undefined ? {} : { grant }) }
}

export function tombstoneOf(id: string, { author = ana, by = anaDesktop, at = day(12), grant }: Signing = {}) {
  return signTombstone({ id, author: author.key, unpublishedAt: at }, by.seed, by.proof, grant)
}

export function cardOf(name: string, { author = ana, by = anaDesktop, at = day(12), grant }: Signing = {}) {
  return signProfile(makeProfile({ author: author.key, name, issuedAt: at }), by.seed, by.proof, grant)
}
