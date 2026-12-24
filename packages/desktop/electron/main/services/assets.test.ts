// Attachments' bytes (A1, docs/plans/attachments.md): first write creates
// `assets/`, collisions suffix, and no path escapes the folder.

import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pastedAssetName } from '@aleph/shared'
import { copyAssetIntoWorkspace, renameAsset, resolveAssetPath, saveAsset } from './assets.js'

function withWorkspace<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-assets-'))
  // A workspace folder holds `home.org`: no write lands in one that doesn't (#1694).
  writeFileSync(join(dir, 'home.org'), '')
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const bytes = (s: string) => new TextEncoder().encode(s)

describe('saveAsset', () => {
  it('creates assets/ on first use and returns the link path', () => {
    withWorkspace(dir => {
      const saved = saveAsset(dir, 'shot.png', bytes('png'))
      expect(saved).toEqual({ relPath: 'assets/shot.png', fileName: 'shot.png' })
      expect(readFileSync(join(dir, 'assets', 'shot.png'), 'utf8')).toBe('png')
    })
  })

  it('suffixes a collision; nothing is overwritten', () => {
    withWorkspace(dir => {
      saveAsset(dir, 'shot.png', bytes('first'))
      const second = saveAsset(dir, 'shot.png', bytes('second'))
      expect(second.fileName).toBe('shot-2.png')
      expect(readFileSync(join(dir, 'assets', 'shot.png'), 'utf8')).toBe('first')
      expect(readFileSync(join(dir, 'assets', 'shot-2.png'), 'utf8')).toBe('second')
      expect(saveAsset(dir, 'shot.png', bytes('third')).fileName).toBe('shot-3.png')
    })
  })

  it('keeps only the basename of a name that carries a path', () => {
    withWorkspace(dir => {
      expect(saveAsset(dir, '../../evil.png', bytes('x')).fileName).toBe('evil.png')
      expect(saveAsset(dir, '/tmp/deep/photo.jpg', bytes('x')).fileName).toBe('photo.jpg')
      expect(saveAsset(dir, '.hidden', bytes('x')).fileName).toBe('file')
    })
  })

  it('bends square brackets, which would end the link that names the file', () => {
    withWorkspace(dir => {
      expect(saveAsset(dir, 'shot [1].png', bytes('x')).fileName).toBe('shot (1).png')
    })
  })
})

describe('copyAssetIntoWorkspace', () => {
  it('copies a picked or dropped file by name and leaves the source', () => {
    withWorkspace(dir => {
      const source = join(dir, 'relatório.pdf')
      writeFileSync(source, 'pdf bytes')
      const saved = copyAssetIntoWorkspace(dir, source)
      expect(saved).toEqual({ relPath: 'assets/relatório.pdf', fileName: 'relatório.pdf' })
      expect(readFileSync(join(dir, 'assets', 'relatório.pdf'), 'utf8')).toBe('pdf bytes')
      expect(readFileSync(source, 'utf8')).toBe('pdf bytes')
    })
  })
})

describe('renameAsset', () => {
  it('renames on disk, keeps the extension when the new name has none', () => {
    withWorkspace(dir => {
      const saved = saveAsset(dir, 'pasted-x.png', bytes('png'))
      const renamed = renameAsset(dir, saved.relPath, 'mockup da home')
      expect(renamed).toEqual({ relPath: 'assets/mockup da home.png', fileName: 'mockup da home.png' })
      expect(readFileSync(join(dir, 'assets', 'mockup da home.png'), 'utf8')).toBe('png')
    })
  })

  it('suffixes a collision and refuses a path outside assets/', () => {
    withWorkspace(dir => {
      saveAsset(dir, 'a.png', bytes('a'))
      const b = saveAsset(dir, 'b.png', bytes('b'))
      expect(renameAsset(dir, b.relPath, 'a.png').fileName).toBe('a-2.png')
      expect(() => renameAsset(dir, '../workspace.org', 'x')).toThrow(/Not an attachment/)
    })
  })

  it('is a no-op on the same name', () => {
    withWorkspace(dir => {
      const saved = saveAsset(dir, 'a.png', bytes('a'))
      expect(renameAsset(dir, saved.relPath, 'a.png')).toEqual(saved)
    })
  })
})

describe('pastedAssetName', () => {
  it('names a paste by its moment', () => {
    const at = new Date(2026, 9, 2, 9, 30, 12)
    expect(pastedAssetName('png', at)).toBe('pasted-2026-10-02-09-30-12.png')
    expect(pastedAssetName('.jpeg', at)).toBe('pasted-2026-10-02-09-30-12.jpeg')
  })
})

describe('resolveAssetPath', () => {
  it('serves only paths inside assets/', () => {
    withWorkspace(dir => {
      mkdirSync(join(dir, 'assets'))
      writeFileSync(join(dir, 'assets', 'a.png'), 'x')
      expect(resolveAssetPath(dir, 'assets/a.png')).toBe(join(dir, 'assets', 'a.png'))
      expect(resolveAssetPath(dir, 'assets/../workspace.org')).toBeNull()
      expect(resolveAssetPath(dir, '../elsewhere/a.png')).toBeNull()
      expect(resolveAssetPath(dir, 'workspace.org')).toBeNull()
      expect(resolveAssetPath(dir, 'assets')).toBeNull()
    })
  })
})
