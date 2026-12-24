// The licence notices of every third-party package Aleph ships (backlog
// #1872). Packages reach the app two ways. Vite gathers the code of those the
// window, the main process and the preload import into a few files, and it
// keeps none of their licence comments. The packager copies the folders of
// the package's `dependencies`, and every package they depend on, into
// app.asar, an archive nobody can read without a tool. MIT, ISC and BSD ask
// for a package's copyright notice to travel with every copy, so the
// packaged app carries the licence texts of both kinds in one plain file,
// Resources/licenses/third-party-notices.txt (electron-builder.yml,
// extraResources).
//
// electron-vite runs three builds (main, preload, renderer), and the renderer
// builds its plain page on its own (page-own-build.ts). Each build writes the
// packages it gathered, with the folders the packager copies, to
// out/licenses/parts/<part>.json, then writes the notices file again from
// every part there, so the last build to finish leaves the whole list, in
// whatever order they ran. A build that includes a package with no licence
// text fails and names it. The renderer's workers import Aleph's own code
// alone, so no part covers them.

import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import type { Plugin } from 'vite'

/** A package the app includes: what its package.json says, and its folder. */
export interface IncludedPackage {
  name: string
  version: string
  licence: string
  dir: string
}

/**
 * The licence text in licenses/ for each package that ships no licence file:
 * taken from the package's source repository, from the notice at the top of
 * its code, or, with neither, written from the licence and the author its
 * package.json names. Each file says which.
 */
export const SUPPLIED: Readonly<Record<string, string>> = {
  'onnxruntime-node': 'onnxruntime-MIT.txt',
  'onnxruntime-common': 'onnxruntime-MIT.txt',
  'lazy-val': 'lazy-val-MIT.txt',
  'murmurhash-js': 'murmurhash-js-MIT.txt',
  seedrandom: 'seedrandom-MIT.txt',
}

/** A file holding a package's licence or its notice: LICENSE, LICENCE.md, COPYING, NOTICE, LICENSE-MIT and the like. */
const LICENCE_FILE = /^(licen[cs]e|copying|notice)([.-][\w.-]*)?$/iu

const RULE = '='.repeat(72)

/**
 * The folder of the package that module `id` belongs to, or null for a module
 * of Aleph's own. The package is the one after the last node_modules in the
 * path, which pnpm's layout also holds to (node_modules/.pnpm/react@18.3.1/
 * node_modules/react/index.js is react's).
 */
export function packageDirOf(id: string): string | null {
  const path = (id.replace(/^\0/u, '').split('?')[0] ?? '').replaceAll('\\', '/')
  const marker = '/node_modules/'
  const at = path.lastIndexOf(marker)
  if (at < 0) return null
  const parts = path.slice(at + marker.length).split('/')
  const first = parts[0] ?? ''
  const name = first.startsWith('@') ? parts.slice(0, 2) : parts.slice(0, 1)
  if (first === '' || first.startsWith('.') || name.length < (first.startsWith('@') ? 2 : 1) || name.includes('')) return null
  return path.slice(0, at + marker.length) + name.join('/')
}

/**
 * The folder of package `name` as Node finds it from `fromDir`: the nearest
 * node_modules above it that holds the package, followed to its real path.
 */
export function findPackage(fromDir: string, name: string): string | null {
  for (let dir = resolve(fromDir); ; dir = dirname(dir)) {
    if (basename(dir) !== 'node_modules') {
      const candidate = join(dir, 'node_modules', name)
      if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate)
    }
    if (dirname(dir) === dir) return null
  }
}

interface Manifest {
  name?: string
  version?: string
  license?: string | { type?: string }
  licenses?: Array<{ type?: string }>
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
}

function manifest(dir: string): Manifest {
  return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Manifest
}

/** What the package at `dir` is: its name, version and licence as its package.json gives them. */
export function includedPackage(dir: string): IncludedPackage {
  const pkg = manifest(dir)
  const field = pkg.license ?? pkg.licenses?.[0]
  const licence = typeof field === 'string' ? field : (field?.type ?? 'not stated')
  return { name: pkg.name ?? basename(dir), version: pkg.version ?? '', licence, dir }
}

/**
 * The folders of third-party packages the packager copies into the app: each
 * of the `dependencies` of the package at `root`, and every package each of
 * them depends on, found from its own folder. Aleph's own packages (a folder
 * outside node_modules, as pnpm links a workspace package) are followed for
 * their dependencies and left out of the list. A missing optional dependency
 * is one the package manager left out on this platform.
 */
export function dependencyFolders(root: string): string[] {
  const found = new Set<string>()
  const visit = (fromDir: string, name: string, optional: boolean): void => {
    const dir = findPackage(fromDir, name)
    if (dir === null) {
      if (!optional) throw new Error(`${name}: the app depends on it, and it is not installed`)
      return
    }
    if (found.has(dir)) return
    found.add(dir)
    const pkg = manifest(dir)
    for (const dep of Object.keys(pkg.dependencies ?? {})) visit(dir, dep, false)
    for (const dep of Object.keys(pkg.optionalDependencies ?? {})) visit(dir, dep, true)
  }
  for (const name of Object.keys(manifest(root).dependencies ?? {})) visit(root, name, false)
  return [...found].filter((dir) => dir.replaceAll('\\', '/').includes('/node_modules/'))
}

/** The licence and notice files at the top of the package at `dir`, LICENSE before NOTICE. */
export function licenceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && LICENCE_FILE.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => Number(/^notice/iu.test(a)) - Number(/^notice/iu.test(b)) || a.localeCompare(b))
}

/**
 * The licence texts of `pkg`: its own licence and notice files, or, when it
 * ships none, the file in `licenses` that `supplied` names for it. None means
 * the package has no licence text to give.
 */
export function licenceTexts(pkg: IncludedPackage, licenses: string, supplied: Readonly<Record<string, string>> = SUPPLIED): string[] {
  const own = licenceFiles(pkg.dir).map((file) => join(pkg.dir, file))
  const text = Object.hasOwn(supplied, pkg.name) ? supplied[pkg.name] : undefined
  const files = own.length > 0 ? own : text !== undefined ? [join(licenses, text)] : []
  return files.map((file) => readFileSync(file, 'utf8').trim())
}

/** The packages with no licence text, by name and version: a build that includes one fails. */
export function packagesWithoutLicence(packages: readonly IncludedPackage[], licenses: string, supplied?: Readonly<Record<string, string>>): string[] {
  return packages.filter((pkg) => licenceTexts(pkg, licenses, supplied).length === 0).map((pkg) => `${pkg.name} ${pkg.version}`)
}

/** The notices file: a short head, then each package once, by name, with its licence texts. */
export function noticesText(packages: readonly IncludedPackage[], licenses: string, supplied?: Readonly<Record<string, string>>): string {
  const unique = new Map(packages.map((pkg) => [`${pkg.name}@${pkg.version}`, pkg]))
  const sorted = [...unique.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
  const head = [
    'Third-party software in Aleph',
    '',
    `Aleph includes the ${sorted.length} packages below, each under its own licence. Aleph's build`,
    'writes this file from the packages it includes (scripts/third-party-notices.ts).',
  ]
  const sections = sorted.map((pkg) => {
    const texts = licenceTexts(pkg, licenses, supplied)
    return [RULE, `${pkg.name} ${pkg.version}`, `Licence: ${pkg.licence}`, RULE, '', texts.join('\n\n')].join('\n')
  })
  return [...head, '', ...sections, ''].join('\n')
}

/** The parts written so far into `folder`, read back. */
function readParts(folder: string): IncludedPackage[] {
  if (!existsSync(folder)) return []
  return readdirSync(folder)
    .filter((file) => file.endsWith('.json'))
    .flatMap((file) => JSON.parse(readFileSync(join(folder, file), 'utf8')) as IncludedPackage[])
}

/**
 * Vite plugin: a production build writes the packages it gathered, with the
 * folders the packager copies, as `part` beside the other builds' parts, and
 * the notices file from all of them, in out/licenses (next to the build's own
 * folder). It fails when a package it includes has no licence text.
 */
export function thirdPartyNotices(part: string): Plugin {
  let root = ''
  let out = ''
  return {
    name: 'aleph-third-party-notices',
    apply: 'build',
    configResolved(config) {
      root = config.root
      out = resolve(config.root, config.build.outDir, '..', 'licenses')
    },
    writeBundle() {
      // The watched files add what a plugin read from a package without
      // importing it, as the emoji panel's data from emojibase-data.
      const gathered = [...this.getModuleIds(), ...this.getWatchFiles()].flatMap((id) => {
        const dir = this.getModuleInfo(id)?.isExternal === true ? null : packageDirOf(id)
        return dir === null ? [] : [realpathSync(dir)]
      })
      const packages = [...new Set([...gathered, ...dependencyFolders(root)])].map(includedPackage)
      const licenses = join(root, 'licenses')
      const missing = packagesWithoutLicence(packages, licenses)
      if (missing.length > 0) {
        this.error(
          `the ${part} build includes packages with no licence text to put in the notices: ${missing.join(', ')}. ` +
            "Add each one's licence text to licenses/, and name the file in SUPPLIED (scripts/third-party-notices.ts).",
        )
        return
      }
      mkdirSync(join(out, 'parts'), { recursive: true })
      writeFileSync(join(out, 'parts', `${part}.json`), JSON.stringify(packages, null, 2))
      writeFileSync(join(out, 'third-party-notices.txt'), noticesText(readParts(join(out, 'parts')), licenses))
    },
  }
}
