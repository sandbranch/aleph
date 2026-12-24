/** True when a string holds a UTF-16 surrogate with no partner, which RFC 8785 refuses. */
function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i)
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) i++
      else return true
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return true
  }
  return false
}

function quote(text: string): string {
  if (hasLoneSurrogate(text)) throw new Error('canonicalJson: a string holds a lone surrogate.')
  return JSON.stringify(text)
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value) as unknown
  return proto === Object.prototype || proto === null
}

function write(value: unknown): string {
  if (value === null) return 'null'
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false'
    case 'number':
      if (!Number.isFinite(value)) throw new Error('canonicalJson: a number is not finite.')
      return JSON.stringify(value)
    case 'string':
      return quote(value)
    case 'object':
      if (Array.isArray(value)) return `[${value.map(write).join(',')}]`
      if (!isPlainObject(value)) throw new Error('canonicalJson: an object is not plain.')
      return writeObject(value as Record<string, unknown>)
    default:
      throw new Error(`canonicalJson: a ${typeof value} has no JSON form.`)
  }
}

function writeObject(object: Record<string, unknown>): string {
  // Array#sort compares strings by UTF-16 code unit, which is the order RFC 8785 names.
  const keys = Object.keys(object).sort()
  const members = keys.map((name) => {
    const member = object[name]
    if (member === undefined) throw new Error('canonicalJson: a member is undefined.')
    return `${quote(name)}:${write(member)}`
  })
  return `{${members.join(',')}}`
}

/**
 * The canonical form of a JSON value as RFC 8785 defines it: members sorted by UTF-16 code
 * unit, numbers as ECMAScript prints them, strings as `JSON.stringify` escapes them, no
 * whitespace. Throws on a number that is not finite, on `undefined`, a function, a symbol, a
 * bigint, an object that is not plain and a string with a lone surrogate, because none has
 * one agreed form and a signature over a guess would not verify elsewhere. The parameter is
 * `unknown` so that a typed record (a statement without its signature) needs no cast.
 */
export function canonicalJson(value: unknown): string {
  return write(value)
}
