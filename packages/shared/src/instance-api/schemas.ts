// The schema of everything the instance's API says, from which `openapi.ts` makes the public
// document (docs/formats/instance-api.json) and the client takes its types. Each schema is
// declared against the interface it describes, and `schemas.test.ts` holds what it reads
// equal to that interface, optional members included.
// Every object keeps the fields it doesn't know, as a reader of the format does. A rule
// JSON Schema can't state (a real date, no id twice, integers only, the name's rules) is
// added by calling the shape check, so the shape check stays the judge.
// A signed document is accepted by `@aleph/identity` alone; these describe it.

import { z } from 'zod'
import { DOMAIN, HANDLE_NAME, handleClaimProblems, handleReleaseProblems, statementProblems, tombstoneProblems } from '../instance-format.js'
import { profileNameProblems, signedBlockProblems, signedProfileProblems } from '../published-format.js'
import { HEX_64, ID, SIGNATURE, WORD } from '../signed-shape.js'
import { STAMP } from '../stamp.js'
import type { PrimitiveType } from '../types/block.js'
import type { DeviceRemoval, DeviceStatement, SignerProof, Statement } from '../types/identity.js'
import {
  INSTANCE_PROTOCOL,
  MAX_ITEMS_PER_WRITE,
  type AuthorAnswer,
  type BlockListAnswer,
  type BlockSummary,
  type ClaimAnswer,
  type DevicesAnswer,
  type ErrorAnswer,
  type HandleAnswer,
  type HandleClaimBody,
  type HandleReleaseBody,
  type InstanceError,
  type InstanceErrorCode,
  type InstanceInfo,
  type InstanceLimits,
  type ReleaseAnswer,
  type RemovalAnswer,
  type SignedHandleClaim,
  type SignedHandleRelease,
  type SignedTombstone,
  type TombstoneBody,
  type TreeAnswer,
  type WellKnownAnswer,
  type WriteBlocksAnswer,
  type WriteBlocksBody,
} from '../types/instance.js'
import {
  GRANT_PURPOSE,
  type ProfileBody,
  type PublishedBlock,
  type PublishedProperty,
  type PublishedValue,
  type PublishGrant,
  type SignedBlock,
  type SignedProfile,
} from '../types/published.js'
import { ERROR_STATUS } from './errors.js'

/** What a schema reads, kept beside its declared type for the type test alone. */
export type Reads<S> = S extends { readonly '~reads'?: infer R } ? R : never

/**
 * Declares a schema as `T`'s. The declared type alone would hide a schema that leaves out an
 * optional member, which is still assignable to `T`.
 */
const describes =
  <T>() =>
  <S extends z.ZodType<T>>(schema: S): z.ZodType<T> & { readonly '~reads'?: z.output<S> } =>
    schema

/** A public key or a SHA-256 digest, as the format writes both. */
export const publicKey = z.string().regex(HEX_64)
/** A block's id. */
export const blockId = z.string().regex(ID)
/** A name on an instance. */
export const handleName = z.string().regex(HANDLE_NAME)
const digest = publicKey
const signature = z.string().regex(SIGNATURE)
const time = z.string().regex(STAMP)
const domain = z.string().regex(DOMAIN)
const word = z.string().regex(WORD)
const count = z.int().nonnegative()
/** The one version of every signed body and statement. */
const version = z.literal(1)

/** One issue for each sentence of a shape check. */
const heldTo =
  (problems: (value: unknown) => string[]) =>
  (value: unknown, context: z.RefinementCtx): void => {
    for (const message of problems(value)) context.addIssue({ code: 'custom', message })
  }

/**
 * `schema`, with the shape check run on the value as it arrived. The parse drops a member
 * named `__proto__`, so a check of its answer would never see one.
 */
const asArrived = <S extends z.ZodType>(problems: (value: unknown) => string[], schema: S) =>
  z.preprocess((value, context) => {
    heldTo(problems)(value, context)
    return value
  }, schema)

// N1's and N2's wire types.

const statementFields = <P extends string>(purpose: z.ZodType<P>) => ({
  v: version,
  purpose,
  issuer: publicKey,
  subject: publicKey,
  issued_at: time,
  sig: signature,
})

export const statement = describes<Statement<string>>()(z.looseObject(statementFields(z.string())))
// A device statement and a removal each hold the shape check, as they arrived, wherever they sit.
export const deviceStatement = describes<DeviceStatement>()(asArrived(statementProblems, z.looseObject(statementFields(z.literal('device')))))
export const deviceRemoval = describes<DeviceRemoval>()(asArrived(statementProblems, z.looseObject(statementFields(z.literal('device-removal')))))
// Any text, so that the schema agrees with the judge on a grant of another purpose that travels
// beside the author's own document, which nobody reads. The cast is what the type test reads.
const grantPurpose = z.string() as z.ZodType<typeof GRANT_PURPOSE>
export const publishGrant = describes<PublishGrant>()(z.looseObject(statementFields(grantPurpose)))
export const signerProof = describes<SignerProof>()(z.looseObject({ device: publicKey, statement: deviceStatement }))

export const publishedValue = describes<PublishedValue>()(
  z.looseObject({
    // Any lowercase word passes, because a reader treats a type it doesn't know as text
    // (docs/formats/signed-block.md, Values). The TypeScript type names today's four, so the
    // cast is what the type test reads here.
    type: word as z.ZodType<PrimitiveType>,
    raw: z.string(),
    refBlockId: blockId.exactOptional(),
  }),
)
export const publishedProperty = describes<PublishedProperty>()(
  z.looseObject({
    name: z.string().min(1),
    values: z.array(publishedValue).min(1),
  }),
)
export const publishedBlock = describes<PublishedBlock>()(
  z.looseObject({
    v: version,
    id: blockId,
    author: publicKey,
    content: z.string(),
    kind: word.exactOptional(),
    children: z.array(blockId).min(1).exactOptional(),
    properties: z.array(publishedProperty).min(1).exactOptional(),
    created_at: time,
    updated_at: time,
    published_at: time,
  }),
)
export const signedBlock = describes<SignedBlock>()(
  asArrived(signedBlockProblems, z.looseObject({ block: publishedBlock, sig: signature, signer: signerProof, grant: publishGrant.exactOptional() })),
)

export const profileBody = describes<ProfileBody>()(
  z.looseObject({ v: version, author: publicKey, name: z.string().exactOptional(), issued_at: time }).superRefine((card, context) => {
    if (card.name !== undefined) heldTo(profileNameProblems)(card.name, context)
  }),
)
export const signedProfile = describes<SignedProfile>()(
  asArrived(signedProfileProblems, z.looseObject({ profile: profileBody, sig: signature, signer: signerProof, grant: publishGrant.exactOptional() })),
)

// The instance's three signed documents.

export const tombstoneBody = describes<TombstoneBody>()(z.looseObject({ v: version, id: blockId, author: publicKey, unpublished_at: time }))
export const signedTombstone = describes<SignedTombstone>()(
  asArrived(tombstoneProblems, z.looseObject({ tombstone: tombstoneBody, sig: signature, signer: signerProof, grant: publishGrant.exactOptional() })),
)

export const handleClaimBody = describes<HandleClaimBody>()(z.looseObject({ v: version, name: handleName, domain, author: publicKey, claimed_at: time }))
export const signedHandleClaim = describes<SignedHandleClaim>()(
  asArrived(handleClaimProblems, z.looseObject({ claim: handleClaimBody, sig: signature, signer: signerProof, grant: publishGrant.exactOptional() })),
)

export const handleReleaseBody = describes<HandleReleaseBody>()(
  z.looseObject({
    v: version,
    domain,
    author: publicKey,
    released_at: time,
    moved_to: domain.exactOptional(),
  }),
)
export const signedHandleRelease = describes<SignedHandleRelease>()(
  asArrived(handleReleaseProblems, z.looseObject({ release: handleReleaseBody, sig: signature, signer: signerProof })),
)

// What the instance answers, and what it is sent.

/** `ERROR_STATUS` holds every code, which the compiler holds, so its names are the codes. */
const errorCode = z.enum(Object.keys(ERROR_STATUS) as InstanceErrorCode[])
const item = z.union([z.looseObject({ list: z.enum(['publish', 'unpublish']), index: count }), z.looseObject({ list: z.literal('profile') })])

export const instanceError = describes<InstanceError>()(
  z.looseObject({
    code: errorCode,
    message: z.string(),
    item: item.exactOptional(),
    removal: deviceRemoval.exactOptional(),
    tombstone: signedTombstone.exactOptional(),
    release: signedHandleRelease.exactOptional(),
  }),
)
export const errorAnswer = describes<ErrorAnswer>()(z.looseObject({ error: instanceError }))

export const healthAnswer = z.looseObject({ ok: z.literal(true) })
/** The public document itself, which has no interface of its own. */
export const apiDocumentAnswer = z.looseObject({})

export const instanceLimits = describes<InstanceLimits>()(
  z.looseObject({
    block_bytes: count,
    request_bytes: count,
    blocks_per_author: count,
    bytes_per_author: count,
    names_per_author: count,
    items_per_write: count,
    removals_per_person: count,
  }),
)
export const instanceInfo = describes<InstanceInfo>()(
  z.looseObject({
    protocol: z.literal(INSTANCE_PROTOCOL),
    domain,
    registration: z.enum(['open', 'listed']),
    limits: instanceLimits,
    source: z.string(),
  }),
)

export const writeBlocksBody = describes<WriteBlocksBody>()(
  z.looseObject({
    publish: z.array(signedBlock).max(MAX_ITEMS_PER_WRITE).exactOptional(),
    unpublish: z.array(signedTombstone).max(MAX_ITEMS_PER_WRITE).exactOptional(),
    profile: signedProfile.exactOptional(),
  }),
)
export const writeBlocksAnswer = describes<WriteBlocksAnswer>()(
  z.looseObject({
    published: z.array(z.enum(['stored', 'resigned', 'unchanged'])),
    unpublished: z.array(z.enum(['unpublished', 'unchanged'])),
    profile: z.enum(['stored', 'resigned', 'unchanged']).exactOptional(),
  }),
)

export const blockSummary = describes<BlockSummary>()(
  z.looseObject({
    id: blockId,
    fingerprint: digest,
    published_at: time,
    signer: publicKey,
    device: publicKey,
    withheld: z.literal(true).exactOptional(),
  }),
)
export const blockListAnswer = describes<BlockListAnswer>()(z.looseObject({ blocks: z.array(blockSummary), more: blockId.exactOptional() }))
export const treeAnswer = describes<TreeAnswer>()(z.looseObject({ blocks: z.array(signedBlock), truncated: z.boolean() }))

export const claimAnswer = describes<ClaimAnswer>()(
  z.looseObject({
    result: z.enum(['claimed', 'renamed', 'unchanged']),
    name: handleName,
    author: publicKey,
  }),
)
export const handleAnswer = describes<HandleAnswer>()(
  z.looseObject({
    name: handleName,
    domain,
    author: publicKey,
    current: handleName,
    claim: signedHandleClaim,
    profile: signedProfile.exactOptional(),
  }),
)
export const authorAnswer = describes<AuthorAnswer>()(
  z.looseObject({
    author: publicKey,
    blocks: count,
    name: handleName.exactOptional(),
    former_names: z.array(handleName).exactOptional(),
    claim: signedHandleClaim.exactOptional(),
    release: signedHandleRelease.exactOptional(),
    profile: signedProfile.exactOptional(),
  }),
)
export const releaseAnswer = describes<ReleaseAnswer>()(z.looseObject({ result: z.enum(['released', 'unchanged']), blocks_removed: count }))
export const devicesAnswer = describes<DevicesAnswer>()(
  z.looseObject({
    person: publicKey,
    // Here a statement arrives by itself. Inside a signer's proof it is judged with the document it signs for.
    statements: z.array(deviceStatement),
    removals: z.array(deviceRemoval),
  }),
)
export const removalAnswer = describes<RemovalAnswer>()(z.looseObject({ result: z.enum(['stored', 'unchanged']) }))
export const wellKnownAnswer = describes<WellKnownAnswer>()(z.looseObject({ names: z.record(handleName, publicKey) }))

/** The schemas the public document names, each with its component's id and description. */
export const apiSchemas = z.registry<{ id?: string; description: string }>()
// A member with no id of its own takes its description and stays inside its component.
apiSchemas.add(grantPurpose, {
  description: `Must be \`${GRANT_PURPOSE}\`. It is judged where the grant is read, which answers \`bad-grant\` for any other.`,
})

/** The rules of a signed document that JSON Schema can't state, told to whoever reads the document alone. */
const BEYOND =
  'Beyond this schema, every number in it is an integer from 0 to 2^53 - 1, every string is well-formed text and every time names a date that exists.'

const COMPONENTS: ReadonlyArray<[z.ZodType, string, string]> = [
  [statement, 'Statement', "A claim by a person's key about another key, signed by the person's key."],
  [deviceStatement, 'DeviceStatement', 'The person approves a device.'],
  [deviceRemoval, 'DeviceRemoval', 'The person removes a device. It is permanent for that device key.'],
  [publishGrant, 'PublishGrant', 'The statement by which the key a block is published under lets a person publish under it.'],
  [signerProof, 'SignerProof', "What a signer attaches to what it signed: its key and the person's statement about that key."],
  [publishedValue, 'PublishedValue', 'One value of a published field.'],
  [publishedProperty, 'PublishedProperty', 'One field of a published block that holds values, by the name its author sees.'],
  [
    publishedBlock,
    'PublishedBlock',
    `The body a block's signature and fingerprint cover, every field of it, unknown ones included. ${BEYOND} No child is listed twice.`,
  ],
  [
    signedBlock,
    'SignedBlock',
    'A block as it travels: the body, a device signature, the proof of that device and, for another key, the grant. See docs/formats/signed-block.md.',
  ],
  [
    profileBody,
    'ProfileBody',
    "The body of a profile card: the name people read beside the author's handle. The name's rules are in docs/formats/signed-block.md, The name's rules.",
  ],
  [signedProfile, 'SignedProfile', `A profile card as it travels, with the same proof a block carries. ${BEYOND}`],
  [tombstoneBody, 'TombstoneBody', 'The body of a request to unpublish: from unpublished_at on, this address holds nothing.'],
  [signedTombstone, 'SignedTombstone', `A request to unpublish as it travels, with the same proof a block carries. ${BEYOND}`],
  [handleClaimBody, 'HandleClaimBody', 'The body of a claim of a name: author goes by name on the instance at domain.'],
  [signedHandleClaim, 'SignedHandleClaim', `A claim of a name as it travels, with the same proof a block carries. ${BEYOND}`],
  [handleReleaseBody, 'HandleReleaseBody', 'The body of a request to leave: author has left the instance at domain, and moved_to says where it went.'],
  [signedHandleRelease, 'SignedHandleRelease', `A request to leave as it travels. Only a device of the author's own key may sign it. ${BEYOND}`],
  [instanceError, 'InstanceError', 'What an instance says when it refuses, with the document that lets a reader verify why.'],
  [errorAnswer, 'ErrorAnswer', "The body of every answer that isn't a success."],
  [healthAnswer, 'HealthAnswer', 'The instance is running.'],
  [apiDocumentAnswer, 'ApiDocument', 'This document.'],
  [instanceLimits, 'InstanceLimits', 'The limits an instance holds its callers to, which its operator sets.'],
  [instanceInfo, 'InstanceInfo', "The instance's protocol, its domain, who may take a name, its limits and where its source is."],
  [
    writeBlocksBody,
    'WriteBlocksBody',
    "A write: blocks to publish, requests to unpublish and the author's card, stored together or not at all. It holds 1 to 1,000 items.",
  ],
  [writeBlocksAnswer, 'WriteBlocksAnswer', "One result for each item of a write, in the request's order."],
  [blockSummary, 'BlockSummary', "One published block in an author's list, without its body."],
  [blockListAnswer, 'BlockListAnswer', "A page of an author's blocks, in the order of their ids. more is the last id when there are more."],
  [treeAnswer, 'TreeAnswer', 'A block and the published blocks under it. truncated says that the limit cut the answer short.'],
  [claimAnswer, 'ClaimAnswer', 'The answer of a claim of a name.'],
  [handleAnswer, 'HandleAnswer', "Who a name resolves to. current is the author's name today, which differs from name when name is a former one."],
  [authorAnswer, 'AuthorAnswer', 'What an instance holds about one author.'],
  [releaseAnswer, 'ReleaseAnswer', 'The answer of a request to leave.'],
  [devicesAnswer, 'DevicesAnswer', 'The device statements an instance has seen for a person, and the removals it holds.'],
  [removalAnswer, 'RemovalAnswer', 'The answer of an uploaded removal.'],
  [wellKnownAnswer, 'WellKnownAnswer', 'The key of the name asked for, or no name.'],
]
for (const [schema, id, description] of COMPONENTS) apiSchemas.add(schema, { id, description })
