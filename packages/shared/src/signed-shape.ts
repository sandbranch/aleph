// What the shape check of every signed document shares: the forms of a key, a
// signature, an id and a word, the walk over every value of a document, and the
// check of the proof beside a body. `published-format.ts`, `instance-format.ts`
// and the instance's schema (`instance-api/schemas.ts`) read these, and the
// package's main entry exports none of them.

import { timeOf } from './stamp.js'

/**
 * A block's id. `.` and `..` are left out, because a URL reads either one, percent-encoded
 * too, as a step in its path, so a request for that block would reach another address.
 */
export const ID = /^(?!\.{1,2}$)[0-9A-Za-z._:-]{1,128}$/
/** A public key, and a SHA-256 digest: each is 64 lowercase hex characters. */
export const HEX_64 = /^[0-9a-f]{64}$/
export const SIGNATURE = /^[0-9a-f]{128}$/
/** A block's kind, and a field value's type: a lowercase word of at most 32 characters. */
export const WORD = /^[a-z][a-z0-9-]{0,31}$/
/** A UTF-16 surrogate with no partner: under the `u` flag a paired one is read as the character it makes. */
export const LONE_SURROGATE = /[\uD800-\uDFFF]/u

export type Obj = Record<string, unknown>

export const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x)
export const matches = (x: unknown, rule: RegExp): x is string => typeof x === 'string' && rule.test(x)

/** The sentence for `id`, named `at`, when `ID` refuses it. `unlike` is what is said of anything but `.` and `..`. */
export const idSentence = (id: unknown, at: string, unlike: string): string =>
  id === '.' || id === '..' ? `${at} is "${id}", which a URL reads as a step in its path` : `${at} ${unlike}`

/** What `value` holds one level down, each with its path. A hole in a list counts as a member. */
function membersOf(value: unknown, at: string): Array<[unknown, string]> {
  if (Array.isArray(value)) return Array.from(value.entries(), ([i, item]): [unknown, string] => [item, `${at}[${i}]`])
  if (!isObj(value)) return []
  return Object.entries(value).map(([name, member]) => [member, at === '' ? name : `${at}.${name}`])
}

/** What is wrong with `value` when it holds no other: a number out of range, or a string that is not well-formed text. */
function leafProblems(value: unknown, at: string, out: string[]): void {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) out.push(`${at} is not an integer from 0 to ${Number.MAX_SAFE_INTEGER}`)
  } else if (typeof value === 'string' && LONE_SURROGATE.test(value)) out.push(`${at} is not well-formed text`)
}

/**
 * `JSON.parse` makes `__proto__` a member like any other, and a reader that copies the
 * object, the schema among them, loses it.
 */
function protoNameProblems(value: object, at: string, out: string[]): void {
  if (Object.keys(value).includes('__proto__')) out.push(`${at} holds a member named __proto__, which a reader would lose`)
}

function memberNameProblems(value: object, at: string, out: string[]): void {
  if (!isObj(value)) return
  if (Object.keys(value).some((name) => LONE_SURROGATE.test(name))) out.push(`${at} holds a member name that is not well-formed text`)
  protoNameProblems(value, at, out)
}

/** What a walk says of each object and list it enters, and of each value that holds no other. */
interface Visit {
  object: (value: object, at: string) => void
  leaf?: (value: unknown, at: string) => void
}

/**
 * Walks `value`, at the path `at`, and all it holds. It walks with a list of its own,
 * so that a value nested thousands deep does not overflow the stack.
 * A value built in memory can also hold itself, which no JSON text can: the
 * walk would never end, so it stops with one problem at the first member that
 * leads back to an object it is still inside of. The same object met on two
 * separate branches leads back to nothing and passes.
 */
function walk(value: unknown, at: string, out: string[], visit: Visit): void {
  const inside = new Set<unknown>()
  // A null path closes its object: it is popped once all that the object holds has been walked.
  const left: Array<[unknown, string | null]> = [[value, at]]
  for (let next = left.pop(); next !== undefined; next = left.pop()) {
    const [x, where] = next
    if (where === null) inside.delete(x)
    else if (inside.has(x)) {
      out.push(`${where} refers to itself`)
      return
    } else if (typeof x === 'object' && x !== null) {
      inside.add(x)
      left.push([x, null])
      visit.object(x, where)
      for (const member of membersOf(x, where)) left.push(member)
    } else visit.leaf?.(x, where)
  }
}

/**
 * Every number inside `value`, however deep, is an integer from 0 to 2^53 - 1,
 * so no two implementations can write one differently, and every string and
 * member name is well-formed UTF-16, so it has bytes to sign: a lone surrogate
 * has none, and `canonicalJson` refuses it. No member is named `__proto__`,
 * because a reader could lose it and the signature covers it.
 * `at` is the path of `value`, empty for the document itself, and `whole` is what
 * a sentence calls that document when the problem is one of its own member names.
 */
export function deepProblems(value: Obj, at: string, out: string[], whole = 'the block'): void {
  walk(value, at, out, {
    object: (x, where) => {
      memberNameProblems(x, where || whole, out)
    },
    leaf: (x, where) => {
      leafProblems(x, where, out)
    },
  })
}

/**
 * No member is named `__proto__` in a signed value outside its body either, since a reader
 * that copies the value loses it wherever it sits. `body` is the member `deepProblems`
 * walks, and `whole` is what a sentence calls the value itself.
 */
export function outerProtoProblems(value: Obj, body: string, out: string[], whole: string): void {
  protoNameProblems(value, whole, out)
  for (const [name, member] of Object.entries(value)) {
    if (name === body) continue
    walk(member, name, out, {
      object: (x, where) => {
        protoNameProblems(x, where, out)
      },
    })
  }
}

/** What travels beside every signed body: a signature, and the proof of the device that made it. */
export function proofProblems(value: Obj, out: string[]): void {
  if (!matches(value['sig'], SIGNATURE)) out.push('sig is not 128 lowercase hex characters')
  const signer = value['signer']
  if (!isObj(signer)) {
    out.push('signer is not an object')
    return
  }
  if (!matches(signer['device'], HEX_64)) out.push('signer.device is not 64 lowercase hex characters')
  const statement = signer['statement']
  // A document's own walk may read the statement again, so each check says a sentence once.
  if (isObj(statement)) statementShapeProblems(statement, 'signer.statement', out)
  else out.push('signer.statement is not an object')
}

/**
 * A statement, wherever it arrives: by itself, or as a signer's proof inside a document. Its
 * fields are a statement's, and the whole of it is walked, so it has a canonical form and
 * holds nothing a reader would lose. An instance keeps a signer's statement and serves it by
 * itself, so a document's is held to what a lone one is. `at` is the statement's path,
 * empty when it is the value itself.
 */
export function statementShapeProblems(statement: Obj, at: string, out: string[]): void {
  statementFieldProblems(statement, at === '' ? '' : `${at}.`, out)
  deepProblems(statement, at, out, 'the statement')
}

/**
 * The fields of a statement, as `@aleph/identity` writes them, each named after `prefix`.
 * Its purpose is only held to be text, because which purpose a reader needs is its own to judge.
 */
function statementFieldProblems(statement: Obj, prefix: string, out: string[]): void {
  if (statement['v'] !== 1) out.push(`${prefix}v is not 1`)
  if (typeof statement['purpose'] !== 'string') out.push(`${prefix}purpose is not a string`)
  if (!matches(statement['issuer'], HEX_64)) out.push(`${prefix}issuer is not 64 lowercase hex characters`)
  if (!matches(statement['subject'], HEX_64)) out.push(`${prefix}subject is not 64 lowercase hex characters`)
  if (timeOf(statement['issued_at']) === null) out.push(`${prefix}issued_at is not a time such as 2026-12-23T10:15:00Z`)
  if (!matches(statement['sig'], SIGNATURE)) out.push(`${prefix}sig is not 128 lowercase hex characters`)
}

/**
 * A grant beside a body has the shape `makePublishGrant` writes, even where nobody reads it.
 * The check of `@aleph/identity` answers `bad-grant` for a grant of another purpose.
 */
export function grantProblems(grant: unknown, out: string[]): void {
  if (isObj(grant)) statementFieldProblems(grant, 'grant.', out)
  else out.push('grant is not an object')
}
