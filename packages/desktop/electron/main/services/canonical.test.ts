// The clone-of-a-clone guard.
//
// The cases take the shapes a workspace showed before the guard existed: a
// wrapper of a wrapper ("Mateus Ferraz"), two self-linking blocks ("tomas",
// "vera") and a two-block cycle with no canonical at either end ("iris").
// All five arrived the same way: the mention picker matched a wrapper's
// content, and picking it wrote a link to a rendering instead of to an
// identity.

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { LIBRARY_BLOCK_ID, formatOrgLink, linkPieces } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import type { Ctx } from './context.js'
import {
  canonicalizeContentLinks,
  resolveCanonicalTarget,
  soleLinkTarget,
} from './canonical.js'
import { updateBlock } from './block-edits.js'
import { searchBlocks } from './block-search.js'
import { convertToClone, reifyPlacementToWrapper } from './clones.js'

let dir: string
let db: Database
let ctx: Ctx

function insertBlock(id: string, content: string): void {
  db.prepare(
    'INSERT INTO blocks (id, content, type, kind, created_at, updated_at) VALUES (?, ?, NULL, NULL, 0, 0)',
  ).run(id, content)
}

function insertPlacement(
  id: string,
  blockId: string,
  parentId: string | null,
  position: string,
): void {
  db.prepare(
    'INSERT INTO placements (id, block_id, parent_id, position, created_at, is_reference) VALUES (?, ?, ?, ?, 0, 0)',
  ).run(id, blockId, parentId, position)
}

/** Labels whose characters would form Org's markup as a row's text (backlog #1836). */
const MARKED_LABELS = ['a *starred* word', 'C++ vs +C+', '=IF(x="203";1;0)', 'a `tick` pair', 'Q1 [*draft*]', '[[=x=]]']

function link(id: string, label: string): string {
  return `[[id:${id}][${label}]]`
}

function contentOf(id: string): string {
  return db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-canonical-'))
  db = openDatabase(dir)
  ctx = { db, requestOrgSync: () => {} }
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('soleLinkTarget', () => {
  it('reads a heading that is nothing but a link', () => {
    expect(soleLinkTarget(link('x', 'iris'))).toBe('x')
    expect(soleLinkTarget(`[[ref:x][iris]]`)).toBe('x')
  })

  it('leaves a block that merely mentions another block alone', () => {
    // Trailing prose makes the block content of its own, so it is an
    // identity — not a rendering of the block it names.
    expect(soleLinkTarget(`${link('x', 'iris')} said so`)).toBeNull()
    expect(soleLinkTarget('iris')).toBeNull()
    expect(soleLinkTarget('')).toBeNull()
  })
})

describe('resolveCanonicalTarget', () => {
  it('leaves a canonical block where it is', () => {
    insertBlock('iris', 'iris')
    expect(resolveCanonicalTarget(db, 'iris')).toBe('iris')
  })

  it('walks a wrapper to the block it renders', () => {
    insertBlock('iris', 'iris')
    insertBlock('w', link('iris', 'iris'))
    expect(resolveCanonicalTarget(db, 'w')).toBe('iris')
  })

  it('walks a whole chain, not one hop', () => {
    // The "Mateus Ferraz" shape: three links in a row.
    insertBlock('ferraz', 'Mateus Ferraz')
    insertBlock('w1', link('ferraz', 'Mateus Ferraz'))
    insertBlock('w2', link('w1', 'Mateus Ferraz'))
    expect(resolveCanonicalTarget(db, 'w2')).toBe('ferraz')
  })

  it('hands a cycle back untouched', () => {
    // The "iris" shape: two wrappers pointing at each other, and the string
    // "iris" existing nowhere but inside the two links. There is no canonical
    // to resolve to, and answering with the other half of the loop would
    // rewrite one broken node into the other.
    insertBlock('a', link('b', 'iris'))
    insertBlock('b', link('a', 'iris'))
    expect(resolveCanonicalTarget(db, 'a')).toBe('a')
    expect(resolveCanonicalTarget(db, 'b')).toBe('b')
  })

  it('hands a self-link back untouched', () => {
    // The "tomas" shape.
    insertBlock('r', link('r', 'tomas'))
    expect(resolveCanonicalTarget(db, 'r')).toBe('r')
  })

  it('stops at the last live block when the chain runs into the trash', () => {
    insertBlock('iris', 'iris')
    insertBlock('w', link('iris', 'iris'))
    db.prepare('INSERT INTO trash (block_id, trashed_at) VALUES (?, 0)').run('iris')
    expect(resolveCanonicalTarget(db, 'w')).toBe('w')
  })
})

describe('canonicalizeContentLinks', () => {
  it('leaves content with no link untouched', () => {
    expect(canonicalizeContentLinks(db, 'plain text', 'self')).toBe('plain text')
  })

  it('retargets a link that points at a wrapper', () => {
    insertBlock('iris', 'iris')
    insertBlock('w', link('iris', 'iris'))
    expect(canonicalizeContentLinks(db, `spoke to ${link('w', 'iris')}`, 'self')).toBe(
      `spoke to ${link('iris', 'iris')}`,
    )
  })

  it('degrades a link back to the block itself into its label', () => {
    insertBlock('r', 'tomas')
    expect(canonicalizeContentLinks(db, link('r', 'tomas'), 'r')).toBe('tomas')
  })

  // Backlog #1850: the text reads as the label did, its markers as written.
  it('degrades a link back to the block itself into text that reads as its label, whatever its markers', () => {
    insertBlock('r', 'a row')
    for (const label of MARKED_LABELS) {
      const text = canonicalizeContentLinks(db, `see ${formatOrgLink('r', label)} now`, 'r')
      expect(linkPieces(text), label).toEqual([{ kind: 'text', text: `see ${label} now`, em: [] }])
    }
  })

  it('degrades a link to a wrapper OF the block itself', () => {
    // This is exactly the edit that closed the "iris" loop: the canonical was
    // re-typed as an @mention, the picker offered its own wrapper, and the
    // canonical's content became a link to its own rendering.
    insertBlock('iris', 'iris')
    insertBlock('w', link('iris', 'iris'))
    expect(canonicalizeContentLinks(db, link('w', 'iris'), 'iris')).toBe('iris')
  })

  it('keeps non-ASCII labels and surrounding text byte-exact', () => {
    // walkLink returns byte offsets; slicing the JS string at them would
    // corrupt every label in this workspace that isn't ASCII.
    insertBlock('c', 'Mateus Ferraz')
    insertBlock('w', link('c', 'Mateus Ferraz'))
    expect(
      canonicalizeContentLinks(db, `Reunião com ${link('w', 'Mateus Ferraz')} hoje`, 'self'),
    ).toBe(`Reunião com ${link('c', 'Mateus Ferraz')} hoje`)
  })

  it('rewrites every link in the content, not just the first', () => {
    insertBlock('a', 'iris')
    insertBlock('wa', link('a', 'iris'))
    insertBlock('b', 'vera')
    insertBlock('wb', link('b', 'vera'))
    expect(
      canonicalizeContentLinks(db, `${link('wa', 'iris')} e ${link('wb', 'vera')}`, 'self'),
    ).toBe(`${link('a', 'iris')} e ${link('b', 'vera')}`)
  })
})

describe('updateBlock', () => {
  it('never lets a block store a link to a rendering of another block', () => {
    insertBlock('iris', 'iris')
    insertBlock('w', link('iris', 'iris'))
    insertBlock('note', '')
    updateBlock(ctx, 'note', link('w', 'iris'), null)
    expect(contentOf('note')).toBe(link('iris', 'iris'))
  })

  it('never lets a block store a link to itself', () => {
    insertBlock('r', 'tomas')
    updateBlock(ctx, 'r', link('r', 'tomas'), null)
    expect(contentOf('r')).toBe('tomas')
  })

  it('closes a loop between a node and a link to its own wrapper', () => {
    insertBlock('iris', 'iris')
    insertBlock('w', link('iris', 'iris'))
    updateBlock(ctx, 'iris', link('w', 'iris'), null)
    expect(contentOf('iris')).toBe('iris')
    expect(contentOf('w')).toBe(link('iris', 'iris'))
    expect(resolveCanonicalTarget(db, 'w')).toBe('iris')
  })
})

describe('convertToClone', () => {
  function host(): string {
    insertBlock('parent', 'somewhere')
    insertPlacement('p-parent', 'parent', LIBRARY_BLOCK_ID, 'a0')
    insertBlock('host', '')
    insertPlacement('p-host', 'host', 'parent', 'a0')
    return 'p-host'
  }

  it('places the identity, not the wrapper it was handed', () => {
    const placement = host()
    insertBlock('iris', 'iris')
    insertBlock('w', link('iris', 'iris'))
    insertPlacement('p-w', 'w', 'parent', 'a1')
    const result = convertToClone(ctx, placement, 'w')
    expect(result.block.id).toBe('iris')
    // The new placement under `parent` is of the identity. `w` keeps the one
    // placement it already had and gains nothing — a wrapper is never the
    // thing a clone points at.
    const placed = db
      .prepare(
        'SELECT block_id FROM placements WHERE parent_id = ? ' +
          'AND block_id NOT IN (SELECT block_id FROM trash) ORDER BY position',
      )
      .pluck()
      .all('parent')
    expect(placed).toEqual(['iris', 'w'])
  })

  it('refuses to make a block a clone of itself', () => {
    const placement = host()
    insertBlock('w', link('host', 'host'))
    expect(() => convertToClone(ctx, placement, 'w')).toThrow(/a block cannot be a clone of itself/)
  })

  it('leaves a container that stands elsewhere too as it is, in every place', () => {
    const placement = host()
    insertBlock('iris', 'iris')
    insertBlock('elsewhere', 'another page')
    insertPlacement('p-elsewhere', 'elsewhere', LIBRARY_BLOCK_ID, 'a1')
    insertPlacement('p-host-2', 'host', 'elsewhere', 'a0')
    expect(() => convertToClone(ctx, placement, 'iris')).toThrow(/elsewhere too/)
    expect(db.prepare('SELECT id FROM placements WHERE block_id = ? ORDER BY id').pluck().all('host')).toEqual(['p-host', 'p-host-2'])
    expect(db.prepare('SELECT 1 FROM trash WHERE block_id = ?').get('host')).toBeUndefined()
  })
})

describe('reifyPlacementToWrapper', () => {
  it('does not wrap a row that is already a wrapper', () => {
    insertBlock('iris', 'iris')
    insertBlock('parent', 'somewhere')
    insertPlacement('p-parent', 'parent', LIBRARY_BLOCK_ID, 'a0')
    insertBlock('w', link('iris', 'iris'))
    insertPlacement('p-w', 'w', 'parent', 'a0')
    const before = db.prepare('SELECT COUNT(*) FROM blocks').pluck().get()
    const result = reifyPlacementToWrapper(ctx, 'p-w')
    expect(result.block.id).toBe('w')
    expect(db.prepare('SELECT COUNT(*) FROM blocks').pluck().get()).toBe(before)
  })
})

describe('searchBlocks', () => {
  it('offers one row per identity, not one per rendering', () => {
    // Before the guard this listed two rows both reading "iris", with no way
    // to tell which one was the block and which was a rendering of it.
    insertBlock('iris', 'iris')
    insertPlacement('p-iris', 'iris', LIBRARY_BLOCK_ID, 'a0')
    insertBlock('w', link('iris', 'iris'))
    insertPlacement('p-w', 'w', LIBRARY_BLOCK_ID, 'a1')
    const results = searchBlocks(ctx, 'iris')
    expect(results.map((r) => r.block.id)).toEqual(['iris'])
  })

  it('still finds a node whose chain has no canonical', () => {
    // The "iris" pair. Resolving it is impossible, so it must at least
    // stay reachable. Each has a place, as the pair had: a block with none
    // is out of the outline, and no search lists it (2026-10-21).
    insertBlock('a', link('b', 'zelda'))
    insertPlacement('p-a', 'a', LIBRARY_BLOCK_ID, 'a0')
    insertBlock('b', link('a', 'zelda'))
    insertPlacement('p-b', 'b', LIBRARY_BLOCK_ID, 'a1')
    const results = searchBlocks(ctx, 'zelda')
    expect(results.map((r) => r.block.id).sort()).toEqual(['a', 'b'])
  })
})
