// A node's icon and cover (docs/plans/page-icons-and-covers.md): kept in the
// index from `:ICON:` and `:COVER:`, written back by a save, set and cleared
// by the service, refused on the nodes that take neither, followed by a
// rename of the cover's file and counted as a use by the clean-up. A cover's
// place (part 3b) is kept per block and path, out of the file.

import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { TAGS_BLOCK_ID } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { serializeWorkspace } from '../org-sync/sync.js'
import type { Ctx } from './context.js'
import { getBlock } from './block-reads.js'
import { getOrCreateDate } from './calendar-dates.js'
import { createPropertyDefinition } from './property-definitions.js'
import { getOrCreateTagBlock } from './tag-blocks.js'
import { relinkAsset } from './asset-links.js'
import { assetStorageStats } from './assets.js'
import { getCoverPosition, listNodeIcons, setCoverPosition, setNodeCover, setNodeIcon, takesLook } from './node-looks.js'
import { partialIndexes, planOf, wholeScans } from '../db/whole-scans.js'
import { counted } from '../../../test-support/counted.js'

const STAMP = '[2026-12-16 Wed 09:00]'
const PAGE = 'aa000000-0000-4000-a000-000000000001'
const PLAIN = 'aa000000-0000-4000-a000-000000000002'
const IMAGE = 'aa000000-0000-4000-a000-000000000003'
const PDF = 'aa000000-0000-4000-a000-000000000004'

const heading = (stars: string, text: string, id: string, keys = '') => `${stars} ${text}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${keys}:END:\n`

const SOURCE =
  heading('*', 'Root', '00000000-0000-0000-0000-000000000001') +
  heading('**', 'Library', '00000000-0000-0000-0000-000000000002') +
  heading('***', 'Field trip plans', PAGE, ':ICON: 🧭\n:COVER: [[file:assets/river-bend.jpg]]\n') +
  heading('***', 'Packing list', PLAIN) +
  heading('***', '[[file:assets/dune.png][dune.png]]', IMAGE) +
  heading('***', '[[file:assets/notes.pdf][notes.pdf]]', PDF)

/** `fn` on a loaded index, its folder standing in for the workspace's. */
function withCtx<T>(fn: (ctx: Ctx, db: Database, dir: string) => T, source = SOURCE): T {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-node-looks-'))
  try {
    const db = openDatabase(dir)
    try {
      loadWorkspace(db, source)
      return fn({ db, requestOrgSync: () => {} }, db, dir)
    } finally {
      db.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The look a node shows, as the window reads it with the node. */
function shown(ctx: Ctx, id: string): { icon?: string; cover?: { path: string } } {
  const { icon, cover } = getBlock(ctx, id)
  return { ...(icon === undefined ? {} : { icon }), ...(cover === undefined ? {} : { cover }) }
}

/** The drawer of the heading holding `id`, in `text`. */
function drawerOf(text: string, id: string): string {
  const at = text.indexOf(`:ID: ${id}\n`)
  if (at < 0) throw new Error(`no ${id} in\n${text}`)
  return text.slice(text.lastIndexOf(':PROPERTIES:\n', at), text.indexOf(':END:\n', at))
}

describe("a node's icon and cover in the file", () => {
  it('reads :ICON: and :COVER: into the index, and a save writes them back as they were', () => {
    withCtx((ctx, db) => {
      expect(shown(ctx, PAGE)).toEqual({ icon: '🧭', cover: { path: 'assets/river-bend.jpg' } })
      expect(getBlock(ctx, PAGE)).toMatchObject({ icon: '🧭', cover: { path: 'assets/river-bend.jpg' } })
      expect(getBlock(ctx, PLAIN).icon).toBeUndefined()
      const drawer = drawerOf(serializeWorkspace(db), PAGE)
      expect(drawer).toContain(':ICON: 🧭\n:COVER: [[file:assets/river-bend.jpg]]\n')
    })
  })

  it('reads a node with no look in the statement that reads its block (#1868)', () => {
    withCtx((ctx, db) => {
      // A window asks for a block at each row it mounts: a read of its look of its own was one more statement a row.
      const plain = counted(db, () => getBlock(ctx, PLAIN))
      expect(plain.sources.filter((sql) => /\bicon\b/.test(sql))).toHaveLength(1)
      expect(plain.result.icon).toBeUndefined()
      const page = counted(db, () => getBlock(ctx, PAGE))
      expect(page.sources.filter((sql) => sql.includes('SELECT icon, cover FROM blocks'))).toEqual([])
      expect(page.result).toMatchObject({ icon: '🧭', cover: { path: 'assets/river-bend.jpg' } })
    })
  })

  it('keeps an icon written by hand on a tag in the file, and shows it nowhere', () => {
    const tag = 'aa000000-0000-4000-a000-000000000009'
    const source = SOURCE + heading('**', 'Tags', TAGS_BLOCK_ID) + heading('***', 'trip', tag, ':ICON: 🏕️\n')
    withCtx((ctx, db) => {
      expect(shown(ctx, tag)).toEqual({})
      expect(getBlock(ctx, tag).icon).toBeUndefined()
      expect(drawerOf(serializeWorkspace(db), tag)).toContain(':ICON: 🏕️\n')
    }, source)
  })
})

describe("setting a node's icon and cover", () => {
  it('sets an icon and takes it away, each written to the file', () => {
    withCtx((ctx, db) => {
      const before = getBlock(ctx, PLAIN).updatedAt
      setNodeIcon(ctx, PLAIN, '👋🏽')
      expect(shown(ctx, PLAIN)).toEqual({ icon: '👋🏽' })
      expect(getBlock(ctx, PLAIN).updatedAt).toBeGreaterThanOrEqual(before)
      expect(drawerOf(serializeWorkspace(db), PLAIN)).toContain(':ICON: 👋🏽\n')
      setNodeIcon(ctx, PLAIN, null)
      expect(shown(ctx, PLAIN)).toEqual({})
      expect(drawerOf(serializeWorkspace(db), PLAIN)).not.toContain(':ICON:')
    })
  })

  it('sets a cover to a picture in assets/ and takes it away', () => {
    withCtx((ctx, db) => {
      setNodeCover(ctx, PLAIN, 'assets/meadow.webp')
      expect(shown(ctx, PLAIN)).toEqual({ cover: { path: 'assets/meadow.webp' } })
      expect(drawerOf(serializeWorkspace(db), PLAIN)).toContain(':COVER: [[file:assets/meadow.webp]]\n')
      setNodeCover(ctx, PLAIN, null)
      expect(drawerOf(serializeWorkspace(db), PLAIN)).not.toContain(':COVER:')
    })
  })

  it('refuses an icon that is no emoji, and a cover that is no picture in assets/', () => {
    withCtx((ctx) => {
      expect(() => {
        setNodeIcon(ctx, PLAIN, '  ')
      }).toThrow(/emoji/)
      expect(() => {
        setNodeIcon(ctx, PLAIN, '🧭 compass')
      }).toThrow(/one emoji/)
      for (const path of ['assets/notes.pdf', '../secret.png', 'assets/../x.png', 'assets/sub/x.png', '/etc/x.png', 'pics/x.png']) {
        expect(() => {
          setNodeCover(ctx, PLAIN, path)
        }, path).toThrow(/picture in assets/)
      }
      expect(() => {
        setNodeIcon(ctx, 'aa000000-0000-4000-a000-0000000000ff', '🧭')
      }).toThrow(/NotFound|not found/i)
    })
  })

  it('refuses a tag, a field, the Calendar and its days, and an image node, and lets a PDF node take one', () => {
    withCtx((ctx, db) => {
      const tag = getOrCreateTagBlock(ctx, 'trip')
      const field = createPropertyDefinition(ctx, 'Pace', 'free', true).id
      const { dayId, monthId, yearId } = getOrCreateDate(ctx, 2026, 12, 16)
      for (const id of [tag, field, dayId, monthId, yearId, '00000000-0000-0000-0000-000000000003', TAGS_BLOCK_ID, IMAGE]) {
        expect(takesLook(db, id), id).toBe(false)
        expect(() => {
          setNodeIcon(ctx, id, '🧭')
        }, id).toThrow(/take no icon/)
        expect(() => {
          setNodeCover(ctx, id, 'assets/meadow.webp')
        }, id).toThrow(/take no icon/)
        expect(() => {
          setCoverPosition(ctx, id, 'assets/meadow.webp', 20)
        }, id).toThrow(/take no icon/)
      }
      expect(takesLook(db, PDF)).toBe(true)
      setNodeIcon(ctx, PDF, '📄')
      expect(shown(ctx, PDF)).toEqual({ icon: '📄' })
    })
  })
})

describe('the nodes with an icon', () => {
  // Every window reads them at its first paint and at each change of a look
  // (`list_node_icons`): a read of `blocks` whole at every launch, for the
  // few rows that have one, before migration v65's index (#1868).
  it('are listed from the index of the rows with one, reading no large table whole', () => {
    withCtx((ctx, db) => {
      setNodeIcon(ctx, PLAIN, '👋🏽')
      const { result, sources } = counted(db, () => listNodeIcons(db))
      expect(result).toEqual(
        expect.arrayContaining([
          { id: PAGE, icon: '🧭' },
          { id: PLAIN, icon: '👋🏽' },
        ]),
      )
      expect(result).toHaveLength(2)
      const list = sources.filter((sql) => sql.includes('icon IS NOT NULL'))
      expect(list).toHaveLength(1)
      const sql = list[0] ?? ''
      const plan = planOf(db, sql, [])
      expect(plan.join('\n')).toContain('idx_blocks_icon')
      expect(wholeScans(sql, plan, partialIndexes(db))).toEqual([])
    })
  })
})

describe("a cover's file", () => {
  it('follows a rename of its file, in the index and the drawer', () => {
    withCtx((ctx, db) => {
      relinkAsset(ctx, 'assets/river-bend.jpg', 'assets/river-at-dusk.jpg')
      expect(shown(ctx, PAGE).cover).toEqual({ path: 'assets/river-at-dusk.jpg' })
      expect(drawerOf(serializeWorkspace(db), PAGE)).toContain(':COVER: [[file:assets/river-at-dusk.jpg]]\n')
    })
  })

  it('is a use: the clean-up lists it as used', () => {
    withCtx((_ctx, db, dir) => {
      mkdirSync(join(dir, 'assets'))
      writeFileSync(join(dir, 'assets', 'river-bend.jpg'), Buffer.alloc(30))
      writeFileSync(join(dir, 'assets', 'orphan.png'), Buffer.alloc(40))
      expect(assetStorageStats(dir, db).unused).toEqual([{ name: 'orphan.png', bytes: 40 }])
    })
  })
})

describe("a cover's place (part 3b, Reposition)", () => {
  it('starts at the centre, is kept per path to a tenth, and goes back to the centre with null', () => {
    withCtx((ctx, db) => {
      expect(getCoverPosition(ctx, PAGE, 'assets/river-bend.jpg')).toBeNull()
      const before = serializeWorkspace(db)
      setCoverPosition(ctx, PAGE, 'assets/river-bend.jpg', 23.46)
      // Out of the file, as a width is.
      expect(serializeWorkspace(db)).toBe(before)
      expect(getCoverPosition(ctx, PAGE, 'assets/river-bend.jpg')).toBe(23.5)
      // Another picture keeps its own place: a cover changed and changed back finds its place again.
      setCoverPosition(ctx, PAGE, 'assets/dune.png', 80)
      setNodeCover(ctx, PAGE, 'assets/dune.png')
      setNodeCover(ctx, PAGE, 'assets/river-bend.jpg')
      expect(getCoverPosition(ctx, PAGE, 'assets/river-bend.jpg')).toBe(23.5)
      expect(getCoverPosition(ctx, PAGE, 'assets/dune.png')).toBe(80)
      setCoverPosition(ctx, PAGE, 'assets/river-bend.jpg', null)
      expect(getCoverPosition(ctx, PAGE, 'assets/river-bend.jpg')).toBeNull()
    })
  })

  it('refuses a place outside 0 to 100 and a path outside assets/, and asks for the sync', () => {
    withCtx((ctx) => {
      let asked = 0
      const counting: Ctx = {
        ...ctx,
        requestOrgSync: () => {
          asked++
        },
      }
      for (const y of [-1, 100.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(() => {
          setCoverPosition(counting, PAGE, 'assets/river-bend.jpg', y)
        }, String(y)).toThrow(/from 0 to 100/)
      }
      expect(() => {
        setCoverPosition(counting, PAGE, '../river-bend.jpg', 10)
      }).toThrow(/picture in assets/)
      expect(asked).toBe(0)
      setCoverPosition(counting, PAGE, 'assets/river-bend.jpg', 0)
      setCoverPosition(counting, PAGE, 'assets/river-bend.jpg', 100)
      expect(asked).toBe(2)
    })
  })

  it('follows a rename of its file', () => {
    withCtx((ctx) => {
      setCoverPosition(ctx, PAGE, 'assets/river-bend.jpg', 12)
      relinkAsset(ctx, 'assets/river-bend.jpg', 'assets/river-at-dusk.jpg')
      expect(getCoverPosition(ctx, PAGE, 'assets/river-at-dusk.jpg')).toBe(12)
      expect(getCoverPosition(ctx, PAGE, 'assets/river-bend.jpg')).toBeNull()
    })
  })
})
