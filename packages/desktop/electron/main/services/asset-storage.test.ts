// The Storage section's numbers (A3, docs/plans/attachments.md): what
// assets/ holds, and which of it no block names — content links and literal
// value lines both counting as use.

import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { assetStorageStats, trashUnusedAssets } from './assets.js'

const STAMP = '[2026-10-02 Thu 09:00]'
const SOURCE =
  `* Root\n:PROPERTIES:\n:ID: 00000000-0000-0000-0000-000000000001\n:CREATED: ${STAMP}\n:END:\n` +
  `** Library\n:PROPERTIES:\n:ID: 00000000-0000-0000-0000-000000000002\n:CREATED: ${STAMP}\n:END:\n` +
  `*** see [[file:assets/used.png][used.png]]\n` +
  `:PROPERTIES:\n:ID: aa000000-0000-4000-a000-000000000001\n:CREATED: ${STAMP}\n` +
  `:captura: [[file:assets/valor.png][valor.png]]\n:END:\n`

it('counts the folder and lists what nothing names', () => {
  const root = mkdtempSync(join(tmpdir(), 'aleph-asset-storage-'))
  try {
    const assets = join(root, 'assets')
    mkdirSync(assets)
    writeFileSync(join(assets, 'used.png'), Buffer.alloc(10))
    writeFileSync(join(assets, 'valor.png'), Buffer.alloc(20))
    writeFileSync(join(assets, 'orphan.png'), Buffer.alloc(40))
    const db = openDatabase(root)
    try {
      loadWorkspace(db, SOURCE)
      const stats = assetStorageStats(root, db)
      expect(stats.files).toBe(3)
      expect(stats.bytes).toBe(70)
      expect(stats.unused).toEqual([{ name: 'orphan.png', bytes: 40 }])
    } finally {
      db.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// A clipping names its PDF by `:NOTER_DOCUMENT:` alone: with the PDF's row
// gone, Clean up took the file and the clipping's viewer opened blank
// (TASKS.md, 2026-10-18).
it('counts a PDF a clipping names as used, with no link to it left', () => {
  const root = mkdtempSync(join(tmpdir(), 'aleph-asset-storage-'))
  try {
    const assets = join(root, 'assets')
    mkdirSync(assets)
    writeFileSync(join(assets, 'paper.pdf'), Buffer.alloc(30))
    writeFileSync(join(assets, 'orphan.png'), Buffer.alloc(40))
    const db = openDatabase(root)
    try {
      loadWorkspace(
        db,
        `* Root\n:PROPERTIES:\n:ID: 00000000-0000-0000-0000-000000000001\n:CREATED: ${STAMP}\n:END:\n` +
          `** Library\n:PROPERTIES:\n:ID: 00000000-0000-0000-0000-000000000002\n:CREATED: ${STAMP}\n:END:\n` +
          `*** a passage kept\n:PROPERTIES:\n:ID: aa000000-0000-4000-a000-000000000002\n:CREATED: ${STAMP}\n` +
          `:KIND: quote\n:NOTER_PAGE: 3\n:NOTER_DOCUMENT: assets/paper.pdf\n:END:\n`,
      )
      expect(assetStorageStats(root, db).unused).toEqual([{ name: 'orphan.png', bytes: 40 }])
    } finally {
      db.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// The Mac's disk finds a file by a name in either Unicode form and either
// case: a link written `Café` (composed) opens a file the disk holds as
// `Café` (decomposed, as Finder and some sync tools write names), and
// `Notes.PDF` opens `notes.pdf`. The list compared the bytes, called the file
// unused while a row still opened it, and Clean up took it (backlog #1353).
it('counts a file as used when a link names it in another Unicode form or case', () => {
  const root = mkdtempSync(join(tmpdir(), 'aleph-asset-storage-'))
  try {
    const assets = join(root, 'assets')
    mkdirSync(assets)
    const composed = 'Café menu.pdf'
    const decomposed = 'Café menu.pdf'
    writeFileSync(join(assets, decomposed), Buffer.alloc(30))
    writeFileSync(join(assets, 'notes.pdf'), Buffer.alloc(20))
    writeFileSync(join(assets, 'orphan.png'), Buffer.alloc(40))
    const db = openDatabase(root)
    try {
      loadWorkspace(
        db,
        `* Root\n:PROPERTIES:\n:ID: 00000000-0000-0000-0000-000000000001\n:CREATED: ${STAMP}\n:END:\n` +
          `** Library\n:PROPERTIES:\n:ID: 00000000-0000-0000-0000-000000000002\n:CREATED: ${STAMP}\n:END:\n` +
          `*** [[file:assets/${composed}][${composed}]]\n:PROPERTIES:\n:ID: aa000000-0000-4000-a000-000000000003\n:CREATED: ${STAMP}\n:END:\n` +
          `*** a passage kept\n:PROPERTIES:\n:ID: aa000000-0000-4000-a000-000000000004\n:CREATED: ${STAMP}\n` +
          `:KIND: quote\n:NOTER_PAGE: 3\n:NOTER_DOCUMENT: assets/Notes.PDF\n:END:\n`,
      )
      expect(assetStorageStats(root, db).unused).toEqual([{ name: 'orphan.png', bytes: 40 }])
    } finally {
      db.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('without the folder', () => {
  it('is zero of everything', () => {
    const root = mkdtempSync(join(tmpdir(), 'aleph-asset-storage-'))
    try {
      const db = openDatabase(root)
      try {
        loadWorkspace(db, SOURCE)
        expect(assetStorageStats(root, db)).toEqual({ files: 0, bytes: 0, unused: [], held: null })
      } finally {
        db.close()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

// A file the OS refuses to move stopped the cleanup there, the files after
// it untried, and the window kept the count it showed (your Inbox,
// 2026-11-16). Every unused file is tried, a refusal reported with the OS's
// words, and a named file is never handed to the trash. Nothing here knows
// where the folder lives: a local disk and a synced folder take one path.
it('tries every unused file, reports each the OS refuses, and leaves named ones alone', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aleph-asset-storage-'))
  try {
    const assets = join(root, 'assets')
    mkdirSync(assets)
    for (const name of ['used.png', 'valor.png', 'a.png', 'b.png', 'c.png', 'd.png']) writeFileSync(join(assets, name), Buffer.alloc(5))
    const db = openDatabase(root)
    try {
      loadWorkspace(db, SOURCE)
      const asked: string[] = []
      const result = await trashUnusedAssets(
        root,
        db,
        async (path) => {
          asked.push(path)
          if (path.endsWith('b.png')) throw new Error('“b.png” couldn’t be moved to the Bin because you don’t have permission to access it.')
        },
        ['a.png', 'b.png', 'c.png', 'd.png'],
      )
      expect(asked).toEqual(['a.png', 'b.png', 'c.png', 'd.png'].map((name) => join(assets, name)))
      expect(result).toEqual({
        moved: 3,
        failed: [{ name: 'b.png', relPath: 'assets/b.png', reason: '“b.png” couldn’t be moved to the Bin because you don’t have permission to access it.' }],
        held: null,
      })
    } finally {
      db.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// The dialog lists each unused file with a tick, and only the ticked ones go (backlog #1354). The list is
// recomputed at the action, so a name that became used since the list was drawn stays, and a name nothing
// lists as unused (a used file, one that is not there) is ignored.
it('moves only the chosen files, keeps one that became used, and ignores a name that is not unused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aleph-asset-storage-'))
  try {
    const assets = join(root, 'assets')
    mkdirSync(assets)
    for (const name of ['used.png', 'valor.png', 'a.png', 'b.png', 'c.png']) writeFileSync(join(assets, name), Buffer.alloc(5))
    const db = openDatabase(root)
    try {
      loadWorkspace(db, SOURCE)
      const asked: string[] = []
      const trash = (path: string) => {
        asked.push(path)
        return Promise.resolve()
      }
      // b.png is left unticked; used.png and gone.png are named though nothing lists them unused.
      const result = await trashUnusedAssets(root, db, trash, ['a.png', 'c.png', 'used.png', 'gone.png'])
      expect(asked).toEqual([join(assets, 'a.png'), join(assets, 'c.png')])
      expect(result).toEqual({ moved: 2, failed: [], held: null })
      // Nothing ticked moves nothing.
      asked.length = 0
      expect(await trashUnusedAssets(root, db, trash, [])).toEqual({ moved: 0, failed: [], held: null })
      expect(asked).toEqual([])
    } finally {
      db.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('keeps a chosen file that a block names by the time of the action', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aleph-asset-storage-'))
  try {
    const assets = join(root, 'assets')
    mkdirSync(assets)
    for (const name of ['used.png', 'valor.png', 'late.png']) writeFileSync(join(assets, name), Buffer.alloc(5))
    const db = openDatabase(root)
    try {
      // The list drawn before the link: late.png is unused.
      loadWorkspace(db, SOURCE)
      expect(assetStorageStats(root, db).unused.map((u) => u.name)).toEqual(['late.png'])
      // A block names it, then the person presses Clean up with it still ticked.
      loadWorkspace(db, SOURCE.replace('[[file:assets/valor.png][valor.png]]', '[[file:assets/late.png][late.png]]'))
      const asked: string[] = []
      const result = await trashUnusedAssets(
        root,
        db,
        (path) => {
          asked.push(path)
          return Promise.resolve()
        },
        ['late.png', 'valor.png'],
      )
      expect(asked).toEqual([join(assets, 'valor.png')])
      expect(result.moved).toBe(1)
    } finally {
      db.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// The index names a file only once this computer has taken the log that does: a computer seeded apart, or one
// that has not taken a log it has heard of, would list the other's files as unused, and Clean up would move them
// to the OS Trash, which sync carries to every computer (backlog #1353). `held` says the computer may not tell.
describe.each(['not-writer', 'not-in-step', 'other-apart'] as const)('on a computer held as %s', (held) => {
  it('lists nothing as unused, though the folder holds a file no block names, and says why', () => {
    const root = mkdtempSync(join(tmpdir(), 'aleph-asset-storage-'))
    try {
      const assets = join(root, 'assets')
      mkdirSync(assets)
      writeFileSync(join(assets, 'used.png'), Buffer.alloc(10))
      writeFileSync(join(assets, 'orphan.png'), Buffer.alloc(40))
      const db = openDatabase(root)
      try {
        loadWorkspace(db, SOURCE)
        expect(assetStorageStats(root, db, held)).toEqual({ files: 2, bytes: 50, unused: [], held })
      } finally {
        db.close()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('moves no file to the trash, and returns the state', async () => {
    const root = mkdtempSync(join(tmpdir(), 'aleph-asset-storage-'))
    try {
      const assets = join(root, 'assets')
      mkdirSync(assets)
      writeFileSync(join(assets, 'orphan.png'), Buffer.alloc(40))
      const db = openDatabase(root)
      try {
        loadWorkspace(db, SOURCE)
        const asked: string[] = []
        const result = await trashUnusedAssets(
          root,
          db,
          (path) => {
            asked.push(path)
            return Promise.resolve()
          },
          ['orphan.png'],
          held,
        )
        expect(asked).toEqual([])
        expect(result).toEqual({ moved: 0, failed: [], held })
      } finally {
        db.close()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
