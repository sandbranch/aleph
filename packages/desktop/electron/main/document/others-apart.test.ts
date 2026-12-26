// Which computers in the folder count as apart from this one (backlog #1952): by their facts, or by a log's head,
// whichever sync brought first.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DocumentFolder, type DeviceFile } from './folder.js'
import { othersApart } from './others-apart.js'
import type { Heard } from './store.js'

const T = Date.UTC(2026, 10, 5, 12)
const MINE = '11'
const OTHER = '22'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-others-apart-'))
  writeFileSync(join(root, 'home.org'), '')
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

const here = (mine: string | null = MINE, heard?: Partial<Heard>, now = T) =>
  othersApart(
    new DocumentFolder(root, 'a'),
    { heard: () => (heard === undefined ? undefined : { size: 0, mtime: 0, offset: 0, folded: 0, ...heard }) },
    { mine, now },
  )
const facts = (more: Partial<DeviceFile> = {}) => {
  new DocumentFolder(root, 'b').writeDevice({ name: 'b', kind: 'desktop', ...more })
}
const log = (seed: string | null) => {
  new DocumentFolder(root, 'b').append([[0, new Uint8Array([1, 2, 3])]], T, 'UTC', seed)
}
const text = (name: string, body: string) => {
  mkdirSync(join(root, '.aleph', 'devices', 'b'), { recursive: true })
  writeFileSync(join(root, '.aleph', 'devices', 'b', name), body)
}

describe('othersApart', () => {
  it('counts nobody alone, or beside a computer of the same seed', () => {
    expect(here()).toBe(false)
    facts({ seed: MINE })
    log(MINE)
    expect(here()).toBe(false)
  })

  it('counts a computer whose facts name another seed, closed and with no base too', () => {
    facts({ seed: OTHER, seededAt: T, seen: 0 })
    expect(here()).toBe(true)
  })

  it('counts a computer by its log, with its facts still to come, or naming this seed already', () => {
    log(OTHER)
    expect(here()).toBe(true)
    facts({ seed: MINE })
    expect(here()).toBe(true)
  })

  it('counts a log for nothing while it holds only its head, as a computer that joined leaves it', () => {
    facts({ seed: MINE })
    log(OTHER)
    const b = new DocumentFolder(root, 'b')
    b.writeFolded(b.logFile(T, 'UTC').path, [], OTHER)
    expect(here()).toBe(false)
  })

  it('counts a phone, facts and logs that name no seed, and a document with none as together', () => {
    facts({ kind: 'phone', seed: OTHER })
    expect(here()).toBe(false)
    facts()
    log(null)
    expect(here()).toBe(false)
    facts({ seed: OTHER })
    expect(here(null)).toBe(false)
  })

  it('counts a computer that joined again until its log is heard as far as its mark', () => {
    facts({ seed: MINE, rejoined: null })
    expect(here(MINE, { offset: 900 }), 'its log still to take what it wrote apart').toBe(true)
    facts({ seed: MINE, rejoined: { day: '2026-11/05', end: 400 } })
    expect(here(), 'its log not here').toBe(true)
    expect(here(MINE, { offset: 16, folded: 1 }), 'the log its join left empty').toBe(true)
    expect(here(MINE, { offset: 399 })).toBe(true)
    expect(here(MINE, { offset: 400 })).toBe(false)
    expect(here(MINE, { offset: 200, folded: 1 }), 'the day folded since, heard whole').toBe(false)
    const day = 24 * 3600 * 1000
    expect(here(MINE, undefined, T + 89 * day)).toBe(true)
    expect(here(MINE, undefined, T + 91 * day), 'its log gone into the base').toBe(false)
  })

  it('keeps a mark through a read and a write of the facts, and reads no other shape as one', () => {
    facts({ seed: MINE, rejoined: { day: '2026-11/05', end: 400 } })
    expect(new DocumentFolder(root, 'a').readDevice('b')?.rejoined).toEqual({ day: '2026-11/05', end: 400 })
    text('device.json', '{ "name": "b", "kind": "desktop", "rejoined": "soon" }')
    expect(new DocumentFolder(root, 'a').readDevice('b')).toEqual({ name: 'b', kind: 'desktop' })
  })

  it('counts facts that are there and won’t read as apart, until they do', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    text('device.json', '{ "name": "b", "ki')
    expect(here()).toBe(true)
    rmSync(join(root, '.aleph', 'devices', 'b', 'device.json'))
    text('.device.json.icloud', '')
    expect(here()).toBe(true)
    rmSync(join(root, '.aleph', 'devices', 'b', '.device.json.icloud'))
    facts({ seed: MINE })
    expect(here()).toBe(false)
  })
})
