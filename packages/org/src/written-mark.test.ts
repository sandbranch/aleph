// The written mark's format (backlog #1845, docs/plans/sync-order.md): one comment line a save ends a file with,
// taken off as the file is read, and every near miss left in the text.
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { WRITTEN_MARK_PREFIX, splitWrittenMark, splitWrittenMarkBytes, writtenMarkLine } from './written-mark.js'

/** Git's blob id of `text`, as the desktop's `blobId` computes it. */
const blobOf = (text: string) => {
  const bytes = Buffer.from(text, 'utf8')
  return createHash('sha1')
    .update(`blob ${String(bytes.length)}\0`)
    .update(bytes)
    .digest('hex')
}

const BODY = '#+title: Home\n* A row made up for the test\n:PROPERTIES:\n:ID: aa000000-0000-4000-a000-000000000001\n:END:\n** Uma linha com acentos\n'
const HEX = 'b16be5e2c0ffee0123456789abcdef0123456789'
const encode = (text: string) => new TextEncoder().encode(text)
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

/** The text read both ways, which agree. */
function split(text: string): { body: string; mark: string | null } {
  const asText = splitWrittenMark(text)
  const asBytes = splitWrittenMarkBytes(encode(text))
  expect(decode(asBytes.body)).toBe(asText.body)
  expect(asBytes.mark).toBe(asText.mark)
  return asText
}

describe('the written mark', () => {
  it('is an Org comment line of 61 bytes naming a blob id', () => {
    const line = writtenMarkLine(HEX)
    expect(line).toBe(`# Written by Aleph: ${HEX}\n`)
    expect(line.startsWith(WRITTEN_MARK_PREFIX)).toBe(true)
    expect(encode(line).length).toBe(61)
  })

  it('goes round: the body comes back, and the mark names its blob', () => {
    const blob = blobOf(BODY)
    const { body, mark } = split(BODY + writtenMarkLine(blob))
    expect(body).toBe(BODY)
    expect(mark).toBe(blob)
    expect(blobOf(body)).toBe(mark)
  })

  it('read from the bytes of a marked file, its body is a view of the same bytes', () => {
    const bytes = encode(BODY + writtenMarkLine(HEX))
    const { body, mark } = splitWrittenMarkBytes(bytes)
    expect(mark).toBe(HEX)
    expect(body.buffer).toBe(bytes.buffer)
    expect(decode(body)).toBe(BODY)
  })

  it('is taken off where a heading was appended after it, and the mark then no longer names the text', () => {
    const appended = '* Added in Emacs\n'
    const { body, mark } = split(BODY + writtenMarkLine(blobOf(BODY)) + appended)
    expect(body).toBe(BODY + appended)
    expect(mark).toBe(blobOf(BODY))
    expect(blobOf(body)).not.toBe(mark)
  })

  it('takes off the last of two', () => {
    const other = 'c0ffee0123456789abcdef0123456789abcdef01'
    const { body, mark } = split(writtenMarkLine(other) + BODY + writtenMarkLine(HEX))
    expect(body).toBe(writtenMarkLine(other) + BODY)
    expect(mark).toBe(HEX)
  })

  it('leaves a file with no mark as it is', () => {
    expect(split(BODY)).toEqual({ body: BODY, mark: null })
    expect(split('')).toEqual({ body: '', mark: null })
  })

  it('stands alone in a file whose body is empty', () => {
    expect(split(writtenMarkLine(blobOf('')))).toEqual({ body: '', mark: blobOf('') })
  })

  it('leaves every near miss in the text', () => {
    const near = [
      `${WRITTEN_MARK_PREFIX}${HEX.slice(1)}\n`,
      `${WRITTEN_MARK_PREFIX}${HEX}0\n`,
      `${WRITTEN_MARK_PREFIX}${HEX.toUpperCase()}\n`,
      `  ${WRITTEN_MARK_PREFIX}${HEX}\n`,
      `${WRITTEN_MARK_PREFIX}${HEX}\r\n`,
      `${WRITTEN_MARK_PREFIX}${HEX}`,
      `#  Written by Aleph: ${HEX}\n`,
      `* ${WRITTEN_MARK_PREFIX}${HEX}\n`,
    ]
    for (const line of near) expect(split(BODY + line), JSON.stringify(line)).toEqual({ body: BODY + line, mark: null })
  })

  it('needs a line of its own: one in the middle of another line is text', () => {
    const text = `${BODY.slice(0, -1)} ${writtenMarkLine(HEX)}`
    expect(split(text)).toEqual({ body: text, mark: null })
  })
})
