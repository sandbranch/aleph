// The shape of the instance's three signed documents (`types/instance.ts`): a
// request to unpublish, a claim of a name and a request to leave, and of a
// statement that arrives by itself, checked with no key. Each function answers a sentence for every rule a value breaks, naming the
// field, and an empty list when it is well formed. Whose a signature is, and what
// a statement or a grant holds, are `@aleph/identity`'s to check. A field this
// version does not know is let through, since a later version may mean something
// by it. The walk over numbers and text covers the whole value, so a document that
// passes has a canonical form as it travels, which is how an instance stores it.

import { deepProblems, grantProblems, HEX_64, ID, idSentence, isObj, matches, proofProblems, statementShapeProblems, type Obj } from './signed-shape.js'
import { timeOf } from './stamp.js'
import { BLOCK_VERSION } from './types/published.js'

/** A name on an instance: 3 to 32 lowercase letters, digits and hyphens, with a letter or digit at each end and no two hyphens in a row. */
export const HANDLE_NAME = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,30}[a-z0-9]$/
/** An instance's domain: a host as a URL holds it, in lower case, with its port when the port isn't the scheme's own. */
export const DOMAIN = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::[0-9]{1,5})?$/

/** Where a document keeps its body, what a sentence calls it, and whether a grant may travel beside it. */
interface DocumentShape {
  member: string
  what: string
  grant: boolean
}

/** What every one of the three documents is held to, around the rules of its own body. */
function documentProblems(value: unknown, shape: DocumentShape, bodyRules: (body: Obj, out: string[]) => void): string[] {
  const { member, what, grant } = shape
  if (!isObj(value)) return [`the ${what} is not an object`]
  const out: string[] = []
  const body = value[member]
  if (isObj(body)) {
    // The three documents carry the format's one version, as a block does.
    if (body['v'] !== BLOCK_VERSION) out.push(`${member}.v is not ${BLOCK_VERSION}`)
    bodyRules(body, out)
  } else out.push(`${member} is not an object`)
  proofProblems(value, out)
  if (grant && value['grant'] !== undefined) grantProblems(value['grant'], out)
  deepProblems(value, '', out, `the ${what}`)
  return [...new Set(out)]
}

function authorProblems(body: Obj, member: string, out: string[]): void {
  if (!matches(body['author'], HEX_64)) out.push(`${member}.author is not 64 lowercase hex characters`)
}

function timeProblems(body: Obj, member: string, name: string, out: string[]): void {
  if (timeOf(body[name]) === null) out.push(`${member}.${name} is not a time such as 2026-12-23T10:15:00Z`)
}

function domainProblems(value: unknown, at: string, out: string[]): void {
  if (!matches(value, DOMAIN)) out.push(`${at} is not a domain such as aleph.example`)
}

/**
 * What is wrong with `value` as a statement that arrives by itself, such as a device statement
 * or a removal; empty when its shape is one. No signature is checked, and its purpose is only
 * held to be text. The whole value is walked, so a statement that passes has a canonical form
 * as it travels and holds nothing a reader would lose.
 */
export function statementProblems(value: unknown): string[] {
  if (!isObj(value)) return ['the statement is not an object']
  const out: string[] = []
  statementShapeProblems(value, '', out)
  return out
}

/** What is wrong with `value` as a signed request to unpublish; empty when its shape is one. No signature is checked. */
export function tombstoneProblems(value: unknown): string[] {
  return documentProblems(value, { member: 'tombstone', what: 'signed request to unpublish', grant: true }, (body, out) => {
    if (!matches(body['id'], ID)) out.push(idSentence(body['id'], 'tombstone.id', 'is not 1 to 128 characters from 0-9 A-Z a-z . _ : -'))
    authorProblems(body, 'tombstone', out)
    timeProblems(body, 'tombstone', 'unpublished_at', out)
  })
}

/** What is wrong with `value` as a signed claim of a name; empty when its shape is one. No signature is checked. */
export function handleClaimProblems(value: unknown): string[] {
  return documentProblems(value, { member: 'claim', what: 'signed claim of a name', grant: true }, (body, out) => {
    if (!matches(body['name'], HANDLE_NAME)) out.push('claim.name is not 3 to 32 lowercase letters, digits and single hyphens between them')
    domainProblems(body['domain'], 'claim.domain', out)
    authorProblems(body, 'claim', out)
    timeProblems(body, 'claim', 'claimed_at', out)
  })
}

/** What is wrong with `value` as a signed request to leave; empty when its shape is one. No signature is checked, and a grant beside it is not read. */
export function handleReleaseProblems(value: unknown): string[] {
  return documentProblems(value, { member: 'release', what: 'signed request to leave', grant: false }, (body, out) => {
    domainProblems(body['domain'], 'release.domain', out)
    authorProblems(body, 'release', out)
    timeProblems(body, 'release', 'released_at', out)
    // An absent `moved_to` says the author named no new place; a null one says nothing the format knows.
    if (body['moved_to'] !== undefined) domainProblems(body['moved_to'], 'release.moved_to', out)
  })
}
