// Deleting a Library row (O7, backlog #1585): the node goes to the Trash
// everywhere, each mention and each value that named it left as plain text,
// and undo puts it all back. library-filing.test.ts holds its places, its
// stand-ins and the Trash's record; these cases hold the counts, the files
// and the plain node a value is left with.

import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FILE_FORMULA_OPTIONS, formatOrgLink, formulaStoredText, linkPieces } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { renderWorkspace, serializeWorkspace } from '../org-sync/sync.js'
import { renderTrash } from '../org-sync/trash-render.js'
import type { Ctx } from './context.js'
import { dissolveLibraryNode, libraryNodeUsage, undissolveLibraryNode } from './library-dissolve.js'
import { getBlockProperties } from './block-properties.js'

const STAMP = '[2026-09-26 Sat 09:00]'
const ROOT = '00000000-0000-0000-0000-000000000001'
const LIBRARY = '00000000-0000-0000-0000-000000000002'
const HOME = '00000000-0000-0000-0000-000000000008'
const PROPERTIES = '00000000-0000-0000-0000-000000000005'
const ALPHA = 'ee000000-0000-4000-a000-000000000001'
const MEETING = 'ee000000-0000-4000-a000-000000000002'
const CLIENT = 'ee000000-0000-4000-a000-000000000003'
const STATUS = 'ee000000-0000-4000-a000-000000000004'
const HOLDER = 'ee000000-0000-4000-a000-000000000005'
const OWN = 'ee000000-0000-4000-a000-000000000006'
const SHARED = 'ee000000-0000-4000-a000-000000000007'
const drawer = (id: string, extra = '') => `:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n${extra}:END:\n`

// Alpha: a task tagged client, a field of its own, a row of its own and a
// tagged row it shares with the Library; on Home and placed under Holder;
// a meeting's client; mentioned once.
const SOURCE = `* Root
${drawer(ROOT)}** Home
${drawer(HOME)}*** TODO Alpha  :client:
${drawer(ALPHA, ':status: Open\n')}**** own child
${drawer(OWN)}**** shared child  :client:
${drawer(SHARED)}*** Holder
${drawer(HOLDER)}**** [[id:${ALPHA}][Alpha]]
*** Meeting
${drawer(MEETING, `:client: [[id:${ALPHA}][Alpha]]\n`)}*** see [[id:${ALPHA}][Alpha]] here
*** about [[id:${OWN}][own child]]
** Library
${drawer(LIBRARY)}** Properties
${drawer(PROPERTIES)}*** client
${drawer(CLIENT, ':TYPE: free\n:MULTI: false\n')}*** status
${drawer(STATUS, ':TYPE: free\n:MULTI: false\n')}`

function withCtx<T>(fn: (ctx: Ctx) => T | Promise<T>, source = SOURCE, trash?: string): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-library-dissolve-'))
  const db = openDatabase(dir)
  return (async () => {
    try {
      loadWorkspace(db, source, trash === undefined ? {} : { trash })
      return await fn({ db, requestOrgSync: () => {} })
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })()
}

const contentOf = (ctx: Ctx, id: string) => ctx.db.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(id) as string
const fields = (ctx: Ctx, id: string) =>
  getBlockProperties(ctx, id).map((p) => [p.key, p.values.map((v) => (v.refBlockId === null ? v.value : contentOf(ctx, v.refBlockId)))])

describe('deleting a Library row', () => {
  it('counts its places outside the Library, its mentions and its values', async () => {
    await withCtx((ctx) => {
      expect(libraryNodeUsage(ctx, ALPHA)).toEqual({ places: 2, mentions: 1, values: 1 })
    })
  })

  it('writes files a load reads back as they are, the Trash’s file with them', async () => {
    // The node's own row goes to the Trash with it, and a row still links it:
    // a load of the folder without the Trash's file would make it a stub.
    const saved = await withCtx((ctx) => {
      dissolveLibraryNode(ctx, ALPHA)
      const out = renderWorkspace(ctx.db)
      return { text: out.text, trash: renderTrash(ctx.db, out.written).text }
    })
    const again = await withCtx(
      (ctx) => {
        const out = renderWorkspace(ctx.db)
        return { text: out.text, trash: renderTrash(ctx.db, out.written).text }
      },
      saved.text,
      saved.trash,
    )
    expect(again).toEqual(saved)
  })

  it('undo puts the node, its tags, its Library entry, its places, its mention and its value back', async () => {
    await withCtx((ctx) => {
      const before = serializeWorkspace(ctx.db)
      undissolveLibraryNode(ctx, dissolveLibraryNode(ctx, ALPHA))
      expect(serializeWorkspace(ctx.db)).toBe(before)
    })
  })
})

describe('Delete everywhere’s plain node for a value', () => {
  const valueOf = (ctx: Ctx) =>
    ctx.db
      .prepare('SELECT v.value, v.ref_block_id AS ref FROM block_property_values v JOIN block_properties p ON p.id = v.property_id WHERE p.block_id = ?')
      .get(MEETING) as {
      value: string
      ref: string
    }

  it('holds the label of its own the value showed, which the value follows, and undo puts the label back (#1809)', async () => {
    const source = SOURCE.replace(`:client: [[id:${ALPHA}][Alpha]]`, `:client: [[id:${ALPHA}][Our first client]]`)
    await withCtx((ctx) => {
      const before = serializeWorkspace(ctx.db)
      expect(valueOf(ctx).value).toBe('Our first client')
      const receipt = dissolveLibraryNode(ctx, ALPHA)
      const value = valueOf(ctx)
      expect(contentOf(ctx, value.ref)).toBe('Our first client')
      expect(value.value).toBe('')
      expect(fields(ctx, MEETING)).toEqual([['client', ['Our first client']]])
      undissolveLibraryNode(ctx, receipt)
      expect(valueOf(ctx)).toEqual({ value: 'Our first client', ref: ALPHA })
      expect(serializeWorkspace(ctx.db)).toBe(before)
    }, source)
  })

  it('holds a code block’s label, its first line, when the value follows the node (#1810)', async () => {
    await withCtx((ctx) => {
      ctx.db.prepare("UPDATE blocks SET kind = 'code', content = ? WHERE id = ?").run('first line\n  * an item\nlast line\n', ALPHA)
      expect(valueOf(ctx).value).toBe('')
      const before = serializeWorkspace(ctx.db)
      const receipt = dissolveLibraryNode(ctx, ALPHA)
      const value = valueOf(ctx)
      expect(contentOf(ctx, value.ref)).toBe('first line')
      expect(value.value).toBe('')
      undissolveLibraryNode(ctx, receipt)
      expect(valueOf(ctx)).toEqual({ value: '', ref: ALPHA })
      expect(serializeWorkspace(ctx.db)).toBe(before)
    })
  })

  // Backlog #1850: a label whose characters form Org's markup becomes text
  // that reads as the label did, its markers as written.
  it('leaves a mention and a label of the value’s own whose characters form markup reading as the label did', async () => {
    const source = SOURCE.replace(`:client: [[id:${ALPHA}][Alpha]]`, `:client: ${formatOrgLink(ALPHA, 'C++ vs +C+')}`).replace(
      `*** see [[id:${ALPHA}][Alpha]] here`,
      `*** see ${formatOrgLink(ALPHA, 'a *starred* word')} here`,
    )
    await withCtx((ctx) => {
      const before = serializeWorkspace(ctx.db)
      const see = idByText(ctx, 'see')
      const receipt = dissolveLibraryNode(ctx, ALPHA)
      expect(linkPieces(contentOf(ctx, see))).toEqual([{ kind: 'text', text: 'see a *starred* word here', em: [] }])
      expect(linkPieces(contentOf(ctx, valueOf(ctx).ref))).toEqual([{ kind: 'text', text: 'C++ vs +C+', em: [] }])
      undissolveLibraryNode(ctx, receipt)
      expect(serializeWorkspace(ctx.db)).toBe(before)
    }, source)
  })

  it('holds a formula’s name and a code block’s first line as written, when the value follows the node (#1850)', async () => {
    const nodes = [
      ['formula', formulaStoredText('+C+ =1', FILE_FORMULA_OPTIONS), '+C+'],
      ['code', '*ptr* = x\nmore\n', '*ptr* = x'],
    ] as const
    for (const [kind, content, shown] of nodes) {
      await withCtx((ctx) => {
        ctx.db.prepare('UPDATE blocks SET kind = ?, content = ? WHERE id = ?').run(kind, content, ALPHA)
        dissolveLibraryNode(ctx, ALPHA)
        expect(linkPieces(contentOf(ctx, valueOf(ctx).ref)), kind).toEqual([{ kind: 'text', text: shown, em: [] }])
      })
    }
  })
})

function idByText(ctx: Ctx, start: string): string {
  return ctx.db.prepare("SELECT id FROM blocks WHERE content LIKE ? || '%' ORDER BY rowid LIMIT 1").pluck().get(start) as string
}
