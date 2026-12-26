import {
  BLOCK_PURPOSE,
  HANDLE_PURPOSE,
  RELEASE_PURPOSE,
  UNPUBLISH_PURPOSE,
  type HandleClaimBody,
  type HandleReleaseBody,
  type TombstoneBody,
} from '@aleph/shared'
import { signHandleClaim, signHandleRelease, signTombstone } from './instance-documents.js'
import { signingBytes } from './shapes.js'
import { makePublishGrant } from './statements.js'
import type { InstanceVector, InstanceVectors } from './instance-vector-check.js'
import {
  answerOf,
  asItStands,
  at,
  broken,
  desktop,
  keys,
  laptop,
  parties,
  passed,
  proofOf,
  refused,
  removalOf,
  seeds,
  VOUCHED,
  type PartyName,
} from './vector-parties.js'

// Makes the vectors of the N3 plan's section 4.13, for the test that writes and holds
// packages/shared/fixtures/instance-vectors.json. It is exported from no index. A case's
// number is the plan's. Each verdict is written out as the plan gives it, and each expected
// value of a passing case comes from the parties and `node:crypto`, never from the check under
// test. Every name and text is invented.

const DOMAIN = 'aleph.example'
/** The verdict of every case whose signature covers something else than what it travels with. */
const UNSIGNED = 'bad-signature'
const CLAIMED = at('2026-12-23T10:00:00Z')
const UNPUBLISHED = at('2026-12-23T11:00:00Z')
const RELEASED = at('2026-12-24T09:00:00Z')
/** The ids of N2's row and of its shared node's block. */
const ROW = '019b4f2a-7c00-7000-8000-000000000001'
const SHELF = '019b4f2a-7c00-7000-8000-000000000005'

const byCai = { seed: seeds['cai-laptop'], proof: proofOf('cai', 'cai-laptop') }
const byBea = { seed: seeds['bea-laptop'], proof: proofOf('bea', 'bea-laptop') }
const beaGrant = makePublishGrant(seeds.bookshops, keys.bea, VOUCHED)
const laptopRemoval = removalOf('ana', 'ana-laptop')

/** A case that passes, with the bytes its signature covers. `person` is whose device signed. */
function passes(name: string, says: string, signed: object, document: { purpose: string; body: object; author: PartyName; person: PartyName }): InstanceVector {
  const { purpose, body, author, person } = document
  return { ...passed(name, says, signed, answerOf(body, author, person)), signing_hex: Buffer.from(signingBytes(purpose, body)).toString('hex') }
}

/** Cases 1 to 8 and 23. */
function tombstoneVectors(): InstanceVector[] {
  const row = signTombstone({ id: ROW, author: keys.ana, unpublishedAt: UNPUBLISHED }, desktop.seed, desktop.proof)
  const shelf = signTombstone({ id: SHELF, author: keys.bookshops, unpublishedAt: UNPUBLISHED }, byBea.seed, byBea.proof, beaGrant)
  const removed = signTombstone({ id: ROW, author: keys.ana, unpublishedAt: UNPUBLISHED }, laptop.seed, laptop.proof)
  const body: TombstoneBody = row.tombstone
  const signed = (over: object, by = desktop): object => asItStands('tombstone', UNPUBLISH_PURPOSE, { ...body, ...over }, by)
  const statement = { ...row.signer.statement, sig: broken(row.signer.statement.sig) }
  const ofRow = { purpose: UNPUBLISH_PURPOSE, body, author: 'ana', person: 'ana' } as const
  const ofShelf = { purpose: UNPUBLISH_PURPOSE, body: shelf.tombstone, author: 'bookshops', person: 'bea' } as const
  return [
    passes('unpublish', 'Ana’s desktop unpublishes a row of hers.', row, ofRow),
    refused('unpublish-tampered', 'The id changed after signing.', { ...row, tombstone: { ...body, id: SHELF } }, UNSIGNED),
    refused('unpublish-as-block', 'The same body signed with the purpose of a block.', asItStands('tombstone', BLOCK_PURPOSE, body), UNSIGNED),
    refused('unpublish-removed-device', 'Signed by a laptop whose removal is known.', removed, 'removed', [laptopRemoval]),
    refused('unpublish-by-stranger', 'Ana’s address, signed by a stranger’s device with no grant.', signed({}, byCai), 'no-grant'),
    passes('unpublish-shared', 'A shared node’s address, unpublished by a member who holds its grant.', shelf, ofShelf),
    refused('unpublish-malformed', 'A time with milliseconds.', signed({ unpublished_at: '2026-12-23T11:00:00.000Z' }), 'malformed'),
    refused('unpublish-unknown-version', 'A body of version 2.', signed({ v: 2 }), 'unknown-version'),
    refused(
      'unpublish-bad-statement',
      'One character of the statement’s signature changed.',
      { ...row, signer: { ...row.signer, statement } },
      'bad-statement',
    ),
  ]
}

/** Cases 9 to 17, 24 and 25. */
function claimVectors(): InstanceVector[] {
  const claimOf = (name: string, author: PartyName) => ({ name, domain: DOMAIN, author: keys[author], claimedAt: CLAIMED })
  const ana = signHandleClaim(claimOf('ana', 'ana'), desktop.seed, desktop.proof)
  const shops = signHandleClaim(claimOf('bookshops', 'bookshops'), byBea.seed, byBea.proof, beaGrant)
  const removed = signHandleClaim(claimOf('ana', 'ana'), laptop.seed, laptop.proof)
  const body: HandleClaimBody = ana.claim
  const signed = (over: object, by = desktop): object => asItStands('claim', HANDLE_PURPOSE, { ...body, ...over }, by)
  const shopsByCai = asItStands('claim', HANDLE_PURPOSE, shops.claim, byCai)
  const otherDevice = { ...ana, signer: { ...ana.signer, device: keys['ana-laptop'] } }
  const ofAna = { purpose: HANDLE_PURPOSE, body, author: 'ana', person: 'ana' } as const
  const ofShops = { purpose: HANDLE_PURPOSE, body: shops.claim, author: 'bookshops', person: 'bea' } as const
  return [
    passes('claim', 'Ana’s desktop claims a name for her.', ana, ofAna),
    refused('claim-tampered', 'The name changed after signing.', { ...ana, claim: { ...body, name: 'bea' } }, UNSIGNED),
    refused('claim-as-release', 'The same body signed with the purpose of leaving.', asItStands('claim', RELEASE_PURPOSE, body), UNSIGNED),
    refused('claim-by-stranger', 'A name for Ana’s key, signed by a stranger’s device with no grant.', signed({}, byCai), 'no-grant'),
    passes('claim-shared', 'A shared node’s name, claimed by a member who holds its grant.', shops, ofShops),
    refused('claim-removed-device', 'Signed by a laptop whose removal is known.', removed, 'removed', [laptopRemoval]),
    refused('claim-malformed-name', 'A name with a capital letter.', signed({ name: 'Ana' }), 'malformed'),
    refused('claim-malformed-domain', 'A domain with a path.', signed({ domain: 'aleph.example/x' }), 'malformed'),
    refused('claim-unknown-version', 'A body of version 2.', signed({ v: 2 }), 'unknown-version'),
    refused('claim-wrong-device', 'The proof names another device than its statement does.', otherDevice, 'wrong-device'),
    refused('claim-bad-grant', 'A shared node’s name, claimed by a stranger with another person’s grant.', { ...shopsByCai, grant: beaGrant }, 'bad-grant'),
  ]
}

/** Cases 18 to 22 and 26. */
function releaseVectors(): InstanceVector[] {
  const leaving = { domain: DOMAIN, author: keys.ana, releasedAt: RELEASED, movedTo: 'other.example' }
  const ana = signHandleRelease(leaving, desktop.seed, desktop.proof)
  const removed = signHandleRelease(leaving, laptop.seed, laptop.proof)
  const body: HandleReleaseBody = ana.release
  const signed = (over: object): object => asItStands('release', RELEASE_PURPOSE, { ...body, ...over })
  const shopsByBea = asItStands('release', RELEASE_PURPOSE, { ...body, author: keys.bookshops }, byBea)
  const ofAna = { purpose: RELEASE_PURPOSE, body, author: 'ana', person: 'ana' } as const
  return [
    passes('release', 'Ana’s desktop leaves an instance and says where she went.', ana, ofAna),
    refused('release-tampered', 'The new place changed after signing.', { ...ana, release: { ...body, moved_to: 'third.example' } }, UNSIGNED),
    refused('release-by-member', 'A shared node leaves by a member’s device, with the grant beside it.', { ...shopsByBea, grant: beaGrant }, 'wrong-author'),
    refused('release-removed-device', 'Signed by a laptop whose removal is known.', removed, 'removed', [laptopRemoval]),
    refused('release-malformed', 'A new place with a path.', signed({ moved_to: 'other.example/x' }), 'malformed'),
    refused('release-unknown-version', 'A body of version 2.', signed({ v: 2 }), 'unknown-version'),
  ]
}

export function buildInstanceVectors(): InstanceVectors {
  return { v: 1, parties: parties(), tombstones: tombstoneVectors(), claims: claimVectors(), releases: releaseVectors() }
}
