// Backlog #1872: the packaged app carries the licence notices of every
// third-party package it includes. These cases hold how the build finds a
// module's package, the folders the packager copies, each package's licence
// texts, and the notices file, on a stand-in node_modules laid out as pnpm
// lays it out.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  dependencyFolders,
  findPackage,
  includedPackage,
  licenceFiles,
  licenceTexts,
  noticesText,
  packageDirOf,
  packagesWithoutLicence,
  thirdPartyNotices,
} from './third-party-notices'

let root = ''

/** A package in pnpm's store, `files` written at its top, linked into `linkedFrom`'s node_modules. */
function storePackage(name: string, version: string, manifest: Record<string, unknown>, files: Record<string, string>, linkedFrom: string[]): string {
  const dir = join(root, 'node_modules/.pnpm', `${name.replace('/', '+')}@${version}`, 'node_modules', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version, ...manifest }))
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text)
  for (const from of linkedFrom) {
    const link = join(from, 'node_modules', name)
    mkdirSync(join(link, '..'), { recursive: true })
    symlinkSync(dir, link)
  }
  return dir
}

beforeEach(() => {
  // Its real path: on a Mac the temp folder sits behind a link (/var is /private/var), and the folders read follow links.
  root = realpathSync(mkdtempSync(join(tmpdir(), 'aleph-notices-')))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('the package a module belongs to', () => {
  it('is the one after the last node_modules, in pnpm’s layout and with a scope', () => {
    expect(packageDirOf('/w/node_modules/.pnpm/react@18.3.1/node_modules/react/cjs/react.production.min.js')).toBe(
      '/w/node_modules/.pnpm/react@18.3.1/node_modules/react',
    )
    expect(packageDirOf('/w/node_modules/@fontsource-variable/geist/index.css?inline')).toBe('/w/node_modules/@fontsource-variable/geist')
    expect(packageDirOf('C:\\w\\node_modules\\d3-force\\src\\simulation.js')).toBe('C:/w/node_modules/d3-force')
  })

  it('is none for a module of Aleph’s own or a virtual one', () => {
    expect(packageDirOf('/w/packages/shared/src/index.ts')).toBeNull()
    expect(packageDirOf('\0virtual:aleph-emoji')).toBeNull()
    expect(packageDirOf('/w/node_modules/.vite/deps/react.js')).toBeNull()
  })
})

describe('the folders the packager copies', () => {
  it('follows each dependency and what it depends on, from its own folder, and leaves Aleph’s own packages out', () => {
    const app = join(root, 'packages/desktop')
    const own = join(root, 'packages/shared')
    mkdirSync(app, { recursive: true })
    mkdirSync(own, { recursive: true })
    writeFileSync(join(app, 'package.json'), JSON.stringify({ dependencies: { 'electron-updater': '1', '@aleph/shared': 'workspace:*' } }))
    writeFileSync(join(own, 'package.json'), JSON.stringify({ name: '@aleph/shared', dependencies: { semver: '7' } }))
    mkdirSync(join(app, 'node_modules/@aleph'), { recursive: true })
    symlinkSync(own, join(app, 'node_modules/@aleph/shared'))
    const updater = storePackage(
      'electron-updater',
      '6.8.11',
      { dependencies: { 'lazy-val': '1' }, optionalDependencies: { 'not-on-this-platform': '1' } },
      {},
      [app],
    )
    const lazy = storePackage('lazy-val', '1.0.5', {}, {}, [join(updater, '../..')])
    const semver = storePackage('semver', '7.8.6', {}, {}, [own])

    expect(findPackage(updater, 'lazy-val')).toBe(lazy)
    expect(dependencyFolders(app).sort()).toEqual([updater, lazy, semver].sort())
  })

  it('stops on a dependency that is not installed', () => {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { missing: '1' } }))
    expect(() => dependencyFolders(root)).toThrow('missing: the app depends on it, and it is not installed')
  })
})

describe('a package’s licence texts', () => {
  it('are its licence files, LICENSE before NOTICE, whatever their spelling', () => {
    const dir = storePackage('apache-thing', '1.0.0', { license: 'Apache-2.0' }, { NOTICE: 'notice', 'LICENCE.md': 'licence', 'README.md': 'read me' }, [])
    expect(licenceFiles(dir)).toEqual(['LICENCE.md', 'NOTICE'])
    expect(licenceTexts(includedPackage(dir), root)).toEqual(['licence', 'notice'])
  })

  it('are the supplied text for a package that ships none, and a package with neither is named', () => {
    const licenses = join(root, 'licenses')
    mkdirSync(licenses)
    writeFileSync(join(licenses, 'bare-MIT.txt'), 'MIT, by its author\n')
    const bare = includedPackage(storePackage('bare', '2.0.0', { license: 'MIT' }, {}, []))
    const none = includedPackage(storePackage('none', '0.1.0', { license: 'MIT' }, {}, []))
    expect(licenceTexts(bare, licenses, { bare: 'bare-MIT.txt' })).toEqual(['MIT, by its author'])
    expect(packagesWithoutLicence([bare, none], licenses, { bare: 'bare-MIT.txt' })).toEqual(['none 0.1.0'])
  })
})

describe('the notices file', () => {
  it('names each package once, by name, with its licence and its text', () => {
    const b = includedPackage(storePackage('b-pkg', '1.0.0', { license: { type: 'ISC' } }, { LICENSE: 'ISC text' }, []))
    const a = includedPackage(storePackage('a-pkg', '2.0.0', { license: 'MIT' }, { LICENSE: 'MIT text' }, []))
    const text = noticesText([b, a, b], root)
    expect(text).toContain('Aleph includes the 2 packages below')
    expect(text.indexOf('a-pkg 2.0.0\nLicence: MIT')).toBeLessThan(text.indexOf('b-pkg 1.0.0\nLicence: ISC'))
    expect(text).toContain('MIT text')
    expect(text.match(/^b-pkg /gmu)).toHaveLength(1)
  })

  it('is written by a production build alone', () => {
    expect(thirdPartyNotices('main').apply).toBe('build')
  })
})
