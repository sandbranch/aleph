#!/usr/bin/env -S npx tsx
// The privacy guard for the public repository (docs/plans/website.md,
// decision 34, Part 7). It reads the workspace read only, like backlog.ts,
// collects the names of the nodes that stand for a person or an
// organisation, and lists every place the repository's text files hold one.
// It prints to the terminal and writes nothing.
//
//   pnpm private-scan --workspace <folder>             the tracked text files, one `file:line  name  line` per match; exit 1 on any
//   pnpm private-scan --workspace <folder> --history   every version of every file and every commit message, with counts by name
//   pnpm private-scan --workspace <folder> --tags a,b  the tags whose nodes name people and organisations (default: DEFAULT_TAGS)
//
// Besides the names, it looks for the employer's name and its email domain,
// whatever the tags: both are read at run time from the git log's author
// emails that are neither the personal address, GitHub's private address nor
// Claude's, so neither string is written in the repository. They print as
// "employer name" and "employer domain". The owner's own name, as the commits
// under the personal addresses carry it, is left out: the licence line holds it.

import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { joinFolder, namedByLayout, parse, splitWrittenMark, type OrgBlock } from '@aleph/org'
import { linkPieces } from '@aleph/shared'

/** The tags whose nodes are people and organisations, by their names in the workspace. */
export const DEFAULT_TAGS = ['pessoa', 'cliente', 'empresa', 'colega', 'stakeholder', 'família', 'autor']
/** A shorter name matches too much text to say anything. */
export const MIN_LENGTH = 4
/** Author addresses that are not the employer's. */
const OWN_ADDRESSES = [/^macedotavares@gmail\.com$/i, /users\.noreply\.github\.com$/i, /@anthropic\.com$/i]
/** Mail providers a domain is not an employer for. */
const PUBLIC_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'icloud.com',
  'me.com',
  'yahoo.com',
  'proton.me',
  'protonmail.com',
  'github.com',
  'users.noreply.github.com',
])

export interface Term {
  /** What a match prints as. */
  label: string
  text: string
}

export interface Hit {
  line: number
  label: string
  excerpt: string
}

const norm = (s: string) => s.normalize('NFC')

/** The `.org` files under `folder` by their paths in it, folders whose names start with a dot skipped. */
function listOrgPaths(folder: string, under = ''): string[] {
  const out: string[] = []
  for (const entry of readdirSync(join(folder, under), { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const path = under === '' ? entry.name : `${under}/${entry.name}`
    if (entry.isDirectory()) out.push(...listOrgPaths(folder, path))
    else if (entry.isFile() && entry.name.endsWith('.org')) out.push(path)
  }
  return out
}

/** The folder's org files the layout names, each without its written mark, joined and parsed as a load reads them. Opens files to read them only. */
export function readWorkspace(folder: string): OrgBlock[] {
  const files = new Map<string, string>()
  for (const path of listOrgPaths(folder).filter(namedByLayout)) files.set(path, splitWrittenMark(readFileSync(join(folder, path), 'utf8')).body)
  return parse(joinFolder(files).text, 'UTC')
}

/** A heading's text as plain text, links by their labels. */
function plain(content: string): string {
  return linkPieces(content)
    .map((p) => (p.kind === 'text' || p.kind === 'code' ? p.text : p.kind === 'formula' ? p.body : p.label))
    .join('')
    .trim()
}

/** The names, and other names, of the nodes carrying any of `tags`, long enough to say something. */
export function collectNames(blocks: readonly OrgBlock[], tags: readonly string[]): string[] {
  const wanted = new Set(tags.map((t) => norm(t).toLowerCase()))
  const names = new Set<string>()
  for (const b of blocks) {
    if (!b.tags.some((t) => wanted.has(norm(t).toLowerCase()))) continue
    for (const raw of [plain(b.content), ...b.aliases]) {
      const name = norm(raw).replace(/\s+/g, ' ').trim()
      if (name.length >= MIN_LENGTH) names.add(name)
    }
  }
  return [...names].sort((a, b) => b.length - a.length || a.localeCompare(b))
}

/** The employer's domain and name from the git log's author addresses that are not the owner's. */
export function employerTerms(addresses: readonly string[]): Term[] {
  const terms: Term[] = []
  const seen = new Set<string>()
  for (const raw of addresses) {
    const address = raw.trim().toLowerCase()
    if (address === '' || OWN_ADDRESSES.some((r) => r.test(address))) continue
    const domain = address.split('@')[1]
    if (domain === undefined || PUBLIC_DOMAINS.has(domain) || seen.has(domain)) continue
    seen.add(domain)
    terms.push({ label: 'employer domain', text: domain })
    const labels = domain.split('.')
    const name = labels.at(-2) ?? labels[0] ?? ''
    if (name.length >= MIN_LENGTH && !seen.has(`name:${name}`)) {
      seen.add(`name:${name}`)
      terms.push({ label: 'employer name', text: name })
    }
  }
  return terms
}

/** The repository's own author: the names on the commits made under the owner's addresses, whole and by word. The licence line names the owner, so these never count. */
export function ownerNames(authors: ReadonlyArray<{ name: string; address: string }>): Set<string> {
  const out = new Set<string>()
  for (const a of authors) {
    if (!OWN_ADDRESSES.slice(0, 2).some((re) => re.test(a.address.trim()))) continue
    const name = norm(a.name).toLowerCase().trim()
    if (name === '') continue
    out.add(name)
    for (const word of name.split(/\s+/)) out.add(word)
  }
  return out
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** One matcher for every term: whole words (letters and digits on neither side), any case, the longest term first. */
export function buildMatcher(terms: readonly Term[]): { find(text: string): Hit[]; labelOf(match: string): string } {
  const byText = new Map<string, string>()
  for (const t of terms) if (!byText.has(norm(t.text).toLowerCase())) byText.set(norm(t.text).toLowerCase(), t.label)
  const texts = [...byText.keys()].sort((a, b) => b.length - a.length)
  const re = texts.length === 0 ? null : new RegExp(`(?<![\\p{L}\\p{N}])(?:${texts.map(escape).join('|')})(?![\\p{L}\\p{N}])`, 'giu')
  const labelOf = (match: string) => byText.get(norm(match).toLowerCase()) ?? match
  return {
    labelOf,
    find(text: string): Hit[] {
      if (re === null) return []
      const hits: Hit[] = []
      const lines = text.split('\n')
      lines.forEach((line, i) => {
        for (const m of line.matchAll(re)) hits.push({ line: i + 1, label: labelOf(m[0]), excerpt: line.trim().slice(0, 160) })
      })
      return hits
    },
  }
}

/** A buffer is text when its first 8 KB hold no NUL byte. */
const isText = (buf: Buffer) => !buf.subarray(0, 8000).includes(0)

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 30 })
}

/** Every author's name and address in the log, across all refs. */
function logAuthors(cwd: string): Array<{ name: string; address: string }> {
  const rows = git(['log', '--all', '--format=%an\t%ae'], cwd).split('\n')
  return [...new Set(rows)]
    .filter((r) => r.includes('\t'))
    .map((r) => {
      const [name = '', address = ''] = r.split('\t')
      return { name, address }
    })
}

/** Every author and committer address in the log, across all refs. */
function logAddresses(cwd: string): string[] {
  return [...new Set(git(['log', '--all', '--format=%ae%n%ce'], cwd).split('\n'))]
}

function scanTree(cwd: string, terms: readonly Term[]): number {
  const matcher = buildMatcher(terms)
  let total = 0
  const files = git(['ls-files', '-z'], cwd)
    .split('\0')
    .filter((f) => f !== '')
  for (const file of files) {
    const path = join(cwd, file)
    if (!existsSync(path) || !statSync(path).isFile()) continue
    const buf = readFileSync(path)
    if (!isText(buf)) continue
    for (const h of matcher.find(buf.toString('utf8'))) {
      console.log(`${file}:${h.line}  ${h.label}  ${h.excerpt}`)
      total++
    }
  }
  return total
}

/** Every blob and commit of the repository, once each, through one `cat-file` stream. */
function scanHistory(cwd: string, terms: readonly Term[]): Promise<{ matches: Map<string, number>; objects: Map<string, Set<string>> }> {
  const matcher = buildMatcher(terms)
  const matches = new Map<string, number>()
  const objects = new Map<string, Set<string>>()
  return new Promise((resolveScan, reject) => {
    const child = spawn('git', ['cat-file', '--batch-all-objects', '--batch', '--unordered'], { cwd })
    let pending: Buffer = Buffer.alloc(0)
    const take = (): void => {
      for (;;) {
        const nl = pending.indexOf(10)
        if (nl < 0) return
        const [sha, type, size] = pending.subarray(0, nl).toString('utf8').split(' ') as [string, string, string]
        const length = Number(size)
        if (pending.length < nl + 1 + length + 1) return
        const body = pending.subarray(nl + 1, nl + 1 + length)
        pending = pending.subarray(nl + 1 + length + 1)
        if ((type === 'blob' || type === 'commit' || type === 'tag') && isText(body)) {
          for (const h of matcher.find(body.toString('utf8'))) {
            matches.set(h.label, (matches.get(h.label) ?? 0) + 1)
            const shas = objects.get(h.label) ?? new Set<string>()
            shas.add(sha)
            objects.set(h.label, shas)
          }
        }
      }
    }
    child.stdout.on('data', (chunk: Buffer) => {
      pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk])
      take()
    })
    child.on('error', (error) => {
      reject(error)
    })
    child.on('close', () => {
      resolveScan({ matches, objects })
    })
  })
}

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : undefined
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const given = arg(argv, 'workspace')
  if (given === undefined) {
    console.error('Name the workspace folder to read: pnpm private-scan --workspace <folder>')
    process.exit(2)
  }
  const folder = resolve(given.replace(/^~/, homedir()))
  const tags =
    arg(argv, 'tags')
      ?.split(',')
      .map((t) => t.trim())
      .filter((t) => t !== '') ?? DEFAULT_TAGS
  const cwd = git(['rev-parse', '--show-toplevel'], process.cwd()).trim()

  const owner = ownerNames(logAuthors(cwd))
  const names = collectNames(readWorkspace(folder), tags).filter((n) => !owner.has(norm(n).toLowerCase()))
  const employer = employerTerms(logAddresses(cwd))
  const terms: Term[] = [...employer, ...names.map((text) => ({ label: text, text }))]
  console.error(`${names.length} names from ${tags.length} tags, ${employer.length} employer terms.`)

  if (argv.includes('--history')) {
    const { matches, objects } = await scanHistory(cwd, terms)
    const rows = [...matches].sort((a, b) => b[1] - a[1])
    for (const [label, count] of rows) console.log(`${String(count).padStart(6)}  ${String(objects.get(label)?.size ?? 0).padStart(5)} versions  ${label}`)
    console.error(`${rows.length} names found, ${rows.reduce((n, r) => n + r[1], 0)} matches.`)
    process.exit(rows.length === 0 ? 0 : 1)
  }

  const total = scanTree(cwd, terms)
  console.error(total === 0 ? 'Clean.' : `${total} matches.`)
  process.exit(total === 0 ? 0 : 1)
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((e: unknown) => {
    console.error(e)
    process.exit(2)
  })
}
