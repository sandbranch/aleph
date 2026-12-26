// The table of the instance's JSON routes: each one's method and path, what it takes and
// answers, and the codes it refuses with beyond the seven every route can answer. The
// server, the public document, the client and the contract test all read this one table.

import { z } from 'zod'
import type { InstanceErrorCode } from '../types/instance.js'
import type { ActsForRefusal } from '../types/published.js'
import {
  apiDocumentAnswer,
  authorAnswer,
  blockId,
  blockListAnswer,
  claimAnswer,
  deviceRemoval,
  devicesAnswer,
  handleAnswer,
  handleName,
  healthAnswer,
  instanceInfo,
  publicKey,
  releaseAnswer,
  removalAnswer,
  signedBlock,
  signedHandleClaim,
  signedHandleRelease,
  treeAnswer,
  wellKnownAnswer,
  writeBlocksAnswer,
  writeBlocksBody,
} from './schemas.js'

/** One route of the table. */
export interface RouteSpec {
  method: 'GET' | 'POST' | 'PUT'
  /** The path, with each parameter in braces: `/v1/blocks/{author}/{id}`. */
  path: string
  /** One sentence, for the document. */
  summary: string
  /** An object of the path's names. */
  params?: z.ZodType
  /** An object of strings, each optional. */
  query?: z.ZodType
  body?: z.ZodType
  /** The body is judged by `@aleph/identity`, so the server doesn't judge it by `body`. */
  signed?: true
  ok: { status: 200; answer: z.ZodType }
  /** The codes of this route's own, beyond `COMMON_ERRORS`. */
  errors: readonly InstanceErrorCode[]
}

/** The codes every route can answer. */
export const COMMON_ERRORS = [
  'malformed',
  'not-found',
  'method-not-allowed',
  'unsupported-media-type',
  'too-large',
  'internal',
  'unavailable',
] as const satisfies readonly InstanceErrorCode[]

/** `checkActsFor`'s six refusals, in its order. */
const ACTS_FOR = ['bad-statement', 'wrong-device', 'bad-signature', 'removed', 'no-grant', 'bad-grant'] as const satisfies readonly ActsForRefusal[]

/** A query's count, as text: 1 to 9,999, which the handler turns into a number and holds to its own most. */
const limit = z.string().regex(/^[1-9][0-9]{0,3}$/)

const author = z.looseObject({ author: publicKey })
const block = z.looseObject({ author: publicKey, id: blockId })
const handle = z.looseObject({ name: handleName })
const person = z.looseObject({ person: publicKey })
const removal = z.looseObject({ person: publicKey, device: publicKey })

/** What a read of one block or its tree refuses with. */
const BLOCK_ERRORS = ['unpublished', 'withheld', 'released'] as const

export const INSTANCE_ROUTES = {
  health: { method: 'GET', path: '/health', summary: 'Answers that the instance is running.', ok: { status: 200, answer: healthAnswer }, errors: [] },
  instance: {
    method: 'GET',
    path: '/v1/instance',
    summary: "Tells the instance's protocol, domain, registration, limits and source.",
    ok: { status: 200, answer: instanceInfo },
    errors: [],
  },
  apiDocument: {
    method: 'GET',
    path: '/v1/openapi.json',
    summary: 'Serves this document.',
    ok: { status: 200, answer: apiDocumentAnswer },
    errors: [],
  },
  wellKnown: {
    method: 'GET',
    path: '/.well-known/aleph.json',
    summary: 'Answers the key of one name, or no name when none is asked or the name is unknown.',
    // Any text, because the route answers 200 and no name for a name it doesn't hold.
    query: z.looseObject({ name: z.string().exactOptional() }),
    ok: { status: 200, answer: wellKnownAnswer },
    errors: [],
  },
  resolveHandle: {
    method: 'GET',
    path: '/v1/handles/{name}',
    summary: 'Resolves a current or former name to its key, with the claim that holds it.',
    params: handle,
    ok: { status: 200, answer: handleAnswer },
    errors: ['released'],
  },
  claimHandle: {
    method: 'PUT',
    path: '/v1/handles/{name}',
    summary: 'Claims a name, or renames an author to it.',
    params: handle,
    body: signedHandleClaim,
    signed: true,
    ok: { status: 200, answer: claimAnswer },
    errors: [
      'unknown-version',
      ...ACTS_FOR,
      'address-mismatch',
      'wrong-domain',
      'ahead-of-clock',
      'over-quota',
      'registration-closed',
      'name-reserved',
      'name-taken',
      'too-many-names',
      'stale',
    ],
  },
  readAuthor: {
    method: 'GET',
    path: '/v1/authors/{author}',
    summary: 'Tells what the instance holds about one author.',
    params: author,
    ok: { status: 200, answer: authorAnswer },
    errors: [],
  },
  listBlocks: {
    method: 'GET',
    path: '/v1/authors/{author}/blocks',
    summary: "Lists an author's published blocks by id, a page at a time.",
    params: author,
    query: z.looseObject({ after: blockId.exactOptional(), limit: limit.exactOptional(), device: publicKey.exactOptional() }),
    ok: { status: 200, answer: blockListAnswer },
    errors: ['released'],
  },
  leave: {
    method: 'POST',
    path: '/v1/authors/{author}/release',
    summary: "Removes an author's blocks and releases their names.",
    params: author,
    body: signedHandleRelease,
    signed: true,
    ok: { status: 200, answer: releaseAnswer },
    errors: [
      'unknown-version',
      'bad-statement',
      'wrong-device',
      'bad-signature',
      'removed',
      'wrong-author',
      'address-mismatch',
      'wrong-domain',
      'ahead-of-clock',
      'stale',
    ],
  },
  writeBlocks: {
    method: 'POST',
    path: '/v1/blocks',
    summary: "Publishes blocks, unpublishes them and stores the author's card, all of it or none.",
    body: writeBlocksBody,
    signed: true,
    ok: { status: 200, answer: writeBlocksAnswer },
    errors: ['unknown-version', ...ACTS_FOR, 'ahead-of-clock', 'not-registered', 'over-quota', 'stale', 'conflict'],
  },
  readBlock: {
    method: 'GET',
    path: '/v1/blocks/{author}/{id}',
    summary: 'Serves one published block as it was signed.',
    params: block,
    ok: { status: 200, answer: signedBlock },
    errors: BLOCK_ERRORS,
  },
  readTree: {
    method: 'GET',
    path: '/v1/blocks/{author}/{id}/tree',
    summary: 'Serves a block and the published blocks under it.',
    params: block,
    query: z.looseObject({ limit: limit.exactOptional() }),
    ok: { status: 200, answer: treeAnswer },
    errors: BLOCK_ERRORS,
  },
  readDevices: {
    method: 'GET',
    path: '/v1/people/{person}/devices',
    summary: 'Lists the device statements and removals the instance holds for a person.',
    params: person,
    ok: { status: 200, answer: devicesAnswer },
    errors: [],
  },
  readRemoval: {
    method: 'GET',
    path: '/v1/people/{person}/removals/{device}',
    summary: 'Serves the removal the instance holds for one device of a person.',
    params: removal,
    ok: { status: 200, answer: deviceRemoval },
    errors: [],
  },
  removeDevice: {
    method: 'PUT',
    path: '/v1/people/{person}/removals/{device}',
    summary: "Stores a person's removal of one of their devices.",
    params: removal,
    body: deviceRemoval,
    signed: true,
    ok: { status: 200, answer: removalAnswer },
    errors: ['bad-statement', 'address-mismatch', 'ahead-of-clock', 'not-registered', 'over-quota'],
  },
} as const satisfies Record<string, RouteSpec>

/** The name of a route, which is also its `operationId` in the document. */
export type RouteName = keyof typeof INSTANCE_ROUTES
