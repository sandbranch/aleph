// The release candidate (docs/plans/test-releases.md). `pnpm release` builds one
// and records it in a marker beside its files; `pnpm release --publish` reads
// the marker back and publishes those files only while they are the ones that
// were built, from the commit that is checked out and tagged.

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

/** The marker's name in the build folder. */
export const MARKER = 'candidate.json'

export interface Candidate {
  version: string
  tag: string
  /** The commit the build came from. */
  commit: string
  /** The GitHub release's text. */
  notes: string
  files: string[]
}

interface Marker extends Omit<Candidate, 'files'> {
  files: Array<{ path: string; sha256: string }>
}

export type Checked = { ok: true; candidate: Candidate } | { ok: false; refusal: string }

const sha256 = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')
const short = (commit: string): string => commit.slice(0, 10)

/** Records the candidate in `dir`, each file by its path there and its SHA-256. */
export function writeCandidate(dir: string, candidate: Candidate): void {
  const marker: Marker = { ...candidate, files: candidate.files.map((f) => ({ path: relative(dir, f), sha256: sha256(f) })) }
  writeFileSync(join(dir, MARKER), `${JSON.stringify(marker, null, 2)}\n`)
}

function parse(path: string): Marker | null {
  try {
    const m = JSON.parse(readFileSync(path, 'utf8')) as Partial<Marker> | null
    const whole = [m?.version, m?.tag, m?.commit, m?.notes].every((v) => typeof v === 'string')
    return whole && Array.isArray(m?.files) && m.files.length > 0 ? (m as Marker) : null
  } catch {
    // why: a marker cut short or edited by hand is refused, with what to do, by the caller.
    return null
  }
}

/**
 * The candidate in `dir`, when it can be published from a checkout at `version`.
 * `commitOf` gives the commit a git revision names, or null when there is none.
 */
export function readCandidate(dir: string, version: string, commitOf: (rev: string) => string | null): Checked {
  const refuse = (refusal: string): Checked => ({ ok: false, refusal })
  const rebuild = 'Run pnpm release to build a new candidate.'
  const path = join(dir, MARKER)
  if (!existsSync(path)) return refuse(`There is no release candidate in ${dir}. Run pnpm release to build one, and test it before you publish.`)
  const marker = parse(path)
  if (marker === null) return refuse(`The candidate’s record at ${path} can’t be read. ${rebuild}`)
  const tag = `v${version}`
  if (marker.tag !== tag) return refuse(`The candidate is ${marker.tag}, and this checkout is at ${tag}. ${rebuild}`)
  const tagged = commitOf(`refs/tags/${tag}`)
  if (tagged === null) return refuse(`There is no local tag ${tag}. Tag the commit the candidate was built from, ${short(marker.commit)}.`)
  if (tagged !== marker.commit) return refuse(`The candidate was built from ${short(marker.commit)}, and ${tag} is on ${short(tagged)}. ${rebuild}`)
  const head = commitOf('HEAD')
  if (head !== marker.commit) {
    return refuse(`The candidate was built from ${short(marker.commit)}, and HEAD is ${short(head ?? 'unknown')}. Check out ${tag}, then publish again.`)
  }
  for (const f of marker.files) {
    const file = join(dir, f.path)
    if (!existsSync(file)) return refuse(`${f.path} is missing from ${dir}. ${rebuild}`)
    if (sha256(file) !== f.sha256) return refuse(`${f.path} has changed since the candidate was built. ${rebuild}`)
  }
  return { ok: true, candidate: { ...marker, files: marker.files.map((f) => join(dir, f.path)) } }
}

/**
 * Why the tag on GitHub can't carry the candidate, or null when it names the
 * candidate's commit. `listed` is what `git ls-remote --tags origin <tag>`
 * prints: an annotated tag names its commit on the line that ends in `^{}`.
 * Without this check, `gh release create` would make a missing tag at the
 * default branch's head, which may not be the commit that was tested.
 */
export function remoteTagRefusal(listed: string, tag: string, commit: string): string | null {
  const refs = listed
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length === 2)
  const at = (ref: string): string | undefined => refs.find(([, name]) => name === ref)?.[0]
  const remote = at(`refs/tags/${tag}^{}`) ?? at(`refs/tags/${tag}`)
  if (remote === undefined) return `${tag} isn’t on GitHub. Nothing is published.`
  if (remote !== commit) return `${tag} on GitHub is on ${short(remote)}, and the candidate was built from ${short(commit)}. Nothing is published.`
  return null
}
