import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { MARKER, readCandidate, remoteTagRefusal, writeCandidate, type Candidate, type Checked } from './release-candidate'

const BUILT = 'a'.repeat(40)
const OTHER = 'b'.repeat(40)

/** Stands for `git rev-parse`: the commit each revision names. */
const git =
  (revs: Partial<Record<string, string>> = {}) =>
  (rev: string): string | null => {
    const known: Partial<Record<string, string>> = { 'refs/tags/v1.2.3': BUILT, HEAD: BUILT, ...revs }
    return known[rev] ?? null
  }

const refusal = (checked: Checked): string => (checked.ok ? '' : checked.refusal)

describe('the release candidate', () => {
  let dir = ''
  let candidate: Candidate

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'aleph-release-candidate-'))
    mkdirSync(join(dir, 'sources'))
    const files = [join(dir, 'Aleph.dmg'), join(dir, 'latest-mac.yml'), join(dir, 'sources', 'SOURCES.md')]
    for (const f of files) writeFileSync(f, `built ${f}`)
    candidate = { version: '1.2.3', tag: 'v1.2.3', commit: BUILT, notes: 'Aleph 1.2.3.', files }
    writeCandidate(dir, candidate)
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('gives back the files and the notes that were built', () => {
    expect(readCandidate(dir, '1.2.3', git())).toEqual({ ok: true, candidate })
  })

  it('is refused when none was built', () => {
    rmSync(join(dir, MARKER))
    expect(refusal(readCandidate(dir, '1.2.3', git()))).toContain('There is no release candidate')
  })

  it('is refused when its record was cut short', () => {
    writeFileSync(join(dir, MARKER), '{ "version": "1.2.3"')
    expect(refusal(readCandidate(dir, '1.2.3', git()))).toContain('can’t be read')
  })

  it('is refused when the checkout has moved to another version', () => {
    expect(refusal(readCandidate(dir, '1.2.4', git()))).toContain('The candidate is v1.2.3, and this checkout is at v1.2.4.')
  })

  it('is refused when the tag is gone', () => {
    const gone = (rev: string): string | null => (rev === 'HEAD' ? BUILT : null)
    expect(refusal(readCandidate(dir, '1.2.3', gone))).toContain('There is no local tag v1.2.3.')
  })

  it('is refused when the tag is on another commit', () => {
    expect(refusal(readCandidate(dir, '1.2.3', git({ 'refs/tags/v1.2.3': OTHER, HEAD: OTHER })))).toContain('v1.2.3 is on bbbbbbbbbb')
  })

  it('is refused when another commit is checked out', () => {
    expect(refusal(readCandidate(dir, '1.2.3', git({ HEAD: OTHER })))).toContain('HEAD is bbbbbbbbbb')
  })

  it('is refused when a file has changed', () => {
    writeFileSync(join(dir, 'latest-mac.yml'), 'built again')
    expect(refusal(readCandidate(dir, '1.2.3', git()))).toContain('latest-mac.yml has changed')
  })

  it('is refused when a file is missing', () => {
    rmSync(join(dir, 'sources', 'SOURCES.md'))
    expect(refusal(readCandidate(dir, '1.2.3', git()))).toContain('sources/SOURCES.md is missing')
  })
})

describe('the tag on GitHub', () => {
  it('carries the candidate when it names the commit that was built', () => {
    expect(remoteTagRefusal(`${BUILT}\trefs/tags/v1.2.3\n`, 'v1.2.3', BUILT)).toBeNull()
  })

  it('carries the candidate when an annotated tag names that commit on its ^{} line', () => {
    const listed = `${OTHER}\trefs/tags/v1.2.3\n${BUILT}\trefs/tags/v1.2.3^{}\n`
    expect(remoteTagRefusal(listed, 'v1.2.3', BUILT)).toBeNull()
  })

  it('is refused when GitHub has no such tag', () => {
    expect(remoteTagRefusal('', 'v1.2.3', BUILT)).toContain('isn’t on GitHub')
  })

  it('is refused when it names another commit', () => {
    expect(remoteTagRefusal(`${OTHER}\trefs/tags/v1.2.3\n`, 'v1.2.3', BUILT)).toContain('on GitHub is on bbbbbbbbbb')
  })

  it('reads only its own tag', () => {
    expect(remoteTagRefusal(`${BUILT}\trefs/tags/v1.2.30\n`, 'v1.2.3', BUILT)).toContain('isn’t on GitHub')
  })
})
