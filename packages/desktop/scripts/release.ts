// A test release (docs/plans/test-releases.md), in two steps. The first builds
// Aleph signed with the Developer ID and notarized by Apple, checks the result
// and records it as the release candidate. The author tests that app. The
// second publishes the same disk image, zip and update file to the public
// releases repository, where the update service looks. Run from packages/desktop:
//
//   pnpm release --check     what is missing, changing nothing
//   pnpm release             builds the candidate, publishes nothing (--dry-run is the same)
//   pnpm release --publish   publishes the candidate the author tested, builds nothing
//
// A release is made when the author says so, from a clean tree at a commit
// tagged `v<version>` (the root package.json's version).

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { readCandidate, remoteTagRefusal, writeCandidate } from './release-candidate'
import { outsidePulls, releaseNotes, type PullRequest } from './release-notes'
import { fetchSources } from './release-sources'

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP = resolve(HERE, '..')
const ROOT = resolve(DESKTOP, '../..')
const OUT = join(DESKTOP, 'release-signed')
const REPO = 'macedotavares/aleph'
const GH_USER = 'macedotavares'

const args = new Set(process.argv.slice(2))
const checkOnly = args.has('--check')
const publishing = args.has('--publish')

const out = (cmd: string, argv: string[], cwd = ROOT): string => execFileSync(cmd, argv, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const tryOut = (cmd: string, argv: string[], cwd = ROOT): string | null => {
  try {
    return out(cmd, argv, cwd)
  } catch {
    // why: a missing tool or a failed lookup is a missing prerequisite, said below.
    return null
  }
}
const run = (cmd: string, argv: string[], env: NodeJS.ProcessEnv = process.env, cwd = DESKTOP): void => {
  const r = spawnSync(cmd, argv, { cwd, env, stdio: 'inherit' })
  if (r.status !== 0) throw new Error(`${cmd} ${argv.slice(0, 2).join(' ')} failed (${String(r.status)})`)
}

const version = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version
const tag = `v${version}`

/** The Developer ID's name in the keychain, as codesign takes it, or null. */
function identity(): string | null {
  const found = tryOut('security', ['find-identity', '-v', '-p', 'codesigning'])
  const line = found?.split('\n').find((l) => l.includes('Developer ID Application'))
  return line?.match(/"([^"]+)"/)?.[1] ?? null
}

/**
 * The App Store Connect API key for notarization, from the environment or the
 * login keychain (`security add-generic-password -s aleph-notary-key-id -a aleph -w <value>`,
 * and `-issuer`, `-key-path`). Never in the repository.
 */
function notaryKey(): { APPLE_API_KEY: string; APPLE_API_KEY_ID: string; APPLE_API_ISSUER: string } | null {
  const get = (envName: string, item: string): string | null => process.env[envName] ?? tryOut('security', ['find-generic-password', '-s', item, '-w'])
  const key = get('APPLE_API_KEY', 'aleph-notary-key-path')
  const id = get('APPLE_API_KEY_ID', 'aleph-notary-key-id')
  const issuer = get('APPLE_API_ISSUER', 'aleph-notary-issuer')
  return key !== null && id !== null && issuer !== null && existsSync(key) ? { APPLE_API_KEY: key, APPLE_API_KEY_ID: id, APPLE_API_ISSUER: issuer } : null
}

function repoProblem(): string | null {
  if (tryOut('gh', ['api', `repos/${REPO}`, '--jq', '.visibility']) === 'public') return null
  return `${REPO} is missing or not public, or gh is on another account (gh auth switch --user ${GH_USER})`
}

function problems(id: string | null, key: unknown): string[] {
  const found: string[] = []
  if (out('git', ['status', '--porcelain']) !== '') found.push('the working tree has changes: commit or set them aside')
  if (tryOut('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`]) === null) found.push(`no local tag ${tag}: tag the release commit`)
  else if (out('git', ['rev-parse', `${tag}^{commit}`]) !== out('git', ['rev-parse', 'HEAD'])) found.push(`${tag} is not on HEAD`)
  if (id === null) found.push('no "Developer ID Application" certificate in the keychain (Xcode › Settings › Accounts › Manage Certificates)')
  if (key === null)
    found.push(
      'no notarization key: APPLE_API_KEY (the .p8 path), APPLE_API_KEY_ID and APPLE_API_ISSUER, or the keychain items aleph-notary-key-path, -key-id and -issuer',
    )
  const repo = repoProblem()
  if (repo !== null) found.push(repo)
  return found
}

/** The release's text, with the pull requests other people made since the tag before this one. */
function notes(): string {
  const previous = out('git', ['describe', '--tags', '--abbrev=0', '--match', 'v*', `${tag}^`])
  const commits = new Set(out('git', ['rev-list', `${previous}..${tag}`]).split('\n'))
  const pulls: PullRequest[] = []
  for (let page = 1; ; page += 1) {
    const found = JSON.parse(out('gh', ['api', `repos/${REPO}/pulls?state=closed&per_page=100&page=${String(page)}`])) as PullRequest[]
    pulls.push(...found)
    if (found.length < 100) break
  }
  return releaseNotes(version, outsidePulls(pulls, commits, GH_USER))
}

/** Publishes the candidate as it was built. It needs no certificate and no notarization key. */
function publish(): void {
  const checked = readCandidate(OUT, version, (rev) => tryOut('git', ['rev-parse', '-q', '--verify', `${rev}^{commit}`]))
  if (!checked.ok) {
    console.error(checked.refusal)
    process.exit(1)
  }
  const repo = repoProblem()
  if (repo !== null) {
    console.error(`  missing: ${repo}`)
    process.exit(1)
  }
  const { notes: text, files, commit } = checked.candidate
  // The tag goes to GitHub only now, at the author's word. A tag already there
  // on another commit makes the push fail, and it is never moved by force.
  run('git', ['push', 'origin', `refs/tags/${tag}`], process.env, ROOT)
  const tagRefusal = remoteTagRefusal(tryOut('git', ['ls-remote', '--tags', 'origin', tag]) ?? '', tag, commit)
  if (tagRefusal !== null) {
    console.error(tagRefusal)
    process.exit(1)
  }
  run('gh', ['release', 'create', tag, '--verify-tag', '--repo', REPO, '--title', `Aleph ${version}`, '--notes', text, ...files])
  console.log(`Published https://github.com/${REPO}/releases/tag/${tag}`)
}

async function main(): Promise<void> {
  console.log(`Release ${tag}`)
  if (publishing) {
    if (args.size > 1) {
      console.error('--publish takes no other option.')
      process.exit(1)
    }
    publish()
    return
  }
  const id = identity()
  const key = notaryKey()
  const missing = problems(id, key)
  if (missing.length > 0) {
    for (const m of missing) console.error(`  missing: ${m}`)
    process.exit(1)
  }
  if (checkOnly) {
    console.log('Everything a release needs is there.')
    return
  }
  if (id === null || key === null) return
  // Both are read before the build: a failed lookup costs no build, and a commit
  // made while it runs leaves a candidate that --publish refuses.
  const text = notes()
  const commit = out('git', ['rev-parse', 'HEAD'])
  const env = { ...process.env, ...key }
  // A folder left by an earlier run would put its files into this release.
  rmSync(OUT, { recursive: true, force: true })
  const versionArgs = out('node', ['scripts/aleph-version.mjs', '--builder'], DESKTOP).split(' ')
  run('node', ['scripts/fetch-model.mjs'])
  run('pnpm', ['exec', 'tsx', 'scripts/map-world.ts'])
  run('pnpm', ['exec', 'electron-vite', 'build'])
  run(
    'pnpm',
    [
      'exec',
      'electron-builder',
      '--mac',
      '--config',
      'electron-builder.release.yml',
      '--publish',
      'never',
      ...versionArgs,
      `--config.directories.output=${OUT}`,
      `--config.mac.identity=${id.replace(/^Developer ID Application: /, '')}`,
      '--config.mac.hardenedRuntime=true',
      '--config.mac.entitlements=resources/entitlements.mac.plist',
      '--config.mac.entitlementsInherit=resources/entitlements.mac.plist',
      '--config.mac.notarize=true',
    ],
    env,
  )

  const app = join(OUT, 'mac-arm64', 'Aleph.app')
  console.log('Checking the signature and the notarization…')
  run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app])
  run('spctl', ['--assess', '--type', 'execute', '--verbose=2', app])
  run('xcrun', ['stapler', 'validate', app])
  const built = readdirSync(OUT)
    .filter((f) => /\.(dmg|zip|blockmap)$/.test(f) || f === 'latest-mac.yml')
    .map((f) => join(OUT, f))
  if (!built.some((f) => f.endsWith('Aleph.dmg'))) throw new Error(`the disk image is not named Aleph.dmg in ${OUT}: the fixed download link would break`)
  // The source of the copyleft parts goes with every release (release-sources.ts).
  const files = [...built, ...(await fetchSources(join(OUT, 'sources')))]
  if (!built.some((f) => f.endsWith('latest-mac.yml')) || !built.some((f) => f.endsWith('.zip'))) {
    throw new Error(`the build left no zip and latest-mac.yml in ${OUT}`)
  }
  writeCandidate(OUT, { version, tag, commit, notes: text, files })
  console.log(`\nRelease notes:\n\n${text}\n`)
  console.log(`Candidate: ${app}`)
  console.log(`Nothing is published. Test that app, then run pnpm release --publish to upload these ${String(files.length)} files.`)
}

await main()
